import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { Call } from '../src/store';
import { CALLER, createHarness, type Harness, OTHER_CALLER, quietConsole, remoteCall, sentError, VOICE_NUMBER } from './helpers';

let restore: () => void;
beforeEach(() => {
  restore = quietConsole();
});
afterEach(() => restore());

async function get(h: Harness, callId: string): Promise<Call> {
  const call = await h.store.getCall(callId);
  assert.ok(call, `call ${callId} should be stored`);
  return call;
}

async function ring(h: Harness, overrides: Record<string, unknown> = {}): Promise<string> {
  const callId = h.newCallId();
  const res = await h.question({ callId, ...overrides });
  assert.equal(res.status, 200);
  return callId;
}

const caller = (number: string) => ({ from: { kind: 'number', number } });

describe('which call events produce a text', () => {
  for (const reason of ['no_answer', 'rejected', 'callback_timeout', 'invalid_answer', 'carrier_exploded']) {
    test(`call.failed with reason ${reason} sends one text and keeps the reason`, async () => {
      const h = await createHarness();
      const callId = await ring(h);
      const res = await h.callEvent('call.failed', callId, { reason });
      await h.settle();
      assert.equal(res.status, 200);
      assert.equal(h.sent.sends.length, 1);
      const call = await get(h, callId);
      assert.equal(call.state, 'missed');
      assert.equal(call.missReason, reason);
      assert.equal(call.failureReason, reason);
    });
  }

  test('call.failed without a reason sends one text and records the generic miss reason', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId);
    await h.settle();
    const call = await get(h, callId);
    assert.equal(h.sent.sends.length, 1);
    assert.equal(call.missReason, 'failed');
    assert.equal(call.failureReason, null);
  });

  test('call.failed with an empty reason counts as no reason', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: '' });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(h.sent.sends.length, 1);
    assert.equal(call.missReason, 'failed');
  });

  test('a caller who hangs up while the phone rings still gets a text', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: null });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
    assert.equal(h.sent.sends[0]?.request.to, CALLER);
  });

  test('call.completed with duration 0 sends a text and records a short call', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 0 });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(h.sent.sends.length, 1);
    assert.equal(call.state, 'missed');
    assert.equal(call.missReason, 'short_call');
    assert.equal(call.durationSeconds, 0);
  });

  test('call.completed without a duration counts as zero seconds', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, {});
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });

  test('a duration of one second is below the default threshold only when it is zero', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 1 });
    await h.settle();
    assert.equal(h.sent.sends.length, 0);
    assert.equal((await get(h, callId)).state, 'ended');
  });

  test('a fractional duration is rounded down before the threshold test', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 0.9 });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });

  test('with ANSWERED_MIN_SECONDS 30 a call of 29 seconds is missed', async () => {
    const h = await createHarness({ ANSWERED_MIN_SECONDS: '30' });
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 29 });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
    assert.equal((await get(h, callId)).state, 'missed');
  });

  test('with ANSWERED_MIN_SECONDS 30 a call of exactly 30 seconds is answered', async () => {
    const h = await createHarness({ ANSWERED_MIN_SECONDS: '30' });
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 30 });
    await h.settle();
    assert.equal(h.sent.sends.length, 0);
    assert.equal((await get(h, callId)).state, 'ended');
  });

  test('with ANSWERED_MIN_SECONDS 0 even a zero second call counts as answered', async () => {
    const h = await createHarness({ ANSWERED_MIN_SECONDS: '0' });
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 0 });
    await h.settle();
    assert.equal(h.sent.sends.length, 0);
    assert.equal((await get(h, callId)).state, 'ended');
  });

  test('a voicemail pickup of 12 seconds is missed when the threshold is 30', async () => {
    const h = await createHarness({ ANSWERED_MIN_SECONDS: '30' });
    const callId = await ring(h);
    await h.callEvent('call.answered', callId);
    await h.callEvent('call.completed', callId, { duration_seconds: 12 });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(call.state, 'missed');
    assert.equal(call.missReason, 'short_call');
    assert.equal(h.sent.sends.length, 1);
  });

  test('call.answered then call.completed with a real duration is not missed and sends nothing', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.answered', callId);
    await h.callEvent('call.completed', callId, { duration_seconds: 95 });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(h.sent.sends.length, 0);
    assert.equal(call.state, 'ended');
    assert.equal(call.durationSeconds, 95);
    assert.equal(call.textStatus, 'none');
    assert.ok(call.answeredAt);
  });

  test('call.answered alone moves the call to answered and sends nothing', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.answered', callId);
    await h.settle();
    assert.equal((await get(h, callId)).state, 'answered');
    assert.equal(h.sent.sends.length, 0);
  });

  test('call.initiated alone does nothing', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    const res = await h.callEvent('call.initiated', callId);
    await h.settle();
    assert.equal(res.status, 200);
    assert.equal((await get(h, callId)).state, 'ringing');
    assert.equal(h.sent.sends.length, 0);
  });

  test('call.recording_ready is ignored', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.recording_ready', callId);
    await h.settle();
    assert.equal((await get(h, callId)).state, 'ringing');
    assert.equal(h.sent.sends.length, 0);
  });

  test('call.agent_connected is ignored', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.agent_connected', callId);
    await h.settle();
    assert.equal((await get(h, callId)).state, 'ringing');
    assert.equal(h.sent.sends.length, 0);
  });

  test('an unrelated event name never triggers a send even for a ringing call', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.transcribed', callId);
    await h.settle();
    assert.equal(h.sent.sends.length, 0);
  });

  test('an event for another number is ignored', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    const res = await h.callEvent('call.failed', callId, { number: '+14155550999', reason: 'no_answer' });
    await h.settle();
    assert.equal(res.status, 200);
    assert.equal((await get(h, callId)).state, 'ringing');
    assert.equal(h.sent.sends.length, 0);
  });

  test('an event without a number is still applied to the stored call', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { number: undefined, reason: 'no_answer' });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });

  test('an event with a malformed call id is ignored without a lookup', async () => {
    const h = await createHarness();
    const res = await h.callEvent('call.failed', 'not-a-call');
    await h.settle();
    assert.equal(res.status, 200);
    assert.deepEqual(h.sent.callLookups, []);
    assert.equal(h.sent.sends.length, 0);
  });

  test('an event for a known call does not ask Sent for the call', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.deepEqual(h.sent.callLookups, []);
  });
});

