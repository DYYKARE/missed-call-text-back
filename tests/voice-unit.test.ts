import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { loadConfig } from '../src/config';
import { decide, type Question, parseQuestion } from '../src/voice';
import { baseEnv, CALLER, FRONT_DESK, VOICE_NUMBER } from './helpers';

const CALL_ID = 'call_9f2ab000-0000-4000-8000-000000000001';
const config = (env: Record<string, string> = {}) => loadConfig(baseEnv({ BUSINESS_HOURS: 'mon-fri 09:00-17:00; sat 09:00-13:00', ...env }));
const parse = (body: unknown) => parseQuestion(typeof body === 'string' ? body : JSON.stringify(body), '+1');

const valid = {
  type: 'call.request',
  version: '1',
  callId: CALL_ID,
  number: VOICE_NUMBER,
  timestamp: '2026-06-01T15:00:00.000Z',
  direction: 'inbound',
  from: { kind: 'number', number: CALLER },
  to: { kind: 'number', number: VOICE_NUMBER },
};

function question(overrides: Partial<Question> = {}): Question {
  const parsed = parse(valid);
  assert.ok(parsed.ok);
  return { ...parsed.question, ...overrides };
}

const MONDAY_NOON = new Date('2026-06-01T16:00:00Z');
const MONDAY_NIGHT = new Date('2026-06-02T02:00:00Z');

