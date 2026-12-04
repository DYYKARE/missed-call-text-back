import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { runCli, USAGE } from '../scripts/commands';
import { baseEnv, CALLER, createHarness, type Harness, quietConsole } from './helpers';
import { closedPort, type Served, serve } from './serve';

let restore: () => void;
let server: Served | undefined;
beforeEach(() => {
  restore = quietConsole();
});
afterEach(async () => {
  restore();
  await server?.close();
  server = undefined;
});

async function start(env: Record<string, string> = { SENT_SANDBOX: 'true' }) {
  const h = await createHarness(env);
  server = await serve(h.api);
  return h;
}

async function simulate(h: Harness | undefined, args: string[], env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const merged: NodeJS.ProcessEnv = { ...baseEnv(), ...env };
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete merged[name];
  const code = await runCli(['simulate', ...args, ...(server ? ['--url', server.url] : [])], { env: merged, root: '/nonexistent', out: (line) => out.push(line), err: (line) => err.push(line) });
  await h?.settle();
  return { code, out, err, text: [...out, ...err].join('\n') };
}

const calls = (h: Harness) => h.store.listCalls(50);
const secondMissed = (h: Harness) => simulate(h, ['missed']);

describe('missed', () => {
  test('creates a missed call and sends one text to the default caller', async () => {
    const h = await start();
    const result = await simulate(h, ['missed']);
    assert.equal(result.code, 0);
    const [call, ...others] = await calls(h);
    assert.equal(others.length, 0);
    assert.equal(call?.state, 'missed');
    assert.equal(call?.missReason, 'no_answer');
    assert.equal(call?.caller, CALLER);
    assert.equal(call?.textStatus, 'queued');
    assert.equal(h.sent.sends.length, 1);
    assert.equal(h.sent.sends[0]?.request.to, CALLER);
  });

  test('prints the HTTP status of each request and a closing sentence', async () => {
    const h = await start();
    const result = await simulate(h, ['missed']);
    assert.match(result.out[0] ?? '', /^Question for call_[0-9a-f-]{36}: HTTP 200 /);
    assert.match(result.out[1] ?? '', /^call\.failed no_answer: HTTP 200 \{"received":true\}$/);
    assert.equal(result.out.at(-1), 'Done. Open the admin page to see the result.');
  });

  test('the answer to the question rings the front desk', async () => {
    const h = await start();
    const result = await simulate(h, ['missed']);
    assert.match(result.out[0] ?? '', /"action":"connectToNumber"/);
    assert.match(result.out[0] ?? '', /"dialTimeoutSeconds":20/);
    assert.match(result.out[0] ?? '', /"number":"\+14155550111"/);
  });

  test('a custom caller number is used', async () => {
    const h = await start();
    await simulate(h, ['missed', '--from', '(415) 555-0177']);
    assert.equal((await calls(h))[0]?.caller, '+14155550177');
    assert.equal(h.sent.sends[0]?.request.to, '+14155550177');
  });

  test('a malformed caller number is refused before any request', async () => {
    const h = await start();
    const result = await simulate(h, ['missed', '--from', 'abc']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['--from must be a phone number in international format.']);
    assert.equal((await calls(h)).length, 0);
  });
});

describe('other scenarios', () => {
  test('answered ends the call with its duration and sends no text', async () => {
    const h = await start();
    const result = await simulate(h, ['answered']);
    assert.equal(result.code, 0);
    const [call] = await calls(h);
    assert.equal(call?.state, 'ended');
    assert.equal(call?.durationSeconds, 94);
    assert.equal(call?.textStatus, 'none');
    assert.equal(h.sent.sends.length, 0);
  });

  test('voicemail counts as missed because no time was connected', async () => {
    const h = await start();
    const result = await simulate(h, ['voicemail']);
    assert.equal(result.code, 0);
    const [call] = await calls(h);
    assert.equal(call?.state, 'missed');
    assert.equal(call?.missReason, 'short_call');
    assert.equal(h.sent.sends.length, 1);
  });

  test('hidden is a missed call from an unknown number and gets no text', async () => {
    const h = await start();
    const result = await simulate(h, ['hidden']);
    assert.equal(result.code, 0);
    const [call] = await calls(h);
    assert.equal(call?.state, 'missed');
    assert.equal(call?.caller, null);
    assert.equal(call?.callerKind, 'anonymous');
    assert.equal(call?.textStatus, 'skipped');
    assert.equal(call?.textSkipReason, 'hidden_number');
    assert.equal(h.sent.sends.length, 0);
  });

  test('repeat makes three missed calls and sends one text', async () => {
    const h = await start();
    const result = await simulate(h, ['repeat']);
    assert.equal(result.code, 0);
    const rows = await calls(h);
    assert.equal(rows.length, 3);
    assert.ok(rows.every((c) => c.state === 'missed'));
    assert.equal(h.sent.sends.length, 1);
    assert.equal(rows.filter((c) => c.textSkipReason === 'recent_text').length, 2);
  });

  test('reply after a text opens a reply with the default message', async () => {
    const h = await start();
    await secondMissed(h);
    const result = await simulate(h, ['reply']);
    assert.equal(result.code, 0);
    const [reply] = await h.store.listReplies(10);
    assert.equal(reply?.text, 'Can I come in tomorrow morning?');
    assert.equal(reply?.status, 'open');
    assert.equal(reply?.caller, CALLER);
  });

  test('reply with --text stores that text', async () => {
    const h = await start();
    await secondMissed(h);
    await simulate(h, ['reply', '--text', 'Thursday afternoon works for me']);
    assert.equal((await h.store.listReplies(10))[0]?.text, 'Thursday afternoon works for me');
  });

  test('reply from a caller that was never texted is not stored as a reply', async () => {
    const h = await start();
    const result = await simulate(h, ['reply']);
    assert.equal(result.code, 0);
    assert.equal((await h.store.listReplies(10)).length, 0);
  });

  test('stop records an opt-out and a keyword item', async () => {
    const h = await start();
    await secondMissed(h);
    const result = await simulate(h, ['stop']);
    assert.equal(result.code, 0);
    assert.equal(await h.store.isOptedOut(CALLER), true);
    const [item] = await h.store.listReplies(10);
    assert.equal(item?.kind, 'keyword');
    assert.equal(item?.keyword, 'opt_out');
    assert.equal(item?.status, 'flagged');
  });

  test('a missed call after stop is skipped as opted out', async () => {
    const h = await start();
    await simulate(h, ['stop']);
    await simulate(h, ['missed']);
    assert.equal((await calls(h))[0]?.textSkipReason, 'opted_out');
    assert.equal(h.sent.sends.length, 0);
  });

  test('status with a message id marks the text delivered', async () => {
    const h = await start();
    await secondMissed(h);
    const messageId = (await calls(h))[0]?.textMessageId as string;
    const result = await simulate(h, ['status', '--message', messageId]);
    assert.equal(result.code, 0);
    assert.equal((await calls(h))[0]?.textStatus, 'delivered');
  });

  test('status without a message id is explained', async () => {
    const h = await start();
    const result = await simulate(h, ['status']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Give the id of the text with --message <id>. The admin page and the app log show it.']);
  });

  test('an unknown scenario prints the usage', async () => {
    const h = await start();
    const result = await simulate(h, ['nonsense']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, [USAGE]);
  });

  test('no scenario prints the usage', async () => {
    const h = await start();
    const result = await simulate(h, []);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, [USAGE]);
  });
});

