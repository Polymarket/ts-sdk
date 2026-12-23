import type { z } from 'zod';
import type {
  CancelPerpsChaseRequest,
  CreatePerpsChaseRequest,
} from './actions/chases';
import {
  type PerpsCommandRequest,
  type PlacePerpsPositionTpSlRequest,
  toPerpsCommandBodyOp,
} from './actions/trading';
import type {
  CreatePerpsTwapRequest,
  PausePerpsTwapRequest,
} from './actions/twaps';
import { type OrderEntryOptions, PerpsOrderEntry } from './order-entry';
import { RetailOrderSocket } from './order-socket';
import type { RetailWriteProof } from './retail-credentials';
import {
  cancelRetailChase,
  controlRetailTwap,
  placeRetailTrailingStop,
  startRetailChase,
  startRetailTwap,
} from './retail-strategies';

export class RetailOrderEntry extends PerpsOrderEntry {
  readonly #socket: RetailOrderSocket;
  constructor(options: OrderEntryOptions & { writeProof: RetailWriteProof }) {
    super(options);
    this.#socket = new RetailOrderSocket(options);
  }
  createTwap(request: CreatePerpsTwapRequest) {
    return startRetailTwap(
      this.options.api,
      request,
      this.options.resolveInstrument,
    );
  }
  createChase(request: CreatePerpsChaseRequest) {
    return startRetailChase(this.options.api, request);
  }
  cancelChase(request: CancelPerpsChaseRequest) {
    return cancelRetailChase(this.options.api, request);
  }
  controlTwap(
    request: PausePerpsTwapRequest,
    action: 'pause' | 'resume' | 'cancel',
  ) {
    return controlRetailTwap(this.options.api, request, action);
  }
  override placePositionTpSl(request: PlacePerpsPositionTpSlRequest) {
    if (!this.builderAttribution && request.stopLoss?.trailingBps !== undefined)
      return placeRetailTrailingStop(
        this.options.api,
        request,
        this.options.fetchPortfolio,
        this.options.resolveInstrument,
      );
    return super.placePositionTpSl(request);
  }
  connect() {
    return this.#socket.connect();
  }
  protected closeSocket() {
    return this.#socket.close();
  }
  executeCommand<T>(request: PerpsCommandRequest, schema: z.ZodType<T>) {
    return this.#socket.post(
      toPerpsCommandBodyOp(request.op),
      schema,
      request.expiresAt,
    );
  }
}