describe('parseQuestion', () => {
  test('reads a complete inbound question', () => {
    const parsed = parse(valid);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question, {
      type: 'call.request',
      version: '1',
      callId: CALL_ID,
      number: VOICE_NUMBER,
      timestamp: '2026-06-01T15:00:00.000Z',
      direction: 'inbound',
      from: { kind: 'number', number: CALLER },
      to: { kind: 'number', number: VOICE_NUMBER },
      test: false,
      digits: null,
    });
  });

  test('invalid JSON is 400', () => {
    const parsed = parse('{"type":');
    assert.ok(!parsed.ok);
    assert.equal(parsed.status, 400);
  });

  test('an array body is 400', () => {
    const parsed = parse([valid]);
    assert.ok(!parsed.ok);
    assert.equal(parsed.status, 400);
  });

  test('a string body is 400', () => {
    const parsed = parse('"call.request"');
    assert.ok(!parsed.ok);
    assert.equal(parsed.status, 400);
  });

  test('a null body is 400', () => {
    assert.equal(parse('null').ok, false);
  });

  test('a missing type is 400', () => {
    const { type: _type, ...rest } = valid;
    const parsed = parse(rest);
    assert.ok(!parsed.ok);
    assert.match(parsed.error, /no type/);
  });

  test('an empty type is 400', () => {
    assert.equal(parse({ ...valid, type: '' }).ok, false);
  });

  test('a numeric type is 400', () => {
    assert.equal(parse({ ...valid, type: 7 }).ok, false);
  });

  for (const version of ['2', '0', '1.0', 1, null]) {
    test(`version ${JSON.stringify(version)} is 400`, () => {
      const parsed = parse({ ...valid, version });
      assert.ok(!parsed.ok);
      assert.equal(parsed.status, 400);
      assert.match(parsed.error, /version/);
    });
  }

  test('a missing version is 400', () => {
    const { version: _version, ...rest } = valid;
    assert.equal(parse(rest).ok, false);
  });

  for (const callId of ['', 'abc', 'call_', 'call_short', 'call_with space1', 'call_with/slash1', 'CALL_12345678', `call_${'a'.repeat(65)}`, 'x_12345678', 12345678]) {
    test(`callId ${JSON.stringify(callId).slice(0, 24)} is 400`, () => {
      const parsed = parse({ ...valid, callId });
      assert.ok(!parsed.ok);
      assert.match(parsed.error, /callId/);
    });
  }

  test('a callId of exactly 8 characters after the prefix is accepted', () => {
    assert.equal(parse({ ...valid, callId: 'call_abcd1234' }).ok, true);
  });

  test('a callId of exactly 64 characters after the prefix is accepted', () => {
    assert.equal(parse({ ...valid, callId: `call_${'a'.repeat(64)}` }).ok, true);
  });

  test('a callId of 7 characters after the prefix is 400', () => {
    assert.equal(parse({ ...valid, callId: 'call_abcd123' }).ok, false);
  });

  test('a missing number is 400', () => {
    const { number: _number, ...rest } = valid;
    const parsed = parse(rest);
    assert.ok(!parsed.ok);
    assert.match(parsed.error, /number/);
  });

  for (const number of ['not a number', '+1415555', '+1415555014299999', '', null, 14155550100]) {
    test(`an invalid number ${JSON.stringify(number)} is 400`, () => {
      assert.equal(parse({ ...valid, number }).ok, false);
    });
  }

  const sameNumber: [string, string][] = [
    ['with spaces', '+1 415 555 0100'],
    ['with parentheses', '+1 (415) 555-0100'],
    ['with dots', '+1.415.555.0100'],
    ['without a plus', '14155550100'],
    ['with a 00 prefix', '0014155550100'],
    ['as a ten digit US number', '4155550100'],
  ];
  for (const [name, number] of sameNumber) {
    test(`the number ${name} normalizes to E.164`, () => {
      const parsed = parse({ ...valid, number });
      assert.ok(parsed.ok);
      assert.equal(parsed.question.number, VOICE_NUMBER);
    });
  }

  test('a ten digit number is not turned into a US number when the default country is not +1', () => {
    const parsed = parseQuestion(JSON.stringify({ ...valid, number: '4155550100' }), '+44');
    assert.ok(parsed.ok);
    assert.equal(parsed.question.number, '+4155550100');
  });

  test('unknown fields are ignored', () => {
    const parsed = parse({ ...valid, region: 'us-east', extra: { nested: [1, 2] } });
    assert.ok(parsed.ok);
    assert.ok(!('region' in parsed.question));
  });

  test('the caller number in from is normalized', () => {
    const parsed = parse({ ...valid, from: { kind: 'number', number: '(415) 555-0142' } });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.from, { kind: 'number', number: CALLER });
  });

  test('a from number that is not valid becomes unknown', () => {
    const parsed = parse({ ...valid, from: { kind: 'number', number: 'withheld' } });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.from, { kind: 'unknown' });
  });

  test('an anonymous caller is kept as anonymous', () => {
    const parsed = parse({ ...valid, from: { kind: 'anonymous' } });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.from, { kind: 'anonymous' });
  });

  test('a missing from becomes unknown', () => {
    const { from: _from, ...rest } = valid;
    const parsed = parse(rest);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.from, { kind: 'unknown' });
  });

  test('a from that is not an object becomes unknown', () => {
    const parsed = parse({ ...valid, from: '+14155550142' });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.from, { kind: 'unknown' });
  });

  test('an unknown address kind becomes unknown', () => {
    const parsed = parse({ ...valid, from: { kind: 'sip', uri: 'sip:alice@example.com' } });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.from, { kind: 'unknown' });
  });

  test('a user address keeps its identity', () => {
    const parsed = parse({ ...valid, to: { kind: 'user', identity: 'emily-carter' } });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.to, { kind: 'user', identity: 'emily-carter' });
  });

  test('a user address without an identity becomes unknown', () => {
    const parsed = parse({ ...valid, to: { kind: 'user' } });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.to, { kind: 'unknown' });
  });

  test('a conference address keeps its name', () => {
    const parsed = parse({ ...valid, to: { kind: 'conference', name: 'front-desk' } });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.to, { kind: 'conference', name: 'front-desk' });
  });

  test('a conference address without a name becomes unknown', () => {
    const parsed = parse({ ...valid, to: { kind: 'conference', name: 4 } });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.question.to, { kind: 'unknown' });
  });

  test('an unknown direction becomes unknown', () => {
    const parsed = parse({ ...valid, direction: 'sideways' });
    assert.ok(parsed.ok);
    assert.equal(parsed.question.direction, 'unknown');
  });

  test('an outbound direction is kept', () => {
    const parsed = parse({ ...valid, direction: 'outbound' });
    assert.ok(parsed.ok);
    assert.equal(parsed.question.direction, 'outbound');
  });

  test('test must be exactly true to count', () => {
    const asString = parse({ ...valid, test: 'true' });
    const asTrue = parse({ ...valid, test: true });
    assert.ok(asString.ok && asTrue.ok);
    assert.equal(asString.question.test, false);
    assert.equal(asTrue.question.test, true);
  });

  test('digits are kept only when they are a string', () => {
    const text = parse({ ...valid, type: 'call.input', digits: '4' });
    const number = parse({ ...valid, type: 'call.input', digits: 4 });
    assert.ok(text.ok && number.ok);
    assert.equal(text.question.digits, '4');
    assert.equal(number.question.digits, null);
  });

  test('a missing timestamp becomes an empty string', () => {
    const { timestamp: _timestamp, ...rest } = valid;
    const parsed = parse(rest);
    assert.ok(parsed.ok);
    assert.equal(parsed.question.timestamp, '');
  });
});

