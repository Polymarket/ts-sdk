import type { BearerCredentials } from '@polymarket/bindings';
import { setNonBlockingTimeout } from '@polymarket/types';
import { RequestRejectedError, TransportError } from '../errors';

type SessionLifecycle = {
  readonly failure: Error | undefined;
  ready(): Promise<void>;
  onFailure(listener: (error: Error) => void): () => void;
};

export type BearerSocketSession = SessionLifecycle & {
  readonly credentials: BearerCredentials;
  readonly expiresAt: number;
  onChange(listener: (credentials: BearerCredentials) => void): () => void;
};

export type CookieSocketSession = SessionLifecycle & {
  readonly credentials: null;
  onChange(listener: () => void): () => void;
};

type SubscriptionSession = BearerSocketSession | CookieSocketSession;

type SocketHandlers = {
  authenticate: (accessToken: string) => Promise<void>;
  fail: (error: Error) => void;
  /** Called when the last acknowledged token expires without a successful renewal. */
  expired: () => void;
};

type BearerAuthenticationOptions = SocketHandlers & {
  session: BearerSocketSession;
};

/** @internal A protocol either attaches authentication to its subscription or sends it separately. */
export interface SubscriptionAuthentication {
  prepare(): Promise<void>;
  subscribe(send: (accessToken?: string) => void): void;
  authorize(): Promise<void>;
  stop(): void;
}

export type CreateSocketAuthentication = (
  handlers: SocketHandlers,
) => SubscriptionAuthentication;

/** Select delivery once per client. Each connection owns its renewal state. */
export function socketAuthentication(session: SubscriptionSession): {
  create: CreateSocketAuthentication;
  bearer?: BearerSocketSession;
} {
  if (isBearerSession(session)) {
    return {
      bearer: session,
      create: (handlers) => new BearerAuthentication({ session, ...handlers }),
    };
  }
  return { create: ({ fail }) => new CookieAuthentication(session, fail) };
}

function isBearerSession(
  session: SubscriptionSession,
): session is BearerSocketSession {
  return session.credentials !== null;
}

// Subscribe before waiting for readiness so a terminal failure during the
// handshake also ends the stream. A reconnect may find it already ended.
function watchSession(session: SessionLifecycle, fail: (error: Error) => void) {
  if (session.failure !== undefined) {
    fail(session.failure);
    return;
  }
  return session.onFailure(fail);
}

class CookieAuthentication implements SubscriptionAuthentication {
  readonly #session: CookieSocketSession;
  readonly #fail: (error: Error) => void;
  #unlisten?: () => void;

  constructor(session: CookieSocketSession, fail: (error: Error) => void) {
    this.#session = session;
    this.#fail = fail;
  }

  prepare(): Promise<void> {
    this.#unlisten ??= watchSession(this.#session, this.#fail);
    return this.#session.ready();
  }

  subscribe(send: (accessToken?: string) => void): void {
    send();
  }

  authorize(): Promise<void> {
    return Promise.resolve();
  }

  stop(): void {
    this.#unlisten?.();
    this.#unlisten = undefined;
  }
}

/** Tracks the last acknowledged token independently of the HTTP session. @internal */
export class BearerAuthentication implements SubscriptionAuthentication {
  readonly #options: BearerAuthenticationOptions;
  #active = false;
  #generation = 0;
  #deadline: ReturnType<typeof setTimeout> | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #cancelRetry: (() => void) | undefined;
  #unlisten: (() => void) | undefined;
  #unfail: (() => void) | undefined;
  #handshakeExpiresAt: number | undefined;
  #pending: { accessToken: string; expiresAt: number } | undefined;
  #renewing = false;

  constructor(options: BearerAuthenticationOptions) {
    this.#options = options;
  }

  prepare(): Promise<void> {
    const { session, fail } = this.#options;
    this.#unfail ??= watchSession(session, fail);
    return session.ready();
  }

  subscribe(send: (accessToken?: string) => void): void {
    const accessToken = this.handshakeToken();
    send(accessToken);
    this.accepted(accessToken);
  }

  async authorize(): Promise<void> {
    const generation = this.#generation;
    const accessToken = this.handshakeToken();
    await this.#options.authenticate(accessToken);
    if (generation !== this.#generation)
      throw new TransportError('Socket authentication was cancelled.');
    this.accepted(accessToken);
  }

  /** Keep the deadline of the token sent, even if it rotates before acknowledgement. */
  handshakeToken(): string {
    this.#handshakeExpiresAt = this.#options.session.expiresAt;
    return this.#options.session.credentials.accessToken;
  }

  accepted(
    token: string,
    expiresAt = this.#handshakeExpiresAt ?? this.#options.session.expiresAt,
  ): void {
    this.#active = true;
    if (this.#unlisten === undefined) {
      this.#unlisten = this.#options.session.onChange(({ accessToken }) => {
        this.#pending = {
          accessToken,
          expiresAt: this.#options.session.expiresAt,
        };
        void this.#renew();
      });
    }
    clearTimeout(this.#deadline);
    const delay = expiresAt + 30_000 - Date.now();
    this.#deadline = setNonBlockingTimeout(
      () => this.#options.expired(),
      Math.min(2_147_483_647, Math.max(0, delay)),
    );
    // A refresh can complete while an initial/renewal acknowledgement is pending.
    const current = this.#options.session.credentials.accessToken;
    if (current !== token) {
      this.#pending = {
        accessToken: current,
        expiresAt: this.#options.session.expiresAt,
      };
      void this.#renew();
    }
  }

  async #renew(): Promise<void> {
    if (!this.#active || this.#renewing) return;
    this.#renewing = true;
    const generation = this.#generation;
    try {
      while (
        this.#pending !== undefined &&
        this.#active &&
        generation === this.#generation
      ) {
        const { accessToken: token, expiresAt } = this.#pending;
        this.#pending = undefined;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (!this.#active || generation !== this.#generation) return;
          try {
            await this.#options.authenticate(token);
            if (generation === this.#generation && this.#active)
              this.accepted(token, expiresAt);
            break;
          } catch (error) {
            if (generation !== this.#generation || !this.#active) return;
            const transient =
              error instanceof TransportError ||
              (error instanceof RequestRejectedError &&
                error.code === 'auth_unavailable');
            if (!transient || attempt === 2) break; // Keep the accepted deadline on rejection.
            await new Promise<void>((resolve) => {
              this.#cancelRetry = resolve;
              this.#retry = setNonBlockingTimeout(resolve, 250 * 2 ** attempt);
            });
          }
        }
      }
    } finally {
      this.#renewing = false;
    }
  }

  stop(): void {
    this.#handshakeExpiresAt = undefined;
    this.#active = false;
    this.#generation++;
    this.#pending = undefined;
    clearTimeout(this.#deadline);
    clearTimeout(this.#retry);
    this.#cancelRetry?.();
    this.#cancelRetry = undefined;
    this.#unlisten?.();
    this.#unlisten = undefined;
    this.#unfail?.();
    this.#unfail = undefined;
  }
}
