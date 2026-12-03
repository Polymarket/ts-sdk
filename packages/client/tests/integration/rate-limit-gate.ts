/**
 * Test-only rate-limit gate for live wallet writes.
 *
 * The live suite sends every gasless transaction and session-key change from
 * one shared test wallet, so a full run outpaces the API's write rate limit.
 * The SDK retries a rate-limited submission for a few seconds, which is too
 * short for a limit window to reset. This wraps the global `fetch` to wait for
 * the window instead:
 *
 * - It spaces wallet transaction submissions at least {@link MIN_SPACING_MS}
 *   apart, so a full run stays under the per-minute write limit. That limit's
 *   `429` reports no reset time. The last send time is kept in a temporary
 *   file because each test file loads this module again.
 * - Before sending, it waits until the reset time when the last response for
 *   that route reported no requests remaining.
 * - On a `429`, it waits for `Retry-After`, then the reported reset time, then
 *   a growing delay, and resends the same request until the wait would pass
 *   {@link MAX_WAIT_MS}. Then it lets the `429` through and logs the limit the
 *   API reported.
 * - A daily quota refusal goes straight through, because the quota resets at
 *   midnight UTC and no wait within a test run can succeed.
 *
 * Every wait happens inside one SDK request attempt, so {@link MAX_WAIT_MS}
 * stays below the SDK's 30-second attempt timeout. Gasless submissions retry
 * a rate-limited attempt, which gives the gate another wait.
 *
 * A `429` means the API did not accept the request, so resending the same
 * signed payload is safe while its signature is still valid.
 *
 * Installed through `setupFiles`, below any `fetch` spy or `msw` interceptor a
 * test adds, so those still observe exactly one request per submission.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** Routes whose writes share the test wallet's rate limit. */
const GATED_PATHS = [
  '/v1/wallets/transactions',
  '/v1/wallets/session-signers/authorizations',
  '/v1/wallets/session-signers/revocations',
];
/** Routes whose writes are paced, because their limit reports no reset time. */
const PACED_PATHS = ['/v1/wallets/transactions'];
/** Shortest gap between paced writes: about 17 a minute. */
const MIN_SPACING_MS = 3_500;
/** Last paced send time, shared by every test file in a run and across runs. */
const LAST_SEND_FILE = join(
  tmpdir(),
  'polymarket-tests-wallet-transactions-last-send',
);
/** Longest total wait for one request attempt before letting the `429` through. */
const MAX_WAIT_MS = 25_000;
/** First delay when a `429` reports no wait. Doubles on each resend. */
const INITIAL_BACKOFF_MS = 5_000;
/** Longest single delay when a `429` reports no wait. */
const MAX_BACKOFF_MS = 30_000;
/** Slack added to a reported reset time, which has whole-second precision. */
const RESET_SLACK_MS = 1_000;
const INSTALLED = Symbol.for('polymarket.tests.rateLimitGate');

// Epoch milliseconds when each route's exhausted window resets.
const exhaustedUntil = new Map<string, number>();
// Serializes paced sends in this process, so concurrent writes queue up.
let paceQueue: Promise<void> = Promise.resolve();

if (!(INSTALLED in globalThis.fetch)) {
  const gated = gateRateLimitedWrites(globalThis.fetch);
  Object.defineProperty(gated, INSTALLED, { value: true });
  globalThis.fetch = gated;
}

function gateRateLimitedWrites(send: typeof fetch): typeof fetch {
  return async function gatedFetch(input, init) {
    const url = input instanceof Request ? input.url : String(input);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    if (method !== 'POST') return send(input, init);

    const { pathname } = new URL(url);
    const route = GATED_PATHS.find((path) => pathname.endsWith(path));
    if (route === undefined) return send(input, init);
    return sendWithinLimit(send, route, new Request(input, init));
  };
}

async function sendWithinLimit(
  send: typeof fetch,
  route: string,
  request: Request,
): Promise<Response> {
  const deadline = Date.now() + MAX_WAIT_MS;
  // A reset beyond the budget is not worth waiting for; let the API answer.
  const pending = untilReset(route) ?? 0;
  if (pending <= MAX_WAIT_MS) await delay(pending);
  let backoff = INITIAL_BACKOFF_MS;
  for (;;) {
    if (PACED_PATHS.includes(route)) await takePacedTurn();
    const response = await send(request.clone());
    record(route, response);
    if (response.status !== 429) return response;

    if (await isDailyQuotaRefusal(response)) {
      await reportLimit(route, response, 'daily quota spent');
      return response;
    }
    const wait = retryAfter(response) ?? untilReset(route) ?? backoff;
    if (Date.now() + wait > deadline) {
      await reportLimit(
        route,
        response,
        `API asks to wait ${Math.ceil(wait / 1000)}s`,
      );
      return response;
    }
    await delay(wait);
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
  }
}

/** Waits until {@link MIN_SPACING_MS} has passed since the last paced send, then claims the slot. */
function takePacedTurn(): Promise<void> {
  const turn = paceQueue.then(async () => {
    const wait = readLastSend() + MIN_SPACING_MS - Date.now();
    if (wait > 0) await delay(wait);
    writeFileSync(LAST_SEND_FILE, String(Date.now()));
  });
  paceQueue = turn.catch(() => undefined);
  return turn;
}

function readLastSend(): number {
  try {
    const value = Number(readFileSync(LAST_SEND_FILE, 'utf8'));
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** Notes when a route's window is exhausted, from the `Poly-RateLimit-*` headers. */
function record(route: string, response: Response): void {
  const remaining = Number(response.headers.get('poly-ratelimit-remaining'));
  const reset = Number(response.headers.get('poly-ratelimit-reset'));
  const exhausted =
    response.status === 429 ||
    (response.headers.has('poly-ratelimit-remaining') && remaining <= 0);
  if (exhausted && Number.isFinite(reset) && reset > 0)
    exhaustedUntil.set(route, reset * 1000 + RESET_SLACK_MS);
  else exhaustedUntil.delete(route);
}

/** Milliseconds until the route's exhausted window resets, or undefined when no reset is pending. */
function untilReset(route: string): number | undefined {
  const until = exhaustedUntil.get(route);
  if (until === undefined || until <= Date.now()) return undefined;
  return until - Date.now();
}

/** Whether a `429` is the daily submission quota, which names itself in the body. */
async function isDailyQuotaRefusal(response: Response): Promise<boolean> {
  return /quota exceeded/i.test(await response.clone().text());
}

/** Logs the limit the API reported when the gate stops waiting, and which response answered. */
async function reportLimit(
  route: string,
  response: Response,
  reason: string,
): Promise<void> {
  const header = (name: string) => response.headers.get(name) ?? 'absent';
  const body = (await response.clone().text())
    .replace(/\s+/g, ' ')
    .slice(0, 200);
  console.warn(
    `[rate-limit-gate] POST ${route} rate limited, not waiting: ${reason} ` +
      `(Retry-After: ${header('retry-after')}, ` +
      `Poly-RateLimit-Remaining: ${header('poly-ratelimit-remaining')}, ` +
      `Poly-RateLimit-Reset: ${header('poly-ratelimit-reset')}, ` +
      `Poly-RateLimit-Tier: ${header('poly-ratelimit-tier')})\n` +
      `  body: ${body}\n` +
      `  header names: ${[...response.headers.keys()].join(', ')}`,
  );
}

function retryAfter(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
