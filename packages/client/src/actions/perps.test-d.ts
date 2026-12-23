// @ts-expect-error Retail credentials replaced the v1 proxy-key type.
export type { PerpsProxyKey } from '../index';

import type { IsoDateTimeString } from '@polymarket/bindings';
import type { PerpsCredentials } from '@polymarket/bindings/perps';
import { describe, expectTypeOf, it } from 'vitest';
import type {
  ApprovePerpsBuilderFeeRequest,
  BigIntString,
  CancelAllPerpsOrdersRequest,
  CancelPerpsOrderRequest,
  CancelPerpsOrdersRequest,
  DecimalString,
  DepositToPerpsRequest,
  EpochMilliseconds,
  FetchPerpsAccountConfigRequest,
  FetchPerpsBookRequest,
  FetchPerpsOpenOrdersRequest,
  FetchPerpsOrdersRequest,
  FetchPerpsRegistrationRequest,
  FetchPerpsTickerRequest,
  FetchPerpsTickersRequest,
  ListPerpsCandlesRequest,
  ListPerpsDepositsRequest,
  ListPerpsEquityHistoryRequest,
  ListPerpsFillsRequest,
  ListPerpsFundingHistoryRequest,
  ListPerpsFundingPaymentsRequest,
  ListPerpsInternalTransfersRequest,
  ListPerpsPnlHistoryRequest,
  ListPerpsTradesRequest,
  ListPerpsWithdrawalsRequest,
  OpenPerpsSessionRequest,
  PerpsAccountFill,
  PerpsCancelOptions,
  PerpsCancelOrderErrorCode,
  PerpsCancelOrderResult,
  PerpsCancelRetryOptions,
  PerpsInstrumentCategory,
  PerpsInstrumentSettlement,
  PerpsInternalTransfer,
  PerpsLiquidationDetails,
  PerpsLiquidationMethod,
  PerpsPositionDeleveragedNotification,
  PerpsPositionSnapshots,
  PerpsPostOrderAck,
  PerpsSession,
  PerpsSessionAccountError,
  PerpsSessionEvent,
  PerpsSessionLifecycleError,
  PerpsSessionTradingError,
  PerpsUpdateLeverageBatchResult,
  PlacePerpsOrderRequest,
  PlacePerpsOrderWithTpSlRequest,
  PlacePerpsPositionTpSlRequest,
  PostPerpsOrdersRequest,
  PublicClient,
  PublicPerpsActions,
  RevokePerpsCredentialsRequest,
  FetchPerpsInstrumentsRequest as RootFetchPerpsInstrumentsRequest,
  SecureClient,
  SecureClientOptions,
  SecurePerpsActions,
  UpdatePerpsLeverageRequest,
  UpdatePerpsMarginRequest,
  WithdrawFromPerpsRequest,
} from '../index';
import {
  FetchPerpsTickerError,
  PerpsCancelRetryError,
  PerpsKnownCancelOrderErrorCode,
  PerpsKnownInstrumentCategory,
  UpdatePerpsMarginError,
} from '../index';
import type {
  CreatePerpsSessionRequest,
  FetchPerpsInstrumentsRequest,
  ResumePerpsSessionRequest,
} from './perps';

describe('registration lookup types', () => {
  it('accepts a plain address and returns a boolean', () => {
    function read(
      client: PublicPerpsActions,
      request: FetchPerpsRegistrationRequest,
    ) {
      expectTypeOf(client.fetchPerpsRegistration(request)).toEqualTypeOf<
        Promise<boolean>
      >();
      client.fetchPerpsRegistration({
        address: '0x1111111111111111111111111111111111111111',
      });
      // @ts-expect-error An address is required.
      client.fetchPerpsRegistration({});
    }
    expectTypeOf(read).toBeFunction();
  });
});

describe('cancellable public Perps read types', () => {
  it('accepts the operation signal on registration and position snapshots on both public clients', () => {
    function read(client: PublicClient | SecureClient, signal: AbortSignal) {
      expectTypeOf(
        client.fetchPerpsRegistration(
          { address: '0x1111111111111111111111111111111111111111' },
          { signal },
        ),
      ).toEqualTypeOf<Promise<boolean>>();
      expectTypeOf(
        client.fetchPerpsPositionSnapshots(
          {
            address: '0x1111111111111111111111111111111111111111',
            activeInstrumentIds: [7],
          },
          { signal },
        ),
      ).toEqualTypeOf<Promise<PerpsPositionSnapshots>>();
    }
    expectTypeOf(read).toBeFunction();
  });
});

