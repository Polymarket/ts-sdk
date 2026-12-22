import { ws } from 'msw';
import { setupServer } from 'msw/node';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { production } from '../../environments';
import { PerpsSessionManager } from './manager';
import { credential, mockAccountSocket, owner } from './retail-test-fixture';

const orderWs = 'wss://orders.example/v1/orders/ws';
const perps = ws.link(orderWs);
const server = setupServer();

describe('PerpsSessionManager', () => {
  beforeAll(() => {
    server.listen({ onUnhandledRequest: 'bypass' });
  });

  beforeEach(() => {
    mockAccountSocket(server);
    mockSuccessfulSession();
  });

  afterEach(() => {
    server.resetHandlers();
  });

  afterAll(() => {
    server.close();
  });

  it('connects sessions through the manager lifecycle', async () => {
    const manager = new PerpsSessionManager({
      restUrl: production.perps.rest,
      accountWs: production.perps.accountWs,
      orderWs,
      owner,
    });
    const session = await manager.connect(credential);

    expect(session.credentials).toBe(credential.credentials);

    await manager.shutdown();
    expect(session.closed).toBe(true);
  });

  it('closes sessions that finish connecting after manager close starts', async () => {
    server.resetHandlers();
    mockAccountSocket(server);
    const connection = mockDelayedAuthSession();
    const manager = new PerpsSessionManager({
      restUrl: production.perps.rest,
      accountWs: production.perps.accountWs,
      orderWs,
      owner,
    });

    const connect = manager.connect(credential);
    await connection.waitForAuthFrame;
    const shutdown = manager.shutdown();

    await expect(manager.connect(credential)).rejects.toThrow(
      'Perps session manager has been shut down.',
    );
    connection.resolveAuth();

    await expect(connect).rejects.toThrow();
    await shutdown;
    expect(connection.closeCount()).toBeGreaterThan(0);
  });

  it('rejects new sessions after manager close finishes', async () => {
    const manager = new PerpsSessionManager({
      restUrl: production.perps.rest,
      accountWs: production.perps.accountWs,
      orderWs,
      owner,
    });

    await manager.shutdown();

    await expect(manager.connect(credential)).rejects.toThrow(
      'Perps session manager has been shut down.',
    );
  });
});

function mockSuccessfulSession(): void {
  server.use(
    perps.addEventListener('connection', ({ client }) => {
      client.addEventListener('message', (event) => {
        const frame = JSON.parse(String(event.data));
        const data =
          frame.req === 'sub' ? [{ status: 'ok' }] : { status: 'ok' };
        client.send(
          JSON.stringify({
            id: frame.id,
            data,
          }),
        );
      });
    }),
  );
}

function mockDelayedAuthSession(): {
  closeCount: () => number;
  resolveAuth: () => void;
  waitForAuthFrame: Promise<void>;
} {
  let closeCount = 0;
  let resolveAuth!: () => void;
  let authFrameReceived!: () => void;
  const waitForAuthFrame = new Promise<void>((resolve) => {
    authFrameReceived = resolve;
  });
  const waitForAuthResolution = new Promise<void>((resolve) => {
    resolveAuth = resolve;
  });

  server.use(
    perps.addEventListener('connection', ({ client }) => {
      client.addEventListener('close', () => {
        closeCount += 1;
      });

      client.addEventListener('message', (event) => {
        const frame = JSON.parse(String(event.data));

        if (frame.op?.type === 'auth') {
          authFrameReceived();
          void waitForAuthResolution.then(() => {
            client.send(
              JSON.stringify({
                id: frame.id,
                data: { status: 'ok' },
              }),
            );
          });
          return;
        }

        const data =
          frame.req === 'sub' ? [{ status: 'ok' }] : { status: 'ok' };
        client.send(
          JSON.stringify({
            id: frame.id,
            data,
          }),
        );
      });
    }),
  );

  return {
    closeCount: () => closeCount,
    resolveAuth,
    waitForAuthFrame,
  };
}