describe('where the caller number comes from', () => {
  test('the text goes to the number stored from the question', async () => {
    const h = await createHarness();
    const callId = await ring(h, caller(OTHER_CALLER));
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(h.sent.sends[0]?.request.to, OTHER_CALLER);
  });

  test('a number inside the event payload never replaces the stored caller', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer', from: '+14155550999', caller: '+14155550998' });
    await h.settle();
    assert.equal(h.sent.sends[0]?.request.to, CALLER);
  });

  test('an unknown call id is looked up and the caller comes from the Sent record', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER', fromValue: OTHER_CALLER }));
    const res = await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(res.status, 200);
    assert.deepEqual(h.sent.callLookups, [callId]);
    assert.equal(h.sent.sends.length, 1);
    assert.equal(h.sent.sends[0]?.request.to, OTHER_CALLER);
    const call = await get(h, callId);
    assert.equal(call.state, 'missed');
    assert.equal(call.direction, 'inbound');
  });

  test('an unknown outbound call id is recorded as ignored and sends nothing', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, direction: 'outbound', status: 'NO_ANSWER', fromValue: VOICE_NUMBER, toValue: OTHER_CALLER }));
    const res = await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(res.status, 200);
    assert.equal(h.sent.sends.length, 0);
    const call = await get(h, callId);
    assert.equal(call.direction, 'outbound');
    assert.equal(call.state, 'ignored');
  });

  test('an unknown call id with no Sent record sends nothing and stores nothing', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    const res = await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(res.status, 200);
    assert.deepEqual(h.sent.callLookups, [callId]);
    assert.equal(h.sent.sends.length, 0);
    assert.equal(await h.store.getCall(callId), undefined);
  });

  test('an unknown call id whose Sent record belongs to another number is dropped', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER', number: '+14155550999' }));
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(h.sent.sends.length, 0);
    assert.equal(await h.store.getCall(callId), undefined);
  });

  test('an unknown call id with a hidden caller in the Sent record is missed but not texted', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER', fromKind: 'anonymous', fromValue: null }));
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(call.state, 'missed');
    assert.equal(call.textStatus, 'skipped');
    assert.equal(h.sent.sends.length, 0);
  });

  test('a failed lookup returns 500 and releases the event id', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    h.sent.callLookupFailure = sentError(503, 'Sent is down');
    const res = await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'evt-lookup' });
    await h.settle();
    assert.equal(res.status, 500);
    assert.equal(h.sent.sends.length, 0);
  });

  test('the same event can be redelivered after a failed lookup and then works', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER', fromValue: OTHER_CALLER }));
    h.sent.callLookupFailure = new Error('socket hang up');
    const first = await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'evt-redeliver' });
    assert.equal(first.status, 500);
    h.sent.callLookupFailure = undefined;
    const second = await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'evt-redeliver' });
    await h.settle();
    assert.equal(second.status, 200);
    assert.equal(second.body.duplicate, undefined);
    assert.equal(h.sent.sends.length, 1);
    assert.equal(h.sent.sends[0]?.request.to, OTHER_CALLER);
  });
});