declare const batchLeverageClient: SecurePerpsActions;

describe('batch session contract', () => {
  it('distinguishes uncertain order results from rejections', () => {
    function check(place: PerpsPostOrderAck, cancel: PerpsCancelOrderResult) {
      expectTypeOf(place.status).toEqualTypeOf<'ok' | 'err' | 'unknown'>();
      expectTypeOf(cancel.status).toEqualTypeOf<'ok' | 'err' | 'unknown'>();
      if (place.status === 'unknown')
        expectTypeOf(place.clientOrderId).toMatchTypeOf<string | undefined>();
      if (cancel.status === 'unknown')
        expectTypeOf(cancel.orderId).toMatchTypeOf<string | undefined>();
    }
    expectTypeOf(check).toBeFunction();
  });
  it('narrows all three leverage results through the public session', async () => {
    const session = await batchLeverageClient.openPerpsSession();
    const results = await session.updateLeverages({
      updates: [
        { instrumentId: 1, leverage: 5, crossMargin: false },
        { instrumentId: 2, leverage: 10, crossMargin: true },
      ],
    });
    expectTypeOf(results).toEqualTypeOf<PerpsUpdateLeverageBatchResult[]>();
    for (const result of results) {
      if (result.status === 'ok') {
        expectTypeOf(result.leverage).toEqualTypeOf<number>();
        expectTypeOf(result.crossMargin).toEqualTypeOf<boolean>();
      } else if (result.status === 'err') {
        expectTypeOf(result.error).toEqualTypeOf<string>();
      } else {
        expectTypeOf(result.status).toEqualTypeOf<'unknown'>();
        expectTypeOf(result.instrumentId).toMatchTypeOf<number>();
      }
    }
  });
});

describe('session notification recovery', () => {
  it('narrows server recovery metadata from the public session iterator', () => {
    async function consume(client: SecureClient) {
      const session = await client.openPerpsSession({
        includeBuilderFills: true,
      });
      for await (const event of session) {
        expectTypeOf(event).toEqualTypeOf<PerpsSessionEvent>();
        if (event.type !== 'resync') {
          expectTypeOf(event.sequence).toEqualTypeOf<BigIntString>();
          expectTypeOf(
            event.eventTimestamp,
          ).toEqualTypeOf<EpochMilliseconds | null>();
          if (event.eventTimestamp !== null) {
            expectTypeOf(
              event.eventTimestamp,
            ).toEqualTypeOf<EpochMilliseconds>();
          } else {
            expectTypeOf(event.eventTimestamp).toEqualTypeOf<null>();
          }
          continue;
        }
        expectTypeOf(event).not.toHaveProperty('previousSequence');
        if (event.reason === 'server') {
          expectTypeOf(
            event.eventTimestamp,
          ).toEqualTypeOf<EpochMilliseconds | null>();
          if (event.eventTimestamp !== null) {
            expectTypeOf(
              event.eventTimestamp,
            ).toEqualTypeOf<EpochMilliseconds>();
          } else {
            expectTypeOf(event.eventTimestamp).toEqualTypeOf<null>();
          }
          expectTypeOf(event.channel).toEqualTypeOf<'notifications'>();
          expectTypeOf(event.sequence).toEqualTypeOf<BigIntString>();
          expectTypeOf(event.timestamp).toEqualTypeOf<EpochMilliseconds>();
          expectTypeOf(event).not.toHaveProperty('payload');
        } else {
          expectTypeOf(event.eventTimestamp).toEqualTypeOf<undefined>();
          expectTypeOf(event.reason).toEqualTypeOf<
            'reconnect' | 'sequence_gap'
          >();
          expectTypeOf(event.sequence).toEqualTypeOf<undefined>();
        }
      }
    }
    void consume;
  });
});

