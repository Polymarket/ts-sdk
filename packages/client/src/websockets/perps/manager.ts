import type { EvmAddress } from '@polymarket/types';
import type { PerpsBuilderFeeApprover } from '../../actions/perps/builders';
import { TransportError, UserInputError } from '../../errors';
import type { Fetch } from '../../request-options';
import type { PerpsBuilderTermsInput } from './actions/builder-terms';
import type { RetailCredential } from './retail-credentials';
import { type MarketMakerOptions, PerpsSession } from './session';

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsSessionManagerOptions = {
  fetch?: Fetch;
  headers?: Record<string, string>;
  restUrl: string;
  accountWs: string;
  orderWs?: string;
  owner: EvmAddress;
};

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export class PerpsSessionManager {
  readonly #fetch: Fetch | undefined;
  readonly #headers: Record<string, string> | undefined;
  readonly #restUrl: string;
  readonly #accountWs: string;
  readonly #orderWs: string | undefined;
  readonly #owner: EvmAddress;
  readonly #sessions = new Set<PerpsSession>();
  readonly #connectingSessions = new Set<PerpsSession>();
  readonly #connecting = new Set<Promise<PerpsSession>>();
  #hasShutdown = false;

  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  constructor(options: PerpsSessionManagerOptions) {
    this.#fetch = options.fetch;
    this.#headers = options.headers;
    this.#restUrl = options.restUrl;
    this.#accountWs = options.accountWs;
    this.#orderWs = options.orderWs;
    this.#owner = options.owner;
  }

  /**
   * Connects credentials with an optional builder for new orders.
   * Builder defaults belong to this session, not the credentials.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  connect(
    credential: RetailCredential,
    builderAttribution?: string | PerpsBuilderTermsInput,
    approveBuilderFee?: PerpsBuilderFeeApprover,
    includeBuilderFills?: boolean,
    marketMaker?: MarketMakerOptions,
  ): Promise<PerpsSession> {
    if (this.#hasShutdown) {
      return Promise.reject(
        new TransportError('Perps session manager has been shut down.'),
      );
    }

    if (!this.#orderWs) {
      return Promise.reject(
        new UserInputError('Configure perps.orderWs to open a Perps session.'),
      );
    }

    const session = new PerpsSession({
      builderAttribution,
      approveBuilderFee,
      includeBuilderFills,
      marketMaker,
      credential,
      fetch: this.#fetch,
      headers: this.#headers,
      onClose: (closedSession) => this.#clearSession(closedSession),
      restUrl: this.#restUrl,
      accountWs: this.#accountWs,
      orderWs: this.#orderWs,
      owner: this.#owner,
    });
    this.#connectingSessions.add(session);

    let connecting!: Promise<PerpsSession>;
    connecting = (async () => {
      try {
        await session.connect();
        if (this.#hasShutdown) {
          await session.close();
          throw new TransportError('Perps session manager has been shut down.');
        }
        this.#sessions.add(session);
        return session;
      } catch (error) {
        await session.close();
        throw error;
      } finally {
        this.#connecting.delete(connecting);
        this.#connectingSessions.delete(session);
      }
    })();

    this.#connecting.add(connecting);
    return connecting;
  }

  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async shutdown(): Promise<void> {
    this.#hasShutdown = true;
    const sessions = Array.from(this.#sessions);
    const connectingSessions = Array.from(this.#connectingSessions);
    const connecting = Array.from(this.#connecting);

    this.#sessions.clear();
    this.#connectingSessions.clear();
    this.#connecting.clear();

    await Promise.allSettled([
      ...sessions.map((session) => session.close()),
      ...connectingSessions.map((session) => session.close()),
      ...connecting.map((promise) => promise.catch(() => undefined)),
    ]).then(() => undefined);
  }

  #clearSession(session: PerpsSession): void {
    this.#sessions.delete(session);
    this.#connectingSessions.delete(session);
  }
}
