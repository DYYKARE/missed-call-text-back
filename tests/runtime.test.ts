import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { StartupError, createRuntime, startupWarnings } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { handle } from '../src/next-handler';
import { baseEnv, POSTGRES_URL, quietConsole, sign, WEBHOOK_KEY } from './helpers';

const CRON_SECRET = 'Zk3pQ9vLm2XcT7bRw5HnY8dA';
const REQUEST_CONTEXT = Symbol.for('@vercel/request-context');
const globals = globalThis as unknown as Record<symbol | string, unknown>;

let restore: () => void;
let saved: NodeJS.ProcessEnv;
beforeEach(() => {
  restore = quietConsole();
  saved = { ...process.env };
});
afterEach(() => {
  restore();
  process.env = saved;
});

describe('runtime start', () => {
  test('on Vercel without a database and a cron secret the start fails with a plain list of what to add', async () => {
    process.env = { ...baseEnv(), VERCEL: '1', PATH: process.env.PATH ?? '' };
    await assert.rejects(
      createRuntime(),
      (err: unknown) =>
        err instanceof StartupError && /No Postgres database is set\. Vercel keeps no files between requests/.test(err.message) && /Storage tab/.test(err.message) && /CRON_SECRET is not set/.test(err.message) && !/Render or Docker/.test(err.message),
    );
  });

  test('on Vercel an unreachable database is explained without a stack trace', async () => {
    process.env = { ...baseEnv(), VERCEL: '1', CRON_SECRET, POSTGRES_URL: 'postgres://tester:secret-password@127.0.0.1:1/calls', PATH: process.env.PATH ?? '' };
    await assert.rejects(createRuntime(), (err: unknown) => err instanceof StartupError && /^Cannot open the database at the Postgres URL: /.test(err.message) && !/secret-password/.test(err.message));
  });

  test('a start that fails is answered by the app with a plain 503 and the reason, not an empty 500', async () => {
    process.env = { ...baseEnv(), VERCEL: '1', PATH: process.env.PATH ?? '' };
    globals.__missedCallRuntime = undefined;
    const res = await handle(new Request('http://localhost/voice/callback', { method: 'POST', body: '{}' }));
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /Cannot start, fix the configuration/);
    assert.match(body.error, /No Postgres database is set/);
    assert.equal(globals.__missedCallRuntime, undefined, 'a failed start is not remembered, so the next request tries again');
  });

  for (const variable of ['POSTGRES_URL', 'POSTGRES_URL_NON_POOLING', 'DATABASE_URL']) {
    test(`on Vercel the app starts on Postgres from ${variable}, hands background work to waitUntil and runs the cron route`, { skip: !POSTGRES_URL }, async () => {
      process.env = { ...baseEnv(), VERCEL: '1', CRON_SECRET, [variable]: POSTGRES_URL, PATH: process.env.PATH ?? '' };
      const handed: Promise<unknown>[] = [];
      globals[REQUEST_CONTEXT] = { get: () => ({ waitUntil: (job: Promise<unknown>) => handed.push(job) }) };
      const runtime = await createRuntime();
      try {
        assert.equal(runtime.config.serverless, true);
        assert.equal(runtime.config.databaseUrl, POSTGRES_URL);

        const denied = await runtime.api(new Request('http://localhost/api/cron/tick'));
        assert.equal(denied.status, 401);
        const ticked = await runtime.api(new Request('http://localhost/api/cron/tick', { headers: { authorization: `Bearer ${CRON_SECRET}` } }));
        assert.equal(ticked.status, 200);
        assert.equal(((await ticked.json()) as { ok: boolean }).ok, true);

        const raw = JSON.stringify({ field: 'other', event: 'other.event', payload: {} });
        const timestamp = Math.floor(Date.now() / 1000);
        const hook = await runtime.api(new Request('http://localhost/webhooks/sent', { method: 'POST', body: raw, headers: { 'webhook-id': `evt-runtime-${variable}`, 'webhook-timestamp': String(timestamp), 'webhook-signature': sign(WEBHOOK_KEY, `evt-runtime-${variable}`, timestamp, raw) } }));
        assert.equal(hook.status, 200);
        assert.equal(handed.length, 1, 'the webhook handed the periodic checks to waitUntil');
        await Promise.all(handed);
        await runtime.app.background.idle();
      } finally {
        delete globals[REQUEST_CONTEXT];
        runtime.stop();
        await runtime.store.close();
      }
    });
  }

  test('a configuration problem stops the start and lists every problem', async () => {
    process.env = { NODE_ENV: 'test', PATH: process.env.PATH ?? '' };
    await assert.rejects(createRuntime(), (err: unknown) => err instanceof StartupError && /SENT_DM_API_KEY is not set/.test(err.message) && /VOICE_NUMBER is not set/.test(err.message) && /BUSINESS_NAME is not set/.test(err.message));
  });

  test('startup warnings name each missing secret and the open admin page', () => {
    const warnings = startupWarnings(loadConfig(baseEnv({ SENT_VOICE_CALLBACK_SECRET: '', SENT_DM_WEBHOOK_SECRET: '', FORWARD_TO: '' })));
    assert.equal(warnings.length, 4);
    assert.match(warnings.join('\n'), /SENT_VOICE_CALLBACK_SECRET/);
    assert.match(warnings.join('\n'), /SENT_DM_WEBHOOK_SECRET/);
    assert.match(warnings.join('\n'), /FORWARD_TO/);
    assert.match(warnings.join('\n'), /ADMIN_PASSWORD is not set/);
  });

  test('a short admin password is called out', () => {
    assert.match(startupWarnings(loadConfig(baseEnv({ ADMIN_PASSWORD: 'short' }))).join('\n'), /shorter than 8/);
  });

  test('a fully configured app has no warnings', () => {
    assert.deepEqual(startupWarnings(loadConfig(baseEnv({ ADMIN_PASSWORD: 'a long enough password' }))), []);
  });
});
