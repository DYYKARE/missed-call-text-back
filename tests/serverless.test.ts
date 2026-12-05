import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { type App, createApp } from '../src/app';
import { createBackground } from '../src/background';
import { loadConfig } from '../src/config';
import { createServerlessBackground, isServerless, tickAfterWebhooks } from '../src/serverless';
import { baseEnv, CALLBACK_KEY, CALLER, createHarness, FakeSent, openTestStore, quietConsole, sign, VOICE_NUMBER, WEBHOOK_KEY } from './helpers';

let restore: () => void;
beforeEach(() => {
  restore = quietConsole();
});
afterEach(() => restore());

const REQUEST_CONTEXT = Symbol.for('@vercel/request-context');

describe('isServerless', () => {
  test('the serverless mode is selected by the VERCEL variable', () => {
    assert.equal(isServerless({ VERCEL: '1' }), true);
    assert.equal(isServerless({}), false);
    assert.equal(isServerless({ VERCEL: '' }), false);
    assert.equal(isServerless({ VERCEL: '  ' }), false);
  });
});

describe('always on background work', () => {
  test('a task runs on its own and idle waits for it', async () => {
    const background = createBackground();
    const events: string[] = [];
    background(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push('done');
    });
    assert.deepEqual(events, []);
    await background.idle();
    assert.deepEqual(events, ['done']);
  });

  test('a failing task is logged and does not stop the next one', async () => {
    const background = createBackground();
    let ran = false;
    background(async () => {
      throw new Error('boom');
    });
    background(async () => {
      ran = true;
    });
    await background.idle();
    assert.equal(ran, true);
  });

  test('idle resolves at once when nothing runs', async () => {
    await createBackground().idle();
  });
});

describe('serverless background work', () => {
  test('every task is handed to the keep alive hook as one promise', async () => {
    const handed: Promise<unknown>[] = [];
    const background = createBackground((job) => handed.push(job));
    const events: string[] = [];
    background(async () => {
      events.push('first');
    });
    background(async () => {
      events.push('second');
    });
    assert.equal(handed.length, 2);
    await Promise.all(handed);
    assert.deepEqual(events, ['first', 'second']);
    await background.idle();
  });

  test('the handed promise settles after the task, also when the task fails', async () => {
    const handed: Promise<unknown>[] = [];
    const background = createBackground((job) => handed.push(job));
    let finished = false;
    background(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      finished = true;
      throw new Error('late failure');
    });
    await assert.doesNotReject(handed[0] as Promise<unknown>);
    assert.equal(finished, true);
  });

  test('a keep alive hook that throws does not stop the task', async () => {
    const background = createBackground(() => {
      throw new Error('no request context');
    });
    let ran = false;
    background(async () => {
      ran = true;
    });
    await background.idle();
    assert.equal(ran, true);
  });

  test('the serverless background uses the waitUntil function that it is given', async () => {
    const handed: Promise<unknown>[] = [];
    const background = await createServerlessBackground((job) => handed.push(job));
    background(async () => undefined);
    assert.equal(handed.length, 1);
    await background.idle();
  });

  test('without a function the background uses waitUntil of @vercel/functions, which takes the promise from the request context', async () => {
    const handed: Promise<unknown>[] = [];
    const globals = globalThis as unknown as Record<symbol, unknown>;
    globals[REQUEST_CONTEXT] = { get: () => ({ waitUntil: (job: Promise<unknown>) => handed.push(job) }) };
    try {
      const background = await createServerlessBackground();
      let ran = false;
      background(async () => {
        ran = true;
      });
      assert.equal(handed.length, 1);
      await handed[0];
      assert.equal(ran, true);
    } finally {
      delete globals[REQUEST_CONTEXT];
    }
  });

  test('outside a request context waitUntil does nothing and the task still runs', async () => {
    const background = await createServerlessBackground();
    let ran = false;
    background(async () => {
      ran = true;
    });
    await background.idle();
    assert.equal(ran, true);
  });
});

