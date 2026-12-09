import {
  type CookieSessionResponse,
  CookieSessionResponseSchema,
  type IssuedIdentity,
} from '@polymarket/bindings';
import { type EvmAddress, isSameEvmAddress } from '@polymarket/types';
import { RequestRejectedError, UnexpectedResponseError } from './errors';
import type { ServiceClient } from './ServiceClient';
import {
  notifyRefreshFailed,
  RENEWAL_LEAD_MS,
  type RefreshFailed,
  SessionRenewal,
} from './session-renewal';

function refreshCookieSession(
  auth: ServiceClient,
): Promise<CookieSessionResponse> {
  return auth.post('/v1/auth/refresh', { schema: CookieSessionResponseSchema });
}

/** A missing access cookie can be recovered with the browser’s refresh cookie. @internal */
export async function restoreCookieSession(
  auth: ServiceClient,
  onRefreshFailed?: RefreshFailed,
): Promise<CookieSessionResponse> {
  function lookup(retries?: number): Promise<CookieSessionResponse> {
    return auth.get('/v1/auth/session', {
      schema: CookieSessionResponseSchema,
      retries,
    });
  }

  try {
    return await lookup();
  } catch (error) {
    if (!(error instanceof RequestRejectedError && error.status === 401))
      throw error;
  }

  try {
    await refreshCookieSession(auth);
  } catch (error) {
    notifyRefreshFailed(onRefreshFailed, error);
    throw error;
  }
  return lookup(0);
}

/** Tracks browser session identity and expiry. @internal */
export class CookieSession {
  readonly #renewal: SessionRenewal;
  readonly #auth: ServiceClient;
  #metadata: CookieSessionResponse;
  #pending: Promise<void> = Promise.resolve();
  #refreshing?: Promise<void>;

  constructor(
    auth: ServiceClient,
    metadata: CookieSessionResponse,
    onRefreshFailed?: RefreshFailed,
  ) {
    this.#auth = auth;
    this.#metadata = metadata;
    this.#renewal = new SessionRenewal(() => this.refresh(), onRefreshFailed);
    this.#renewal.schedule(Date.now() + metadata.expiresIn * 1000);
  }

  get identity(): IssuedIdentity {
    return { ...this.#metadata.identity };
  }

  assertActive(): void {
    this.#renewal.assertActive();
  }

  refresh(): Promise<void> {
    this.#refreshing ??= this.#enqueue(() =>
      this.#renewal.run(() => this.#renew()),
    ).finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  async #renew(): Promise<void> {
    const next = await refreshCookieSession(this.#auth);
    if (next.expiresIn * 1000 <= RENEWAL_LEAD_MS)
      throw new UnexpectedResponseError(
        'Session renewal returned an unusable expiry.',
      );
    this.#adopt(next);
  }

  bind(wallet: EvmAddress): Promise<void> {
    return this.#enqueue(async () => {
      const next = await this.#auth.post('/v1/auth/bind', {
        json: { wallet },
        schema: CookieSessionResponseSchema,
      });
      if (
        next.identity.wallet === undefined ||
        !isSameEvmAddress(next.identity.wallet, wallet)
      )
        throw new UnexpectedResponseError(
          'The session does not match the requested wallet.',
        );
      this.#adopt(next);
    });
  }

  #adopt(next: CookieSessionResponse): void {
    this.#renewal.assertActive();
    if (!isSameEvmAddress(next.identity.signer, this.identity.signer))
      throw new UnexpectedResponseError(
        'The session does not match the requested signer.',
      );
    this.#metadata = next;
    this.#renewal.schedule(Date.now() + next.expiresIn * 1000);
  }

  // The browser applies Set-Cookie on arrival. Send bind and refresh in order.
  #enqueue(operation: () => Promise<void>): Promise<void> {
    const update = this.#pending.then(() => {
      this.#renewal.assertActive();
      return operation();
    });
    this.#pending = update.catch(() => undefined);
    return update;
  }

  close(): void {
    this.#renewal.close();
  }

  async logout(): Promise<void> {
    this.close();
    // Let the browser apply any in-flight cookie rotation before revoking it.
    await this.#pending;
    await this.#auth.post('/v1/auth/logout', { responseType: 'empty' });
  }
}
