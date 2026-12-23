import { PerpsMarketMakerFrameSchema } from '@polymarket/bindings/perps';
import { setNonBlockingTimeout } from '@polymarket/types';
import type { z } from 'zod';
import {
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
} from '../../errors';
import { PerpsConnection } from './connection';
import type { RetailCredential } from './retail-credentials';
import type { MarketMakerOptions } from './session';

type Frame = z.output<typeof PerpsMarketMakerFrameSchema>;
type Pending = PromiseWithResolvers<Frame> & { clientOrderId?: string };
export type GatewayOptions = MarketMakerOptions & {
  credential: RetailCredential;
  onTerminal(error: Error): void;
};

export class MarketMakerSocket {
  readonly #connection: PerpsConnection;
  readonly #pending = new Map<number, Pending>();
  #sequence = 0;
  #generation = 0;
  #phase: 'challenge' | 'signing' | 'ack' | 'ready' = 'challenge';
  #control = Promise.resolve();
  #authenticated = false;
  constructor(
    url: string,
    headers: Record<string, string> | undefined,
    private readonly options: GatewayOptions,
  ) {
    if (new URL(url).protocol !== 'wss:')
      throw new UserInputError(
        'A provisioned gateway requires a secure WebSocket URL.',
      );
    this.#connection = new PerpsConnection({
      url,
      headers,
      onOpen: () => {
        this.#phase = 'challenge';
      },
      onMessage: (raw) => this.#receive(raw),
      onTerminal: options.onTerminal,
      onDisconnect: (error) => {
        this.#generation++;
        for (const pending of this.#pending.values()) pending.reject(error);
        this.#pending.clear();
      },
    });
  }
  connect() {
    return this.#connection.connect();
  }
  close() {
    return this.#connection.close();
  }

  #receive(raw: unknown) {
    const parsed = PerpsMarketMakerFrameSchema.safeParse(raw);
    if (!parsed.success) {
      // Lifecycle notifications are delivered by the shared account feed.
      if (
        this.#phase === 'ready' &&
        typeof raw === 'object' &&
        raw &&
        'type' in raw &&
        ![
          'session_epoch_changed',
          'batch_result',
          'order_placed',
          'error',
          'order_rejected',
          'parent_accepted',
          'cancel_all_accepted',
          'update_margin_accepted',
        ].includes(String(raw.type))
      )
        return;
      throw new UnexpectedResponseError('Invalid market-maker gateway frame.');
    }
    const frame = parsed.data;
    // A promotion notice can precede hello_ack. Never resume writes across a lost cut.
    if (frame.type === 'session_epoch_changed') {
      if (frame.resyncRequired || frame.lossy) {
        const error = new TransportError(
          'Market-maker gateway requires account reconciliation before trading.',
        );
        if (this.#authenticated) this.options.onTerminal(error);
        else this.#connection.refuse(error);
      }
      return;
    }
    if (frame.type === 'error' || frame.type === 'order_rejected') {
      const reason =
        frame.code ??
        frame.reason ??
        frame.message ??
        'Market-maker request rejected.';
      const error = new RequestRejectedError(reason, {
        status: 200,
        code: reason,
      });
      if (this.#phase !== 'ready') {
        if (this.#authenticated && !frame.retryable)
          this.options.onTerminal(error);
        else this.#connection.refuse(error);
        return;
      }
      if (frame.request_id !== undefined)
        this.#pending.get(frame.request_id)?.reject(error);
      else if (frame.client_order_id !== undefined) {
        // Business refusals may echo only the client order ID.
        const matches = [...this.#pending.values()].filter(
          (p) => p.clientOrderId === frame.client_order_id,
        );
        if (matches.length === 1) matches[0]?.reject(error);
        else if (matches.length > 1)
          this.#connection.refuse(
            new TransportError('Ambiguous market-maker refusal.'),
          );
      } else if (this.#pending.size === 1)
        this.#pending.values().next().value?.reject(error);
      else
        this.#connection.refuse(
          new TransportError(`Uncorrelated market-maker refusal: ${reason}`),
        );
      return;
    }
    if (this.#phase === 'challenge' && frame.type === 'hello_challenge') {
      const generation = this.#generation;
      this.#phase = 'signing';
      const { credential, cancelOnDisconnect, signer } = this.options;
      void credential
        .marketMakerHello(
          frame.challenge,
          frame.gateway_public_keys,
          cancelOnDisconnect,
          this.#authenticated ? undefined : signer,
        )
        .then((hello) => {
          if (generation !== this.#generation) return;
          this.#phase = 'ack';
          this.#connection.send(hello);
        })
        .catch((error) => {
          if (generation !== this.#generation) return;
          if (this.#authenticated) this.options.onTerminal(error);
          else this.#connection.refuse(error);
        });
      return;
    }
    if (
      this.#phase === 'ack' &&
      frame.type === 'hello_ack' &&
      frame.account_id === this.options.credential.credentials.accountId &&
      frame.features.cancel_on_disconnect === this.options.cancelOnDisconnect
    ) {
      this.#authenticated = true;
      this.#phase = 'ready';
      this.#connection.accept();
      return;
    }
    if (
      this.#phase !== 'ready' ||
      frame.type === 'hello_challenge' ||
      frame.type === 'hello_ack'
    )
      throw new UnexpectedResponseError('Unexpected market-maker handshake.');
    const id = 'request_id' in frame ? frame.request_id : 0;
    if (id !== undefined) this.#pending.get(id)?.resolve(frame);
  }

  request(command: object) {
    const id = ++this.#sequence;
    return this.#send(id, { ...command, request_id: id });
  }

  // Parent and account controls have no request ID. Never overlap two such receipts.
  control(command: object) {
    const generation = this.#generation;
    const result = this.#control.then(() => {
      if (generation !== this.#generation)
        throw new TransportError('Market-maker connection changed.');
      return this.#send(0, command);
    });
    this.#control = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async #send(id: number, command: object) {
    if (!this.#connection.ready)
      throw new TransportError('Market-maker socket is unavailable.');
    const pending = Promise.withResolvers<Frame>();
    const clientOrderId =
      'client_order_id' in command
        ? command.client_order_id
        : 'coid' in command
          ? command.coid
          : undefined;
    this.#pending.set(id, {
      ...pending,
      clientOrderId:
        typeof clientOrderId === 'string' ? clientOrderId : undefined,
    });
    const timer = setNonBlockingTimeout(() => {
      const error = new TransportError('Market-maker receipt timed out.');
      pending.reject(error);
      // A late refusal without a request ID must never settle a later command.
      this.#connection.refuse(error);
    }, 10000);
    try {
      this.#connection.send(command);
      return await pending.promise;
    } finally {
      clearTimeout(timer);
      this.#pending.delete(id);
    }
  }
}
