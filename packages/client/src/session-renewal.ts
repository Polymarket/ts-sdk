import { setNonBlockingTimeout } from '@polymarket/types';
import {
  makeErrorGuard,
  RateLimitError,
  RequestAbortedError,
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
} from './errors';

export type RefreshCredentialsError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError;
export const RefreshCredentialsError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
);

export type RefreshFailed = (
  error: RefreshCredentialsError,
) => void | Promise<void>;

export function isInvalidRefreshToken(error: unknown): boolean {
  return (
    error instanceof RequestRejectedError &&
    error.status === 401 &&
    error.code === 'invalid_refresh_token'
  );
}

function notifyRefreshFailed(
  listener: RefreshFailed | undefined,
  error: RefreshCredentialsError,
): void {
  if (listener === undefined) return;
  try {
    void Promise.resolve(listener(error)).catch(() => undefined);
  } catch {
    /* Listener errors belong to the application. */
  }
}

function asRefreshError(cause: unknown): RefreshCredentialsError {
  return RefreshCredentialsError.isError(cause)
    ? cause
    : new UnexpectedResponseError('Session renewal failed.');
}

export const RENEWAL_LEAD_MS = 30_000;

/** Schedules renewal and reports its outcome for both credential delivery modes. @internal */
export class SessionRenewal {
  readonly #abort = new AbortController();
  readonly #refresh: () => Promise<unknown>;
  readonly #onRefreshFailed?: RefreshFailed;
  readonly #endListeners = new Set<(error: Error) => void>();
  #timer?: ReturnType<typeof setTimeout>;
  #retries = 0;
  #failure?: RefreshCredentialsError;

  constructor(
    refresh: () => Promise<unknown>,
    onRefreshFailed?: RefreshFailed,
  ) {
    this.#refresh = refresh;
    this.#onRefreshFailed = onRefreshFailed;
  }

  get signal(): AbortSignal {
    return this.#abort.signal;
  }
  get failure(): RefreshCredentialsError | undefined {
    return this.#failure;
  }
  get retrying(): boolean {
    return this.#retries > 0;
  }

  onEnd(listener: (error: Error) => void): () => void {
    this.#endListeners.add(listener);
    return () => this.#endListeners.delete(listener);
  }

  assertActive(): void {
    if (this.signal.aborted)
      throw new TransportError('The authenticated session is closed.');
    if (this.#failure !== undefined) throw this.#failure;
  }

  schedule(expiresAt: number): void {
    if (!this.signal.aborted && this.#failure === undefined)
      this.#after(expiresAt - Date.now() - RENEWAL_LEAD_MS);
  }

  #after(delay: number): void {
    clearTimeout(this.#timer);
    this.#timer = setNonBlockingTimeout(
      () => {
        void this.#refresh().catch(() => undefined);
      },
      Math.min(2_147_483_647, Math.max(0, delay)),
    );
  }

  async run<T>(renew: () => Promise<T>): Promise<T> {
    clearTimeout(this.#timer);
    for (let attempt = 0; ; attempt++) {
      this.assertActive();
      try {
        const result = await renew();
        this.assertActive();
        this.#retries = 0;
        return result;
      } catch (cause) {
        this.assertActive();
        const error = asRefreshError(cause);
        if (!isTransient(error)) {
          this.#failure = error;
          clearTimeout(this.#timer);
          for (const listener of this.#endListeners) listener(error);
          notifyRefreshFailed(this.#onRefreshFailed, error);
          throw error;
        }

        const retryAfter = (retryAfterSeconds(error) ?? 0) * 1000;
        if (attempt < 2 && retryAfter <= 5_000) {
          await wait(Math.max(250 * 2 ** attempt, retryAfter), this.signal);
          continue;
        }

        const backoff = Math.min(30_000, 1_000 * 2 ** this.#retries);
        this.#after(Math.max(backoff, retryAfter));
        this.#retries++;
        if (this.#retries === 1)
          notifyRefreshFailed(this.#onRefreshFailed, error);
        throw error;
      }
    }
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#abort.abort();
    this.#endListeners.clear();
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
