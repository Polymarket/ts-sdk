import {
  PerpsBboEventSchema,
  PerpsBookEventSchema,
  PerpsCandleEventSchema,
  PerpsInstrumentScalesSchema,
  PerpsMarketControlFrameSchema,
  type PerpsMarketDataEvent,
  type PerpsMarketScale,
  PerpsStatisticEventSchema,
  PerpsTickerEventSchema,
  PerpsTradeEventSchema,
} from '@polymarket/bindings/subscriptions';
import { invariant, setNonBlockingTimeout } from '@polymarket/types';
import { z } from 'zod';
import type {
  PerpsMarketDataSubscription,
  SubscriptionHandle,
} from '../../actions/subscriptions';
import { UnexpectedResponseError } from '../../errors';
import type { ServiceClient } from '../../ServiceClient';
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

type ActiveCommand = {
  id: number;
  op: 'subscribe' | 'resync';
  retryTimer?: ReturnType<typeof setNonBlockingTimeout>;
};

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsSubscriptionManagerOptions = {
  api: ServiceClient;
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
  readonly #api: ServiceClient;
  readonly #scales = new Map<number, PerpsMarketScale>();
  readonly #loadingScales = new Map<number, Promise<PerpsMarketScale>>();
  #scaleRequests = new AbortController();
  #closing: Promise<void> | undefined;
  #nextRequestId = 1;
  readonly #connection = new WebSocketConnection();
  readonly #commands = new Map<string, ActiveCommand>();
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
    this.#api = options.api;
  }

  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async subscribe(
    subscription: PerpsMarketDataSubscription,
  ): Promise<SubscriptionHandle<PerpsMarketDataEvent>> {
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
    this.#resetSubscriptions();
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
    this.#reconnectScheduler.resetBackoff();
    this.#sendSubscribeFrame(Array.from(this.#subscriptions.serverState()));
  }

  #onConnectionMessage(message: unknown): void {
    const control = PerpsMarketControlFrameSchema.safeParse(message);
    if (control.success) {
      const frame = control.data;
      if (frame.type === 'gap' && frame.action === 'resubscribe') {
        this.#resetSubscriptions();
        for (const channel of this.#subscriptions.serverState())
          this.#sendCommand('resync', channel);
        return;
      }
      const match = Array.from(this.#commands).find(
        ([, command]) => command.id === frame.request_id,
      );
      if (!match) return;
      const [channel, command] = match;
      if (
        frame.type === 'error' &&
        frame.code === 'draining' &&
        frame.retryable &&
        frame.retry_after_ms !== undefined
      ) {
        command.retryTimer ??= setNonBlockingTimeout(
          () => this.#sendCommand(command.op, channel),
          frame.retry_after_ms,
        );
        return;
      }
      if (frame.type === 'resync_required') {
        const market = nativeMarket(channel);
        if (market === undefined) {
          this.#sendCommand('resync', channel);
        } else {
          this.#scales.delete(market);
          this.#loadingScales.delete(market);
          for (const key of this.#subscriptions.serverState()) {
            if (nativeMarket(key) === market) this.#sendCommand('resync', key);
          }
        }
      } else if (
        frame.type === 'selector' &&
        frame.coverage?.some((row) => row.coverage !== 'local')
      ) {
        this.#fail(
          channel,
          new UnexpectedResponseError(
            'Market coverage is incomplete on the configured Perps endpoint.',
          ),
        );
      } else if (
        frame.type === 'redirect' ||
        (frame.type === 'error' && !pendingCodes.has(frame.code ?? ''))
      ) {
        this.#fail(
          channel,
          new UnexpectedResponseError(
            `Perps subscription refused (${frame.code ?? frame.type}).`,
          ),
        );
      }
      return;
    }
    if (
      typeof message === 'object' &&
      message !== null &&
      'market' in message &&
      typeof message.market === 'number' &&
      'type' in message
    ) {
      const schema = nativeEventSchema(message.type);
      if (schema) {
        const scale = this.#scales.get(message.market);
        if (!scale) return;
        const event = schema.safeParse({ frame: message, scale });
        if (event.success) this.#subscriptions.dispatch(event.data);
        return;
      }
    }
    const parsed = DisplayEventSchema.safeParse(message);
    if (parsed.success) this.#subscriptions.dispatch(parsed.data);
  }

  #fail(channel: string, error: Error): void {
    this.#subscriptions.failWhere(
      (spec) => channelFor(spec) === channel,
      error,
    );
    this.#sendCommand('unsubscribe', channel);
    if (!this.#subscriptions.hasActiveSubscriptions()) void this.close();
  }

  #resetSubscriptions(): void {
    for (const command of this.#commands.values())
      clearTimeout(command.retryTimer);
    this.#commands.clear();
    this.#scaleRequests.abort();
    this.#scaleRequests = new AbortController();
    this.#scales.clear();
    this.#loadingScales.clear();
  }

  #onConnectionLost(): void {
    this.#resetSubscriptions();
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
    const command = { op, ...selector, request_id: id };
    const instrumentId = nativeMarket(key);
    clearTimeout(this.#commands.get(key)?.retryTimer);
    if (op === 'unsubscribe') {
      this.#commands.delete(key);
      if (
        instrumentId !== undefined &&
        !Array.from(this.#commands.keys()).some(
          (active) => nativeMarket(active) === instrumentId,
        )
      ) {
        this.#scales.delete(instrumentId);
        this.#loadingScales.delete(instrumentId);
      }
      this.#connection.send(command);
      return;
    }

    this.#commands.set(key, { id, op });
    if (instrumentId === undefined || this.#scales.has(instrumentId)) {
      this.#connection.send(command);
      return;
    }
    // Load before sending subscribe so the first image can be decoded synchronously.
    void this.#loadScale(instrumentId).then(
      () => {
        if (this.#commands.get(key)?.id === id) this.#connection.send(command);
      },
      (error) => {
        if (this.#commands.get(key)?.id === id) {
          this.#fail(
            key,
            error instanceof Error
              ? error
              : new UnexpectedResponseError('Perps instrument lookup failed.', {
                  cause: error,
                }),
          );
        }
      },
    );
  }

  #loadScale(instrumentId: number): Promise<PerpsMarketScale> {
    const pending = this.#loadingScales.get(instrumentId);
    if (pending) return pending;
    const request = this.#api
      .get('/v1/info/instruments', {
        schema: PerpsInstrumentScalesSchema,
        params: new URLSearchParams({ instrument_id: String(instrumentId) }),
        signal: this.#scaleRequests.signal,
      })
      .then((rows) => {
        const scale = rows.find((row) => row.instrumentId === instrumentId);
        if (!scale)
          throw new UnexpectedResponseError(
            `Missing precision for Perps instrument ${instrumentId}.`,
          );
        if (this.#loadingScales.get(instrumentId) === request)
          this.#scales.set(instrumentId, scale);
        return scale;
      })
      .finally(() => {
        if (this.#loadingScales.get(instrumentId) === request)
          this.#loadingScales.delete(instrumentId);
      });
    this.#loadingScales.set(instrumentId, request);
    return request;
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

function nativeEventSchema(type: unknown) {
  switch (type) {
    case 'book_snapshot':
      return PerpsBookEventSchema;
    case 'trades':
      return PerpsTradeEventSchema;
    case 'candle':
      return PerpsCandleEventSchema;
    default:
      return undefined;
  }
}

function nativeMarket(key: string): number | undefined {
  const [name, market] = key.split('::');
  if (name === 'book' || name === 'trades' || name === 'candles')
    return Number(market);
  return undefined;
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

const DisplayEventSchema = z.union([
  PerpsBboEventSchema,
  PerpsTickerEventSchema,
  PerpsStatisticEventSchema,
]);
