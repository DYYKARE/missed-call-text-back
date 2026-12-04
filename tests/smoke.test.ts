import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { CALLER, createHarness, quietConsole, VOICE_NUMBER } from './helpers';

let restore: () => void;
beforeEach(() => {
  restore = quietConsole();
});
afterEach(() => restore());

describe('smoke', () => {
  test('a ringing call that nobody answers sends one text', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    const answer = await h.question({ callId });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.action.action, 'connectToNumber');
    assert.equal(answer.body.action.dialTimeoutSeconds, 20);
    assert.equal(h.sent.sends.length, 0);
    const event = await h.callEvent('call.failed', callId, { reason: 'no_answer' });
    assert.equal(event.status, 200);
    await h.settle();
    assert.equal(h.sent.sends.length, 1);
    assert.equal(h.sent.sends[0]?.request.to, CALLER);
    const call = await h.store.getCall(callId);
    assert.equal(call?.state, 'missed');
    assert.equal(call?.textStatus, 'queued');
    assert.equal(call?.number, VOICE_NUMBER);
  });
});
