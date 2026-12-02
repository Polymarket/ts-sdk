import {
  type CookieSessionResponse,
  CookieSessionResponseSchema,
  type SessionIdentity,
} from '@polymarket/bindings';
import { type EvmAddress, isSameEvmAddress } from '@polymarket/types';
import { TransportError, UnexpectedResponseError } from './errors';
import type { ServiceClient } from './ServiceClient';

/** Tracks server-issued browser session metadata. No token is readable by JavaScript. @internal */
export class CookieSession {
  #metadata: CookieSessionResponse;
  #pending: Promise<void> = Promise.resolve();
  #refreshing?: Promise<void>;
  #closed = false;
  readonly #auth: ServiceClient;
  constructor(auth: ServiceClient, metadata: CookieSessionResponse) {
    this.#auth = auth;
    this.#metadata = metadata;
  }

  get identity(): SessionIdentity {
    return { ...this.#metadata.identity };
  }

  refresh(): Promise<void> {
    this.#refreshing ??= this.#update().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  bind(wallet: EvmAddress): Promise<void> {
    return this.#update(wallet);
  }

  async #update(wallet?: EvmAddress): Promise<void> {
    // The browser applies Set-Cookie on arrival. Send bind and refresh in order.
    const update = this.#pending.then(async () => {
      if (this.#closed)
        throw new TransportError('The authenticated session is closed.');
      const next =
        wallet === undefined
          ? await this.#auth.post('/v1/auth/refresh', {
              schema: CookieSessionResponseSchema,
            })
          : await this.#auth.post('/v1/auth/bind', {
              json: { wallet },
              schema: CookieSessionResponseSchema,
            });
      if (
        !isSameEvmAddress(next.identity.signer, this.identity.signer) ||
        (wallet !== undefined &&
          (next.identity.wallet === undefined ||
            !isSameEvmAddress(next.identity.wallet, wallet)))
      )
        throw new UnexpectedResponseError(
          'The session does not match the requested signer and wallet.',
        );
      this.#metadata = next;
    });
    this.#pending = update.catch(() => undefined);
    return update;
  }

  async logout(): Promise<void> {
    this.#closed = true;
    await this.#pending;
    await this.#auth.post('/v1/auth/logout', { responseType: 'empty' });
  }
}
