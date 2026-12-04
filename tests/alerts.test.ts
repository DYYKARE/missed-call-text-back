import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { createAlerts } from '../src/alerts';
import { CALLER, createHarness, type Harness, quietConsole } from './helpers';

let restore: () => void;
beforeEach(() => {
  restore = quietConsole();
});
afterEach(() => restore());

const URL = 'https://hooks.example.test/services/maple-street';
const env = { ALERT_WEBHOOK_URL: URL };
const START = '2026-12-02T15:00:00Z';
const after = (minutes: number) => new Date(new Date(START).getTime() + minutes * 60_000);

async function miss(h: Harness, reason = 'no_answer', from: Record<string, unknown> = { kind: 'number', number: CALLER }) {
  const callId = h.newCallId();
  await h.question({ callId, from });
  await h.callEvent('call.failed', callId, { reason });
  await h.settle();
  return callId;
}

const texts = (h: Harness) => h.alertRequests.map((request) => request.body.text as string);

describe('alerts are optional', () => {
  test('without ALERT_WEBHOOK_URL a missed call writes no outbox row', async () => {
    const h = await createHarness();
    await miss(h);
    assert.deepEqual(await h.store.listAlerts(10), []);
    assert.deepEqual(h.alertRequests, []);
  });

  test('without ALERT_WEBHOOK_URL a reply writes no outbox row', async () => {
    const h = await createHarness();
    await miss(h);
    await h.inbound('Please call me');
    assert.deepEqual(await h.store.listAlerts(10), []);
  });

  test('draining without a URL delivers nothing', async () => {
    const h = await createHarness();
    assert.equal(await h.app.alerts.drain(), 0);
  });
});

