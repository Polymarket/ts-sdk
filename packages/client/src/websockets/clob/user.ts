import {
  type BearerCredentials,
  SocketAuthResponseSchema,
} from '@polymarket/bindings';
import {
  type UserEvent,
  UserEventSchema,
} from '@polymarket/bindings/subscriptions';
import {
  type EvmAddress,
  isSameEvmAddress,
  setNonBlockingTimeout,
} from '@polymarket/types';
import type {
  SubscriptionHandle,
  UserSubscription,
} from '../../actions/subscriptions';
import { RequestRejectedError, TransportError } from '../../errors';
import type { BearerSocketSession } from '../authentication';
import { SocketAuthentication } from '../authentication';
import { createSubscriptionHandle } from '../handle';
import { ClobWebSocketHeartbeat } from '../heartbeat';
import {
  ReconnectScheduler,
  WebSocketConnection,
  type WebSocketConnectionResult,
} from '../lifecycle';
import {
  SubscriptionRegistry,
  type SubscriptionRegistryChange,
} from '../registry';
import type { WebSocketSubscriptionManager } from '../types';
import {
  buildUserSubscribeMessage,
  deriveUserServerSubscription,
  syncUserSubscription,
  type UserServerSubscription,
  type UserSubscriptionEntry,
  userMatcherFor,
} from './protocol';

export type ClobUserWebSocketManagerOptions = {
  session: BearerSocketSession;
  headers?: Record<string, string>;
  url: string;
};