describe('a missed call in serverless mode', () => {
  async function serverlessApp() {
    const config = loadConfig(baseEnv());
    const store = await openTestStore();
    const sent = new FakeSent(config);
    const handed: Promise<unknown>[] = [];
    const app = createApp({ config, store, sent, background: createBackground((job) => handed.push(job)) });
    return { app, sent, store, handed, config };
  }

  const signed = (path: string, key: Buffer, raw: string, id: string) => {
    const timestamp = Math.floor(Date.now() / 1000);
    return new Request(`http://localhost${path}`, { method: 'POST', headers: { 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': sign(key, id, timestamp, raw) }, body: raw });
  };

  test('the text-back is handed to waitUntil and goes out once that promise settles', async () => {
    const { app, sent, handed } = await serverlessApp();
    const callId = 'call_9f2ab000-0000-4000-8000-000000000501';
    const question = JSON.stringify({ type: 'call.request', version: '1', callId, number: VOICE_NUMBER, timestamp: new Date().toISOString(), direction: 'inbound', from: { kind: 'number', number: CALLER }, to: { kind: 'number', number: VOICE_NUMBER } });
    const answer = await app.api(signed('/voice/callback', CALLBACK_KEY, question, 'evt-q1'));
    assert.equal(answer.status, 200);
    assert.equal(handed.length, 0, 'ringing a phone starts no background work');

    const release = sent.holdSends();
    const failed = JSON.stringify({ field: 'call', event: 'call.failed', timestamp: new Date().toISOString(), payload: { call_id: callId, number: VOICE_NUMBER, reason: 'no_answer', updated_at: new Date().toISOString() } });
    const res = await app.api(signed('/webhooks/sent', WEBHOOK_KEY, failed, 'evt-f1'));
    assert.equal(res.status, 200);
    assert.ok(handed.length >= 1, 'the text-back and the alert were handed to waitUntil');
    assert.equal(sent.sends.length, 0, 'the answer does not wait for the text');
    release();
    await Promise.all(handed);
    assert.equal(sent.sends.length, 1);
    assert.equal(sent.sends[0]?.request.to, CALLER);
    assert.equal(sent.sends[0]?.request.idempotencyKey, `missed-call-${callId}`);
  });

  test('the always on background handles the same missed call without a keep alive hook', async () => {
    const h = await createHarness();
    const id = h.newCallId();
    await h.question({ callId: id });
    await h.callEvent('call.failed', id, { reason: 'no_answer' });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });
});

describe('periodic checks after webhooks', () => {
  const fakeApp = () => {
    const ticks: number[] = [];
    const jobs: Promise<unknown>[] = [];
    const app = { tick: async () => void ticks.push(1), background: createBackground((job) => jobs.push(job)) } as Pick<App, 'tick' | 'background'>;
    return { app, ticks, jobs };
  };
  const post = (path: string) => new Request(`http://localhost${path}`, { method: 'POST', body: '{}' });
  const ok = async () => new Response('{}', { status: 200 });

  test('a webhook starts one check after the answer', async () => {
    const { app, ticks, jobs } = fakeApp();
    const api = tickAfterWebhooks(ok, app, 30_000, () => 1_000_000);
    const res = await api(post('/webhooks/sent'));
    assert.equal(res.status, 200);
    assert.equal(jobs.length, 1);
    await Promise.all(jobs);
    assert.equal(ticks.length, 1);
  });

  test('webhooks that follow within the gap start no further check', async () => {
    const { app, ticks, jobs } = fakeApp();
    let now = 1_000_000;
    const api = tickAfterWebhooks(ok, app, 30_000, () => now);
    await api(post('/webhooks/sent'));
    now += 29_999;
    await api(post('/webhooks/sent'));
    assert.equal(jobs.length, 1);
    now += 1;
    await api(post('/webhooks/sent'));
    await Promise.all(jobs);
    assert.equal(ticks.length, 2);
  });

  test('the callback, the admin API and refused webhooks start no check', async () => {
    const { app, jobs } = fakeApp();
    const api = tickAfterWebhooks(async (req) => new Response('{}', { status: new URL(req.url).pathname === '/webhooks/sent' ? 401 : 200 }), app, 30_000, () => 1_000_000);
    await api(post('/voice/callback'));
    await api(new Request('http://localhost/api/admin/summary'));
    await api(new Request('http://localhost/webhooks/sent', { method: 'GET' }));
    await api(post('/webhooks/sent'));
    assert.equal(jobs.length, 0);
  });

  test('the answer comes back before the check has run', async () => {
    const ticks: string[] = [];
    const jobs: Promise<unknown>[] = [];
    const app = {
      tick: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        ticks.push('done');
      },
      background: createBackground((job) => jobs.push(job)),
    } as Pick<App, 'tick' | 'background'>;
    const api = tickAfterWebhooks(ok, app, 30_000, () => 1_000_000);
    await api(post('/webhooks/sent'));
    assert.deepEqual(ticks, []);
    await Promise.all(jobs);
    assert.deepEqual(ticks, ['done']);
  });
});
