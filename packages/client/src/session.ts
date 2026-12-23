import {
  type AccessTokenResponse,
  AccessTokenResponseSchema,
  type BearerCredentials,
  type IssuedIdentity,
  type CookieSessionResponse as SessionMetadata,
  CookieSessionResponseSchema as SessionMetadataSchema,
  type TokenResponse,
  TokenResponseSchema,
} from '@polymarket/bindings';
import {
  type EvmAddress,
  isSameEvmAddress,
  setNonBlockingTimeout,
} from '@polymarket/types';
import type { RequestAuthentication } from './AuthenticatedServiceClient';
import type { CredentialsChanged } from './credentials';
import {
  RequestRejectedError,
  SignerMismatchError,
  TransportError,
  UnexpectedResponseError,
} from './errors';
import { DEFAULT_REQUEST_TIMEOUT_MS, withAbort } from './request-options';
import type { ServiceClient } from './ServiceClient';
import {
  isInvalidRefreshToken,
  RENEWAL_LEAD_MS,
  type RefreshFailed,
  SessionRenewal,
} from './session-renewal';

type SessionCredentials = BearerCredentials | null;
type SessionState<Credentials extends SessionCredentials> = {
  credentials: Credentials;
  identity: IssuedIdentity;
  expiresIn: number;
};
type SessionCallbacks = {
  onCredentialsChanged?: CredentialsChanged;
  onRefreshFailed?: RefreshFailed;
};

/** Session lifecycle owned by SecureClient. @internal */
export interface AuthSession<Credentials extends SessionCredentials> {
  readonly credentials: Credentials;
  readonly identity: IssuedIdentity;
  bind(wallet: EvmAddress): Promise<void>;
  logout(): Promise<void>;
  close(): void;
}

type BearerSessionRequests = {
  refresh(refreshToken: string, signal?: AbortSignal): Promise<TokenResponse>;
  bind(
    accessToken: string,
    wallet: EvmAddress,
    signal: AbortSignal,
  ): Promise<AccessTokenResponse>;
  logout(accessToken: string): Promise<void>;
};

/** @internal */
export function bearerSessionRequests(
  api: ServiceClient,
): BearerSessionRequests {
  return {
    refresh: (refreshToken, signal) =>
      api.post('/v1/auth/refresh', {
        json: { refresh_token: refreshToken },
        schema: TokenResponseSchema,
        signal,
      }),
    bind: (accessToken, wallet, signal) =>
      api.post('/v1/auth/bind', {
        headers: bearerHeaders(accessToken),
        json: { wallet },
        schema: AccessTokenResponseSchema,
        signal,
      }),
    logout: (accessToken) =>
      api.post('/v1/auth/logout', {
        headers: bearerHeaders(accessToken),
        responseType: 'empty',
      }),
  };
}

type BearerSession = Session<BearerCredentials>;
type CookieSession = Session<null>;

/** @internal */
export type EstablishedSession = BearerSession | CookieSession;

/** @internal */
export function createBearerSession(
  requests: BearerSessionRequests,
  issued: TokenResponse,
  callbacks?: SessionCallbacks,
): BearerSession {
  return new Session(
    bearerState(issued),
    new BearerDelivery(requests),
    callbacks,
  );
}

/** @internal */
export function createCookieSession(
  api: ServiceClient,
  issued: SessionMetadata,
  callbacks?: SessionCallbacks,
): CookieSession {
  return new Session(
    { ...issued, credentials: null },
    new CookieDelivery(api),
    callbacks,
  );
}

/** @internal */
export async function restoreBearerSession(
  api: ServiceClient,
  signer: EvmAddress,
  credentials: BearerCredentials,
  onCredentialsChanged?: CredentialsChanged,
): Promise<TokenResponse> {
  const state = await restoreSession(
    api,
    signer,
    credentials,
    new BearerDelivery(bearerSessionRequests(api)),
    onCredentialsChanged,
  );
  return {
    ...state.credentials,
    identity: state.identity,
    expiresIn: state.expiresIn,
  };
}

/** @internal */
export function restoreCookieSession(
  api: ServiceClient,
  signer: EvmAddress,
): Promise<SessionMetadata> {
  return restoreSession(api, signer, null, new CookieDelivery(api));
}

