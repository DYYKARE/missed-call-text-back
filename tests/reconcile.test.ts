import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { RemoteCall } from '../src/messenger';
import type { Call } from '../src/store';
import { CALLER, createHarness, type Harness, quietConsole, remoteCall, sentError } from './helpers';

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

const base = Date.now();
const later = (seconds: number) => new Date(base + seconds * 1000);

// A ringing call that Sent has not reported on, seen from the moment it is old enough to check.
async function ringing(h: Harness, from: string = CALLER): Promise<string> {
  h.at(later(0));
  const callId = h.newCallId();
  await h.question({ callId, from: { kind: 'number', number: from } });
  return callId;
}

async function check(h: Harness, seconds = 120): Promise<number> {
  h.at(later(seconds));
  const settled = await h.app.calls.reconcile();
  await h.settle();
  return settled;
}

describe('which calls are checked', () => {
  test('a call inside the ring time and grace is not looked up', async () => {
    const h = await createHarness();
    await ringing(h);
    assert.equal(await check(h, 60), 0);
    assert.deepEqual(h.sent.callLookups, []);
  });

  test('a call older than ring time plus the grace is looked up', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    await check(h, 66);
    assert.deepEqual(h.sent.callLookups, [callId]);
  });

  test('a longer RING_SECONDS delays the first lookup', async () => {
    const h = await createHarness({ RING_SECONDS: '60' });
    await ringing(h);
    await check(h, 100);
    assert.deepEqual(h.sent.callLookups, []);
    await check(h, 106);
    assert.equal(h.sent.callLookups.length, 1);
  });

  test('an after hours call is never looked up', async () => {
    const h = await createHarness({ BUSINESS_HOURS: 'mon-fri 09:00-17:00' });
    h.at('2026-12-02T23:00:00Z');
    await h.question();
    h.at('2026-12-03T00:00:00Z');
    await h.app.calls.reconcile();
    assert.deepEqual(h.sent.callLookups, []);
  });

  test('an outbound call is never looked up', async () => {
    const h = await createHarness();
    h.at(later(0));
    await h.question({ direction: 'outbound', from: { kind: 'number', number: h.config.voiceNumber }, to: { kind: 'number', number: CALLER } });
    await check(h);
    assert.deepEqual(h.sent.callLookups, []);
  });

  test('a call that already ended is never looked up', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    await h.callEvent('call.completed', callId, { duration_seconds: 60 });
    await check(h);
    assert.deepEqual(h.sent.callLookups, []);
  });

  test('a call that was already recorded as missed is never looked up', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await check(h);
    assert.deepEqual(h.sent.callLookups, []);
  });

  test('a call in the answered state is looked up', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    await h.callEvent('call.answered', callId);
    await check(h);
    assert.deepEqual(h.sent.callLookups, [callId]);
  });

  test('no more than twenty calls are checked in one pass', async () => {
    const h = await createHarness();
    for (let i = 0; i < 25; i++) {
      h.at(later(0));
      const callId = h.newCallId();
      await h.question({ callId, from: { kind: 'number', number: `+141555502${String(i).padStart(2, '0')}` } });
      h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER' }));
    }
    assert.equal(await check(h, 120), 20);
    assert.equal(await check(h, 240), 5);
    assert.equal(h.sent.sends.length, 25);
  });
});

