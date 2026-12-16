import { PerpsCommandAckSchema } from '@polymarket/bindings/perps';
import { setNonBlockingTimeout } from '@polymarket/types';
import { z } from 'zod';
import {
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
} from '../../errors';
import { RetailConnection } from './retail-connection';
import type { RetailCredential } from './retail-credentials';

const envelope = z.object({ id: z.number().int(), data: z.unknown() });
const refusal = z.object({
  status: z.literal('err'),
  error: z.string(),
  oid: z.unknown().optional(),
  coid: z.unknown().optional(),
  instrument_id: z.unknown().optional(),
});
type Pending = { resolve(value: unknown): void; reject(error: Error): void };
type Operation = { type: string; args?: unknown; grp?: unknown };

export class RetailOrderSocket {
  readonly #connection: RetailConnection;
  readonly #pending = new Map<number, Pending>();
  #nextId = 0;
  readonly #proof: RetailCredential['writeProof'];
  constructor(options: {
    url: string;
    headers?: Record<string, string>;
    writeProof: RetailCredential['writeProof'];
  }) {
    this.#proof = options.writeProof;
    this.#connection = new RetailConnection({
      url: options.url,
      headers: options.headers,
      onOpen: async () => {
        await this.#post({ type: 'auth' }, PerpsCommandAckSchema);
      },
      onMessage: (raw) => {
        const frame = envelope.safeParse(raw);
        if (frame.success)
          this.#pending.get(frame.data.id)?.resolve(frame.data.data);
      },
      onDisconnect: (error) => {
        for (const item of this.#pending.values()) item.reject(error);
        this.#pending.clear();
      },
    });
  }
  connect(): Promise<void> {
    return this.#connection.connect();
  }
  close(): Promise<void> {
    return this.#connection.close();
  }
  async post<T>(
    op: Operation,
    schema: z.ZodType<T>,
    expiresAt?: number,
  ): Promise<T> {
    if (!this.#connection.ready)
      throw new TransportError('Perps order connection is unavailable.');
    return this.#post(op, schema, expiresAt);
  }
  async #post<T>(
    op: Operation,
    schema: z.ZodType<T>,
    expiresAt?: number,
  ): Promise<T> {
    const authorization = this.#proof(
      'POST',
      `/ws/${op.type}`,
      JSON.stringify(op),
    );
    const id = ++this.#nextId;
    const result = Promise.withResolvers<unknown>();
    this.#pending.set(id, result);
    const timeout = setNonBlockingTimeout(
      () => result.reject(new TransportError('Perps order receipt timed out.')),
      10000,
    );
    try {
      this.#connection.send({
        id,
        req: 'post',
        op,
        ts: Date.now(),
        exp: expiresAt,
        authorization,
      });
      const raw = await result.promise;
      const failure = refusal.safeParse(
        Array.isArray(raw) ? (raw.length === 1 ? raw[0] : undefined) : raw,
      );
      if (
        failure.success &&
        (!Array.isArray(raw) ||
          (!('oid' in failure.data) &&
            !('coid' in failure.data) &&
            !('instrument_id' in failure.data)))
      )
        throw new RequestRejectedError(failure.data.error, { status: 200 });
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        // A successful-placement schema refuses an individual negative receipt.
        if (failure.success)
          throw new RequestRejectedError(failure.data.error, { status: 200 });
        throw new UnexpectedResponseError('Unexpected Perps order receipt.');
      }
      return parsed.data;
    } finally {
      clearTimeout(timeout);
      this.#pending.delete(id);
    }
  }
}
