import type { Prettify } from '@polymarket/types';
import type {
  AuthMode,
  BaseClient,
  BasePublicClient,
  BaseSecureClient,
  ClientActions,
} from '../clients';
import {
  accountActions,
  type PublicAccountActions,
  type SecureAccountActions,
} from './account';
import { type AnalyticsActions, analyticsActions } from './analytics';
import { type DataActions, dataActions } from './data';
import { type DiscoveryActions, discoveryActions } from './discovery';
import {
  type PublicPerpsActions,
  perpsActions,
  type SecurePerpsActions,
} from './perps';
import {
  type PublicRewardsActions,
  rewardsActions,
  type SecureRewardsActions,
} from './rewards';
import { rfqActions, type SecureRfqActions } from './rfq';
import { type SessionKeyActions, sessionKeyActions } from './session-keys';
import {
  type PublicSubscriptionsActions,
  type SecureSubscriptionsActions,
  subscriptionsActions,
} from './subscriptions';
import { type SecureTradingActions, tradingActions } from './trading';
import {
  type PublicWalletActions,
  type SecureWalletActions,
  walletActions,
} from './wallet';

export type PublicActions = Prettify<
  DiscoveryActions &
    DataActions &
    AnalyticsActions &
    PublicPerpsActions &
    PublicAccountActions &
    PublicRewardsActions &
    PublicSubscriptionsActions &
    PublicWalletActions
>;

export type SecureActions<Mode extends AuthMode = 'bearer'> = Prettify<
  DiscoveryActions &
    DataActions &
    AnalyticsActions &
    SecurePerpsActions &
    SecureAccountActions &
    SecureRewardsActions &
    SecureRfqActions &
    SessionKeyActions &
    SecureSubscriptionsActions &
    SecureWalletActions<Mode> &
    SecureTradingActions
>;

export function allActions(client: BasePublicClient): PublicActions;
export function allActions<Mode extends AuthMode>(
  client: BaseSecureClient<ClientActions, ClientActions, Mode>,
): SecureActions<Mode>;
export function allActions(
  client: BaseClient,
): PublicActions | SecureActions<AuthMode> {
  if (client.isSecureClient()) {
    return {
      ...accountActions(client),
      ...analyticsActions(client),
      ...dataActions(client),
      ...discoveryActions(client),
      ...perpsActions(client),
      ...rewardsActions(client),
      ...rfqActions(client),
      ...sessionKeyActions(client),
      ...subscriptionsActions(client),
      ...tradingActions(client),
      ...walletActions(client),
    };
  }

  return {
    ...accountActions(client),
    ...analyticsActions(client),
    ...dataActions(client),
    ...discoveryActions(client),
    ...perpsActions(client),
    ...rewardsActions(client),
    ...subscriptionsActions(client),
    ...walletActions(client),
  };
}

export * from './account';
export * from './analytics';
export * from './data';
export * from './discovery';
export * from './perps';
export * from './rewards';
export * from './rfq';
export * from './session-keys';
export * from './subscriptions';
export * from './trading';
export * from './wallet';