describe('duplicates and event order', () => {
  test('the same webhook id delivered twice is processed once', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    const first = await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'evt-same' });
    const second = await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'evt-same' });
    await h.settle();
    assert.equal(first.body.duplicate, undefined);
    assert.equal(second.status, 200);
    assert.equal(second.body.duplicate, true);
    assert.equal(h.sent.sends.length, 1);
  });

  test('v1 events from one subscription are all processed when their event ids differ', async () => {
    const h = await createHarness();
    const first = await ring(h, caller(CALLER));
    const second = await ring(h, caller(OTHER_CALLER));
    const a = await h.callEvent('call.failed', first, { reason: 'no_answer' }, { id: 'sub-1', eventId: 'ev-1', prefix: 'x-webhook' });
    const b = await h.callEvent('call.failed', second, { reason: 'no_answer' }, { id: 'sub-1', eventId: 'ev-2', prefix: 'x-webhook' });
    await h.settle();
    assert.equal(a.body.duplicate, undefined);
    assert.equal(b.status, 200);
    assert.equal(b.body.duplicate, undefined);
    assert.equal(h.sent.sends.length, 2);
  });

  test('a v1 event id delivered twice is processed once', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    const first = await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'sub-1', eventId: 'ev-same', prefix: 'x-webhook' });
    const second = await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'sub-1', eventId: 'ev-same', prefix: 'x-webhook' });
    await h.settle();
    assert.equal(first.body.duplicate, undefined);
    assert.equal(second.body.duplicate, true);
    assert.equal(h.sent.sends.length, 1);
  });

  test('a v1 webhook without an x-webhook-event-id is refused', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    const res = await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'sub-1', prefix: 'x-webhook', omit: ['event-id'] });
    await h.settle();
    assert.equal(res.status, 401);
    assert.equal(h.sent.sends.length, 0);
  });

  test('a v1 signature made over the event id instead of the subscription id is refused', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    const res = await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'ev-9', eventId: 'ev-9', prefix: 'x-webhook', headers: { 'x-webhook-id': 'sub-1' } });
    assert.equal(res.status, 401);
  });

  test('v2 webhooks dedupe on webhook-id and ignore a stray x-webhook-event-id', async () => {
    const h = await createHarness();
    const first = await ring(h, caller(CALLER));
    const second = await ring(h, caller(OTHER_CALLER));
    const a = await h.callEvent('call.failed', first, { reason: 'no_answer' }, { id: 'evt-a', headers: { 'x-webhook-event-id': 'same' } });
    const b = await h.callEvent('call.failed', second, { reason: 'no_answer' }, { id: 'evt-b', headers: { 'x-webhook-event-id': 'same' } });
    await h.settle();
    assert.equal(a.body.duplicate, undefined);
    assert.equal(b.body.duplicate, undefined);
    assert.equal(h.sent.sends.length, 2);
  });

  test('the same call.failed under different webhook ids sends one text', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'evt-a' });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' }, { id: 'evt-b' });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });

  test('call.completed before call.answered leaves the call ended', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 60 });
    await h.callEvent('call.answered', callId);
    await h.settle();
    assert.equal((await get(h, callId)).state, 'ended');
    assert.equal(h.sent.sends.length, 0);
  });

  test('call.failed after a long call.completed is ignored', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 120 });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(call.state, 'ended');
    assert.equal(call.missReason, null);
    assert.equal(h.sent.sends.length, 0);
  });

  test('call.answered after call.failed is ignored', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.callEvent('call.answered', callId);
    await h.settle();
    assert.equal((await get(h, callId)).state, 'missed');
    assert.equal(h.sent.sends.length, 1);
  });

  test('a short call.completed after call.failed does not send a second text', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.callEvent('call.completed', callId, { duration_seconds: 0 });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
    assert.equal((await get(h, callId)).missReason, 'no_answer');
  });

  test('a long call.completed after call.failed flips the call to ended with a note', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    await h.callEvent('call.completed', callId, { duration_seconds: 75 });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(call.state, 'ended');
    assert.equal(call.missReason, null);
    assert.equal(call.durationSeconds, 75);
    assert.match(call.note ?? '', /answered after it had been recorded as missed/);
    assert.ok(call.answeredAt);
  });

  test('that flip calls off a text that is still scheduled', async () => {
    const h = await createHarness({ QUIET_HOURS: '21:00-08:00' });
    h.at('2026-12-03T03:00:00Z');
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal((await get(h, callId)).textStatus, 'scheduled');
    await h.callEvent('call.completed', callId, { duration_seconds: 75 });
    await h.settle();
    const call = await get(h, callId);
    assert.deepEqual(h.sent.cancels, ['msg-1']);
    assert.equal(call.textStatus, 'cancelled');
    assert.equal(call.state, 'ended');
  });

  test('that flip releases the window so the next missed call can text', async () => {
    const h = await createHarness({ QUIET_HOURS: '21:00-08:00' });
    h.at('2026-12-03T03:00:00Z');
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    await h.callEvent('call.completed', callId, { duration_seconds: 75 });
    await h.settle();
    const next = await ring(h);
    await h.callEvent('call.failed', next, { reason: 'no_answer' });
    await h.settle();
    assert.equal((await get(h, next)).textStatus, 'scheduled');
  });

  test('that flip leaves a text that already went out in place and marks the call ended', async () => {
    const h = await createHarness();
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    await h.callEvent('call.completed', callId, { duration_seconds: 75 });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(call.state, 'ended');
    assert.equal(call.textStatus, 'queued');
    assert.equal(call.textMessageId, 'msg-1');
    assert.deepEqual(h.sent.cancels, []);
  });

  test('a failing cancel returns 500 and a redelivery still calls the text off', async () => {
    const h = await createHarness({ QUIET_HOURS: '21:00-08:00' });
    h.at('2026-12-03T03:00:00Z');
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    h.sent.cancelFailure = sentError(503, 'Sent is down');
    const first = await h.callEvent('call.completed', callId, { duration_seconds: 75 }, { id: 'evt-late' });
    assert.equal(first.status, 500);
    h.sent.cancelFailure = undefined;
    const second = await h.callEvent('call.completed', callId, { duration_seconds: 75 }, { id: 'evt-late' });
    await h.settle();
    assert.equal(second.status, 200);
    assert.deepEqual(h.sent.cancels, ['msg-1']);
    const call = await get(h, callId);
    assert.equal(call.textStatus, 'cancelled');
    assert.equal(call.state, 'ended');
  });

  test('five calls from one caller send one text', async () => {
    const h = await createHarness();
    for (let i = 0; i < 5; i++) {
      const callId = await ring(h);
      await h.callEvent('call.failed', callId, { reason: 'no_answer' });
      await h.settle();
    }
    assert.equal(h.sent.sends.length, 1);
    const calls = await h.store.callsFromCaller(CALLER, 10);
    assert.equal(calls.length, 5);
    assert.equal(calls.filter((c) => c.textStatus === 'skipped' && c.textSkipReason === 'recent_text').length, 4);
  });

  test('eight simultaneous calls from one caller produce one send', async () => {
    const h = await createHarness();
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        const callId = await ring(h);
        await h.callEvent('call.failed', callId, { reason: 'no_answer' });
      }),
    );
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
    const calls = await h.store.callsFromCaller(CALLER, 20);
    assert.equal(calls.length, 8);
    assert.equal(calls.filter((c) => c.textMessageId !== null).length, 1);
  });

  test('a retried question followed by one failure sends one text', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    await h.question({ callId });
    await h.question({ callId });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });

  test('an event arriving before the question is stored by lookup and the later question keeps one text', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER' }));
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.question({ callId });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });
});

