import { expect, it, vi } from 'vitest';
import {
  armRetailLease,
  createRetailApi,
  disarmRetailLease,
  readRetailLease,
} from './retail-api';

it('binds the absolute lease write and status read to the exact method, route and payload', async () => {
  const credential = {
    writeProof: vi.fn(() => 'write-proof'),
    readProof: vi.fn(() => 'read-proof'),
  };
  const deadline = Date.now() + 120000;
  const bodies: string[] = [];
  const api = createRetailApi({
    root: 'https://perps.example/prefix',
    credential,
    fetch: async (input) => {
      const req = new Request(input);
      expect(new URL(req.url).pathname).toBe('/prefix/v2/account/lease');
      if (req.method === 'PATCH') {
        expect(req.headers.get('Authorization')).toBe('write-proof');
        bodies.push(await req.text());
        return Response.json({
          ok: true,
          wal_sequence: '18446744073709551615',
        });
      }
      expect(req.headers.get('Authorization')).toBe('read-proof');
      return Response.json({
        deadline,
        triggered: 0,
        daily_limit: 1000,
        next_reset: deadline + 3600000,
        lease: { mode: 'absolute' },
      });
    },
  });
  await armRetailLease(api, { cancelAt: deadline, expiresAt: deadline - 1 });
  expect((await readRetailLease(api)).deadline).toBe(deadline);
  await disarmRetailLease(api);
  expect(bodies.map((body) => JSON.parse(body))).toEqual([
    { mode: 'absolute', time: deadline, exp: String(deadline - 1) },
    { mode: 'absolute', time: 0 },
  ]);
  expect(credential.writeProof.mock.calls).toEqual(
    bodies.map((body) => ['PATCH', '/v2/account/lease', body]),
  );
  expect(credential.readProof).toHaveBeenCalledWith(
    'GET',
    '/v2/account/lease',
    '',
  );
});

it('renews a read proof on retry and never replays an uncertain mutation', async () => {
  let reads = 0;
  let writes = 0;
  const credential = {
    writeProof: vi.fn(() => 'write-proof'),
    readProof: vi.fn(() => String(++reads)),
  };
  const api = createRetailApi({
    root: 'https://perps.example',
    credential,
    fetch: async (input) => {
      const req = new Request(input);
      if (req.method === 'GET')
        return reads === 1
          ? Response.json({}, { status: 429, headers: { 'retry-after': '0' } })
          : Response.json([]);
      writes++;
      return Response.json({ code: 'uncertain' }, { status: 503 });
    },
  });
  const query = new URLSearchParams({ cursor: 'a/b+c=', label: 'café fund' });
  await api.get('/v1/account/fills', { params: query, retries: 1 });
  expect(credential.readProof.mock.calls).toEqual(
    Array.from({ length: 2 }, () => [
      'GET',
      '/v1/account/fills',
      query.toString(),
    ]),
  );
  await expect(disarmRetailLease(api)).rejects.toThrow();
  expect(writes).toBe(1);
});