describe('session portfolio risk data', () => {
  it('exposes exact collateral and nullable position risk fields through reads and the iterator', () => {
    async function read(session: PerpsSession) {
      const portfolio = await session.fetchPortfolio();
      expectTypeOf(
        portfolio.margin.availableOrderMargin,
      ).toEqualTypeOf<DecimalString>();
      expectTypeOf(portfolio.feeTier).toEqualTypeOf<number>();
      for (const position of portfolio.positions) {
        expectTypeOf(position.adlIndex).toEqualTypeOf<0 | 1 | 2 | 3 | null>();
        expectTypeOf(
          position.liquidationPrice,
        ).toEqualTypeOf<DecimalString | null>();
      }
      for await (const event of session) {
        if (event.type === 'portfolio') {
          expectTypeOf(event.payload).toEqualTypeOf<typeof portfolio>();
        }
      }
    }
    void read;
  });
});

describe('session fill risk data', () => {
  it('filters public session reads and exposes fill details through reads and updates', () => {
    async function read(session: PerpsSession) {
      const page = await session.listFills({ instrumentId: 0 }).firstPage();
      expectTypeOf(page.items).toEqualTypeOf<PerpsAccountFill[]>();
      for (const fill of page.items) {
        expectTypeOf(fill.adl).toEqualTypeOf<boolean>();
        expectTypeOf(fill.liquidationDetails).toEqualTypeOf<
          PerpsLiquidationDetails | undefined
        >();
        if (fill.liquidationDetails) {
          expectTypeOf(
            fill.liquidationDetails.mark,
          ).toEqualTypeOf<DecimalString>();
          expectTypeOf(
            fill.liquidationDetails.method,
          ).toEqualTypeOf<PerpsLiquidationMethod>();
          expectTypeOf(fill.liquidationDetails.liquidatedUser).toEqualTypeOf<
            string | undefined
          >();
        }
      }
      for await (const event of session) {
        if (event.type === 'fill') {
          for (const fill of event.payload) {
            expectTypeOf(fill.adl).toEqualTypeOf<boolean>();
            expectTypeOf(fill.liquidationDetails).toEqualTypeOf<
              PerpsLiquidationDetails | undefined
            >();
          }
        }
      }
      // @ts-expect-error Instrument filters accept integer identifiers, not strings.
      session.listFills({ instrumentId: '1' });
    }
    void read;
  });
});

describe('session builder consent', () => {
  it('requires an explicit maximum and keeps versions internal', () => {
    function approve(session: PerpsSession) {
      void session.approveBuilderFee({
        builderAddress: '0x1111111111111111111111111111111111111111',
        maxFeeRate: '0.0003',
      });
      void session.approveBuilderFee({ maxFeeRate: '0.0005' });
      // @ts-expect-error Consent requires an explicit maximum.
      void session.approveBuilderFee();
      // @ts-expect-error Selecting a builder does not specify an approved maximum.
      void session.approveBuilderFee({
        builderAddress: '0x1111111111111111111111111111111111111111',
      });
      void session.revokeBuilderFee();
    }
    void approve;
    expectTypeOf<ApprovePerpsBuilderFeeRequest>().not.toHaveProperty(
      'approvalVersion',
    );
  });

  it('accepts an address selector and receipts option on creation and resume', () => {
    const create: CreatePerpsSessionRequest = {
      builderAttribution: '0x1111111111111111111111111111111111111111',
      includeBuilderFills: true,
    };
    function resume(credentials: PerpsCredentials): ResumePerpsSessionRequest {
      expectTypeOf(credentials.expiresAt).toEqualTypeOf<IsoDateTimeString>();
      return { ...create, credentials };
    }
    expectTypeOf(create.expiresIn).toEqualTypeOf<number | undefined>();
    expectTypeOf(create).toExtend<OpenPerpsSessionRequest>();
    expectTypeOf(resume).returns.toExtend<OpenPerpsSessionRequest>();
    expectTypeOf<SecureClientOptions>().not.toHaveProperty(
      'perpsBuilderAttribution',
    );
  });
});

describe('FetchPerpsInstrumentsRequest', () => {
  it('accepts pre-IPO and future category strings alongside the known enum', () => {
    const known: FetchPerpsInstrumentsRequest = {
      category: PerpsKnownInstrumentCategory.PreIpo,
    };
    const future: FetchPerpsInstrumentsRequest = {
      category: 'future_category',
    };
    void known;
    void future;
  });

  it('allows current instrument filters', () => {
    const request: FetchPerpsInstrumentsRequest = {
      category: PerpsKnownInstrumentCategory.Crypto,
      instrumentId: 1,
    };
    void request;
  });

  it('does not expose instrument type filtering', () => {
    const request: FetchPerpsInstrumentsRequest = {
      category: PerpsKnownInstrumentCategory.Crypto,
      // @ts-expect-error instrument type has no meaningful public filter today.
      instrumentType: 'perpetual',
    };
    void request;
  });
});

