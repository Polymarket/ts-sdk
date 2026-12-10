import {
  type CookieSessionResponse,
  CookieSessionResponseSchema,
} from '@polymarket/bindings';
import { RequestRejectedError } from './errors';
import type { ServiceClient } from './ServiceClient';
import { notifyRefreshFailed, type RefreshFailed } from './session-renewal';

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