describe('what Sent reports', () => {
  async function setup(h: Harness, remote: Partial<RemoteCall>) {
    const callId = await ringing(h);
    h.sent.remoteCalls.set(callId, remoteCall({ ...remote, id: callId }));
    return callId;
  }

  test('NO_ANSWER becomes a missed call with the no answer reason and a text', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'NO_ANSWER' });
    assert.equal(await check(h), 1);
    const call = await get(h, callId);
    assert.equal(call.state, 'missed');
    assert.equal(call.missReason, 'no_answer');
    assert.equal(call.failureReason, 'no_answer');
    assert.equal(h.sent.sends.length, 1);
    assert.equal(h.sent.sends[0]?.request.to, CALLER);
  });

  test('REJECTED becomes a missed call with the rejected reason and a text', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'REJECTED' });
    await check(h);
    const call = await get(h, callId);
    assert.equal(call.missReason, 'rejected');
    assert.equal(h.sent.sends.length, 1);
  });

  test('FAILED keeps the failure reason from Sent', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'FAILED', failureReason: 'callback_timeout' });
    await check(h);
    const call = await get(h, callId);
    assert.equal(call.missReason, 'callback_timeout');
    assert.equal(call.failureReason, 'callback_timeout');
    assert.equal(h.sent.sends.length, 1);
  });

  test('FAILED without a reason is recorded as a generic failure', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'FAILED', failureReason: null });
    await check(h);
    assert.equal((await get(h, callId)).missReason, 'failed');
    assert.equal(h.sent.sends.length, 1);
  });

  test('COMPLETED with duration 0 is a missed call', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'COMPLETED', durationSeconds: 0 });
    await check(h);
    const call = await get(h, callId);
    assert.equal(call.state, 'missed');
    assert.equal(call.missReason, 'short_call');
    assert.equal(h.sent.sends.length, 1);
  });

  test('COMPLETED with a null duration is a missed call', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'COMPLETED', durationSeconds: null });
    await check(h);
    assert.equal((await get(h, callId)).state, 'missed');
  });

  test('COMPLETED with a real duration is an answered call and sends nothing', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'COMPLETED', durationSeconds: 84 });
    assert.equal(await check(h), 1);
    const call = await get(h, callId);
    assert.equal(call.state, 'ended');
    assert.equal(call.durationSeconds, 84);
    assert.ok(call.answeredAt);
    assert.equal(h.sent.sends.length, 0);
    assert.equal(call.textStatus, 'none');
  });

  test('COMPLETED below ANSWERED_MIN_SECONDS is missed', async () => {
    const h = await createHarness({ ANSWERED_MIN_SECONDS: '30' });
    const callId = await setup(h, { status: 'COMPLETED', durationSeconds: 29 });
    await check(h);
    assert.equal((await get(h, callId)).state, 'missed');
    assert.equal(h.sent.sends.length, 1);
  });

  test('COMPLETED at ANSWERED_MIN_SECONDS is answered', async () => {
    const h = await createHarness({ ANSWERED_MIN_SECONDS: '30' });
    const callId = await setup(h, { status: 'COMPLETED', durationSeconds: 30 });
    await check(h);
    assert.equal((await get(h, callId)).state, 'ended');
    assert.equal(h.sent.sends.length, 0);
  });

  test('the end time from Sent is stored on the call', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'NO_ANSWER', endedAt: '2026-12-02T10:30:21.000Z' });
    await check(h);
    assert.equal((await get(h, callId)).endedAt, '2026-12-02T10:30:21.000Z');
  });

  test('a call that Sent reports as COMPLETED after call.answered ends the call', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'COMPLETED', durationSeconds: 90 });
    await h.callEvent('call.answered', callId);
    await check(h);
    assert.equal((await get(h, callId)).state, 'ended');
  });

  for (const status of ['ANSWERED', 'RINGING', 'INITIATED']) {
    test(`${status} leaves the call open and counts nothing as settled`, async () => {
      const h = await createHarness();
      const callId = await setup(h, { status });
      assert.equal(await check(h), 0);
      const call = await get(h, callId);
      assert.equal(call.state, 'ringing');
      assert.equal(h.sent.sends.length, 0);
    });
  }

  test('a call that Sent does not know stays open before six hours', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    assert.equal(await check(h, 5 * 3600), 0);
    assert.equal((await get(h, callId)).state, 'ringing');
  });

  test('a call that Sent has no record of is closed with a note after six hours', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    assert.equal(await check(h, 6 * 3600 + 60), 1);
    const call = await get(h, callId);
    assert.equal(call.state, 'ended');
    assert.equal(call.note, 'Sent has no record of this call.');
    assert.equal(h.sent.sends.length, 0);
  });

  test('a call that stays ANSWERED for six hours is closed with a note', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'ANSWERED' }));
    await check(h, 6 * 3600 + 60);
    const call = await get(h, callId);
    assert.equal(call.state, 'ended');
    assert.equal(call.note, 'Sent reported no final status for this call.');
  });

  test('a call that stays RINGING for six hours is closed with a note', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'RINGING' }));
    await check(h, 7 * 3600);
    assert.equal((await get(h, callId)).state, 'ended');
  });

  test('a call older than six hours that Sent reports as NO_ANSWER is still treated as missed', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER' }));
    await check(h, 7 * 3600);
    assert.equal((await get(h, callId)).state, 'missed');
  });

  test('a webhook that arrives after the lookup does not send a second text', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'NO_ANSWER' });
    await check(h);
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });

  test('a lookup after the webhook already settled the call finds nothing to check', async () => {
    const h = await createHarness();
    const callId = await setup(h, { status: 'NO_ANSWER' });
    h.at(later(5));
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await check(h);
    assert.equal(h.sent.sends.length, 1);
    assert.deepEqual(h.sent.callLookups, []);
  });
});

