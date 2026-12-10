import type {
  AccessTokenResponse,
  BearerCredentials,
  IssuedIdentity,
  TokenResponse,
} from '@polymarket/bindings';
import type { CredentialsChanged } from '../src/credentials';
import { ServiceClient } from '../src/ServiceClient';
import { createBearerSession } from '../src/session';
import type { RefreshFailed } from '../src/session-renewal';

export function testBearerSession(options: {
  credentials: BearerCredentials;
  identity: IssuedIdentity;
  expiresIn: number;
  refresh(refreshToken: string, signal: AbortSignal): Promise<TokenResponse>;
  bind?(accessToken: string, signal: AbortSignal): Promise<AccessTokenResponse>;
  logout?(accessToken: string): Promise<void>;
  onCredentialsChanged?: CredentialsChanged;
  onRefreshFailed?: RefreshFailed;
}) {
  const api = new ServiceClient({
    root: 'https://session.invalid',
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      const token =
        request.headers.get('authorization')?.slice('Bearer '.length) ?? '';
      if (path === '/v1/auth/logout' && options.logout) {
        await options.logout(token);
        return new Response(null, { status: 204 });
      }
      let result: AccessTokenResponse;
      if (path === '/v1/auth/bind' && options.bind)
        result = await options.bind(token, request.signal);
      else if (path === '/v1/auth/refresh')
        result = await options.refresh(
          (await request.json()).refresh_token,
          request.signal,
        );
      else throw new Error(`Unexpected session request: ${path}`);
      return Response.json({
        ...result,
        identity: {
          ...result.identity,
          signatureType: result.identity.walletType,
        },
        refreshExpiresIn: 86400,
      });
    },
  });
  return createBearerSession(
    api,
    {
      ...options.credentials,
      identity: options.identity,
      expiresIn: options.expiresIn,
    },
    options,
  );
}
