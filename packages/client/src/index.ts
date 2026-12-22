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
export type { AuthenticatedServiceClient } from './AuthenticatedServiceClient';
export * from './abis';
export { CommentSort } from './actions/comments';
export { SearchSort } from './actions/search';
export type {
  RelayerApiKeyConfig,
  RemoteBuilderSigningConfig,
  RemotePlatformApiKeyConfig,
} from './authorization';
export {
  RemotePlatformApiKeyError,
  relayerApiKey,
  remoteBuilderSigning,
  remotePlatformApiKey,
} from './authorization';
export type * from './clients';
export {
  BindCredentialsError,
  CreateSecureClientError,
  createPublicClient,
  createSecureClient,
  EndAuthenticationError,
  RefreshCredentialsError,
} from './clients';
export type { ClientCredentials } from './credentials';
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
 * @experimental Use the typed SDK methods for application integrations. This API may change in any release, including patches.
 */
export type ServiceClient = ServiceClientInstance;

export type {
  BearerCredentials,
  OwnershipChallenge,
} from '@polymarket/bindings';
// A separate statement, so that the import organizer does not merge these
// experimental enums into the stable gamma exports above.
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export {
  WalletMigrationKnownBlockerCode,
  WalletMigrationKnownState,
} from '@polymarket/bindings/gamma';
export type {
  CreateOwnershipChallengeRequest,
  LoginRequest,
  MigrateCredentialsRequest,
} from './actions/identity';
export {
  CreateOwnershipChallengeError,
  LoginError,
  MigrateCredentialsError,
} from './actions/identity';
export type { CredentialsChanged } from './credentials';
/** @experimental See {@link ServiceClient}. */
export type {
  ServiceClientDeleteOptions,
  ServiceClientGetOptions,
  ServiceClientJsonResponseOptions,
  ServiceClientNonJsonResponseOptions,
  ServiceClientNonJsonResponseType,
  ServiceClientPatchOptions,
  ServiceClientPostOptions,
  ServiceClientPutOptions,
  ServiceClientRequestOptions,
  ServiceClientResponse,
  ServiceClientResponseOptions,
  ServiceClientResponseType,
} from './ServiceClient';
export { ServiceClientRequestError } from './ServiceClient';
export * from './types';
export { type AccountIdentity, SignerType } from './wallet';
