import type {
  PerpsCancelOrderResult,
  PerpsInstrument,
  PerpsPortfolio,
  PerpsPostOrderAck,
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
import {
  type CancelAllPerpsOrdersRequest,
  type CancelPerpsOrdersRequest,
  cancelAllOrders,
  cancelPerpsOrders,
  type PerpsCommandRequest,
  type PerpsDeleteCommandRequest,
  type PlacePerpsOrderRequest,
  type PlacePerpsOrderRequestWithOptions,
  type PlacePerpsOrderResult,
  type PlacePerpsOrderWithTpSlRequest,
  type PlacePerpsOrderWithTpSlResult,
  type PlacePerpsPositionTpSlRequest,
  type PlacePerpsPositionTpSlResult,
  type PostPerpsOrdersRequest,
  placePerpsOrder,
  placePerpsPositionTpSl,
  postPerpsOrders,
  toPerpsCommandBodyOp,
} from './actions/trading';
import { RetailOrderSocket } from './order-socket';
import type { RetailCredential } from './retail-credentials';
import { placeRetailTrailingStop } from './retail-strategies';

export interface PerpsOrderEntry {
  placeOrder(
    request: PlacePerpsOrderWithTpSlRequest,
  ): Promise<PlacePerpsOrderWithTpSlResult>;
  placeOrder(request: PlacePerpsOrderRequest): Promise<PlacePerpsOrderResult>;
  postOrders(request: PostPerpsOrdersRequest): Promise<PerpsPostOrderAck[]>;
  placePositionTpSl(
    request: PlacePerpsPositionTpSlRequest,
  ): Promise<PlacePerpsPositionTpSlResult>;
  cancelOrders(
    request: CancelPerpsOrdersRequest,
  ): Promise<PerpsCancelOrderResult[]>;
  cancelAllOrders(request?: CancelAllPerpsOrdersRequest): Promise<void>;
}

type Listener = {
  event(event: PerpsSessionEvent): void;
  closed(error: Error): void;
};
type Options = {
  url: string;
  headers?: Record<string, string>;
  writeProof: RetailCredential['writeProof'];
  api: ServiceClient;
  resolveInstrument(
    id: number,
  ): Promise<Pick<PerpsInstrument, 'priceDecimals' | 'quantityDecimals'>>;
  fetchPortfolio(): Promise<PerpsPortfolio>;
  getBuilderAttribution(): PerpsBuilderTermsInput | undefined;
};

export class RetailOrderEntry implements PerpsOrderEntry {
  readonly #socket: RetailOrderSocket;
  readonly #listeners = new Set<Listener>();
  constructor(private readonly options: Options) {
    this.#socket = new RetailOrderSocket(options);
  }
  connect(): Promise<void> {
    return this.#socket.connect();
  }
  async close(): Promise<void> {
    for (const listener of this.#listeners)
      listener.closed(new TransportError('Perps session closed.'));
    this.#listeners.clear();
    await this.#socket.close();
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
        'Retail position protection cannot carry builder attribution.',
      );
    if (request.stopLoss?.trailingBps !== undefined)
      return placeRetailTrailingStop(
        this.options.api,
        request,
        this.options.fetchPortfolio,
        this.options.resolveInstrument,
      );
    return placePerpsPositionTpSl(this, request);
  }
  cancelOrders(request: CancelPerpsOrdersRequest) {
    return cancelPerpsOrders(this, request);
  }
  cancelAllOrders(request?: CancelAllPerpsOrdersRequest) {
    return cancelAllOrders(this, request);
  }

  executeCommand<T>(
    request: PerpsCommandRequest,
    schema: z.ZodType<T>,
  ): Promise<T> {
    return this.#socket.post(
      toPerpsCommandBodyOp(request.op),
      schema,
      request.expiresAt,
    );
  }
  executeDeleteCommand<T>(request: PerpsDeleteCommandRequest<T>): Promise<T> {
    return this.executeCommand(request, request.responseSchema);
  }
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
