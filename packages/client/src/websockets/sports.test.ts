import { ws } from 'msw';
import { setupServer } from 'msw/node';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { production } from '../environments';
import { SportsWebSocketManager } from './sports';
import {
  captureConnection,
  expectDropsUnknownFrame,
  waitForNextEvent,
} from './testing';

const sports = ws.link(production.sports.ws);
const server = setupServer();
const manager = new SportsWebSocketManager({
  url: production.sports.ws,
});

describe('SportsWebSocketManager', () => {
  beforeAll(() => {
    server.listen({ onUnhandledRequest: 'bypass' });
  });

  afterEach(async () => {
    await manager.close();
    server.resetHandlers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    server.close();
  });

  it('responds to ping heartbeats', async () => {
    const frames: string[] = [];

    server.use(
      sports.addEventListener('connection', ({ client }) => {
        client.addEventListener('message', (event) => {
          frames.push(String(event.data));
        });
        client.send('ping');
      }),
    );

    await manager.subscribe({ topic: 'sports' });

    await vi.waitFor(() => {
      expect(frames).toContain('pong');
    });
  });

  it('fans out events to active subscriptions', async () => {
    const connection = captureConnection(server, sports);

    const firstHandle = await manager.subscribe({ topic: 'sports' });
    const secondHandle = await manager.subscribe({ topic: 'sports' });
    const firstNext = waitForNextEvent(firstHandle);
    const secondNext = waitForNextEvent(secondHandle);

    await connection.send({
      ended: false,
      gameId: 123,
      leagueAbbreviation: 'NBA',
      live: true,
      score: '0-0',
      status: 'inprogress',
    });

    await expect(firstNext).resolves.toMatchObject({
      done: false,
      value: {
        payload: { gameId: 123, leagueAbbreviation: 'NBA' },
        topic: 'sports',
        type: 'sport_result',
      },
    });
    await expect(secondNext).resolves.toMatchObject({
      done: false,
      value: {
        payload: { gameId: 123, leagueAbbreviation: 'NBA' },
        topic: 'sports',
        type: 'sport_result',
      },
    });
  });

  it.each([
    {
      name: 'live ITF scores',
      frame: {
        slug: 'itf-loutit1-falck1-2026-12-09',
        leagueAbbreviation: 'tennis-itf',
        live: true,
        ended: false,
        period: 'S1',
        score: '3-5',
        liveState: {
          sport: 'tennis',
          tennis: {
            homePoints: '15',
            awayPoints: '40',
            serving: 'away',
            tiebreak: false,
          },
        },
      },
    },
    {
      name: 'an ITF update before the score is available',
      frame: {
        slug: 'itf-loutit1-falck1-2026-12-09',
        leagueAbbreviation: 'tennis-itf',
        live: true,
        ended: false,
      },
    },
  ])('delivers $name without a numeric game ID', async ({ frame }) => {
    const connection = captureConnection(server, sports);
    const handle = await manager.subscribe({ topic: 'sports' });
    const next = waitForNextEvent(handle);

    await connection.send(frame);

    await expect(next).resolves.toMatchObject({
      done: false,
      value: { topic: 'sports', type: 'sport_result', payload: frame },
    });
  });

  it.each([
    ['unknown', { event: 'future_event', payload: 'new' }],
    ['incomplete numeric', { gameId: 123, slug: 'lakers-vs-celtics' }],
  ])('drops %s frames without closing the shared socket', async (_, unknownFrame) => {
    await expectDropsUnknownFrame({
      expectedEvent: { topic: 'sports', type: 'sport_result' },
      link: sports,
      server,
      subscribe: async () => {
        const observedManager = new SportsWebSocketManager({
          url: production.sports.ws,
        });
        const events = await observedManager.subscribe({ topic: 'sports' });
        return { close: () => observedManager.close(), events };
      },
      unknownFrame,
      validFrame: {
        ended: false,
        gameId: 123,
        leagueAbbreviation: 'NBA',
        live: true,
        score: '0-0',
        status: 'inprogress',
      },
    });
  });

  it('reconnects active subscriptions after an unexpected close', {
    timeout: 5_000,
  }, async () => {
    const connections: { close: () => void }[] = [];

    server.use(
      sports.addEventListener('connection', ({ client }) => {
        connections.push(client);
      }),
    );

    vi.useFakeTimers();

    await manager.subscribe({ topic: 'sports' });

    await vi.waitFor(() => {
      expect(connections).toHaveLength(1);
    });

    connections[0]?.close();
    await vi.advanceTimersToNextTimer();

    await vi.waitFor(() => {
      expect(connections).toHaveLength(2);
    });
  });
});
