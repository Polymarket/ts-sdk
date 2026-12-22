import { assertNotAborted, withAbort } from './request-options';
import {
  type SendRequest,
  ServiceClient,
  type ServiceClientConfig,
} from './ServiceClient';
import { isInvalidRefreshToken } from './session-renewal';

/** @internal */
export interface RequestAuthentication {
  prepare(
    signal?: AbortSignal,
  ): Promise<Pick<RequestInit, 'credentials' | 'headers'>>;
  refresh(): Promise<void>;
}

/** @experimental May change without notice. */
export class AuthenticatedServiceClient extends ServiceClient {
  readonly #auth: RequestAuthentication;

  /** @internal */
  constructor(config: ServiceClientConfig, auth: RequestAuthentication) {
    super(config);
    this.#auth = auth;
  }

  /** @internal */
  protected override async dispatch(
    send: SendRequest,
    signal?: AbortSignal,
  ): Promise<Response> {
    const prepare = () => this.#auth.prepare(signal);
    const response = await send(prepare);
    if (response.status !== 401) return response;
    const error: unknown = await withAbort(
      response
        .clone()
        .json()
        .catch(() => undefined),
      signal,
    );
    if (
      typeof error !== 'object' ||
      error === null ||
      !('code' in error) ||
      error.code !== 'expired_access_token'
    )
      return response;

    assertNotAborted(signal);
    try {
      await withAbort(this.#auth.refresh(), signal);
    } catch (refreshError) {
      if (isInvalidRefreshToken(refreshError)) return response;
      throw refreshError;
    }
    void response.body?.cancel().catch(() => undefined);
    return send(prepare);
  }
}
