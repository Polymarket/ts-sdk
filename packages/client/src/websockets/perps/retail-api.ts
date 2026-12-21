import {
  PerpsAutoCancelStatusSchema,
  PerpsRetailReceiptSchema,
} from '@polymarket/bindings/perps';
import { z } from 'zod';
import {
  AutoCancelDailyLimitError,
  RequestRejectedError,
  UserInputError,
} from '../../errors';
import { parseUserInput } from '../../input';
import type { Fetch } from '../../request-options';
import { ServiceClient } from '../../ServiceClient';
import type {
  ArmPerpsAutoCancelRequest,
  DisarmPerpsAutoCancelRequest,
} from './actions/trading';
import type { RetailCredential } from './retail-credentials';

const leasePath = '/v2/account/lease';

const commandDeadline = z.number().int().positive().optional();
const arm = z.strictObject({
  cancelAt: z.number().int().positive().max(18446744073709),
  expiresAt: commandDeadline,
});
const disarm = z.object({ expiresAt: commandDeadline });
type Options = {
  root: string;
  headers?: Record<string, string>;
  fetch?: Fetch;
  credential: Pick<RetailCredential, 'readProof' | 'writeProof'>;
};

export function createRetailApi(options: Options): ServiceClient {
  const base = new URL(options.root);
  const prefix = base.pathname.replace(/\/$/, '');
  const transport = options.fetch ?? globalThis.fetch;
  return new ServiceClient({
    root: options.root,
    headers: options.headers,
    retryMutations: false,
    // Sign the actual serialized body or query on each transport attempt. A retry needs a fresh proof.
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin !== base.origin || !url.pathname.startsWith(`${prefix}/`))
        throw new UserInputError('Unexpected Perps request destination.');
      const path = url.pathname.slice(prefix.length);
      let proof: string;
      if (request.method === 'GET') {
        proof = options.credential.readProof('GET', path, url.search.slice(1));
      } else {
        const body = await request.clone().text();
        const isRead =
          request.method === 'POST' && path === '/v1/info/position-snapshots';
        proof = isRead
          ? options.credential.readProof('POST', path, body)
          : options.credential.writeProof(request.method, path, body);
      }
      request.headers.set('Authorization', proof);
      return transport(request);
    },
  });
}
export function readRetailLease(api: ServiceClient) {
  return api.get(leasePath, { schema: PerpsAutoCancelStatusSchema });
}
async function writeLease(
  api: ServiceClient,
  terms:
    | { mode: 'absolute'; time: number }
    | { mode: 'relative'; ttl_ns: string },
  expiresAt: number | undefined,
): Promise<void> {
  const result = await api.patch(leasePath, {
    retry: false,
    json: { ...terms, exp: expiresAt?.toString() },
    schema: PerpsRetailReceiptSchema,
  });
  if (!result.ok) throw new RequestRejectedError(result.code, { status: 200 });
}
export async function armRetailLease(
  api: ServiceClient,
  request: ArmPerpsAutoCancelRequest,
  provisioned = false,
): Promise<void> {
  if (provisioned && request?.ttlMs !== undefined) {
    const input = parseUserInput(
      request,
      z.strictObject({
        ttlMs: z.number().int().min(1000).max(60000),
        expiresAt: commandDeadline,
      }),
    );
    return writeLease(
      api,
      { mode: 'relative', ttl_ns: String(input.ttlMs * 1_000_000) },
      input.expiresAt,
    );
  }
  const input = parseUserInput(request, arm);
  if (input.cancelAt < Date.now() + 5000)
    throw new UserInputError(
      'cancelAt must be at least 5 seconds in the future.',
    );
  try {
    await writeLease(
      api,
      { mode: 'absolute', time: input.cancelAt },
      input.expiresAt,
    );
  } catch (error) {
    if (
      error instanceof RequestRejectedError &&
      (error.code === 'auto_cancel_daily_limit_reached' ||
        error.message.startsWith('auto_cancel_daily_limit_reached'))
    )
      throw new AutoCancelDailyLimitError(
        'Auto-cancel daily trigger limit reached.',
        { cause: error },
      );
    throw error;
  }
}
export function disarmRetailLease(
  api: ServiceClient,
  request: DisarmPerpsAutoCancelRequest = {},
): Promise<void> {
  const input = parseUserInput(request, disarm);
  return writeLease(api, { mode: 'absolute', time: 0 }, input.expiresAt);
}
