import type {
  AccessTokenResponse,
  BearerCredentials,
  IssuedIdentity,
  TokenResponse,
} from '@polymarket/bindings';
import {
  type EvmAddress,
  isSameEvmAddress,
  setNonBlockingTimeout,
} from '@polymarket/types';
import {
  RateLimitError,
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
} from './errors';
import { DEFAULT_REQUEST_TIMEOUT_MS, withAbort } from './request-options';

export type CredentialsChanged = (
  credentials: BearerCredentials,
) => void | Promise<void>;

type SessionOptions = {
  credentials: BearerCredentials;
  identity: IssuedIdentity;
  expiresIn: number;
  refresh: (
    credentials: BearerCredentials,
    signal: AbortSignal,
  ) => Promise<TokenResponse>;
  onCredentialsChanged?: CredentialsChanged;
};

/** Renewal starts this long before the access token expires. */
const RENEWAL_LEAD_MS = 30_000;
/** Upper bound for the backoff between renewals after transient failures. */
const MAX_RETRY_DELAY_MS = 30_000;

/**
 * One owner for token adoption, refresh, notification and deterministic shutdown.
 *
 * Transient renewal failures (transport errors, rate limits and server errors)
 * keep the session. The current access token stays in use while it is valid
 * and renewal is retried with backoff. Only a definite rejection or an invalid
 * renewal response ends the session.
 * @internal
 */
export class AuthSession {
  readonly #options: Pick<SessionOptions, 'refresh' | 'onCredentialsChanged'>;
  readonly #abort = new AbortController();
  readonly #listeners = new Set<(credentials: BearerCredentials) => void>();
  readonly #failureListeners = new Set<(error: Error) => void>();
  #credentials: BearerCredentials;
  #identity: IssuedIdentity;
  #expiresAt: number;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #refreshing: Promise<BearerCredentials> | undefined;
  #binding: Promise<void> | undefined;
  #retries = 0;
  #failure: Error | undefined;
  #closed = false;