describe('throttling and errors', () => {
  test('a call is stamped with the time of the check', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    await check(h, 120);
    assert.equal((await get(h, callId)).checkedAt, later(120).toISOString());
  });

  test('a second pass ten seconds later does not look the call up again', async () => {
    const h = await createHarness();
    await ringing(h);
    await check(h, 120);
    await check(h, 130);
    assert.equal(h.sent.callLookups.length, 1);
  });

  test('a pass 31 seconds later looks the call up again', async () => {
    const h = await createHarness();
    await ringing(h);
    await check(h, 120);
    await check(h, 151);
    assert.equal(h.sent.callLookups.length, 2);
  });

  test('a call that becomes final on the second look is settled then', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'RINGING' }));
    assert.equal(await check(h, 120), 0);
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER' }));
    assert.equal(await check(h, 160), 1);
    assert.equal((await get(h, callId)).state, 'missed');
  });

  test('a lookup error is logged and the call stays open', async () => {
    const h = await createHarness();
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
    const callId = await ringing(h);
    h.sent.callLookupFailure = sentError(503, 'Sent is down');
    assert.equal(await check(h), 0);
    assert.equal((await get(h, callId)).state, 'ringing');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', new RegExp(`Could not check call ${callId}`));
  });

  test('a plain network error is logged too', async () => {
    const h = await createHarness();
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
    await ringing(h);
    h.sent.callLookupFailure = new Error('socket hang up');
    await check(h);
    assert.match(warnings[0] ?? '', /socket hang up/);
  });

  test('a call whose lookup failed is retried after the throttle time', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER' }));
    h.sent.callLookupFailure = new Error('socket hang up');
    await check(h, 120);
    h.sent.callLookupFailure = undefined;
    assert.equal(await check(h, 125), 0);
    assert.equal(await check(h, 160), 1);
    assert.equal((await get(h, callId)).state, 'missed');
    assert.equal(h.sent.sends.length, 1);
  });

  test('one failing lookup does not stop the other calls in the pass', async () => {
    const h = await createHarness();
    const first = await ringing(h, '+14155550150');
    const second = await ringing(h, '+14155550151');
    h.sent.remoteCalls.set(second, remoteCall({ id: second, status: 'NO_ANSWER', fromValue: '+14155550151' }));
    const original = h.sent.getCall.bind(h.sent);
    h.sent.getCall = async (id: string) => {
      if (id === first) throw new Error('socket hang up');
      return original(id);
    };
    assert.equal(await check(h), 1);
    assert.equal((await get(h, first)).state, 'ringing');
    assert.equal((await get(h, second)).state, 'missed');
  });
});

describe('the periodic check', () => {
  test('tick settles a stale call and sends its text', async () => {
    const h = await createHarness();
    const callId = await ringing(h);
    h.sent.remoteCalls.set(callId, remoteCall({ id: callId, status: 'NO_ANSWER' }));
    h.at(later(120));
    await h.app.tick();
    await h.settle();
    assert.equal((await get(h, callId)).state, 'missed');
    assert.equal(h.sent.sends.length, 1);
  });

  test('a failing step does not stop the later steps of the tick', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    h.at(later(0));
    await h.store.saveDecision({ id: callId, number: h.config.voiceNumber, direction: 'inbound', caller: CALLER, callerKind: 'number', decision: 'ring', answer: null, state: 'missed', missReason: 'no_answer', receivedAt: later(-300).toISOString() });
    h.app.calls.reconcile = async () => {
      throw new Error('reconcile exploded');
    };
    await h.app.tick();
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
  });
});

