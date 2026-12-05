import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { matchesBearer } from '../src/auth';
import { createHarness, type Harness, quietConsole, remoteCall } from './helpers';

const SECRET = 'Zk3pQ9vLm2XcT7bRw5HnY8dA';

let restore: () => void;
beforeEach(() => {
  restore = quietConsole();
});
afterEach(() => restore());

async function harnessWithCounter(env: Record<string, string>) {
  const h = await createHarness(env);
  const counter = { ticks: 0 };
  h.app.tick = async () => {
    counter.ticks++;
  };
  return { h, counter };
}

const tick = (h: Harness, headers: Record<string, string> = {}, method = 'GET', path = '/api/cron/tick') => h.call(method, path, undefined, headers);

describe('the cron route', () => {
  test('a request without an Authorization header is refused and runs no tick', async () => {
    const { h, counter } = await harnessWithCounter({ CRON_SECRET: SECRET });
    const res = await tick(h);
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'Unauthorized.' });
    assert.equal(counter.ticks, 0);
  });

  test('a wrong secret is refused', async () => {
    const { h, counter } = await harnessWithCounter({ CRON_SECRET: SECRET });
    assert.equal((await tick(h, { authorization: 'Bearer not-the-secret-at-all-1234' })).status, 401);
    assert.equal((await tick(h, { authorization: `Bearer ${SECRET}x` })).status, 401);
    assert.equal((await tick(h, { authorization: `Bearer ${SECRET.slice(0, -1)}` })).status, 401);
    assert.equal(counter.ticks, 0);
  });

  test('the secret without the Bearer word, with another scheme or in the address is refused', async () => {
    const { h, counter } = await harnessWithCounter({ CRON_SECRET: SECRET });
    assert.equal((await tick(h, { authorization: SECRET })).status, 401);
    assert.equal((await tick(h, { authorization: `Basic ${SECRET}` })).status, 401);
    assert.equal((await tick(h, { authorization: `bearer ${SECRET}` })).status, 401);
    assert.equal((await tick(h, {}, 'GET', `/api/cron/tick?secret=${SECRET}`)).status, 401);
    assert.equal(counter.ticks, 0);
  });

  test('without a configured secret every request is refused, even one that sends an empty secret', async () => {
    const { h, counter } = await harnessWithCounter({});
    assert.equal((await tick(h)).status, 401);
    assert.equal((await tick(h, { authorization: 'Bearer ' })).status, 401);
    assert.equal((await tick(h, { authorization: 'Bearer' })).status, 401);
    assert.equal((await tick(h, { authorization: 'Bearer undefined' })).status, 401);
    assert.equal(counter.ticks, 0);
  });

  test('the right secret runs the tick once and answers a small result', async () => {
    const { h, counter } = await harnessWithCounter({ CRON_SECRET: SECRET });
    const res = await tick(h, { authorization: `Bearer ${SECRET}` });
    assert.equal(res.status, 200);
    assert.equal(counter.ticks, 1);
    assert.equal(res.body.ok, true);
    assert.equal(typeof res.body.durationMs, 'number');
    assert.ok(!Number.isNaN(Date.parse(res.body.tickedAt)));
    assert.deepEqual(Object.keys(res.body).sort(), ['durationMs', 'ok', 'tickedAt']);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('only GET reaches the route', async () => {
    const { h, counter } = await harnessWithCounter({ CRON_SECRET: SECRET });
    const headers = { authorization: `Bearer ${SECRET}` };
    assert.equal((await tick(h, headers, 'POST')).status, 404);
    assert.equal((await tick(h, headers, 'DELETE')).status, 404);
    assert.equal(counter.ticks, 0);
  });

  test('a trailing slash reaches the same route', async () => {
    const { h, counter } = await harnessWithCounter({ CRON_SECRET: SECRET });
    assert.equal((await tick(h, { authorization: `Bearer ${SECRET}` }, 'GET', '/api/cron/tick/')).status, 200);
    assert.equal(counter.ticks, 1);
  });

  test('a signed in admin cookie does not replace the secret', async () => {
    const { h, counter } = await harnessWithCounter({ CRON_SECRET: SECRET, ADMIN_PASSWORD: 'a long enough password' });
    const cookie = await h.login();
    assert.equal((await tick(h, { cookie })).status, 401);
    assert.equal(counter.ticks, 0);
  });

  test('the real tick settles a call that no webhook reported, and the text-back follows', async () => {
    const h = await createHarness({ CRON_SECRET: SECRET });
    const callId = h.newCallId();
    const start = Date.now();
    h.at(new Date(start));
    await h.question({ callId });
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER' }));

    h.at(new Date(start + 120_000));
    const res = await tick(h, { authorization: `Bearer ${SECRET}` });
    assert.equal(res.status, 200);
    await h.settle();
    assert.equal((await h.store.getCall(callId))?.state, 'missed');
    assert.equal(h.sent.sends.length, 1);
    assert.equal(h.sent.sends[0]?.request.idempotencyKey, `missed-call-${callId}`);
  });

  test('a second request while a tick runs joins it and the work runs once', async () => {
    const h = await createHarness({ CRON_SECRET: SECRET });
    const callId = h.newCallId();
    const start = Date.now();
    h.at(new Date(start));
    await h.question({ callId });
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER' }));
    h.at(new Date(start + 120_000));
    const headers = { authorization: `Bearer ${SECRET}` };
    const [a, b] = await Promise.all([tick(h, headers), tick(h, headers)]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    await h.settle();
    assert.equal(h.sent.callLookups.length, 1);
    assert.equal(h.sent.sends.length, 1);
  });
});

describe('matchesBearer', () => {
  test('accepts only the exact Bearer value', () => {
    assert.equal(matchesBearer(`Bearer ${SECRET}`, SECRET), true);
    assert.equal(matchesBearer(`Bearer ${SECRET} `, SECRET), false);
    assert.equal(matchesBearer(` Bearer ${SECRET}`, SECRET), false);
    assert.equal(matchesBearer(SECRET, SECRET), false);
    assert.equal(matchesBearer(null, SECRET), false);
    assert.equal(matchesBearer(undefined, SECRET), false);
    assert.equal(matchesBearer('', SECRET), false);
  });

  test('never accepts anything when the secret is empty', () => {
    assert.equal(matchesBearer('Bearer ', ''), false);
    assert.equal(matchesBearer('', ''), false);
    assert.equal(matchesBearer(null, ''), false);
  });
});
