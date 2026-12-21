// Account handshake used by socket boundary tests. All traffic stays inside MSW.

import { PerpsAuthDomainSchema } from '@polymarket/bindings/perps';
import { expectEvmAddress } from '@polymarket/types';
import { ws } from 'msw';
import type { SetupServerApi } from 'msw/node';
import * as Secp256k1 from 'ox/Secp256k1';
import * as Signature from 'ox/Signature';
import { production } from '../../environments';
import { RetailCredential } from './retail-credentials';
import { vector } from './retail-proof-vector.fixture';

export const owner = expectEvmAddress(
  Secp256k1.recoverAddress({
    payload: vector.digest,
    signature: Signature.fromHex(vector.credential.walletSignature),
  }),
);
export const credential = new RetailCredential(
  vector.credential,
  PerpsAuthDomainSchema.parse(vector.domain),
  owner,
);
export const wal = BigInt(vector.domain.salt).toString();

export function mockAccountSocket(
  server: SetupServerApi,
  url = production.perps.accountWs,
) {
  const account = ws.link(url);
  let generation = 0;
  let current:
    | { send(frame: string): void; close(code?: number): void }
    | undefined;
  const subscriptions: unknown[] = [];
  server.use(
    account.addEventListener('connection', ({ client }) => {
      generation++;
      current = client;
      client.addEventListener('message', (message) => {
        const frame = JSON.parse(String(message.data));
        subscriptions.push(frame);
        client.send(
          JSON.stringify({
            type: 'subscribed',
            schema: 0,
            op: 'subscribe',
            request_id: frame.request_id,
            subscription_id: 'account::7',
            generation_id: String(generation),
            cut: { wal_identity: wal, seq: '1' },
            delivery: 'snapshot',
            include: frame.include,
          }),
        );
      });
      client.send(
        JSON.stringify({
          type: 'challenge',
          schema: 0,
          plane: '0000000000000001',
          wal_identity: wal,
          nonce: 'ab'.repeat(32),
        }),
      );
    }),
  );
  return {
    subscriptions,
    close(code?: number) {
      current?.close(code);
    },
    publish(changes: unknown[], seq = '2') {
      if (!current) throw new Error('Account subscription must be open.');
      current.send(
        JSON.stringify({
          type: 'order_lifecycle',
          schema: 0,
          subscription_id: 'account::7',
          account: 7,
          seq,
          timestamp: 1767225600000,
          generation_id: String(generation),
          wal_identity: wal,
          delivery: 'changes',
          changes,
        }),
      );
    },
    notify(facts: unknown) {
      current?.send(
        JSON.stringify({
          type: 'notification',
          schema: 0,
          subscription_id: 'account::7',
          account: 7,
          facts,
        }),
      );
    },
  };
}