describe('text status polling', () => {
  async function queued(h: Harness): Promise<string> {
    h.at(later(0));
    const callId = h.newCallId();
    await h.question({ callId });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    return callId;
  }

  test('a queued text is moved to the status that Sent reports', async () => {
    const h = await createHarness();
    const callId = await queued(h);
    h.sent.statuses.set('msg-1', { status: 'delivered', channel: 'sms' });
    h.at(later(120));
    await h.app.texts.syncStatuses();
    const call = await get(h, callId);
    assert.equal(call.textStatus, 'delivered');
    assert.equal(call.textChannel, 'sms');
  });

  test('a text that changed a moment ago is not polled yet', async () => {
    const h = await createHarness();
    await queued(h);
    let polled = 0;
    h.sent.status = async () => {
      polled++;
      return {};
    };
    await h.app.texts.syncStatuses();
    assert.equal(polled, 0);
  });

  test('a text is polled at most once every 45 seconds', async () => {
    const h = await createHarness();
    await queued(h);
    let polled = 0;
    h.sent.status = async () => {
      polled++;
      return { status: 'queued' };
    };
    h.at(later(120));
    await h.app.texts.syncStatuses();
    h.at(later(130));
    await h.app.texts.syncStatuses();
    assert.equal(polled, 1);
    h.at(later(170));
    await h.app.texts.syncStatuses();
    assert.equal(polled, 2);
  });

  test('an empty answer from Sent changes nothing', async () => {
    const h = await createHarness();
    const callId = await queued(h);
    h.at(later(120));
    await h.app.texts.syncStatuses();
    assert.equal((await get(h, callId)).textStatus, 'queued');
  });

  test('an unknown status name changes nothing', async () => {
    const h = await createHarness();
    const callId = await queued(h);
    h.sent.statuses.set('msg-1', { status: 'teleported' });
    h.at(later(120));
    await h.app.texts.syncStatuses();
    assert.equal((await get(h, callId)).textStatus, 'queued');
  });

  test('a failed status stores the reason and releases the window', async () => {
    const h = await createHarness();
    const callId = await queued(h);
    h.sent.statuses.set('msg-1', { status: 'failed', reason: 'The number is not in service.' });
    h.at(later(120));
    await h.app.texts.syncStatuses();
    const call = await get(h, callId);
    assert.equal(call.textStatus, 'failed');
    assert.equal(call.textReason, 'The number is not in service.');
    const next = h.newCallId();
    await h.question({ callId: next });
    await h.callEvent('call.failed', next, { reason: 'no_answer' });
    await h.settle();
    assert.equal(h.sent.sends.length, 2);
  });

  test('a delivered text is not polled again', async () => {
    const h = await createHarness();
    await queued(h);
    h.sent.statuses.set('msg-1', { status: 'delivered' });
    h.at(later(120));
    await h.app.texts.syncStatuses();
    let polled = 0;
    h.sent.status = async () => {
      polled++;
      return {};
    };
    h.at(later(400));
    await h.app.texts.syncStatuses();
    assert.equal(polled, 0);
  });

  test('a failing status request does not throw and leaves the text as it was', async () => {
    const h = await createHarness();
    const callId = await queued(h);
    h.sent.status = async () => {
      throw sentError(503, 'Sent is down');
    };
    h.at(later(120));
    await h.app.texts.syncStatuses();
    assert.equal((await get(h, callId)).textStatus, 'queued');
  });

  test('a scheduled text is not polled before its send time', async () => {
    const h = await createHarness({ QUIET_HOURS: '21:00-08:00' });
    const night = Date.UTC(new Date().getUTCFullYear() + 1, 0, 10, 3);
    h.at(new Date(night));
    const callId = h.newCallId();
    await h.question({ callId });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    const sendAt = new Date((await get(h, callId)).textSendAt as string);
    let polled = 0;
    h.sent.status = async () => {
      polled++;
      return {};
    };
    h.at(new Date(sendAt.getTime() - 10 * 60_000));
    await h.app.texts.syncStatuses();
    assert.equal(polled, 0);
  });

  test('a scheduled text is polled once its send time has passed', async () => {
    const h = await createHarness({ QUIET_HOURS: '21:00-08:00' });
    const night = Date.UTC(new Date().getUTCFullYear() + 1, 0, 10, 3);
    h.at(new Date(night));
    const callId = h.newCallId();
    await h.question({ callId });
    await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    await h.settle();
    const sendAt = new Date((await get(h, callId)).textSendAt as string);
    h.sent.statuses.set('msg-1', { status: 'sent' });
    h.at(new Date(sendAt.getTime() + 2 * 60_000));
    await h.app.texts.syncStatuses();
    assert.equal((await get(h, callId)).textStatus, 'sent');
  });

  test('sandbox mode skips the polling', async () => {
    const h = await createHarness({ SENT_SANDBOX: 'true' });
    const callId = await queued(h);
    let polled = 0;
    h.sent.status = async () => {
      polled++;
      return { status: 'delivered' };
    };
    h.at(later(120));
    await h.app.texts.syncStatuses();
    assert.equal(polled, 0);
    assert.equal((await get(h, callId)).textStatus, 'queued');
  });

  test('tick polls the status of open texts', async () => {
    const h = await createHarness();
    const callId = await queued(h);
    h.sent.statuses.set('msg-1', { status: 'delivered' });
    h.at(later(120));
    await h.app.tick();
    assert.equal((await get(h, callId)).textStatus, 'delivered');
  });
});