describe('public Perps exports', () => {
  it('preserves resilient category types through public client reads', () => {
    async function checkCategories(client: PublicClient) {
      await client.fetchPerpsInstruments({
        category: PerpsKnownInstrumentCategory.PreIpo,
      });
      const instruments = await client.fetchPerpsInstruments({
        category: 'future_category',
      });
      const fees = await client.fetchPerpsFees();
      for (const instrument of instruments) {
        expectTypeOf(
          instrument.category,
        ).toEqualTypeOf<PerpsInstrumentCategory>();
      }
      for (const fee of fees) {
        expectTypeOf(fee.category).toEqualTypeOf<PerpsInstrumentCategory>();
      }
    }
    void checkCategories;
  });

  it('exports Perps request types from the root entry point', () => {
    expectTypeOf<RootFetchPerpsInstrumentsRequest>().toEqualTypeOf<FetchPerpsInstrumentsRequest>();
    expectTypeOf<FetchPerpsTickerRequest>().toEqualTypeOf<{
      instrumentId: number;
    }>();

    type RootPerpsRequests = [
      FetchPerpsTickersRequest,
      FetchPerpsBookRequest,
      ListPerpsCandlesRequest,
      ListPerpsFundingHistoryRequest,
      ListPerpsTradesRequest,
      DepositToPerpsRequest,
      OpenPerpsSessionRequest,
      RevokePerpsCredentialsRequest,
      WithdrawFromPerpsRequest,
      FetchPerpsAccountConfigRequest,
      FetchPerpsOpenOrdersRequest,
      FetchPerpsOrdersRequest,
      ListPerpsFillsRequest,
      ListPerpsFundingPaymentsRequest,
      ListPerpsInternalTransfersRequest,
      ListPerpsDepositsRequest,
      ListPerpsWithdrawalsRequest,
      ListPerpsEquityHistoryRequest,
      ListPerpsPnlHistoryRequest,
      PlacePerpsOrderRequest,
      PlacePerpsOrderWithTpSlRequest,
      PostPerpsOrdersRequest,
      PlacePerpsPositionTpSlRequest,
      CancelAllPerpsOrdersRequest,
      CancelPerpsOrderRequest,
      CancelPerpsOrdersRequest,
      PerpsCancelOptions,
      PerpsCancelRetryOptions,
      UpdatePerpsLeverageRequest,
      UpdatePerpsMarginRequest,
    ];

    expectTypeOf<RootPerpsRequests>().toEqualTypeOf<RootPerpsRequests>();
  });

  it('exports Perps error helpers from the root entry point', () => {
    type RootPerpsSessionErrors = [
      PerpsSessionAccountError,
      PerpsSessionLifecycleError,
      PerpsSessionTradingError,
    ];

    expectTypeOf<RootPerpsSessionErrors>().toEqualTypeOf<RootPerpsSessionErrors>();
    void FetchPerpsTickerError;
    void UpdatePerpsMarginError;
  });

  it('omits the legacy collateral write from secure clients', () => {
    expectTypeOf<SecurePerpsActions>().not.toHaveProperty(
      'transferPerpsCollateral',
    );
  });

  it('exposes normalized internal-transfer history on Perps sessions', () => {
    const session = {} as import('../index').PerpsSession;

    expectTypeOf(session.listInternalTransfers).returns.toMatchTypeOf<
      import('../index').Paginated<PerpsInternalTransfer[]>
    >();
  });

  it('narrows ADL notifications from session history and events', async () => {
    const session = {} as PerpsSession;
    const page = await session.listNotifications().firstPage();
    for (const entry of page.items) {
      if (entry.notification.type === 'position_deleveraged') {
        expectTypeOf(
          entry.notification,
        ).toEqualTypeOf<PerpsPositionDeleveragedNotification>();
      }
    }
    for await (const event of session) {
      if (
        event.type === 'notification' &&
        event.payload.type === 'position_deleveraged'
      ) {
        expectTypeOf(
          event.payload,
        ).toEqualTypeOf<PerpsPositionDeleveragedNotification>();
      }
    }
  });

  it('exports known cancel rejections and narrows rejected results', () => {
    const result = undefined as unknown as PerpsCancelOrderResult;

    if (result.status === 'err') {
      expectTypeOf(result.error).toEqualTypeOf<PerpsCancelOrderErrorCode>();
    } else {
      expectTypeOf(result.error).toEqualTypeOf<undefined>();
    }
    void PerpsKnownCancelOrderErrorCode.OrderInFlight;
  });

  it('exposes retry failures with typed historical results for reconciliation', () => {
    const error = new PerpsCancelRetryError('Retry failed', {
      results: [],
      pendingIndexes: [],
      cause: new Error('Connection lost'),
    });

    expectTypeOf(error.results).toEqualTypeOf<
      readonly PerpsCancelOrderResult[]
    >();
    expectTypeOf(error.pendingIndexes).toEqualTypeOf<readonly number[]>();
    expectTypeOf(error.cause).toEqualTypeOf<unknown>();
    expectTypeOf<
      Extract<PerpsSessionTradingError, PerpsCancelRetryError>
    >().toEqualTypeOf<PerpsCancelRetryError>();
  });
});

