import { setNonBlockingTimeout } from '@polymarket/types';
import { TransportError, WebSocketKnownCloseCode } from '../../errors';
import { ReconnectScheduler, WebSocketConnection } from '../lifecycle';

type Options = {
  url: string;
  headers?: Record<string, string>;
  protocol?: string;
  onOpen(): void | Promise<void>;
  onMessage(frame: unknown): void;
  onDisconnect(error: Error): void;
  onTerminal?(error: Error): void;
};

// A retail connection is ready only after its application-level handshake succeeds.
export class RetailConnection {
  readonly #socket = new WebSocketConnection({
    connectTimeoutMs: 10000,
    closeTimeoutMs: 1000,
  });
  readonly #reconnect = new ReconnectScheduler();
  #attempt?: Promise<void>;
  #handshake?: { resolve(): void; reject(error: Error): void };
  #ready = false;
  #closed = false;
  constructor(private readonly options: Options) {}

  async connect(): Promise<void> {
    if (this.#closed) throw new TransportError('Perps connection is closed.');
    if (this.#ready) return;
    if (!this.#attempt)
      this.#attempt = this.#open().finally(() => {
        this.#attempt = undefined;
      });
    return this.#attempt;
  }
  get ready(): boolean {
    return this.#ready;
  }

  accept(): void {
    this.#handshake?.resolve();
  }
  refuse(error: Error): void {
    if (this.#handshake) this.#handshake.reject(error);
    else if (this.#ready) void this.#restart(error);
  }

  send(frame: unknown): void {
    if (!this.#socket.send(frame))
      throw new TransportError('Perps connection is unavailable.');
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#ready = false;
    this.#reconnect.stop();
    const error = new TransportError('Perps connection closed.');
    this.#handshake?.reject(error);
    this.options.onDisconnect(error);
    await this.#socket.close();
  }

  async #open(): Promise<void> {
    const handshake = Promise.withResolvers<void>();
    let lost = false;
    this.#handshake = handshake;
    const timer = setNonBlockingTimeout(
      () => handshake.reject(new TransportError('Perps handshake timed out.')),
      10000,
    );
    try {
      await Promise.all([
        handshake.promise,
        this.#socket.connect({
          url: this.options.url,
          headers: this.options.headers,
          protocol: this.options.protocol,
          onOpen: () => {
            try {
              const authentication = this.options.onOpen();
              if (authentication)
                void authentication.then(handshake.resolve, handshake.reject);
            } catch (error) {
              handshake.reject(error);
            }
          },
          onMessage: (frame) => {
            try {
              this.options.onMessage(frame);
            } catch (error) {
              this.refuse(
                error instanceof Error
                  ? error
                  : new TransportError('Invalid Perps frame.'),
              );
            }
          },
          onError: () => {},
          onConnectionLost: (info) => {
            lost = true;
            const error = new TransportError(
              `Perps socket closed (code ${info.code}).`,
            );
            if (
              info.code === WebSocketKnownCloseCode.PolicyViolation &&
              this.options.onTerminal
            ) {
              this.#handshake?.reject(error);
              this.#ready = false;
              this.options.onTerminal(error);
              return;
            }
            if (this.#handshake) this.#handshake.reject(error);
            else if (this.#ready) {
              this.#ready = false;
              this.options.onDisconnect(error);
              if (info.code !== WebSocketKnownCloseCode.PolicyViolation)
                this.#schedule();
            }
          },
        }),
      ]);
      if (this.#closed || lost)
        throw new TransportError('Perps connection closed during handshake.');
      this.#ready = true;
      this.#reconnect.resetBackoff();
    } catch (error) {
      this.options.onDisconnect(
        error instanceof Error
          ? error
          : new TransportError('Perps handshake failed.'),
      );
      await this.#socket.close();
      throw error;
    } finally {
      clearTimeout(timer);
      this.#handshake = undefined;
    }
  }
  async #restart(error: Error): Promise<void> {
    this.#ready = false;
    this.options.onDisconnect(error);
    await this.#socket.close();
    this.#schedule();
  }
  #schedule(): void {
    this.#reconnect.schedule({
      shouldReconnect: () => !this.#closed,
      reconnect: () => this.connect(),
    });
  }
}
