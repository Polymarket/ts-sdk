import {
  PerpsBboEventSchema,
  type PerpsMarketDataEvent,
  PerpsStatisticEventSchema,
  PerpsTickerEventSchema,
} from '@polymarket/bindings/subscriptions';
import { invariant } from '@polymarket/types';
import { z } from 'zod';
import type {
  PerpsMarketDataSubscription,
  SubscriptionHandle,
} from '../../actions/subscriptions';
import { UnexpectedResponseError } from '../../errors';
import { createSubscriptionHandle } from '../handle';
import {
  ReconnectScheduler,
  WebSocketConnection,
  type WebSocketConnectionResult,
} from '../lifecycle';
import {
  SubscriptionRegistry,
  type SubscriptionRegistryChange,
  type SubscriptionRegistryEntry,
} from '../registry';
import type { WebSocketSubscriptionManager } from '../types';

type PerpsSubscriptionEntry = SubscriptionRegistryEntry<
  PerpsMarketDataSubscription,
  PerpsMarketDataEvent
>;

type PerpsSubscriptionServerState = Set<string>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsSubscriptionManagerOptions = {
  headers?: Record<string, string>;
  url: string;
};

/**
 * Perps public subscription WebSocket manager.
 *
 * The Perps server tracks subscriptions by channel string. This manager keeps
 * SDK-level topic specs separate from upstream channel names and resubscribes
 * active channels after reconnects.
 *
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export class PerpsSubscriptionManager
  implements
    WebSocketSubscriptionManager<
      PerpsMarketDataSubscription,
      PerpsMarketDataEvent
    >
{
  readonly #headers: Record<string, string> | undefined;
  readonly #url: string;
  #closing: Promise<void> | undefined;
  #nextRequestId = 1;
  readonly #connection = new WebSocketConnection();
  readonly #commands = new Map<string, number>();
  readonly #reconnectScheduler = new ReconnectScheduler();
  readonly #subscriptions = new SubscriptionRegistry<
    PerpsMarketDataSubscription,
    PerpsMarketDataEvent,
    PerpsSubscriptionServerState
  >({ deriveServerState: derivePerpsSubscriptionServerState });

  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  constructor(options: PerpsSubscriptionManagerOptions) {
    this.#headers = options.headers;
    this.#url = options.url;
  }

  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async subscribe(
    subscription: PerpsMarketDataSubscription,
  ): Promise<SubscriptionHandle<PerpsMarketDataEvent>> {
    if (
      subscription.topic === 'perps.book' ||
      subscription.topic === 'perps.candles' ||
      subscription.topic === 'perps.trades'
    ) {
      throw new UnexpectedResponseError(
        `Cannot price ${subscription.topic} without the instrument precision at the publication sequence.`,
      );
    }
    const { change, entry } = this.#subscriptions.add(subscription, {
      matches: matcherFor(subscription),
    });
    await this.#registerSubscriber(entry, change);
    return createSubscriptionHandle(entry.subscriber.queue, () =>
      this.#closeSubscriber(entry),
    );
  }

  async #registerSubscriber(
    entry: PerpsSubscriptionEntry,
    change: SubscriptionRegistryChange<PerpsSubscriptionServerState>,
  ): Promise<void> {
    try {
      const connection = await this.#connect();
      if (connection.reusedOpenSocket) {
        this.#sendSubscribeFrame(channelsAdded(change.before, change.after));
        this.#sendUnsubscribeFrame(
          channelsRemoved(change.before, change.after),
        );
      }
    } catch (error) {
      await this.#closeSubscriber(entry);
      throw error;
    }
  }

  async #closeSubscriber(entry: PerpsSubscriptionEntry): Promise<void> {
    const { before, after } = this.#subscriptions.remove(entry);
    this.#sendSubscribeFrame(channelsAdded(before, after));
    this.#sendUnsubscribeFrame(channelsRemoved(before, after));
    if (!this.#subscriptions.hasActiveSubscriptions()) {
      await this.close();
    }
  }

  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async close(): Promise<void> {
    if (this.#closing === undefined) {
      this.#closing = this.#shutdown().finally(() => {
        this.#closing = undefined;
      });
    }
    await this.#closing;
  }

  async #shutdown(): Promise<void> {
    this.#reconnectScheduler.stop();
    this.#subscriptions.endAll();
    this.#commands.clear();

    await this.#connection.close();
  }

  #connect(): Promise<WebSocketConnectionResult> {
    return this.#connection.connect({
      onConnectionLost: () => this.#onConnectionLost(),
      onError: () => this.#onConnectionError(),
      onMessage: (message) => this.#onConnectionMessage(message),
      onOpen: () => this.#onConnectionOpen(),
      protocol: 'matchbox-push-v0',
      headers: this.#headers,
      url: this.#url,
    });
  }

  #onConnectionOpen(): void {
    this.#commands.clear();
    this.#reconnectScheduler.resetBackoff();
    this.#sendSubscribeFrame(Array.from(this.#subscriptions.serverState()));
  }

  #onConnectionMessage(message: unknown): void {
    const control = ControlSchema.safeParse(message);
    if (control.success) {
      const frame = control.data;
      if (frame.type === 'gap' && frame.action === 'resubscribe') {
        for (const channel of this.#subscriptions.serverState())
          this.#sendCommand('resync', channel);
        return;
      }
      const channel = Array.from(this.#commands).find(
        ([, id]) => id === frame.request_id,
      )?.[0];
      if (channel === undefined) return;
      if (frame.type === 'resync_required') {
        this.#sendCommand('resync', channel);
      } else if (
        frame.type === 'selector' &&
        frame.coverage?.some((row) => row.coverage !== 'local')
      ) {
        this.#fail(
          channel,
          'Market coverage is incomplete on the configured Perps endpoint.',
        );
      } else if (
        frame.type === 'redirect' ||
        (frame.type === 'error' && !pendingCodes.has(frame.code ?? ''))
      ) {
        this.#fail(
          channel,
          `Perps subscription refused (${frame.code ?? frame.type}).`,
        );
      }
      return;
    }
    const parsed = DisplayEventSchema.safeParse(message);
    if (parsed.success) this.#subscriptions.dispatch(parsed.data);
  }

  #fail(channel: string, message: string): void {
    this.#subscriptions.failWhere(
      (spec) => channelFor(spec) === channel,
      new UnexpectedResponseError(message),
    );
    this.#sendCommand('unsubscribe', channel);
    if (!this.#subscriptions.hasActiveSubscriptions()) void this.close();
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

  #sendSubscribeFrame(channels: readonly string[]): void {
    for (const channel of channels) this.#sendCommand('subscribe', channel);
  }

  #sendUnsubscribeFrame(channels: readonly string[]): void {
    for (const channel of channels) this.#sendCommand('unsubscribe', channel);
  }

  #sendCommand(op: 'subscribe' | 'unsubscribe' | 'resync', key: string): void {
    const [name, market, interval] = key.split('::');
    const selector =
      name === 'book' || market === 'all'
        ? { channel: key }
        : { channel: name, market: Number(market), interval };
    const id = this.#nextRequestId++;
    if (op === 'unsubscribe') this.#commands.delete(key);
    else this.#commands.set(key, id);
    this.#connection.send({ op, ...selector, request_id: id });
  }

  #scheduleReconnect(): void {
    this.#reconnectScheduler.schedule({
      reconnect: () => this.#connect(),
      shouldReconnect: () => this.#subscriptions.hasActiveSubscriptions(),
    });
  }
}

function derivePerpsSubscriptionServerState(
  entries: Iterable<PerpsSubscriptionEntry>,
): PerpsSubscriptionServerState {
  return new Set(
    Array.from(entries, (entry) => channelFor(entry.subscription)),
  );
}

function channelsAdded(
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): string[] {
  return Array.from(after).filter((channel) => !before.has(channel));
}

function channelsRemoved(
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): string[] {
  return Array.from(before).filter((channel) => !after.has(channel));
}

function channelFor(subscription: PerpsMarketDataSubscription): string {
  switch (subscription.topic) {
    case 'perps.trades':
      return `trades::${subscription.instrumentId}`;
    case 'perps.bbo':
      return `bbo::${subscription.instrumentId}`;
    case 'perps.book':
      return `book::${subscription.instrumentId}`;
    case 'perps.candles':
      return `candles::${subscription.instrumentId}::${subscription.interval}`;
    case 'perps.tickers':
      return subscription.instrumentId === undefined
        ? 'tickers::all'
        : `tickers::${subscription.instrumentId}`;
    case 'perps.statistics':
      return subscription.instrumentId === undefined
        ? 'statistics::all'
        : `statistics::${subscription.instrumentId}`;
    default: {
      const neverSpec: never = subscription;
      invariant(false, `Unknown Perps topic: ${String(neverSpec)}`);
    }
  }
}

function matcherFor(
  subscription: PerpsMarketDataSubscription,
): (event: PerpsMarketDataEvent) => boolean {
  switch (subscription.topic) {
    case 'perps.trades':
      return (event) =>
        event.topic === 'perps.trades' &&
        event.channel === `trades::${subscription.instrumentId}`;
    case 'perps.bbo':
    case 'perps.book':
      return (event) =>
        event.topic === subscription.topic &&
        event.payload.instrumentId === subscription.instrumentId;
    case 'perps.candles':
      return (event) =>
        event.topic === 'perps.candles' &&
        event.payload.instrumentId === subscription.instrumentId &&
        event.payload.interval === subscription.interval;
    case 'perps.tickers':
    case 'perps.statistics':
      return (event) =>
        event.topic === subscription.topic &&
        (subscription.instrumentId === undefined ||
          event.payload.instrumentId === subscription.instrumentId);
    default: {
      const neverSpec: never = subscription;
      invariant(false, `Unknown Perps topic: ${String(neverSpec)}`);
    }
  }
}

const pendingCodes = new Set([
  'funding_unavailable',
  'last_unavailable',
  'statistics_pending',
]);
const ControlSchema = z.object({
  type: z.enum(['gap', 'resync_required', 'selector', 'error', 'redirect']),
  schema: z.literal(0),
  action: z.string().optional(),
  code: z.string().optional(),
  request_id: z.number().int().optional(),
  coverage: z
    .array(z.object({ coverage: z.enum(['local', 'unassigned', 'redirect']) }))
    .optional(),
});

const DisplayEventSchema = z.union([
  PerpsBboEventSchema,
  PerpsTickerEventSchema,
  PerpsStatisticEventSchema,
]);