describe('what is alerted', () => {
  test('a missed call posts one alert', async () => {
    const h = await createHarness(env);
    await miss(h);
    assert.equal(h.alertRequests.length, 1);
    assert.equal(h.alertRequests[0]?.url, URL);
  });

  test('the body has the Slack compatible text field and nothing else', async () => {
    const h = await createHarness(env);
    await miss(h);
    assert.deepEqual(Object.keys(h.alertRequests[0]?.body ?? {}), ['text']);
    assert.equal(typeof h.alertRequests[0]?.body.text, 'string');
  });

  test('the missed call alert names the business and the reason', async () => {
    const h = await createHarness(env);
    await miss(h, 'no_answer');
    assert.equal(texts(h)[0], 'Missed call at Maple Street Dental from +1 *** *** 0142 (no answer).');
  });

  test('a declined call says busy or declined', async () => {
    const h = await createHarness(env);
    await miss(h, 'rejected');
    assert.match(texts(h)[0] ?? '', /\(busy or declined\)/);
  });

  test('a caller who hung up says the call ended unanswered', async () => {
    const h = await createHarness(env);
    const callId = h.newCallId();
    await h.question({ callId });
    await h.callEvent('call.failed', callId);
    await h.settle();
    assert.match(texts(h)[0] ?? '', /\(the call ended unanswered\)/);
  });

  test('a very short call says the caller hung up at once', async () => {
    const h = await createHarness(env);
    const callId = h.newCallId();
    await h.question({ callId });
    await h.callEvent('call.completed', callId, { duration_seconds: 0 });
    await h.settle();
    assert.match(texts(h)[0] ?? '', /\(hung up at once\)/);
  });

  test('an after hours call posts an alert at once', async () => {
    const h = await createHarness({ ...env, BUSINESS_HOURS: 'mon-fri 09:00-17:00' });
    h.at('2026-12-02T23:00:00Z');
    await h.question();
    await h.settle();
    assert.equal(h.alertRequests.length, 1);
    assert.match(texts(h)[0] ?? '', /\(after hours\)/);
  });

  test('a call with no phone to ring posts an alert at once', async () => {
    const h = await createHarness({ ...env, FORWARD_TO: '' });
    await h.question();
    await h.settle();
    assert.match(texts(h)[0] ?? '', /\(no phone to ring\)/);
  });

  test('an answered call posts no alert', async () => {
    const h = await createHarness(env);
    const callId = h.newCallId();
    await h.question({ callId });
    await h.callEvent('call.answered', callId);
    await h.callEvent('call.completed', callId, { duration_seconds: 80 });
    await h.settle();
    assert.deepEqual(h.alertRequests, []);
  });

  test('a hidden caller is described without a number', async () => {
    const h = await createHarness(env);
    await miss(h, 'no_answer', { kind: 'anonymous' });
    assert.equal(texts(h)[0], 'Missed call at Maple Street Dental from a hidden number (no answer).');
  });

  test('a skipped text still alerts the front desk about the missed call', async () => {
    const h = await createHarness(env);
    await miss(h, 'no_answer', { kind: 'number', number: '+18005550123' });
    assert.equal(h.alertRequests.length, 1);
    assert.equal(h.sent.sends.length, 0);
  });

  test('a reply posts one alert with the text', async () => {
    const h = await createHarness(env);
    await miss(h);
    await h.inbound('Can I move my visit to Friday?');
    await h.settle();
    assert.equal(h.alertRequests.length, 2);
    assert.equal(texts(h)[1], 'New reply at Maple Street Dental from +1 *** *** 0142: "Can I move my visit to Friday?"');
  });

  test('a long reply is shortened in the alert', async () => {
    const h = await createHarness(env);
    await miss(h);
    await h.inbound('b'.repeat(400));
    await h.settle();
    const body = texts(h)[1] ?? '';
    assert.ok(body.endsWith('..."'));
    assert.ok(body.length < 220);
  });

  for (const keyword of ['STOP', 'HELP', 'START']) {
    test(`the keyword ${keyword} posts no alert`, async () => {
      const h = await createHarness(env);
      await miss(h);
      await h.inbound(keyword);
      await h.settle();
      assert.equal(h.alertRequests.length, 1);
    });
  }

  test('a reply from a number that was never texted posts no alert', async () => {
    const h = await createHarness(env);
    await h.inbound('Hello there', CALLER);
    await h.settle();
    assert.deepEqual(h.alertRequests, []);
  });

  test('no posted body contains the full number', async () => {
    const h = await createHarness(env);
    await miss(h);
    await h.inbound('Please call me on this number');
    await h.settle();
    const everything = JSON.stringify(h.alertRequests);
    assert.equal(everything.includes('4155550142'), false);
    assert.equal(everything.includes('+14155550142'), false);
  });

  test('the stored outbox text holds only the masked number', async () => {
    const h = await createHarness(env);
    await miss(h);
    const rows = await h.store.listAlerts(10);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.text.includes('4155550142'), false);
  });
});

describe('duplicates', () => {
  test('the same call.failed webhook delivered twice posts one alert', async () => {
    const h = await createHarness(env);
    const callId = h.newCallId();
    await h.question({ callId });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'evt-dup' });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'evt-dup' });
    await h.settle();
    assert.equal(h.alertRequests.length, 1);
  });

  test('the same call.failed under two webhook ids posts one alert', async () => {
    const h = await createHarness(env);
    const callId = h.newCallId();
    await h.question({ callId });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(h.alertRequests.length, 1);
  });

  test('an after hours question retried by Sent posts one alert', async () => {
    const h = await createHarness({ ...env, BUSINESS_HOURS: 'mon-fri 09:00-17:00' });
    h.at('2026-12-02T23:00:00Z');
    const callId = h.newCallId();
    await h.question({ callId });
    await h.question({ callId });
    await h.settle();
    assert.equal(h.alertRequests.length, 1);
    assert.equal((await h.store.listAlerts(10)).length, 1);
  });

  test('the same inbound message delivered twice posts one reply alert', async () => {
    const h = await createHarness(env);
    await miss(h);
    await h.inbound('Hello', CALLER, { message_id: 'in-1' });
    await h.inbound('Hello', CALLER, { message_id: 'in-1' });
    await h.settle();
    assert.equal(h.alertRequests.length, 2);
  });

  test('a text-back that is skipped for the window still alerts for each missed call', async () => {
    const h = await createHarness(env);
    await miss(h);
    await miss(h);
    assert.equal(h.alertRequests.length, 2);
    assert.equal(h.sent.sends.length, 1);
  });
});