describe('safety and failures', () => {
  test('an app that is not in sandbox mode is refused', async () => {
    const h = await start({});
    const result = await simulate(h, ['missed']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['The app is not in sandbox mode, so a simulated missed call would send a real text through your Sent account. Start the app with SENT_SANDBOX=true, or add --allow-live if you really want that.']);
    assert.equal((await calls(h)).length, 0);
    assert.equal(h.sent.sends.length, 0);
  });

  test('--allow-live lets a simulation run against an app that is not in sandbox mode', async () => {
    const h = await start({});
    const result = await simulate(h, ['missed', '--allow-live']);
    assert.equal(result.code, 0);
    assert.equal((await calls(h)).length, 1);
  });

  test('an app that cannot be reached is explained', async () => {
    const port = await closedPort();
    const result = await simulate(undefined, ['missed', '--url', `http://127.0.0.1:${port}`]);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, [`Cannot reach the app at http://127.0.0.1:${port}. Start it first with npm run dev.`]);
  });

  test('the default address uses the PORT setting', async () => {
    const port = await closedPort();
    const result = await simulate(undefined, ['missed'], { PORT: String(port) });
    assert.deepEqual(result.err, [`Cannot reach the app at http://localhost:${port}. Start it first with npm run dev.`]);
  });

  test('a trailing slash on the address is ignored', async () => {
    const h = await start();
    const result = await simulate(h, ['missed', '--url', `${server?.url}///`]);
    assert.equal(result.code, 0);
  });

  test('a wrong callback secret makes the question fail with 401 and exits 1', async () => {
    const h = await start();
    const result = await simulate(h, ['missed'], { SENT_VOICE_CALLBACK_SECRET: `whsec_${Buffer.from('another secret').toString('base64')}` });
    assert.equal(result.code, 1);
    assert.match(result.out[0] ?? '', /: HTTP 401 /);
    assert.equal(result.out.at(-1), 'The app refused at least one request. Check the secrets and the address.');
    assert.equal((await calls(h)).length, 0);
  });

  test('a wrong webhook secret makes the event fail with 401 and leaves the call ringing', async () => {
    const h = await start();
    const result = await simulate(h, ['missed'], { SENT_DM_WEBHOOK_SECRET: `whsec_${Buffer.from('another secret').toString('base64')}` });
    assert.equal(result.code, 1);
    assert.ok(result.out.some((line) => line.startsWith('call.failed no_answer: HTTP 401')));
    assert.equal((await calls(h))[0]?.state, 'ringing');
    assert.equal(h.sent.sends.length, 0);
  });

  test('missing secrets are explained before any request', async () => {
    const h = await start();
    const result = await simulate(h, ['missed'], { SENT_VOICE_CALLBACK_SECRET: '', SENT_DM_WEBHOOK_SECRET: '' });
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Set VOICE_NUMBER, SENT_VOICE_CALLBACK_SECRET and SENT_DM_WEBHOOK_SECRET in .env, the same values that the running app uses.']);
  });

  test('a missing voice number is explained', async () => {
    const h = await start();
    const result = await simulate(h, ['missed'], { VOICE_NUMBER: undefined });
    assert.equal(result.code, 1);
    assert.match(result.err[0] ?? '', /^Set VOICE_NUMBER/);
  });

  test('a voice number that is not the one of the app is refused by the app', async () => {
    const h = await start();
    const result = await simulate(h, ['missed'], { VOICE_NUMBER: '+14155550123' });
    assert.equal(result.code, 1);
    assert.match(result.out[0] ?? '', /HTTP 404 /);
    assert.equal((await calls(h)).length, 0);
  });
});
