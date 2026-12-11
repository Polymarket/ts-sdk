import type { ServiceRequest, ServiceRequestMethod } from './ServiceClient';
import type {
  ApiKeyAuthorization,
  ApiKeyAuthorizationRequest,
  ApiKeyRequestContext,
} from './types';

/** @internal */
export abstract class BuilderAuthorization implements ApiKeyAuthorization {
  get isBuilderKey(): boolean {
    return true;
  }

  authorize(
    request: ApiKeyAuthorizationRequest,
    context: ApiKeyRequestContext,
  ): HeadersInit | Promise<HeadersInit> {
    const signing = predictionSigningRequest(request);
    return signing ? this.sign(signing, context) : {};
  }

  protected abstract sign(
    request: ApiKeyAuthorizationRequest,
    context: ApiKeyRequestContext,
  ): Promise<HeadersInit>;
}

type SigningRoute = {
  method: ServiceRequestMethod;
  pattern: RegExp;
  signingMethod: ServiceRequestMethod;
  signingPath: string;
};

function route(
  method: ServiceRequestMethod,
  path: string,
  signingPath: string,
  signingMethod: ServiceRequestMethod = method,
): SigningRoute {
  return {
    method,
    pattern: new RegExp(`^${path.replace(/\{[^}]+\}/g, '([^/]+)')}$`),
    signingMethod,
    signingPath,
  };
}

// Request bodies stay unchanged. Signatures cover the upstream method and path.
const SIGNING_ROUTES: readonly SigningRoute[] = [
  route('GET', '/v1/me/trading-status', '/auth/ban-status/closed-only'),
  route('GET', '/v1/me/orders', '/data/orders'),
  route('GET', '/v1/me/wallet-orders', '/data/wallet-open-orders'),
  route('GET', '/v1/me/orders/{order_id}', '/data/order/{order_id}'),
  route('GET', '/v1/me/trades', '/data/trades'),
  route('GET', '/v1/me/notifications', '/notifications'),
  route('DELETE', '/v1/me/notifications', '/notifications'),
  route('GET', '/v1/me/balance-allowances', '/balance-allowance'),
  route(
    'POST',
    '/v1/me/balance-allowances/refresh',
    '/balance-allowance/update',
    'GET',
  ),
  route('GET', '/v1/me/session-signers', '/v1/user/session-signers'),
  route('GET', '/v1/orders/scoring', '/order-scoring'),
  route('POST', '/v1/orders/scoring', '/orders-scoring'),
  route('GET', '/v1/rewards/user', '/rewards/user'),
  route('GET', '/v1/rewards/user/total', '/rewards/user/total'),
  route('GET', '/v1/rewards/user/markets', '/rewards/user/markets'),
  route('GET', '/v1/rewards/user/percentages', '/rewards/user/percentages'),
  route('GET', '/v1/builders/trades', '/builder/trades'),
  route('GET', '/v1/pricing/midpoint', '/midpoint'),
  route('POST', '/v1/pricing/midpoints', '/midpoints'),
  route('GET', '/v1/pricing/tick-size', '/tick-size'),
  route('GET', '/v1/trading/neg-risk', '/neg-risk'),
  route(
    'GET',
    '/v1/trading/markets/token/{token_id}',
    '/markets-by-token/{token_id}',
  ),
  route(
    'GET',
    '/v1/trading/markets/{condition_id}',
    '/clob-markets/{condition_id}',
  ),
  route('GET', '/v1/fees/builder/{code}', '/fees/builder-fees/{code}'),
  route('GET', '/v1/pricing/price', '/price'),
  route('POST', '/v1/pricing/prices', '/prices'),
  route('GET', '/v1/pricing/book', '/book'),
  route('POST', '/v1/pricing/books', '/books'),
  route('GET', '/v1/pricing/spread', '/spread'),
  route('POST', '/v1/pricing/spreads', '/spreads'),
  route('GET', '/v1/pricing/last-trade-price', '/last-trade-price'),
  route('POST', '/v1/pricing/last-trades-prices', '/last-trades-prices'),
  route('GET', '/v1/rewards/markets/current', '/rewards/markets/current'),
  route('GET', '/v1/rewards/markets/multi', '/rewards/markets/multi'),
  route(
    'GET',
    '/v1/rewards/markets/{condition_id}',
    '/rewards/markets/{condition_id}',
  ),
  route('GET', '/v1/rebates/current', '/rebates/current'),
  route('POST', '/v1/orders', '/order'),
  route('POST', '/v1/orders/batch', '/orders'),
  route('DELETE', '/v1/orders', '/order'),
  route('DELETE', '/v1/orders/batch', '/orders'),
  route('DELETE', '/v1/orders/all', '/cancel-all'),
  route('DELETE', '/v1/orders/by-market', '/cancel-market-orders'),
  route('DELETE', '/v1/orders/by-wallet', '/cancel-wallet-orders'),
  route('POST', '/v1/trading/heartbeats', '/v1/heartbeats'),
  route('POST', '/v1/combos/builder/requests', '/v1/builder/rfq/requests'),
  route(
    'POST',
    '/v1/combos/builder/requests/{rfq_id}/accept',
    '/v1/builder/rfq/requests/{rfq_id}/accept',
  ),
  route(
    'POST',
    '/v1/wallets/session-signers/authorizations',
    '/v1/session-signers/authorizations',
  ),
  route(
    'POST',
    '/v1/wallets/session-signers/revocations',
    '/v1/session-signers/revocations',
  ),
  route(
    'POST',
    '/v1/wallets/collateral-return/plan',
    '/v1/collateral-return/plan',
  ),
  route(
    'POST',
    '/v1/wallets/collateral-return/submit',
    '/v1/collateral-return/submit',
  ),
  route('POST', '/v1/wallets/positions/plan', '/v1/positions/plan'),
  route(
    'POST',
    '/v1/wallets/positions/plan/submit',
    '/v1/positions/plan/submit',
  ),
  route('GET', '/v1/wallets/execute-params', '/v1/account/transactions/params'),
  route('GET', '/v1/wallets/deployed', '/deployed'),
  route(
    'GET',
    '/v1/wallets/transactions/{id}',
    '/v1/account/transactions/{id}',
  ),
  route('POST', '/v1/wallets/transactions', '/submit'),
];

/**
 * Returns the upstream request that a builder signs for a Predictions
 * request, or `undefined` when the route requires no builder signature.
 * The dispatched URL, method and body stay unchanged.
 * @internal
 */
export function predictionSigningRequest(
  request: ServiceRequest,
): ServiceRequest | undefined {
  const pathname = request.path.split('?')[0] ?? request.path;
  for (const signing of SIGNING_ROUTES) {
    if (signing.method !== request.method) continue;
    const match = signing.pattern.exec(pathname);
    if (match === null) continue;
    let index = 1;
    const signingPath = signing.signingPath.replace(
      /\{[^}]+\}/g,
      () => match[index++] ?? '',
    );
    if (
      signingPath === '/v1/collateral-return/submit' ||
      signingPath === '/v1/positions/plan/submit'
    ) {
      // The service forwards the envelope to the wallet relay, which checks the signature.
      const payload = JSON.parse(request.body ?? '{}') as {
        envelope?: unknown;
      };
      return {
        ...request,
        method: signing.signingMethod,
        path: '/submit',
        body: JSON.stringify(payload.envelope),
      };
    }
    return { ...request, method: signing.signingMethod, path: signingPath };
  }
  return undefined;
}
