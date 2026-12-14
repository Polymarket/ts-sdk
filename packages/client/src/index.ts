import type { ServiceClient as ServiceClientInstance } from './ServiceClient';

export type * from '@polymarket/bindings';
export {
  CommentParentEntityType,
  OrderSide,
  OrderType,
} from '@polymarket/bindings';
export type * from '@polymarket/bindings/clob';
export {
  AssetType,
  NotificationType,
  OrderPostStatus,
  OrderResponseErrorCode,
  RewardMarketSort,
  SignatureType,
} from '@polymarket/bindings/clob';
export type * from '@polymarket/bindings/data';
export { ActivityType, TokenModule } from '@polymarket/bindings/data';
export type * from '@polymarket/bindings/gamma';
export {
  ComboKnownStatus,
  MarketInstrumentKind,
  MarketResolutionStatus,
  ProtocolVersion,
  TeamOrdering,
  WalletType,
} from '@polymarket/bindings/gamma';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type * from '@polymarket/bindings/perps';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export {
  PerpsDepositStatus,
  PerpsInstrumentType,
  PerpsInternalTransferDirection,
  PerpsKlineInterval,
  PerpsKnownCancelOrderErrorCode,
  PerpsKnownInstrumentCategory,
  PerpsKnownInternalTransferType,
  PerpsKnownWithdrawalStatus,
  PerpsLiquidationMethod,
  PerpsLiquidityRole,
  PerpsMarginType,
  PerpsNotificationOrderType,
  PerpsNotificationType,
  PerpsOrderStatus,
  PerpsPositionSnapshotMarkerKind,
  PerpsPositionSnapshotStatus,
  PerpsSide,
  PerpsSortDirection,
  PerpsTimeInForce,
} from '@polymarket/bindings/perps';
export type { DirectionalEventId } from '@polymarket/bindings/protocol';
export type * from '@polymarket/bindings/relayer';
export * from './abis';
export { SearchSort } from './actions/search';
export type {
  RelayerApiKeyConfig,
  RemoteBuilderSigningConfig,
} from './authorization';
export { relayerApiKey, remoteBuilderSigning } from './authorization';
export type * from './clients';
export {
  CreateSecureClientError,
  createPublicClient,
  createSecureClient,
  SetupGaslessWalletError,
} from './clients';
export * from './decorators';
export * from './environments';
export * from './errors';
export * from './hmac';
export type * from './pagination';
export type {
  RateLimitBucket,
  RateLimitUpdate,
  RateLimitUpdateListener,
} from './rate-limit';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type { Fetch, RequestOptions } from './request-options';
/**
 * Service client returned by the experimental `predictions` getter.
 *
 * @experimental For the polymarket.com UI. External consumers should not adopt this API. Breaking changes may occur in any release, including patch releases.
 */
export type ServiceClient = ServiceClientInstance;
/** @experimental See {@link ServiceClient}. */
export type {
  ServiceClientDeleteOptions,
  ServiceClientGetOptions,
  ServiceClientJsonResponseOptions,
  ServiceClientNonJsonResponseOptions,
  ServiceClientNonJsonResponseType,
  ServiceClientPatchOptions,
  ServiceClientPostOptions,
  ServiceClientRequestOptions,
  ServiceClientResponse,
  ServiceClientResponseOptions,
  ServiceClientResponseType,
} from './ServiceClient';
export { ServiceClientRequestError } from './ServiceClient';
export * from './types';
export { type AccountIdentity, SignerType } from './wallet';
export {
  type BookSnapshotInput,
  type BookSyncResult,
  type BookSyncResyncReason,
  MarketBookSync,
  type PriceChangeInput,
} from './websockets/clob/book-sync';
