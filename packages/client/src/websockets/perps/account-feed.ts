import {
  PerpsAccountBuilderFillsSchema,
  type PerpsAccountId,
  PerpsAccountPortfolioImageSchema,
  type PerpsAccountPublication,
  PerpsAccountPublicationSchema,
  PerpsAccountSubscribedSchema,
  PerpsPortfolioMarkDeltaSchema,
  PerpsPushChallengeSchema,
  PerpsPushEnvelopeSchema,
  PerpsPushNotificationEnvelopeSchema,
} from '@polymarket/bindings/perps';
import type { PerpsBuilderFillUpdateEvent } from '@polymarket/bindings/subscriptions';
import type { z } from 'zod';
import { RequestRejectedError, UnexpectedResponseError } from '../../errors';
import { RetailConnection } from './retail-connection';
import type { RetailAccountProof } from './retail-credentials';

export class PerpsAccountFeed {
  readonly #connection: RetailConnection;
  #requestId = 0;
  #generation?: string;
  #image?: z.output<typeof PerpsAccountPortfolioImageSchema>;
  #imageSequence?: bigint;
  #frontier = 0n;
  #wal?: string;
  #builderFillsInstalled = false;
  #challenge?: z.output<typeof PerpsPushChallengeSchema>;
  constructor(options: {
    url: string;
    headers?: Record<string, string>;
    accountId: PerpsAccountId;
    accountProof: RetailAccountProof;
    includeBuilderFills?: boolean;
    onBuilderFills(event: PerpsBuilderFillUpdateEvent): void;
    onPublication(frame: PerpsAccountPublication): void;
    onNotification(frame: unknown): void;
    onResync(): void;
    onDisconnect(error: Error): void;
    onTerminal(error: Error): void;
  }) {
    const subscribe = () => {
      if (!this.#challenge)
        throw new UnexpectedResponseError(
          'Perps account feed has no challenge.',
        );
      this.#connection.send({
        op: 'subscribe',
        channel: 'account',
        ...(options.includeBuilderFills ? { include: ['builder_fills'] } : {}),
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
        this.#image = undefined;
        this.#imageSequence = undefined;
        this.#frontier = 0n;
        this.#wal = undefined;
        this.#builderFillsInstalled = false;
        this.#challenge = undefined;
      },
      onDisconnect: options.onDisconnect,
      onTerminal: options.onTerminal,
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
            this.#frontier = BigInt(ack.data.cut.seq);
            this.#image = undefined;
            this.#imageSequence = undefined;
            this.#builderFillsInstalled =
              options.includeBuilderFills === true &&
              ack.data.include?.includes('builder_fills') === true;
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
              (event.data.subscription_id !== undefined &&
                event.data.subscription_id !==
                  `account::${options.accountId}`) ||
              (event.data.record_cut !== undefined &&
                (event.data.record_cut.wal_identity !== this.#wal ||
                  event.data.record_cut.seq !== event.data.seq)) ||
              event.data.wal_identity !== this.#wal ||
              event.data.generation_id !== this.#generation
            )
              throw new UnexpectedResponseError(
                'Invalid Perps account publication.',
              );
            const publication = event.data;
            const seq = BigInt(publication.seq);
            if (publication.delivery === 'mark_delta') {
              const delta = PerpsPortfolioMarkDeltaSchema.parse(publication);
              if (
                !this.#image ||
                this.#imageSequence === undefined ||
                this.#imageSequence < BigInt(delta.base_seq) ||
                seq < this.#frontier ||
                delta.portfolio.sequence !== publication.seq
              )
                throw new UnexpectedResponseError(
                  'Perps valuation delta requires a fresh snapshot.',
                );
              const updates = new Map(
                delta.portfolio.positions.map((row) => [row.market, row]),
              );
              if (
                updates.size !== this.#image.positions.length ||
                updates.size !== delta.portfolio.positions.length
              )
                throw new UnexpectedResponseError(
                  'Perps valuation delta changed the position set.',
                );
              const positions = this.#image.positions.map((pos) => {
                const update = updates.get(pos.market);
                if (!update)
                  throw new UnexpectedResponseError(
                    'Perps valuation delta refers to another position set.',
                  );
                return { ...pos, ...update };
              });
              this.#image = { ...this.#image, ...delta.portfolio, positions };
              options.onPublication({
                ...publication,
                changes: [{ family: 'portfolio', facts: this.#image }],
              });
            } else {
              if (publication.delivery === 'snapshot') {
                this.#image =
                  publication.portfolio == null
                    ? undefined
                    : PerpsAccountPortfolioImageSchema.parse(
                        publication.portfolio,
                      );
                this.#imageSequence = seq;
              } else {
                const replacement = publication.changes?.findLast(
                  (change) => change.family === 'portfolio',
                );
                if (replacement) {
                  this.#image = PerpsAccountPortfolioImageSchema.parse(
                    replacement.facts,
                  );
                  this.#imageSequence = seq;
                }
              }
              options.onPublication(publication);
            }
            if (seq > this.#frontier) this.#frontier = seq;
            break;
          }
          case 'builder_fills': {
            if (!this.#builderFillsInstalled) break;
            const event = PerpsAccountBuilderFillsSchema.safeParse(frame);
            if (
              !event.success ||
              event.data.account !== options.accountId ||
              event.data.subscription_id !== `account::${options.accountId}` ||
              event.data.generation_id !== this.#generation ||
              event.data.wal_identity !== this.#wal ||
              event.data.record_cut.wal_identity !== event.data.wal_identity ||
              event.data.record_cut.seq !== event.data.seq
            )
              throw new UnexpectedResponseError('Invalid Perps builder fills.');
            options.onBuilderFills({
              type: 'builderFill',
              channel: 'builderFills',
              timestamp: event.data.timestamp,
              eventTimestamp: event.data.timestamp,
              sequence: event.data.seq,
              payload: event.data.fills,
            });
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
          case 'account_closed':
            options.onTerminal(
              new RequestRejectedError('Perps account subscription closed.', {
                status: 403,
              }),
            );
            break;
          case 'error':
            throw new RequestRejectedError(
              'Perps account subscription was refused or closed.',
              { status: 403 },
            );
        }
      },
    });
  }
  get ready(): boolean {
    return this.#connection.ready;
  }
  connect(): Promise<void> {
    return this.#connection.connect();
  }
  close(): Promise<void> {
    return this.#connection.close();
  }
}