async function restoreSession<C extends SessionCredentials>(
  api: ServiceClient,
  signer: EvmAddress,
  credentials: C,
  delivery: SessionDelivery<C>,
  onCredentialsChanged?: CredentialsChanged,
): Promise<SessionState<C>> {
  const lookup = (current: C, retries?: number) =>
    api.get('/v1/auth/session', {
      ...delivery.prepare(current),
      schema: SessionMetadataSchema,
      retries,
    });

  let metadata: SessionMetadata;
  let renewed: SessionState<C> | undefined;
  try {
    metadata = await lookup(credentials);
  } catch (error) {
    if (!canRefreshLookup(error, credentials)) throw error;
    renewed = await refreshForReplay(delivery.refresh(credentials), error);
    metadata = await lookup(renewed.credentials, 0);
  }

  if (!isSameEvmAddress(metadata.identity.signer, signer))
    throw new SignerMismatchError(metadata.identity.signer);

  if (renewed?.credentials)
    notifyCredentialsChanged(onCredentialsChanged, renewed.credentials);
  return { ...metadata, credentials: renewed?.credentials ?? credentials };
}

async function refreshForReplay<T>(
  refresh: Promise<T>,
  accessError: RequestRejectedError,
): Promise<T> {
  try {
    return await refresh;
  } catch (refreshError) {
    if (isInvalidRefreshToken(refreshError)) throw accessError;
    throw refreshError;
  }
}

function canRefreshLookup(
  error: unknown,
  credentials: SessionCredentials,
): error is RequestRejectedError {
  if (!(error instanceof RequestRejectedError) || error.status !== 401)
    return false;
  // A browser that dropped its expired access cookie receives invalid_access_token.
  return (
    error.code === 'expired_access_token' ||
    (credentials === null && error.code === 'invalid_access_token')
  );
}

type Prepared = Pick<RequestInit, 'headers' | 'credentials'>;
interface SessionDelivery<Credentials extends SessionCredentials> {
  prepare(credentials: Credentials): Prepared;
  refresh(
    credentials: Credentials,
    signal?: AbortSignal,
  ): Promise<SessionState<Credentials>>;
  bind(
    credentials: Credentials,
    wallet: EvmAddress,
    signal: AbortSignal,
  ): Promise<SessionState<Credentials>>;
  logout(credentials: Credentials): Promise<void>;
}