describe('a failing alert endpoint', () => {
  test('a 500 keeps the row pending with the error', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    h.at(START);
    await miss(h);
    const [row] = await h.store.listAlerts(10);
    assert.equal(row?.state, 'pending');
    assert.equal(row?.attempts, 1);
    assert.match(row?.lastError ?? '', /500/);
    assert.equal(row?.sentAt, null);
  });

  test('a failing endpoint does not stop the text', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    await miss(h);
    assert.equal(h.sent.sends.length, 1);
  });

  test('a failing endpoint does not fail the webhook', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    const callId = h.newCallId();
    await h.question({ callId });
    const res = await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(res.status, 200);
  });

  test('a failing endpoint does not fail the question for an after hours call', async () => {
    const h = await createHarness({ ...env, BUSINESS_HOURS: 'mon-fri 09:00-17:00' });
    h.alertStatus.value = 500;
    h.at('2026-12-02T23:00:00Z');
    const res = await h.question();
    assert.equal(res.status, 200);
    assert.equal(res.body.action.action, 'hangup');
  });

  test('a failing endpoint does not fail the reply webhook', async () => {
    const h = await createHarness(env);
    await miss(h);
    h.alertStatus.value = 500;
    const res = await h.inbound('Hello');
    await h.settle();
    assert.equal(res.status, 200);
    assert.equal((await h.store.listReplies(10)).length, 1);
  });

  test('the first retry waits two minutes', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    h.at(START);
    await miss(h);
    const [row] = await h.store.listAlerts(10);
    assert.equal(row?.nextAt, after(2).toISOString());
  });

  test('a drain before the retry time does not post again', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    h.at(START);
    await miss(h);
    h.at(after(1));
    assert.equal(await h.app.alerts.drain(), 0);
    assert.equal(h.alertRequests.length, 1);
  });

  test('the delay doubles with every failed attempt', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    h.at(START);
    await miss(h);
    const delays: number[] = [];
    let at = after(2);
    for (let i = 0; i < 3; i++) {
      h.at(at);
      await h.app.alerts.drain();
      const [row] = await h.store.listAlerts(10);
      delays.push((new Date(row?.nextAt as string).getTime() - at.getTime()) / 60_000);
      at = new Date(new Date(row?.nextAt as string).getTime());
    }
    assert.deepEqual(delays, [4, 8, 16]);
  });

  test('the delay never grows beyond one hour', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    h.at(START);
    await miss(h);
    let at = after(2);
    let last = 0;
    for (let i = 0; i < 6; i++) {
      h.at(at);
      await h.app.alerts.drain();
      const [row] = await h.store.listAlerts(10);
      last = (new Date(row?.nextAt as string).getTime() - at.getTime()) / 60_000;
      at = new Date(row?.nextAt as string);
    }
    assert.equal(last, 60);
  });

  test('the alert is delivered once the endpoint recovers', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    h.at(START);
    await miss(h);
    h.alertStatus.value = 200;
    h.at(after(3));
    assert.equal(await h.app.alerts.drain(), 1);
    const [row] = await h.store.listAlerts(10);
    assert.equal(row?.state, 'sent');
    assert.equal(row?.attempts, 2);
    assert.equal(row?.lastError, null);
    assert.ok(row?.sentAt);
  });

  test('a delivered alert is never posted again', async () => {
    const h = await createHarness(env);
    h.at(START);
    await miss(h);
    h.at(after(60));
    await h.app.alerts.drain();
    assert.equal(h.alertRequests.length, 1);
  });

  test('after eight failed attempts the alert is given up', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    h.at(START);
    await miss(h);
    for (let i = 1; i < 8; i++) {
      h.at(after(i * 120));
      await h.app.alerts.drain();
    }
    const [row] = await h.store.listAlerts(10);
    assert.equal(row?.state, 'failed');
    assert.equal(row?.attempts, 8);
    assert.equal(h.alertRequests.length, 8);
  });

  test('a given up alert is not tried again', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    h.at(START);
    await miss(h);
    for (let i = 1; i < 8; i++) {
      h.at(after(i * 120));
      await h.app.alerts.drain();
    }
    h.alertStatus.value = 200;
    h.at(after(2000));
    assert.equal(await h.app.alerts.drain(), 0);
    assert.equal(h.alertRequests.length, 8);
  });

  test('a network error is recorded and retried', async () => {
    const h = await createHarness();
    const failing = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const alerts = createAlerts({ store: h.store, config: { alertWebhookUrl: URL }, fetcher: failing, now: () => new Date(START), background: h.app.background });
    await h.store.enqueueAlert('manual:1', 'Missed call at Maple Street Dental from +1 *** *** 0142 (no answer).', new Date(START));
    assert.equal(await alerts.drain(), 0);
    const [row] = await h.store.listAlerts(10);
    assert.equal(row?.state, 'pending');
    assert.equal(row?.lastError, 'fetch failed');
  });

  test('the summary reports pending and failed alerts', async () => {
    const h = await createHarness(env);
    h.alertStatus.value = 500;
    h.at(START);
    await miss(h);
    const summary = await h.admin('/api/admin/summary', '');
    assert.equal(summary.body.alerts.configured, true);
    assert.equal(summary.body.alerts.pending, 1);
    assert.equal(summary.body.alerts.failed, 0);
  });
});

