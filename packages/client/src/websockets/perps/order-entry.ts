import type {
  PerpsChaseAccepted,
  PerpsInstrument,
  PerpsPortfolio,
  PerpsTwapAccepted,
} from '@polymarket/bindings/perps';
import type { PerpsSessionEvent } from '@polymarket/bindings/subscriptions';
import { setNonBlockingTimeout } from '@polymarket/types';
import type { z } from 'zod';
import {
  TimeoutError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
} from '../../errors';
import type { ServiceClient } from '../../ServiceClient';
import type { PerpsBuilderTermsInput } from './actions/builder-terms';
import type {
  CancelPerpsChaseRequest,
  CreatePerpsChaseRequest,
} from './actions/chases';
import {
  type CancelAllPerpsOrdersRequest,
  type CancelPerpsOrdersRequest,
  cancelAllOrders,
  cancelPerpsOrders,
  type PerpsCommandRequest,
  type PlacePerpsOrderRequest,
  type PlacePerpsOrderRequestWithOptions,
  type PlacePerpsOrderResult,
  type PlacePerpsOrderWithTpSlRequest,
  type PlacePerpsOrderWithTpSlResult,
  type PlacePerpsPositionTpSlRequest,
  type PostPerpsOrdersRequest,
  placePerpsOrder,
  placePerpsPositionTpSl,
  postPerpsOrders,
} from './actions/trading';
import type {
  CreatePerpsTwapRequest,
  PausePerpsTwapRequest,
} from './actions/twaps';

type Listener = {
  event(event: PerpsSessionEvent): void;
  closed(error: Error): void;
};
export type OrderEntryOptions = {
  url: string;
  headers?: Record<string, string>;
  api: ServiceClient;
  resolveInstrument(
    id: number,
  ): Promise<Pick<PerpsInstrument, 'priceDecimals' | 'quantityDecimals'>>;
  fetchPortfolio(): Promise<PerpsPortfolio>;
  getBuilderAttribution(): PerpsBuilderTermsInput | undefined;
};

export abstract class PerpsOrderEntry {
  readonly #listeners = new Set<Listener>();
  constructor(protected readonly options: OrderEntryOptions) {}
  abstract createTwap(
    request: CreatePerpsTwapRequest,
  ): Promise<PerpsTwapAccepted>;
  abstract createChase(
    request: CreatePerpsChaseRequest,
  ): Promise<PerpsChaseAccepted>;
  abstract cancelChase(request: CancelPerpsChaseRequest): Promise<void>;
  abstract controlTwap(
    request: PausePerpsTwapRequest,
    action: 'pause' | 'resume' | 'cancel',
  ): Promise<void>;
  abstract connect(): Promise<void>;
  protected abstract closeSocket(): Promise<void>;
  async close(): Promise<void> {
    for (const listener of this.#listeners)
      listener.closed(new TransportError('Perps session closed.'));
    this.#listeners.clear();
    await this.closeSocket();
  }
  publish(event: PerpsSessionEvent): void {
    for (const listener of this.#listeners) listener.event(event);
  }
  fetchPortfolio(): Promise<PerpsPortfolio> {
    return this.options.fetchPortfolio();
  }
  get builderAttribution() {
    return this.options.getBuilderAttribution();
  }
  placeOrder(
    request: PlacePerpsOrderWithTpSlRequest,
  ): Promise<PlacePerpsOrderWithTpSlResult>;
  placeOrder(request: PlacePerpsOrderRequest): Promise<PlacePerpsOrderResult>;
  placeOrder(
    request: PlacePerpsOrderRequestWithOptions,
  ): Promise<PlacePerpsOrderResult | PlacePerpsOrderWithTpSlResult>;
  placeOrder(
    request: PlacePerpsOrderRequestWithOptions,
  ): Promise<PlacePerpsOrderResult | PlacePerpsOrderWithTpSlResult> {
    return placePerpsOrder(this, request);
  }
  postOrders(request: PostPerpsOrdersRequest) {
    return postPerpsOrders(this, request);
  }
  placePositionTpSl(request: PlacePerpsPositionTpSlRequest) {
    if (this.builderAttribution)
      throw new UserInputError(
        'Position protection cannot carry builder attribution.',
      );
    return placePerpsPositionTpSl(this, request);
  }
  cancelOrders(request: CancelPerpsOrdersRequest) {
    return cancelPerpsOrders(this, request);
  }
  cancelAllOrders(request?: CancelAllPerpsOrdersRequest) {
    return cancelAllOrders(this, request);
  }

  abstract executeCommand<T>(
    request: PerpsCommandRequest,
    schema: z.ZodType<T>,
  ): Promise<T>;
  async executeCommandWithEvent<TResponse, TEvent extends PerpsSessionEvent>(
    request: PerpsCommandRequest,
    schema: z.ZodType<TResponse>,
    predicate: (event: PerpsSessionEvent) => event is TEvent,
    matchesReceipt: (receipt: TResponse, event: TEvent) => boolean,
  ): Promise<readonly [TResponse, TEvent]> {
    const received = Promise.withResolvers<TEvent>();
    // Observe early account-side failure while the order receipt is in flight.
    void received.promise.catch(() => undefined);
    const early: TEvent[] = [];
    let matches: ((event: TEvent) => boolean) | undefined;
    const listener: Listener = {
      closed: received.reject,
      event: (event) => {
        if (!predicate(event)) return;
        if (matches) {
          if (matches(event)) received.resolve(event);
        } else if (early.length < 128) early.push(event);
        else
          received.reject(
            new UnexpectedResponseError(
              'Too many matching account updates preceded the placement receipt.',
            ),
          );
      },
    };
    this.#listeners.add(listener);
    let timer: ReturnType<typeof setNonBlockingTimeout> | undefined;
    try {
      const receipt = await this.executeCommand(request, schema);
      matches = (event) => matchesReceipt(receipt, event);
      const match = early.find(matches);
      if (match) received.resolve(match);
      timer = setNonBlockingTimeout(
        () => received.reject(new TimeoutError('Perps event wait timed out.')),
        2000,
      );
      return [receipt, await received.promise];
    } finally {
      clearTimeout(timer);
      this.#listeners.delete(listener);
    }
  }
}
