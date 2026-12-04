import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { verifyWebhook } from '../src/signature';
import { CALLBACK_KEY, CALLBACK_SECRET, CALLER, createHarness, quietConsole, sign, VOICE_NUMBER, WEBHOOK_KEY, WEBHOOK_SECRET } from './helpers';

let restore: () => void;
beforeEach(() => {
  restore = quietConsole();
});
afterEach(() => restore());

const now = () => Math.floor(Date.now() / 1000);

// Independent implementation of the documented scheme: HMAC-SHA256 over "id.timestamp.body".
function expected(secret: string, id: string, timestamp: string | number, body: string | Buffer): string {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`, 'utf8'), Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')]);
  return `v1,${createHmac('sha256', key).update(signed).digest('base64')}`;
}

describe('verifyWebhook algorithm', () => {
  const body = '{"type":"call.request"}';
  const ts = 1_800_000_000;
  const secret = CALLBACK_SECRET;
  const check = (signature: string, at = ts, id = 'msg_1', raw: Buffer = Buffer.from(body)) => verifyWebhook(raw, { id, timestamp: String(ts), signature }, secret, at);

  test('accepts the signature built independently from id.timestamp.body', () => {
    assert.equal(check(expected(secret, 'msg_1', ts, body)), true);
  });

  test('the helper signing function produces the documented scheme', () => {
    assert.equal(sign(CALLBACK_KEY, 'msg_1', ts, body), expected(secret, 'msg_1', ts, body));
  });

  test('the signature carries the v1 prefix', () => {
    assert.match(expected(secret, 'msg_1', ts, body), /^v1,[A-Za-z0-9+/]+=*$/);
  });

  test('rejects a signature without the v1 prefix', () => {
    assert.equal(check(expected(secret, 'msg_1', ts, body).slice(3)), false);
  });

  test('rejects a signature over a different id', () => {
    assert.equal(check(expected(secret, 'msg_2', ts, body)), false);
  });

  test('rejects a signature over a different timestamp', () => {
    assert.equal(check(expected(secret, 'msg_1', ts + 1, body)), false);
  });

  test('rejects a signature over a different body', () => {
    assert.equal(check(expected(secret, 'msg_1', ts, `${body} `)), false);
  });

  test('rejects a signature that joins the parts with a different separator', () => {
    const key = Buffer.from(secret.slice(6), 'base64');
    const wrong = `v1,${createHmac('sha256', key).update(`msg_1:${ts}:${body}`).digest('base64')}`;
    assert.equal(check(wrong), false);
  });

  test('the key is the base64 decoded secret, not the secret text', () => {
    const wrong = `v1,${createHmac('sha256', secret).update(`msg_1.${ts}.${body}`).digest('base64')}`;
    assert.equal(check(wrong), false);
  });

  test('the whsec_ prefix is optional on the configured secret', () => {
    const bare = secret.slice(6);
    assert.equal(verifyWebhook(Buffer.from(body), { id: 'msg_1', timestamp: String(ts), signature: expected(secret, 'msg_1', ts, body) }, bare, ts), true);
  });

  test('verifies raw bytes that are not valid UTF-8 text as the same bytes', () => {
    const bytes = Buffer.from([0x7b, 0x22, 0xc3, 0x28, 0x22, 0x7d]);
    const signature = expected(secret, 'msg_1', ts, bytes);
    assert.equal(check(signature, ts, 'msg_1', bytes), true);
  });

  test('an empty secret never verifies', () => {
    assert.equal(verifyWebhook(Buffer.from(body), { id: 'msg_1', timestamp: String(ts), signature: expected(secret, 'msg_1', ts, body) }, '', ts), false);
  });

  test('an empty body signed correctly verifies', () => {
    assert.equal(check(expected(secret, 'msg_1', ts, ''), ts, 'msg_1', Buffer.alloc(0)), true);
  });

  test('accepts one good signature among several separated by spaces', () => {
    const good = expected(secret, 'msg_1', ts, body);
    assert.equal(check(`v1,AAAA ${good} v1,BBBB`), true);
  });

  test('rejects when none of several signatures is good', () => {
    assert.equal(check('v1,AAAA v1,BBBB v1,CCCC'), false);
  });

  test('tolerates leading and trailing whitespace around the signature list', () => {
    assert.equal(check(`  ${expected(secret, 'msg_1', ts, body)}  `), true);
  });

  test('the replay window accepts exactly 300 seconds of age', () => {
    assert.equal(check(expected(secret, 'msg_1', ts, body), ts + 300), true);
  });

  test('the replay window rejects 301 seconds of age', () => {
    assert.equal(check(expected(secret, 'msg_1', ts, body), ts + 301), false);
  });

  test('the replay window accepts a timestamp 300 seconds in the future', () => {
    assert.equal(check(expected(secret, 'msg_1', ts, body), ts - 300), true);
  });

  test('the replay window rejects a timestamp 301 seconds in the future', () => {
    assert.equal(check(expected(secret, 'msg_1', ts, body), ts - 301), false);
  });

  test('rejects a timestamp written in exponent form', () => {
    const signature = expected(secret, 'msg_1', '1e9', body);
    assert.equal(verifyWebhook(Buffer.from(body), { id: 'msg_1', timestamp: '1e9', signature }, secret, 1e9), false);
  });

  test('rejects a negative timestamp', () => {
    const signature = expected(secret, 'msg_1', '-5', body);
    assert.equal(verifyWebhook(Buffer.from(body), { id: 'msg_1', timestamp: '-5', signature }, secret, 0), false);
  });

  test('rejects a timestamp with a decimal part', () => {
    const signature = expected(secret, 'msg_1', `${ts}.5`, body);
    assert.equal(verifyWebhook(Buffer.from(body), { id: 'msg_1', timestamp: `${ts}.5`, signature }, secret, ts), false);
  });

  test('rejects an empty id', () => {
    assert.equal(verifyWebhook(Buffer.from(body), { id: '', timestamp: String(ts), signature: expected(secret, '', ts, body) }, secret, ts), false);
  });

  test('rejects an empty signature', () => {
    assert.equal(check(''), false);
  });

  test('rejects an empty timestamp', () => {
    assert.equal(verifyWebhook(Buffer.from(body), { id: 'msg_1', timestamp: '', signature: expected(secret, 'msg_1', '', body) }, secret, ts), false);
  });
});

describe('signature on /voice/callback', () => {
  test('a valid signature is answered', async () => {
    const h = await createHarness();
    const res = await h.question();
    assert.equal(res.status, 200);
    assert.equal(res.body.action.action, 'connectToNumber');
  });

  test('a signature made with the wrong key is 401', async () => {
    const h = await createHarness();
    const res = await h.question({}, { key: Buffer.from('some-other-key-entirely') });
    assert.equal(res.status, 401);
  });

  test('a rejected question stores nothing', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    await h.question({ callId }, { signature: 'v1,AAAA' });
    assert.equal(await h.store.getCall(callId), undefined);
  });

  test('the old secret stops working after the secret is rotated', async () => {
    const rotated = Buffer.from('rotated-callback-key-1122334455');
    const h = await createHarness({ SENT_VOICE_CALLBACK_SECRET: `whsec_${rotated.toString('base64')}` });
    assert.equal((await h.question()).status, 401);
    assert.equal((await h.question({}, { key: rotated })).status, 200);
  });

  test('a tampered body is 401', async () => {
    const h = await createHarness();
    const body = { type: 'call.request', version: '1', callId: h.newCallId(), number: VOICE_NUMBER, direction: 'inbound', from: { kind: 'number', number: CALLER }, to: { kind: 'number', number: VOICE_NUMBER } };
    const id = 'evt-tamper';
    const timestamp = now();
    const signature = sign(CALLBACK_KEY, id, timestamp, JSON.stringify(body));
    const tampered = JSON.stringify({ ...body, from: { kind: 'number', number: '+14155550199' } });
    const res = await h.call('POST', '/voice/callback', tampered, { 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': signature });
    assert.equal(res.status, 401);
  });

  for (const name of ['id', 'timestamp', 'signature']) {
    test(`a missing ${name} header is 401`, async () => {
      const h = await createHarness();
      assert.equal((await h.question({}, { omit: [name] })).status, 401);
    });
    test(`a missing ${name} header is 401 in the x-webhook family`, async () => {
      const h = await createHarness();
      assert.equal((await h.question({}, { omit: [name], prefix: 'x-webhook' })).status, 401);
    });
  }

  for (const [label, timestamp] of [
    ['non numeric', 'abc'],
    ['empty', ''],
    ['decimal', '1700000000.5'],
    ['exponent', '1e9'],
  ] as const) {
    test(`a ${label} timestamp is 401`, async () => {
      const h = await createHarness();
      const raw = JSON.stringify({ type: 'call.request', version: '1', callId: h.newCallId(), number: VOICE_NUMBER });
      const res = await h.call('POST', '/voice/callback', raw, { 'webhook-id': 'evt-ts', 'webhook-timestamp': timestamp, 'webhook-signature': 'v1,AAAA' });
      assert.equal(res.status, 401);
    });
  }

  test('a stale timestamp is 401', async () => {
    const h = await createHarness();
    assert.equal((await h.question({}, { timestamp: now() - 400 })).status, 401);
  });

  test('a timestamp far in the future is 401', async () => {
    const h = await createHarness();
    assert.equal((await h.question({}, { timestamp: now() + 400 })).status, 401);
  });

  test('a timestamp 4 minutes old is accepted', async () => {
    const h = await createHarness();
    assert.equal((await h.question({}, { timestamp: now() - 240 })).status, 200);
  });

  test('a timestamp 4 minutes ahead is accepted', async () => {
    const h = await createHarness();
    assert.equal((await h.question({}, { timestamp: now() + 240 })).status, 200);
  });

  test('several space separated signatures are accepted when one is good', async () => {
    const h = await createHarness();
    const id = 'evt-multi';
    const timestamp = now();
    const body = { type: 'call.request', version: '1', callId: h.newCallId(), number: VOICE_NUMBER, direction: 'inbound', from: { kind: 'number', number: CALLER }, to: { kind: 'number', number: VOICE_NUMBER } };
    const raw = JSON.stringify(body);
    const signature = `v1,AAAA ${sign(CALLBACK_KEY, id, timestamp, raw)} v1,BBBB`;
    const res = await h.question(body, { id, timestamp, signature, raw });
    assert.equal(res.status, 200);
  });

  test('the webhook-* header family is accepted', async () => {
    const h = await createHarness();
    assert.equal((await h.question({}, { prefix: 'webhook' })).status, 200);
  });

  test('the x-webhook-* header family is accepted', async () => {
    const h = await createHarness();
    assert.equal((await h.question({}, { prefix: 'x-webhook' })).status, 200);
  });

  test('the webhook-* headers win when both families are present', async () => {
    const h = await createHarness();
    const raw = JSON.stringify({ type: 'call.request', version: '1', callId: h.newCallId(), number: VOICE_NUMBER, direction: 'inbound', from: { kind: 'number', number: CALLER }, to: { kind: 'number', number: VOICE_NUMBER } });
    const timestamp = now();
    const res = await h.call('POST', '/voice/callback', raw, {
      'webhook-id': 'evt-a',
      'webhook-timestamp': String(timestamp),
      'webhook-signature': sign(CALLBACK_KEY, 'evt-a', timestamp, raw),
      'x-webhook-id': 'evt-b',
      'x-webhook-timestamp': String(timestamp),
      'x-webhook-signature': 'v1,AAAA',
    });
    assert.equal(res.status, 200);
  });

  test('a multi byte UTF-8 body is verified over its bytes', async () => {
    const h = await createHarness();
    const callId = h.newCallId();
    const body = { type: 'call.request', version: '1', callId, number: VOICE_NUMBER, direction: 'inbound', from: { kind: 'number', number: CALLER }, to: { kind: 'number', number: VOICE_NUMBER }, note: 'Zoë Müller 北京 \u{1F4DE}' };
    const res = await h.question(body, { raw: JSON.stringify(body) });
    assert.equal(res.status, 200);
    assert.equal((await h.store.getCall(callId))?.decision, 'ring');
  });

  test('a multi byte body signed over the character count instead of bytes is 401', async () => {
    const h = await createHarness();
    const raw = JSON.stringify({ type: 'call.request', version: '1', callId: h.newCallId(), number: VOICE_NUMBER, note: 'Zoë' });
    const latin = Buffer.from(raw, 'latin1');
    const id = 'evt-latin';
    const timestamp = now();
    const signature = `v1,${createHmac('sha256', CALLBACK_KEY).update(`${id}.${timestamp}.`).update(latin).digest('base64')}`;
    const res = await h.call('POST', '/voice/callback', raw, { 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': signature });
    assert.equal(res.status, 401);
  });

  test('a callback secret that is not configured gives 503', async () => {
    const h = await createHarness({ SENT_VOICE_CALLBACK_SECRET: '' });
    const res = await h.question();
    assert.equal(res.status, 503);
    assert.match(res.body.error, /SENT_VOICE_CALLBACK_SECRET/);
  });

  test('the webhook secret does not verify a question', async () => {
    const h = await createHarness();
    assert.equal((await h.question({}, { key: WEBHOOK_KEY })).status, 401);
  });

  test('the callback secret does not verify a webhook', async () => {
    const h = await createHarness();
    const res = await h.callEvent('call.failed', h.newCallId(), { reason: 'no_answer' }, { key: CALLBACK_KEY });
    assert.equal(res.status, 401);
  });

  test('the webhook secret still verifies a webhook', async () => {
    const h = await createHarness();
    const res = await h.callEvent('call.failed', h.newCallId(), { reason: 'no_answer' });
    assert.equal(res.status, 200);
  });

  test('two different secrets in the environment are not interchangeable in the config', async () => {
    const h = await createHarness();
    assert.notEqual(h.config.callbackSecret, h.config.webhookSecret);
    assert.equal(h.config.callbackSecret, CALLBACK_SECRET);
    assert.equal(h.config.webhookSecret, WEBHOOK_SECRET);
  });

  test('a bad signature is rejected before the body is parsed', async () => {
    const h = await createHarness();
    const res = await h.question({}, { raw: 'not json', signature: 'v1,AAAA' });
    assert.equal(res.status, 401);
  });

  test('a GET on the callback path is not answered as a question', async () => {
    const h = await createHarness();
    const res = await h.call('GET', '/voice/callback');
    assert.equal(res.status, 404);
  });
});