describe('claims', () => {
  test('two parallel drains post the alert once', async () => {
    const h = await createHarness(env);
    await h.store.enqueueAlert('manual:1', 'Missed call at Maple Street Dental from +1 *** *** 0142 (no answer).', new Date());
    const [a, b] = await Promise.all([h.app.alerts.drain(), h.app.alerts.drain()]);
    assert.equal(a + b >= 1, true);
    assert.equal(h.alertRequests.length, 1);
  });

  test('two parallel store claims hand the alert to one caller', async () => {
    const h = await createHarness(env);
    await h.store.enqueueAlert('manual:1', 'Missed call at Maple Street Dental from +1 *** *** 0142 (no answer).', new Date());
    const moment = new Date(Date.now() + 1000);
    const [a, b] = await Promise.all([h.store.claimAlerts(moment, 60_000, 10), h.store.claimAlerts(moment, 60_000, 10)]);
    assert.equal(a.length + b.length, 1);
  });

  test('two app instances on one store post the alert once', async () => {
    const first = await createHarness(env);
    const second = await createHarness(env, { store: first.store });
    await first.store.enqueueAlert('manual:1', 'Missed call at Maple Street Dental from +1 *** *** 0142 (no answer).', new Date());
    await Promise.all([first.app.alerts.drain(), second.app.alerts.drain()]);
    assert.equal(first.alertRequests.length + second.alertRequests.length, 1);
  });

  test('a claimed alert is not handed out again inside the lock time', async () => {
    const h = await createHarness(env);
    await h.store.enqueueAlert('manual:1', 'text', new Date(START));
    assert.equal((await h.store.claimAlerts(new Date(START), 60_000, 10)).length, 1);
    assert.equal((await h.store.claimAlerts(after(0.5), 60_000, 10)).length, 0);
  });

  test('a claimed alert becomes available again after the lock time', async () => {
    const h = await createHarness(env);
    await h.store.enqueueAlert('manual:1', 'text', new Date(START));
    await h.store.claimAlerts(new Date(START), 60_000, 10);
    assert.equal((await h.store.claimAlerts(after(1.5), 60_000, 10)).length, 1);
  });

  test('one drain handles at most ten alerts', async () => {
    const h = await createHarness(env);
    for (let i = 0; i < 12; i++) await h.store.enqueueAlert(`manual:${i}`, `alert ${i}`, new Date());
    assert.equal(await h.app.alerts.drain(), 10);
    assert.equal(await h.app.alerts.drain(), 2);
  });

  test('alerts are delivered oldest first', async () => {
    const h = await createHarness(env);
    await h.store.enqueueAlert('manual:b', 'second', new Date(Date.now() - 1000));
    await h.store.enqueueAlert('manual:a', 'first', new Date(Date.now() - 5000));
    await h.app.alerts.drain();
    assert.deepEqual(texts(h), ['first', 'second']);
  });
});