describe('decide', () => {
  test('rings the front desk during business hours', () => {
    const decided = decide(question(), config(), MONDAY_NOON);
    assert.equal(decided.decision, 'ring');
    assert.equal(decided.missReason, null);
  });

  test('the ring answer has exactly the documented shape', () => {
    assert.deepEqual(decide(question(), config(), MONDAY_NOON).answer, {
      action: { action: 'connectToNumber', number: FRONT_DESK, callerId: VOICE_NUMBER, dialTimeoutSeconds: 20, record: false },
    });
  });

  test('the ring answer has no instructions', () => {
    assert.equal('instructions' in decide(question(), config(), MONDAY_NOON).answer, false);
  });

  test('callerId is the business number that was dialed', () => {
    const answer = decide(question(), config(), MONDAY_NOON).answer.action;
    assert.ok(answer.action === 'connectToNumber');
    assert.equal(answer.callerId, VOICE_NUMBER);
  });

  test('dialTimeoutSeconds follows RING_SECONDS', () => {
    const answer = decide(question(), config({ RING_SECONDS: '35' }), MONDAY_NOON).answer.action;
    assert.ok(answer.action === 'connectToNumber');
    assert.equal(answer.dialTimeoutSeconds, 35);
  });

  test('RING_SECONDS at the lower bound is used', () => {
    const answer = decide(question(), config({ RING_SECONDS: '5' }), MONDAY_NOON).answer.action;
    assert.ok(answer.action === 'connectToNumber');
    assert.equal(answer.dialTimeoutSeconds, 5);
  });

  test('RING_SECONDS at the upper bound is used', () => {
    const answer = decide(question(), config({ RING_SECONDS: '60' }), MONDAY_NOON).answer.action;
    assert.ok(answer.action === 'connectToNumber');
    assert.equal(answer.dialTimeoutSeconds, 60);
  });

  test('after hours says the message and hangs up as missed', () => {
    const decided = decide(question(), config(), MONDAY_NIGHT);
    assert.equal(decided.decision, 'after_hours');
    assert.equal(decided.missReason, 'after_hours');
    assert.deepEqual(decided.answer, {
      instructions: [{ instruction: 'say', text: config().afterHoursMessage, locale: 'en-US' }],
      action: { action: 'hangup' },
    });
  });

  test('after hours uses VOICE_LOCALE and the custom message', () => {
    const custom = config({ VOICE_LOCALE: 'es-US', AFTER_HOURS_MESSAGE: 'Estamos cerrados.' });
    const decided = decide(question(), custom, MONDAY_NIGHT);
    assert.deepEqual(decided.answer.instructions, [{ instruction: 'say', text: 'Estamos cerrados.', locale: 'es-US' }]);
  });

  test('after hours wins over a missing FORWARD_TO', () => {
    const decided = decide(question(), config({ FORWARD_TO: '' }), MONDAY_NIGHT);
    assert.equal(decided.decision, 'after_hours');
  });

  test('a missing FORWARD_TO during open hours says the unavailable message', () => {
    const decided = decide(question(), config({ FORWARD_TO: '' }), MONDAY_NOON);
    assert.equal(decided.decision, 'no_phones');
    assert.equal(decided.missReason, 'no_phones');
    assert.deepEqual(decided.answer, {
      instructions: [{ instruction: 'say', text: config().unavailableMessage, locale: 'en-US' }],
      action: { action: 'hangup' },
    });
  });

  test('the default messages name the business', () => {
    assert.match(config().afterHoursMessage, /Maple Street Dental/);
    assert.match(config().unavailableMessage, /Maple Street Dental/);
  });

  test('empty hours mean the phone rings at any time', () => {
    const decided = decide(question(), config({ BUSINESS_HOURS: '' }), MONDAY_NIGHT);
    assert.equal(decided.decision, 'ring');
  });

  test('a closed date sends the call to the after hours message', () => {
    const decided = decide(question(), config({ CLOSED_DATES: '2026-06-01' }), MONDAY_NOON);
    assert.equal(decided.decision, 'after_hours');
  });

  test('an unknown question type is passed through with a hangup', () => {
    const decided = decide(question({ type: 'call.input' }), config(), MONDAY_NOON);
    assert.equal(decided.decision, 'passthrough');
    assert.deepEqual(decided.answer, { action: { action: 'hangup' } });
    assert.equal(decided.missReason, null);
  });

  test('an unknown direction is passed through', () => {
    const decided = decide(question({ direction: 'unknown', to: { kind: 'number', number: '+14155550177' } }), config(), MONDAY_NIGHT);
    assert.equal(decided.decision, 'passthrough');
  });

  test('an outbound call to a number connects to that number with the app number as callerId', () => {
    const decided = decide(question({ direction: 'outbound', from: { kind: 'user', identity: 'emily-carter' }, to: { kind: 'number', number: '+14155550177' }, number: VOICE_NUMBER }), config(), MONDAY_NIGHT);
    assert.equal(decided.decision, 'passthrough');
    assert.deepEqual(decided.answer, { action: { action: 'connectToNumber', number: '+14155550177', callerId: VOICE_NUMBER, record: false } });
  });

  test('an outbound call to a user connects to that user', () => {
    const decided = decide(question({ direction: 'outbound', to: { kind: 'user', identity: 'emily-carter' } }), config(), MONDAY_NOON);
    assert.deepEqual(decided.answer, { action: { action: 'connectToUser', identity: 'emily-carter', record: false } });
  });

  test('an outbound call to a conference connects to that conference', () => {
    const decided = decide(question({ direction: 'outbound', to: { kind: 'conference', name: 'front-desk' } }), config(), MONDAY_NOON);
    assert.deepEqual(decided.answer, { action: { action: 'connectToConference', name: 'front-desk', record: false } });
  });

  test('a conference name of 27 characters is accepted', () => {
    const name = 'a'.repeat(27);
    const decided = decide(question({ direction: 'outbound', to: { kind: 'conference', name } }), config(), MONDAY_NOON);
    assert.deepEqual(decided.answer.action, { action: 'connectToConference', name, record: false });
  });

  test('a conference name of 28 characters falls back to a hangup', () => {
    const decided = decide(question({ direction: 'outbound', to: { kind: 'conference', name: 'a'.repeat(28) } }), config(), MONDAY_NOON);
    assert.deepEqual(decided.answer, { action: { action: 'hangup' } });
  });

  test('a conference name with a space falls back to a hangup', () => {
    const decided = decide(question({ direction: 'outbound', to: { kind: 'conference', name: 'front desk' } }), config(), MONDAY_NOON);
    assert.deepEqual(decided.answer, { action: { action: 'hangup' } });
  });

  for (const identity of ['emily carter', 'emily@example.com', 'emily;drop', 'emily/../x', '', 'a'.repeat(201)]) {
    test(`a user identity ${JSON.stringify(identity.slice(0, 16))} with bad characters or length falls back to a hangup`, () => {
      const decided = decide(question({ direction: 'outbound', to: { kind: 'user', identity } }), config(), MONDAY_NOON);
      assert.deepEqual(decided.answer, { action: { action: 'hangup' } });
    });
  }

  test('a user identity of 200 characters is accepted', () => {
    const identity = 'a'.repeat(200);
    const decided = decide(question({ direction: 'outbound', to: { kind: 'user', identity } }), config(), MONDAY_NOON);
    assert.equal(decided.answer.action.action, 'connectToUser');
  });

  test('an outbound call to an anonymous or unknown target hangs up', () => {
    assert.deepEqual(decide(question({ direction: 'outbound', to: { kind: 'anonymous' } }), config(), MONDAY_NOON).answer, { action: { action: 'hangup' } });
    assert.deepEqual(decide(question({ direction: 'outbound', to: { kind: 'unknown' } }), config(), MONDAY_NOON).answer, { action: { action: 'hangup' } });
  });

  test('an outbound call is passed through even after hours', () => {
    const decided = decide(question({ direction: 'outbound', to: { kind: 'user', identity: 'emily-carter' } }), config(), MONDAY_NIGHT);
    assert.equal(decided.decision, 'passthrough');
  });

  test('an anonymous inbound caller still rings the front desk', () => {
    const decided = decide(question({ from: { kind: 'anonymous' } }), config(), MONDAY_NOON);
    assert.equal(decided.decision, 'ring');
    assert.equal(decided.answer.action.action, 'connectToNumber');
  });
});