export class ClobUserWebSocketManager
  implements WebSocketSubscriptionManager<UserSubscription, UserEvent>
{
  readonly #authentication: SocketAuthentication;
  #auth: { resolve: () => void; reject: (error: Error) => void } | undefined;
  #authUnavailable = 0;
  readonly #headers: Record<string, string> | undefined;
  readonly #session: BearerSocketSession;
  readonly #url: string;
  // The wallet that the open subscriptions receive events for.
  #wallet: EvmAddress | undefined;
  #closing: Promise<void> | undefined;
  readonly #connection = new WebSocketConnection({
    heartbeat: new ClobWebSocketHeartbeat(),
  });
  readonly #reconnectScheduler = new ReconnectScheduler();
  readonly #subscriptions = new SubscriptionRegistry<
    UserSubscription,
    UserEvent,
    UserServerSubscription
  >({ deriveServerState: deriveUserServerSubscription });

  constructor(options: ClobUserWebSocketManagerOptions) {
    this.#authentication = new SocketAuthentication({
      session: options.session,
      authenticate: (token) => this.#renew(token),
      expired: () => {
        this.#authentication.stop();
        this.#auth?.reject(new TransportError('User connection expired.'));
        void this.#connection.close().then(() => this.#scheduleReconnect());
      },
      fail: (error) => {
        this.#subscriptions.endAll(error);
        void this.close();
      },
    });
    this.#headers = options.headers;
    this.#session = options.session;
    this.#url = options.url;
    // This listener precedes the socket's renewal listener. Ending the
    // subscriptions removes that listener before it sends the token of
    // another wallet.
    options.session.onChange(() => this.#followWallet());
  }

  async subscribe(
    subscription: UserSubscription,
  ): Promise<SubscriptionHandle<UserEvent>> {
    if (!this.#subscriptions.hasActiveSubscriptions())
      this.#wallet = this.#session.identity.wallet;
    const { change, entry } = this.#subscriptions.add(subscription, {
      matches: userMatcherFor(subscription),
    });

    await this.#registerSubscriber(entry, change);
    return createSubscriptionHandle(entry.subscriber.queue, () =>
      this.#closeSubscriber(entry),
    );
  }

  /**
   * A first bind keeps the open subscriptions, which then follow the bound
   * wallet. A bind to another wallet ends them, so that the events of the
   * new wallet do not reach them.
   */
  #followWallet(): void {
    if (!this.#subscriptions.hasActiveSubscriptions()) return;
    const { wallet } = this.#session.identity;
    if (this.#wallet === undefined) {
      this.#wallet = wallet;
      return;
    }
    if (wallet !== undefined && isSameEvmAddress(wallet, this.#wallet)) return;
    this.#subscriptions.endAll(
      new TransportError(
        'The wallet binding changed. Subscribe again to receive the events of the new wallet.',
      ),
    );
    void this.close();
  }

  async #registerSubscriber(
    entry: UserSubscriptionEntry,
    change: SubscriptionRegistryChange<UserServerSubscription>,
  ): Promise<void> {
    const { before, after } = change;

    try {
      const connection = await this.#connect();
      if (connection.reusedOpenSocket) {
        syncUserSubscription(
          (message) => this.#connection.send(message),
          before,
          after,
        );
      }
    } catch (error) {
      await this.#closeSubscriber(entry);
      throw error;
    }
  }

  async #closeSubscriber(entry: UserSubscriptionEntry): Promise<void> {
    const { before, after } = this.#subscriptions.remove(entry);

    if (!this.#subscriptions.hasActiveSubscriptions()) {
      await this.close();
      return;
    }

    syncUserSubscription(
      (message) => this.#connection.send(message),
      before,
      after,
    );
  }

  async close(): Promise<void> {
    if (this.#closing === undefined) {
      this.#closing = this.#shutdown().finally(() => {
        this.#closing = undefined;
      });
    }
    await this.#closing;
  }

  async #shutdown(): Promise<void> {
    this.#authUnavailable = 0;
    this.#authentication.stop();
    this.#auth?.reject(new TransportError('User connection closed.'));
    this.#reconnectScheduler.stop();
    this.#subscriptions.endAll();

    await this.#connection.close();
  }

  #connect(): Promise<WebSocketConnectionResult> {
    return this.#connection.connect({
      onConnectionLost: (info) => {
        this.#authentication.stop();
        this.#auth?.reject(new TransportError('User connection closed.'));
        if (
          (info.code === 1008 && info.reason !== 'authentication expired') ||
          (info.code === 1013 && ++this.#authUnavailable >= 3)
        ) {
          this.#subscriptions.endAll(
            new RequestRejectedError('User stream authentication failed.', {
              status: 401,
            }),
          );
          return;
        }
        this.#onConnectionLost();
      },
      onError: () => this.#onConnectionError(),
      onMessage: (message) => this.#onConnectionMessage(message),
      onOpen: (credentials) => this.#onConnectionOpen(credentials),
      prepare: () => this.#authentication.prepare(),
      headers: this.#headers,
      url: this.#url,
    });
  }

  #onConnectionOpen(credentials: BearerCredentials): void {
    this.#reconnectScheduler.resetBackoff();
    this.#sendInitialSubscription(credentials.accessToken);
    this.#authentication.accepted(credentials.accessToken);
  }

  #onConnectionMessage(message: unknown): void {
    const auth = SocketAuthResponseSchema.safeParse(message);
    if (auth.success) {
      if (auth.data.success) {
        this.#authUnavailable = 0;
        this.#auth?.resolve();
      } else
        this.#auth?.reject(
          new RequestRejectedError('User stream renewal rejected.', {
            status: 401,
          }),
        );
      return;
    }
    const events = Array.isArray(message) ? message : [message];
    for (const eventData of events) {
      const parsed = UserEventSchema.safeParse(eventData);
      if (!parsed.success) continue;
      this.#authUnavailable = 0;
      this.#subscriptions.dispatch(parsed.data);
    }
  }

  #onConnectionLost(): void {
    if (this.#subscriptions.hasActiveSubscriptions()) {
      this.#scheduleReconnect();
    }
  }

  #onConnectionError(): void {
    // Browser WebSockets report most failures as an error followed by close.
    // Keep iterators alive here so the close path can reconnect active handles.
  }

  #sendInitialSubscription(accessToken: string): void {
    this.#connection.send(
      buildUserSubscribeMessage(this.#subscriptions.serverState(), accessToken),
    );
  }

  async #renew(accessToken: string): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.#auth = { resolve, reject };
    const timer = setNonBlockingTimeout(
      () =>
        reject(
          new TransportError('User authentication acknowledgement timed out.'),
        ),
      10_000,
    );
    try {
      if (!this.#connection.send({ type: 'auth', auth: { accessToken } }))
        throw new TransportError('User connection is not open.');
      await promise;
    } finally {
      clearTimeout(timer);
      this.#auth = undefined;
    }
  }

  #scheduleReconnect(): void {
    this.#reconnectScheduler.schedule({
      reconnect: () => this.#connect(),
      shouldReconnect: () => this.#subscriptions.hasActiveSubscriptions(),
    });
  }
}
