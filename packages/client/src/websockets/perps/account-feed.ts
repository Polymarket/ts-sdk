import {
  type PerpsAccountId,
  type PerpsAccountPublication,
  PerpsAccountPublicationSchema,
  PerpsAccountSubscribedSchema,
  PerpsPushChallengeSchema,
  PerpsPushEnvelopeSchema,
  PerpsPushNotificationEnvelopeSchema,
} from '@polymarket/bindings/perps';
import type { z } from 'zod';
import { UnexpectedResponseError } from '../../errors';
import { RetailConnection } from './retail-connection';
import type { RetailCredential } from './retail-credentials';

export class PerpsAccountFeed {
  readonly #connection: RetailConnection;
  #requestId = 0;
  #generation?: string;
  #wal?: string;
  #challenge?: z.output<typeof PerpsPushChallengeSchema>;
  constructor(options: {
    url: string;
    headers?: Record<string, string>;
    accountId: PerpsAccountId;
    accountProof: RetailCredential['accountProof'];
    onPublication(frame: PerpsAccountPublication): void;
    onNotification(frame: unknown): void;
    onResync(): void;
    onDisconnect(error: Error): void;
  }) {
    const subscribe = () => {
      if (!this.#challenge)
        throw new UnexpectedResponseError(
          'Perps account feed has no challenge.',
        );
      this.#connection.send({
        op: 'subscribe',
        channel: 'account',
        request_id: ++this.#requestId,
        authorization: options.accountProof(this.#challenge),
      });
    };
    this.#connection = new RetailConnection({
      url: options.url,
      headers: options.headers,
      protocol: 'matchbox-push-v0-account',
      onOpen: () => {
        this.#generation = undefined;
        this.#wal = undefined;
        this.#challenge = undefined;
      },
      onDisconnect: options.onDisconnect,
      onMessage: (frame) => {
        const head = PerpsPushEnvelopeSchema.safeParse(frame);
        if (!head.success)
          throw new UnexpectedResponseError(
            'Invalid Perps account feed envelope.',
          );
        switch (head.data.type) {
          case 'challenge': {
            const parsed = PerpsPushChallengeSchema.safeParse(frame);
            if (!parsed.success)
              throw new UnexpectedResponseError(
                'Invalid Perps account feed challenge.',
              );
            this.#challenge = parsed.data;
            subscribe();
            break;
          }
          case 'subscribed': {
            const ack = PerpsAccountSubscribedSchema.safeParse(frame);
            if (
              !ack.success ||
              ack.data.request_id !== this.#requestId ||
              ack.data.subscription_id !== `account::${options.accountId}` ||
              ack.data.cut.wal_identity !== this.#challenge?.wal_identity
            )
              throw new UnexpectedResponseError(
                'Invalid Perps account subscription acknowledgement.',
              );
            this.#generation = ack.data.generation_id;
            this.#wal = ack.data.cut.wal_identity;
            this.#connection.accept();
            if (
              ack.data.delivery === 'resync' ||
              ack.data.delivery === 'reconcile'
            )
              options.onResync();
            break;
          }
          case 'order_lifecycle': {
            const event = PerpsAccountPublicationSchema.safeParse(frame);
            if (
              !event.success ||
              event.data.account !== options.accountId ||
              event.data.wal_identity !== this.#wal ||
              event.data.generation_id !== this.#generation
            )
              throw new UnexpectedResponseError(
                'Invalid Perps account publication.',
              );
            options.onPublication(event.data);
            break;
          }
          case 'notification': {
            const event = PerpsPushNotificationEnvelopeSchema.safeParse(frame);
            if (
              !this.#generation ||
              !event.success ||
              event.data.account !== options.accountId ||
              event.data.subscription_id !== `account::${options.accountId}`
            )
              throw new UnexpectedResponseError('Invalid Perps notification.');
            options.onNotification(event.data.facts);
            break;
          }
          case 'gap':
            options.onResync();
            throw new UnexpectedResponseError(
              'Perps account feed requires resubscription.',
            );
          case 'error':
          case 'account_closed':
            throw new UnexpectedResponseError(
              'Perps account subscription was refused or closed.',
            );
        }
      },
    });
  }
  connect(): Promise<void> {
    return this.#connection.connect();
  }
  close(): Promise<void> {
    return this.#connection.close();
  }
}