class Session<Credentials extends SessionCredentials>
  implements AuthSession<Credentials>, RequestAuthentication
{
  readonly #delivery: SessionDelivery<Credentials>;
  readonly #callbacks?: SessionCallbacks;
  readonly #renewal: SessionRenewal;
  readonly #listeners = new Set<(credentials: Credentials) => void>();
  #state: SessionState<Credentials>;
  #expiresAt: number;
  #refreshing?: Promise<void>;
  #binding?: Promise<void>;
  readonly #writes = new AbortController();
  #activeWrite?: Promise<SessionState<Credentials>>;

  constructor(
    initial: SessionState<Credentials>,
    delivery: SessionDelivery<Credentials>,
    callbacks?: SessionCallbacks,
  ) {
    this.#state = initial;
    this.#delivery = delivery;
    this.#callbacks = callbacks;
    this.#expiresAt = Date.now() + initial.expiresIn * 1000;
    this.#renewal = new SessionRenewal(
      () => this.refresh(),
      callbacks?.onRefreshFailed,
    );
    this.#renewal.schedule(this.#expiresAt);
  }
  isBearer(): this is BearerSession {
    return this.#delivery instanceof BearerDelivery;
  }
  get credentials(): Credentials {
    const credentials = this.#state.credentials;
    return credentials === null ? credentials : { ...credentials };
  }
  get identity(): IssuedIdentity {
    return { ...this.#state.identity };
  }
  get failure(): Error | undefined {
    return this.#renewal.failure;
  }
  get expiresAt(): number {
    return this.#expiresAt;
  }
  onChange(listener: (credentials: Credentials) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  onFailure(listener: (error: Error) => void): () => void {
    return this.#renewal.onEnd(listener);
  }

  async prepare(signal?: AbortSignal): Promise<Prepared> {
    await this.ready(signal);
    return this.#delivery.prepare(this.#state.credentials);
  }
  async ready(signal?: AbortSignal): Promise<void> {
    this.#renewal.assertActive();
    const remaining = this.#expiresAt - Date.now();
    // A renewal in flight may be replacing a token the server already rejected.
    if (this.#refreshing === undefined && remaining > RENEWAL_LEAD_MS) return;
    // A scheduled retry owns renewal while the current bearer is still valid.
    if (
      this.#renewal.retrying &&
      this.#refreshing === undefined &&
      remaining > 0
    )
      return;
    try {
      return await withAbort(this.refresh(), signal);
    } catch (error) {
      if (
        signal?.aborted ||
        this.#renewal.signal.aborted ||
        this.#renewal.failure !== undefined ||
        this.#expiresAt <= Date.now()
      )
        throw error;
      return;
    }
  }
  refresh(): Promise<void> {
    this.#renewal.assertActive();
    if (this.#refreshing !== undefined) return this.#refreshing;
    const binding = this.#binding;
    // Install the shared promise before invoking any consumer refresh callback.
    const refreshing = Promise.resolve()
      .then(async () => {
        // A renewal that the server answers before a bind still names the
        // previous wallet, so a renewal requested during a bind starts after it.
        if (binding !== undefined)
          await withAbort(binding, this.#renewal.signal).catch(() => undefined);
        return this.#renewal.run(() => this.#renew());
      })
      .finally(() => {
        if (this.#refreshing === refreshing) this.#refreshing = undefined;
      });
    this.#refreshing = refreshing;
    return refreshing;
  }
  async bind(wallet: EvmAddress): Promise<void> {
    do {
      await this.ready();
    } while (this.#refreshing !== undefined);
    // Publish the bind before its request, so that a renewal requested from
    // now on waits for it.
    const binding = Promise.resolve().then(() => this.#bind(wallet));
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
  async #bind(wallet: EvmAddress): Promise<void> {
    this.#renewal.assertActive();
    // A renewal waits for the bind, so the bind must end even when its
    // response stalls. A late answer must not replace newer credentials.
    const deadline = new AbortController();
    const timer = setNonBlockingTimeout(
      () => deadline.abort(),
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
    const signal = AbortSignal.any([this.#writes.signal, deadline.signal]);
    let next: SessionState<Credentials>;
    try {
      next = await withAbort(
        this.#trackWrite(
          this.#delivery.bind(this.#state.credentials, wallet, signal),
        ),
        signal,
      );
    } catch (error) {
      this.#renewal.assertActive();
      if (!deadline.signal.aborted) throw error;
      // The server may have applied the bind before its answer stalled. Renew
      // at once, so that requests use the wallet that the server reports.
      void this.refresh().catch(() => undefined);
      throw new TransportError('The wallet binding timed out.');
    } finally {
      clearTimeout(timer);
    }
    this.#renewal.assertActive();
    const identity = next.identity;
    if (
      !isSameEvmAddress(identity.signer, this.#state.identity.signer) ||
      identity.wallet === undefined ||
      !isSameEvmAddress(identity.wallet, wallet)
    )
      throw new UnexpectedResponseError(
        'The wallet binding returned a different session identity.',
      );
    this.#adopt(next);
  }
  async #renew(): Promise<void> {
    const next = await this.#trackWrite(
      this.#delivery.refresh(this.#state.credentials, this.#writes.signal),
    );
    this.#renewal.assertActive();
    if (
      next.expiresIn * 1000 <= RENEWAL_LEAD_MS ||
      !isSameEvmAddress(this.#state.identity.signer, next.identity.signer)
    )
      throw new UnexpectedResponseError(
        'Session renewal returned a different identity or an unusable expiry.',
      );
    this.#adopt(next);
  }
  #adopt(next: SessionState<Credentials>): void {
    this.#state = next;
    this.#expiresAt = Date.now() + next.expiresIn * 1000;
    this.#renewal.schedule(this.#expiresAt);
    for (const listener of this.#listeners) listener(this.credentials);
    const credentials = this.credentials;
    if (credentials !== null)
      notifyCredentialsChanged(
        this.#callbacks?.onCredentialsChanged,
        credentials,
      );
  }
  async #trackWrite(
    write: Promise<SessionState<Credentials>>,
  ): Promise<SessionState<Credentials>> {
    this.#activeWrite = write;
    try {
      return await write;
    } finally {
      if (this.#activeWrite === write) this.#activeWrite = undefined;
    }
  }

  async logout(): Promise<void> {
    let credentials = this.credentials;
    let expired = this.#expiresAt <= Date.now();
    // Stop further work immediately. Let an already-sent rotation finish before
    // revocation so the browser can apply Set-Cookie and bearer revocation uses the latest pair.
    this.#renewal.close();
    this.#listeners.clear();
    const pending = this.#activeWrite;
    if (pending !== undefined) {
      const timeout = setNonBlockingTimeout(
        () => this.#writes.abort(),
        DEFAULT_REQUEST_TIMEOUT_MS,
      );
      try {
        const last = await pending.catch(() => undefined);
        if (
          last &&
          isSameEvmAddress(this.#state.identity.signer, last.identity.signer)
        ) {
          credentials = last.credentials;
          expired = last.expiresIn <= 0;
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    this.#writes.abort();
    const renew = async () => {
      const next = await this.#delivery.refresh(
        credentials,
        new AbortController().signal,
      );
      if (!isSameEvmAddress(this.#state.identity.signer, next.identity.signer))
        throw new UnexpectedResponseError(
          'Logout renewal returned a different session identity.',
        );
      credentials = next.credentials;
    };
    if (expired) await renew();
    try {
      await this.#delivery.logout(credentials);
    } catch (error) {
      if (
        !(error instanceof RequestRejectedError) ||
        error.status !== 401 ||
        error.code !== 'expired_access_token'
      )
        throw error;
      await refreshForReplay(renew(), error);
      await this.#delivery.logout(credentials);
    }
  }
  close(): void {
    this.#writes.abort();
    this.#renewal.close();
    this.#listeners.clear();
  }
}

function notifyCredentialsChanged(
  callback: CredentialsChanged | undefined,
  credentials: BearerCredentials,
): void {
  try {
    void Promise.resolve(callback?.(credentials)).catch(() => undefined);
  } catch {
    /* Persistence is advisory. */
  }
}

function bearerState({
  accessToken,
  refreshToken,
  identity,
  expiresIn,
}: TokenResponse): SessionState<BearerCredentials> {
  return { credentials: { accessToken, refreshToken }, identity, expiresIn };
}

function bearerHeaders(accessToken: string): HeadersInit {
  return { Authorization: `Bearer ${accessToken}` };
}

class BearerDelivery implements SessionDelivery<BearerCredentials> {
  readonly #requests: BearerSessionRequests;

  constructor(requests: BearerSessionRequests) {
    this.#requests = requests;
  }

  prepare(credentials: BearerCredentials): Prepared {
    return { headers: bearerHeaders(credentials.accessToken) };
  }
  async refresh(credentials: BearerCredentials, signal?: AbortSignal) {
    return bearerState(
      await this.#requests.refresh(credentials.refreshToken, signal),
    );
  }
  async bind(
    credentials: BearerCredentials,
    wallet: EvmAddress,
    signal: AbortSignal,
  ) {
    const next = await this.#requests.bind(
      credentials.accessToken,
      wallet,
      signal,
    );
    return bearerState({ ...next, refreshToken: credentials.refreshToken });
  }
  logout(credentials: BearerCredentials): Promise<void> {
    return this.#requests.logout(credentials.accessToken);
  }
}

class CookieDelivery implements SessionDelivery<null> {
  readonly #api: ServiceClient;

  constructor(api: ServiceClient) {
    this.#api = api;
  }

  prepare(): Prepared {
    return { credentials: 'include' };
  }
  async refresh(_credentials: null, signal?: AbortSignal) {
    const next = await this.#api.post('/v1/auth/refresh', {
      schema: SessionMetadataSchema,
      signal,
    });
    return { ...next, credentials: null };
  }
  async bind(_credentials: null, wallet: EvmAddress, signal: AbortSignal) {
    const next = await this.#api.post('/v1/auth/bind', {
      json: { wallet },
      schema: SessionMetadataSchema,
      signal,
    });
    return { ...next, credentials: null };
  }
  logout(): Promise<void> {
    return this.#api.post('/v1/auth/logout', { responseType: 'empty' });
  }
}