  constructor(options: SessionOptions) {
    this.#options = {
      refresh: options.refresh,
      onCredentialsChanged: options.onCredentialsChanged,
    };
    this.#credentials = {
      accessToken: options.credentials.accessToken,
      refreshToken: options.credentials.refreshToken,
    };
    this.#identity = options.identity;
    this.#expiresAt = Date.now() + options.expiresIn * 1000;
  }

  get credentials(): BearerCredentials {
    return { ...this.#credentials };
  }
  get identity(): IssuedIdentity {
    return { ...this.#identity };
  }
  /** The failure that ended the session, if renewal failed for good. */
  get failure(): Error | undefined {
    return this.#failure;
  }
  /** Local expiry of the current bearer, calculated from the server's remaining lifetime. */
  get expiresAt(): number {
    return this.#expiresAt;
  }
  assertActive(): void {
    if (this.#closed)
      throw new TransportError('The authenticated session is closed.');
    if (this.#failure !== undefined) throw this.#failure;
  }
  async ready(signal?: AbortSignal): Promise<BearerCredentials> {
    this.assertActive();
    const remaining = this.#expiresAt - Date.now();
    // A renewal in flight may be replacing a token the server already rejected.
    if (this.#refreshing === undefined && remaining > RENEWAL_LEAD_MS)
      return this.credentials;
    // A scheduled retry owns renewal while the current bearer is still valid.
    if (this.#retries > 0 && this.#refreshing === undefined && remaining > 0)
      return this.credentials;
    try {
      return await withAbort(this.refresh(), signal);
    } catch (error) {
      if (
        signal?.aborted ||
        this.#closed ||
        this.#failure !== undefined ||
        this.#expiresAt <= Date.now()
      )
        throw error;
      return this.credentials;
    }
  }
  start(): void {
    this.#schedule();
  }
  onChange(listener: (credentials: BearerCredentials) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  /** Listens for the failure that ends the session. Transient renewal failures are not reported. */
  onFailure(listener: (error: Error) => void): () => void {
    this.#failureListeners.add(listener);
    return () => this.#failureListeners.delete(listener);
  }
  async recover(
    previousAccessToken: string,
    signal?: AbortSignal,
  ): Promise<void> {
    this.assertActive();
    if (
      this.#refreshing !== undefined ||
      previousAccessToken === this.#credentials.accessToken
    )
      await withAbort(this.refresh(), signal);
  }
  refresh(): Promise<BearerCredentials> {
    this.assertActive();
    if (this.#refreshing !== undefined) return this.#refreshing;
    clearTimeout(this.#timer);
    const binding = this.#binding;
    // Install the shared promise before invoking any consumer refresh callback.
    const refreshing = Promise.resolve()
      .then(async () => {
        // A renewal that the server answers before a bind still names the
        // previous wallet, so a renewal requested during a bind starts after it.
        if (binding !== undefined)
          await withAbort(binding, this.#abort.signal).catch(() => undefined);
        return this.#renew();
      })
      .catch((cause: unknown) => {
        const error =
          cause instanceof Error
            ? cause
            : new TransportError('Session renewal failed.');
        if (!this.#closed) {
          if (isTransient(error)) this.#retryLater(error);
          else this.#end(error);
        }
        throw error;
      })
      .finally(() => {
        if (this.#refreshing === refreshing) this.#refreshing = undefined;
      });
    this.#refreshing = refreshing;
    return refreshing;
  }
  /**
   * Binds `wallet` to this session and adopts the wallet-bound access token.
   * The session can already name another wallet. The bind keeps the refresh
   * token. The bound token keeps the expiry of the token that the bind
   * presents, so the bind first calls `ready()`, which renews a token that
   * expires within the renewal lead. After a transient renewal failure,
   * `ready()` returns the current token while it is still valid. The session
   * renews a short-lived bound token at once, and each renewal replaces both
   * tokens. The bind waits for a renewal in flight, and a renewal requested
   * during the bind starts after it. The bind fails with `TransportError` when
   * it does not finish within the request timeout. The session then ignores
   * its answer and renews at once, because the server may have applied the
   * bind. The bind throws when that renewal ends.
   */
  async bindWallet(
    wallet: EvmAddress,
    upgrade: (
      accessToken: string,
      signal: AbortSignal,
    ) => Promise<AccessTokenResponse>,
  ): Promise<void> {
    do {
      await this.ready();
    } while (this.#refreshing !== undefined);
    // Publish the bind before its request, so that a renewal requested from
    // now on waits for it.
    const binding = Promise.resolve().then(() => this.#bind(wallet, upgrade));
    this.#binding = binding;
    try {
      await binding;
    } catch (error) {
      // `ready()` waits for a renewal in flight. A bind that timed out
      // started one, so the metadata then names the wallet that the server
      // reports when the bind throws.
      await this.ready().catch(() => undefined);
      throw error;
    } finally {
      if (this.#binding === binding) this.#binding = undefined;
    }
  }
  async #bind(
    wallet: EvmAddress,
    upgrade: (
      accessToken: string,
      signal: AbortSignal,
    ) => Promise<AccessTokenResponse>,
  ): Promise<void> {
    this.assertActive();
    // A renewal waits for the bind, so the bind must end even when its
    // response stalls. A late answer must not replace newer credentials.
    const deadline = new AbortController();
    const timer = setNonBlockingTimeout(
      () => deadline.abort(),
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
    const signal = AbortSignal.any([this.#abort.signal, deadline.signal]);
    let next: AccessTokenResponse;
    try {
      next = await withAbort(
        upgrade(this.#credentials.accessToken, signal),
        signal,
      );
    } catch (error) {
      this.assertActive();
      if (!deadline.signal.aborted) throw error;
      // The server may have applied the bind before its answer stalled. Renew
      // at once, so that requests use the wallet that the server reports.
      void this.refresh().catch(() => undefined);
      throw new TransportError('The wallet binding timed out.');
    } finally {
      clearTimeout(timer);
    }
    this.assertActive();
    const identity = next.identity;
    if (
      !isSameEvmAddress(identity.signer, this.#identity.signer) ||
      identity.wallet === undefined ||
      !isSameEvmAddress(identity.wallet, wallet)
    )
      throw new UnexpectedResponseError(
        'The wallet binding returned a different session identity.',
      );
    this.#adopt(
      {
        accessToken: next.accessToken,
        refreshToken: this.#credentials.refreshToken,
      },
      identity,
      next.expiresIn,
    );
  }
  async #renew(): Promise<BearerCredentials> {
    let next: TokenResponse | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      this.assertActive();
      try {
        next = await this.#options.refresh(
          this.credentials,
          this.#abort.signal,
        );
        break;
      } catch (error) {
        this.assertActive();
        if (!isTransient(error) || attempt === 2) throw error;
        // A long server-requested delay is left to the session retry timer.
        const retryAfter = retryAfterSeconds(error);
        if (retryAfter !== undefined && retryAfter > 5) throw error;
        await wait(
          Math.max(250 * 2 ** attempt, (retryAfter ?? 0) * 1000),
          this.#abort.signal,
        );
      }
    }
    this.assertActive();
    if (next === undefined) throw new TransportError('Session renewal failed.');
    const identity = next.identity;
    if (
      next.expiresIn * 1000 <= RENEWAL_LEAD_MS ||
      !isSameEvmAddress(this.#identity.signer, identity.signer)
    )
      throw new UnexpectedResponseError(
        'Session renewal returned a different identity or an unusable expiry.',
      );
    this.#adopt(
      { accessToken: next.accessToken, refreshToken: next.refreshToken },
      identity,
      next.expiresIn,
    );
    this.assertActive();
    return this.credentials;
  }
  #adopt(
    credentials: BearerCredentials,
    identity: IssuedIdentity,
    expiresIn: number,
  ): void {
    this.#credentials = { ...credentials };
    this.#identity = identity;
    this.#expiresAt = Date.now() + expiresIn * 1000;
    this.#retries = 0;
    this.#schedule();
    for (const listener of this.#listeners) listener(this.credentials);
    // Persistence is advisory. Its failure must not discard adopted credentials,
    // stall sockets or retry a successful refresh. Applications handle storage errors.
    try {
      void Promise.resolve(
        this.#options.onCredentialsChanged?.(this.credentials),
      ).catch(() => undefined);
    } catch {
      /* documented policy */
    }
  }
  #retryLater(error: Error): void {
    this.#retries++;
    const backoff = Math.min(
      MAX_RETRY_DELAY_MS,
      1_000 * 2 ** (this.#retries - 1),
    );
    const delay = Math.max(backoff, (retryAfterSeconds(error) ?? 0) * 1000);
    clearTimeout(this.#timer);
    this.#timer = setNonBlockingTimeout(
      () => {
        void this.refresh().catch(() => undefined);
      },
      Math.min(2_147_483_647, delay),
    );
  }
  #end(error: Error): void {
    this.#failure = error;
    clearTimeout(this.#timer);
    for (const listener of this.#failureListeners) listener(error);
  }
  #schedule(): void {
    clearTimeout(this.#timer);
    if (this.#closed || this.#failure !== undefined) return;
    this.#timer = setNonBlockingTimeout(
      () => {
        void this.refresh().catch(() => undefined);
      },
      Math.min(
        2_147_483_647,
        Math.max(0, this.#expiresAt - Date.now() - RENEWAL_LEAD_MS),
      ),
    );
  }
  /** Revokes the refresh session without reopening or persisting a closing client. */
  async logout(revoke: (accessToken: string) => Promise<void>): Promise<void> {
    let credentials = this.credentials;
    const identity = this.identity;
    const expired = this.#expiresAt <= Date.now();
    // Stop ordinary renewal and abort its in-flight work before acquiring any
    // bearer needed solely for revocation. Cached renewal failures do not
    // prevent revocation with a still-valid access token.
    this.close();
    const refresh = async () => {
      const next = await this.#options.refresh(
        credentials,
        new AbortController().signal,
      );
      if (!isSameEvmAddress(identity.signer, next.identity.signer))
        throw new UnexpectedResponseError(
          'Logout renewal returned a different session identity.',
        );
      credentials = {
        accessToken: next.accessToken,
        refreshToken: next.refreshToken,
      };
    };
    if (expired) await refresh();
    try {
      await revoke(credentials.accessToken);
    } catch (error) {
      if (
        !(error instanceof RequestRejectedError) ||
        error.status !== 401 ||
        error.code !== 'expired_access_token'
      )
        throw error;
      // The token can expire in flight (or the server clock can be ahead).
      // Replay only this explicit rejection, once, with a fresh bearer.
      await refresh();
      await revoke(credentials.accessToken);
    }
  }

  close(): void {
    this.#closed = true;
    this.#retries = 0;
    clearTimeout(this.#timer);
    this.#abort.abort();
    this.#listeners.clear();
    this.#failureListeners.clear();
  }
}

/** Failures that leave the refresh session usable once the cause clears. */
function isTransient(error: unknown): boolean {
  return (
    error instanceof TransportError ||
    error instanceof RateLimitError ||
    (error instanceof RequestRejectedError && error.status >= 500)
  );
}

function retryAfterSeconds(error: unknown): number | undefined {
  return error instanceof RateLimitError ||
    error instanceof RequestRejectedError
    ? error.retryAfter
    : undefined;
}

function wait(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new TransportError('Session renewal stopped.'));
    };
    const timer = setNonBlockingTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, delay);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      signal.removeEventListener('abort', abort);
      abort();
    }
  });
}