describe('calls that were never rung', () => {
  test('duration and end time are stored for an after hours call without changing it', async () => {
    const h = await createHarness({ BUSINESS_HOURS: 'mon-fri 09:00-17:00' });
    h.at('2026-12-02T23:00:00Z');
    const callId = await ring(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 14 });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(call.decision, 'after_hours');
    assert.equal(call.state, 'missed');
    assert.equal(call.durationSeconds, 14);
    assert.equal(h.sent.sends.length, 1);
  });

  test('a failure event for an after hours call stores the reason and sends no second text', async () => {
    const h = await createHarness({ BUSINESS_HOURS: 'mon-fri 09:00-17:00' });
    h.at('2026-12-02T23:00:00Z');
    const callId = await ring(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    const call = await get(h, callId);
    assert.equal(call.failureReason, 'no_answer');
    assert.equal(call.missReason, 'after_hours');
    assert.equal(h.sent.sends.length, 1);
  });

  test('an outbound app call never produces a text', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    await h.question({ callId, direction: 'outbound', from: { kind: 'number', number: VOICE_NUMBER }, to: { kind: 'number', number: CALLER } });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal((await get(h, callId)).state, 'ignored');
    assert.equal(h.sent.sends.length, 0);
  });

  test('a call with no phone to ring is missed at once and texted once', async () => {
    const h = await createHarness({ FORWARD_TO: '' });
    const callId = await ring(h);
    await h.settle();
    assert.equal((await get(h, callId)).missReason, 'no_phones');
    assert.equal(h.sent.sends.length, 1);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });
});