import type {
  CreatePerpsTwapRequest,
  PausePerpsTwapRequest,
  PerpsTwap,
  PerpsTwapAccepted,
} from '../index';

it('exposes authenticated TWAP session calls and public models', () => {
  expectTypeOf<PerpsSession>()
    .toHaveProperty('createTwap')
    .toEqualTypeOf<
      (request: CreatePerpsTwapRequest) => Promise<PerpsTwapAccepted>
    >();
  expectTypeOf<PerpsSession>()
    .toHaveProperty('fetchTwaps')
    .toEqualTypeOf<() => Promise<PerpsTwap[]>>();
  expectTypeOf<PerpsSession>()
    .toHaveProperty('pauseTwap')
    .toEqualTypeOf<(request: PausePerpsTwapRequest) => Promise<void>>();
});

describe('instrument retirement metadata', () => {
  it('exposes canonical metadata through the public client read', () => {
    async function read(client: PublicPerpsActions) {
      const instruments = await client.fetchPerpsInstruments();
      for (const instrument of instruments) {
        expectTypeOf(
          instrument.uiLiveTime,
        ).toEqualTypeOf<EpochMilliseconds | null>();
        expectTypeOf(instrument.logo).toEqualTypeOf<
          { light: string; dark: string } | undefined
        >();
        expectTypeOf(instrument.closeOnly).toEqualTypeOf<boolean>();
        expectTypeOf(instrument.displaySymbol).toEqualTypeOf<
          string | undefined
        >();
        expectTypeOf(instrument.settlement).toEqualTypeOf<
          PerpsInstrumentSettlement | undefined
        >();
        if (instrument.settlement) {
          expectTypeOf(
            instrument.settlement.sequence,
          ).toEqualTypeOf<BigIntString>();
          expectTypeOf(
            instrument.settlement.timestamp,
          ).toEqualTypeOf<EpochMilliseconds>();
          expectTypeOf(
            instrument.settlement.price,
          ).toEqualTypeOf<DecimalString>();
          expectTypeOf(
            instrument.settlement.insuranceDebit,
          ).toEqualTypeOf<DecimalString>();
        }
      }
    }
    void read;
  });
});

import type {
  CancelPerpsChaseRequest,
  CreatePerpsChaseRequest,
  PerpsChase,
  PerpsChaseAccepted,
  PerpsChaseId,
  PerpsOrder,
} from '../index';

it('exposes chase lifecycle on the authenticated session with canonical models', () => {
  expectTypeOf<PerpsSession>()
    .toHaveProperty('createChase')
    .toEqualTypeOf<
      (request: CreatePerpsChaseRequest) => Promise<PerpsChaseAccepted>
    >();
  expectTypeOf<PerpsSession>()
    .toHaveProperty('fetchChases')
    .toEqualTypeOf<() => Promise<PerpsChase[]>>();
  expectTypeOf<PerpsSession>()
    .toHaveProperty('cancelChase')
    .toEqualTypeOf<(request: CancelPerpsChaseRequest) => Promise<void>>();
  expectTypeOf<PerpsOrder>()
    .toHaveProperty('chaseId')
    .toEqualTypeOf<PerpsChaseId | undefined>();
});
