import { PerpsAccountIdSchema } from '@polymarket/bindings/perps';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerpsAccountFeed } from './account-feed';

class TestSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static readonly CLOSING = 2;
  static latest: TestSocket;
  static echo = 'matchbox-push-v0-account';
  readyState = 0;
  protocol = TestSocket.echo;
  readonly send = vi.fn();
  constructor(
    readonly url: string,
    readonly offered: string,
  ) {
    super();
    TestSocket.latest = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
  }
  receive(frame: unknown): void {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(frame) }),
    );
  }
  close(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}
const challenge = {
  type: 'challenge',
  schema: 0,
  plane: '0000000000000001',
  wal_identity: '91',
  seq: '43',
  nonce: '00'.repeat(32),
};
const request = {
  type: 'subscribed',
  schema: 0,
  request_id: 1,
  subscription_id: 'account::7',
  op: 'subscribe',
  generation_id: 'generation',
  cut: { wal_identity: '91', seq: '43' },
  delivery: 'snapshot',
};
function setup() {
  vi.stubGlobal('WebSocket', TestSocket);
  const options = {
    url: 'wss://perps.example/account',
    accountId: PerpsAccountIdSchema.parse(7),
    accountProof: vi.fn(() => 'test-proof'),
    onResync: vi.fn(),
    onPublication: vi.fn(),
    onNotification: vi.fn(),
    onDisconnect: vi.fn(),
  };
  const feed = new PerpsAccountFeed(options);
  return { feed, options };
}
describe('Perps account feed', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    TestSocket.echo = 'matchbox-push-v0-account';
  });
  it('offers the account protocol, authenticates the challenge, and confirms the installation before opening', async () => {
    const { feed, options } = setup();
    const opening = feed.connect();
    await vi.waitFor(() => expect(TestSocket.latest.readyState).toBe(1));
    const socket = TestSocket.latest;
    expect(socket.offered).toBe('matchbox-push-v0-account');
    socket.receive(challenge);
    expect(JSON.parse(socket.send.mock.calls[0]?.[0])).toEqual({
      op: 'subscribe',
      request_id: 1,
      channel: 'account',
      authorization: 'test-proof',
    });
    socket.receive(request);
    await opening;
    const update = {
      type: 'order_lifecycle',
      schema: 0,
      account: 7,
      generation_id: 'generation',
      wal_identity: '91',
      seq: '18446744073709551615',
      delivery: 'changes',
      changes: [
        { family: 'fill', facts: { trade_id: '18446744073709551615' } },
      ],
    };
    socket.receive(update);
    expect(options.onPublication).toHaveBeenCalledWith(update);
    socket.receive({
      type: 'gap',
      schema: 0,
      wal_identity: '91',
      action: 'resubscribe',
    });
    expect(options.onResync).toHaveBeenCalledOnce();
    await feed.close();
  });
  it('refuses a public-only echo before sending a proof', async () => {
    TestSocket.echo = 'matchbox-push-v0';
    const { feed, options } = setup();
    await expect(feed.connect()).rejects.toThrow('negotiate');
    expect(options.accountProof).not.toHaveBeenCalled();
    expect(TestSocket.latest.readyState).toBe(3);
    await feed.close();
  });
});
