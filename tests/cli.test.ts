import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli, USAGE } from '../scripts/commands';
import { baseEnv, VOICE_NUMBER } from './helpers';
import { StandIn } from './standin';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = 'https://calls.maplestreetdental.test';
const PASSWORD = 'a long enough password';

let standIn: StandIn;
const roots: string[] = [];
let root: string;

before(async () => {
  standIn = await StandIn.start();
});
after(async () => {
  await standIn.stop();
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  standIn.reset();
  root = mkdtempSync(join(tmpdir(), 'cli-'));
  roots.push(root);
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  for (const file of readdirSync(join(REPO, 'docs', 'templates'))) copyFileSync(join(REPO, 'docs', 'templates', file), join(root, 'docs', 'templates', file));
});

const envFile = () => join(root, '.env');
const modeOf = (file: string) => statSync(file).mode & 0o777;

async function run(argv: string[], env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const merged: NodeJS.ProcessEnv = { SENT_DM_API_KEY: 'test-key', SENT_BASE_URL: standIn.url, NODE_ENV: 'test', ...env };
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete merged[name];
  const code = await runCli(argv, { env: merged, root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err, text: [...out, ...err].join('\n') };
}

const configured = (overrides: Record<string, string | undefined> = {}) => {
  standIn.state.voiceNumbers = [{ number: VOICE_NUMBER, status: 'ACTIVE', callback_url: `${PUBLIC}/voice/callback`, routes_to: 'callback', default_for_app_calls: false }];
  standIn.state.webhooks = [{ id: 'hook-1', display_name: 'Missed call text-back', endpoint_url: `${PUBLIC}/webhooks/sent`, event_types: ['call', 'message', 'contact'], is_active: true }];
  return { ...baseEnv(), SENT_BASE_URL: standIn.url, PUBLIC_URL: PUBLIC, ADMIN_PASSWORD: PASSWORD, ...overrides } as Record<string, string | undefined>;
};

describe('usage', () => {
  test('no command prints the usage and fails', async () => {
    const result = await run([]);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, [USAGE]);
  });

  test('an unknown command prints the usage and fails', async () => {
    const result = await run(['frobnicate']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, [USAGE]);
  });

  test('the usage lists every command', () => {
    for (const word of ['setup:templates', 'setup:webhook', 'setup:number', 'doctor', 'simulate']) assert.ok(USAGE.includes(word), word);
  });

  test('a missing API key is explained and nothing is requested', async () => {
    const result = await run(['templates'], { SENT_DM_API_KEY: undefined });
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['SENT_DM_API_KEY is not set. Add it to .env first.']);
    assert.equal(standIn.requests.length, 0);
  });

  test('a blank API key counts as missing', async () => {
    const result = await run(['webhook', PUBLIC], { SENT_DM_API_KEY: '  ' });
    assert.equal(result.code, 1);
    assert.match(result.err[0] ?? '', /^SENT_DM_API_KEY is not set/);
  });

  test('the API key goes to Sent', async () => {
    await run(['templates']);
    assert.ok(Object.values(standIn.requests[0]?.headers ?? {}).some((value) => value.includes('test-key')));
  });
});

describe('templates', () => {
  test('creates both templates when none exist', async () => {
    standIn.state.templates = [];
    const result = await run(['templates']);
    assert.equal(result.code, 0);
    assert.deepEqual(result.out.slice(0, 2), ['missed_call_text_back: created, status pending', 'missed_call_text_back_no_link: created, status pending']);
    assert.deepEqual(
      standIn.requestsTo('POST /v3/templates').map((r) => r.body.name),
      ['missed_call_text_back', 'missed_call_text_back_no_link'],
    );
  });

  test('skips templates that already exist and says which status they have', async () => {
    standIn.state.templates = [
      { id: '1', name: 'missed_call_text_back', status: 'APPROVED' },
      { id: '2', name: 'missed_call_text_back_no_link', status: 'PENDING' },
    ];
    const result = await run(['templates']);
    assert.equal(result.code, 0);
    assert.deepEqual(result.out.slice(0, 2), ['missed_call_text_back: already exists with status approved, skipped', 'missed_call_text_back_no_link: already exists with status pending, skipped']);
    assert.equal(standIn.requestsTo('POST /v3/templates').length, 0);
  });

  test('creates only the template that is missing', async () => {
    standIn.state.templates = [{ id: '1', name: 'missed_call_text_back', status: 'APPROVED' }];
    const result = await run(['templates']);
    assert.equal(result.code, 0);
    assert.equal(standIn.requestsTo('POST /v3/templates').length, 1);
    assert.equal(standIn.last('POST /v3/templates').body.name, 'missed_call_text_back_no_link');
  });

  test('the last line explains that Sent reviews new templates', async () => {
    const result = await run(['templates']);
    assert.equal(result.out.at(-1), 'Sent reviews each new template before it can be used. Until the template is approved, Sent blocks the text-back.');
  });

  test('the template definition is sent as it is stored in docs', async () => {
    standIn.state.templates = [];
    await run(['templates']);
    const stored = JSON.parse(readFileSync(join(root, 'docs', 'templates', 'missed_call_text_back.json'), 'utf8'));
    assert.deepEqual(standIn.requestsTo('POST /v3/templates')[0]?.body, stored);
  });

  test('a rejected API key is explained and fails', async () => {
    standIn.fail('GET /v3/templates', 401, { message: 'Invalid key' });
    const result = await run(['templates']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Sent rejected the API key. Check SENT_DM_API_KEY.']);
  });

  test('a rejected template is explained and fails', async () => {
    standIn.state.templates = [];
    standIn.fail('POST /v3/templates', 400, { message: 'Invalid template', details: { body: ['has no variables'] } });
    const result = await run(['templates']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Sent rejected the request: Invalid template: has no variables']);
  });
});

describe('webhook', () => {
  test('registers the webhook and saves the secret to .env with mode 0600', async () => {
    const result = await run(['webhook', PUBLIC]);
    assert.equal(result.code, 0);
    assert.equal(readFileSync(envFile(), 'utf8'), `SENT_DM_WEBHOOK_SECRET=${standIn.state.createdWebhookSecret}\n`);
    assert.equal(modeOf(envFile()), 0o600);
  });

  test('the request has the name, the address and the three event types', async () => {
    await run(['webhook', PUBLIC]);
    assert.deepEqual(standIn.last('POST /v3/webhooks').body, { display_name: 'Missed call text-back', endpoint_url: `${PUBLIC}/webhooks/sent`, event_types: ['call', 'message', 'contact'] });
  });

  test('the output names the address and does not print the secret', async () => {
    const result = await run(['webhook', PUBLIC]);
    assert.equal(result.out[0], `Webhook registered for call, message, contact events: ${PUBLIC}/webhooks/sent`);
    assert.ok(!result.text.includes(standIn.state.createdWebhookSecret as string));
  });

  test('trailing slashes on the address are removed', async () => {
    await run(['webhook', `${PUBLIC}///`]);
    assert.equal(standIn.last('POST /v3/webhooks').body.endpoint_url, `${PUBLIC}/webhooks/sent`);
  });

  test('the address can come from PUBLIC_URL', async () => {
    const result = await run(['webhook'], { PUBLIC_URL: PUBLIC });
    assert.equal(result.code, 0);
    assert.equal(standIn.last('POST /v3/webhooks').body.endpoint_url, `${PUBLIC}/webhooks/sent`);
  });

  test('a missing address is explained and nothing is requested', async () => {
    const result = await run(['webhook']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Give the public address of this app, for example: npm run setup:webhook -- https://calls.example.org']);
    assert.equal(standIn.requests.length, 0);
  });

  test('an http address is refused', async () => {
    const result = await run(['webhook', 'http://calls.maplestreetdental.test']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['The webhook address must start with https://']);
    assert.equal(standIn.requestsTo('POST /v3/webhooks').length, 0);
    assert.equal(existsSync(envFile()), false);
  });

  test('an existing active webhook for the address is refused and keeps .env untouched', async () => {
    standIn.state.webhooks = [{ id: 'hook-9', display_name: 'Old', endpoint_url: `${PUBLIC}/webhooks/sent/`, event_types: ['call'], is_active: true }];
    const result = await run(['webhook', PUBLIC]);
    assert.equal(result.code, 1);
    assert.match(result.err[0] ?? '', new RegExp(`^A webhook for ${PUBLIC}/webhooks/sent already exists \\(hook-9\\)\\. Sent shows its signing secret only once`));
    assert.equal(standIn.requestsTo('POST /v3/webhooks').length, 0);
    assert.equal(existsSync(envFile()), false);
  });

  test('an inactive webhook for the address does not block a new one', async () => {
    standIn.state.webhooks = [{ id: 'hook-9', display_name: 'Old', endpoint_url: `${PUBLIC}/webhooks/sent`, event_types: ['call'], is_active: false }];
    assert.equal((await run(['webhook', PUBLIC])).code, 0);
  });

  test('a webhook for another address does not block a new one', async () => {
    standIn.state.webhooks = [{ id: 'hook-9', display_name: 'Other', endpoint_url: 'https://other.maplestreetdental.test/webhooks/sent', event_types: ['call'], is_active: true }];
    assert.equal((await run(['webhook', PUBLIC])).code, 0);
  });

  test('--force creates a second webhook for the same address', async () => {
    standIn.state.webhooks = [{ id: 'hook-9', display_name: 'Old', endpoint_url: `${PUBLIC}/webhooks/sent`, event_types: ['call'], is_active: true }];
    const result = await run(['webhook', PUBLIC, '--force']);
    assert.equal(result.code, 0);
    assert.equal(standIn.requestsTo('POST /v3/webhooks').length, 1);
  });

  test('the new secret replaces an old one and keeps the other lines', async () => {
    writeFileSync(envFile(), 'BUSINESS_NAME=Maple Street Dental\nSENT_DM_WEBHOOK_SECRET=old\nPORT=3000\n');
    await run(['webhook', PUBLIC]);
    assert.equal(readFileSync(envFile(), 'utf8'), `BUSINESS_NAME=Maple Street Dental\nSENT_DM_WEBHOOK_SECRET=${standIn.state.createdWebhookSecret}\nPORT=3000\n`);
  });

  test('an answer without a secret fails and writes nothing', async () => {
    standIn.state.createdWebhookSecret = null;
    const result = await run(['webhook', PUBLIC]);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Sent did not return a signing secret.']);
    assert.equal(existsSync(envFile()), false);
  });

  test('a rejected API key is explained', async () => {
    standIn.fail('GET /v3/webhooks', 401);
    const result = await run(['webhook', PUBLIC]);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Sent rejected the API key. Check SENT_DM_API_KEY.']);
  });

  test('the sandbox flag is passed on', async () => {
    await run(['webhook', PUBLIC], { SENT_SANDBOX: 'true' });
    assert.equal(standIn.last('POST /v3/webhooks').body.sandbox, true);
  });
});

describe('number', () => {
  const enable = (extra: string[] = [], env: Record<string, string | undefined> = {}) => run(['number', '--url', PUBLIC, ...extra], { VOICE_NUMBER, ...env });

  test('turns calls on, writes the secret with mode 0600 and does not print it', async () => {
    const result = await enable();
    assert.equal(result.code, 0);
    assert.equal(readFileSync(envFile(), 'utf8'), `SENT_VOICE_CALLBACK_SECRET=${standIn.state.voiceSecret}\n`);
    assert.equal(modeOf(envFile()), 0o600);
    assert.ok(!result.text.includes(standIn.state.voiceSecret as string));
    assert.ok(result.out.some((line) => line.includes('SENT_VOICE_CALLBACK_SECRET (mode 0600) and is not printed')));
  });

  test('the request has the number, the callback address and the sandbox flag', async () => {
    await enable();
    assert.deepEqual(standIn.last('POST /v3/channels/voice').body, { number: VOICE_NUMBER, callback_url: `${PUBLIC}/voice/callback`, sandbox: false });
  });

  test('the output masks the number and names the callback address', async () => {
    const result = await enable();
    assert.equal(result.out[0], `Calls are on for +1 *** *** 0100 (active). Sent asks ${PUBLIC}/voice/callback about each call.`);
    assert.ok(!result.out.some((line) => line.includes(VOICE_NUMBER)));
  });

  test('a number given on the command line wins over VOICE_NUMBER', async () => {
    await run(['number', '+14155550123', '--url', PUBLIC], { VOICE_NUMBER });
    assert.equal(standIn.last('POST /v3/channels/voice').body.number, '+14155550123');
  });

  test('a ten digit number is read with the default country code', async () => {
    await run(['number', '4155550123', '--url', PUBLIC]);
    assert.equal(standIn.last('POST /v3/channels/voice').body.number, '+14155550123');
  });

  test('the callback address can come from PUBLIC_URL', async () => {
    await run(['number'], { VOICE_NUMBER, PUBLIC_URL: `${PUBLIC}/` });
    assert.equal(standIn.last('POST /v3/channels/voice').body.callback_url, `${PUBLIC}/voice/callback`);
  });

  test('a missing number is explained', async () => {
    const result = await run(['number', '--url', PUBLIC]);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Give the Sent number in international format, for example: npm run setup:number -- +14155550100']);
  });

  test('a malformed number is explained', async () => {
    const result = await run(['number', 'not-a-number', '--url', PUBLIC]);
    assert.equal(result.code, 1);
    assert.match(result.err[0] ?? '', /^Give the Sent number in international format/);
    assert.equal(standIn.requests.length, 0);
  });

  test('a missing address is explained and nothing is requested', async () => {
    const result = await run(['number'], { VOICE_NUMBER });
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Give the public address of this app with --url or PUBLIC_URL, for example: npm run setup:number -- --url https://calls.example.org']);
    assert.equal(standIn.requests.length, 0);
  });

  test('an address that is not a web address is refused', async () => {
    const result = await run(['number', '--url', 'calls.maplestreetdental.test'], { VOICE_NUMBER });
    assert.equal(result.code, 1);
    assert.equal(standIn.requests.length, 0);
  });

  test('an answer without a secret says how to get one and writes nothing', async () => {
    standIn.state.voiceSecret = null;
    const result = await enable();
    assert.equal(result.code, 0);
    assert.ok(result.out.some((line) => line.startsWith('Sent keeps the secret that it showed when calls were first turned on.')));
    assert.equal(existsSync(envFile()), false);
  });

  test('--rotate asks for a new secret and does not enable calls again', async () => {
    const result = await run(['number', '--rotate'], { VOICE_NUMBER });
    assert.equal(result.code, 0);
    assert.equal(standIn.requestsTo('POST /v3/channels/voice').length, 0);
    assert.equal(standIn.last('POST /v3/channels/voice/:number/rotate-secret').path, `/v3/channels/voice/${VOICE_NUMBER}/rotate-secret`);
    assert.equal(readFileSync(envFile(), 'utf8'), `SENT_VOICE_CALLBACK_SECRET=${standIn.state.rotatedSecret}\n`);
    assert.equal(result.out[0], 'New callback secret for +1 *** *** 0100. The old one stopped working the moment Sent answered, so update the app now.');
  });

  test('--rotate replaces the earlier secret in .env', async () => {
    writeFileSync(envFile(), 'SENT_VOICE_CALLBACK_SECRET=old\nOTHER=1\n');
    await run(['number', '--rotate'], { VOICE_NUMBER });
    assert.equal(readFileSync(envFile(), 'utf8'), `SENT_VOICE_CALLBACK_SECRET=${standIn.state.rotatedSecret}\nOTHER=1\n`);
  });

  test('--rotate without a secret in the answer fails and writes nothing', async () => {
    standIn.state.rotatedSecret = null;
    const result = await run(['number', '--rotate'], { VOICE_NUMBER });
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Sent did not return a callback secret.']);
    assert.equal(existsSync(envFile()), false);
  });

  test('without --test the output points to the doctor command', async () => {
    const result = await enable();
    assert.equal(result.out.at(-1), 'Start the app, then run npm run doctor -- --test to have Sent send a test question to it.');
  });

  test('--test with an ok outcome ends with the success line', async () => {
    const result = await enable(['--test']);
    assert.equal(result.code, 0);
    assert.equal(result.out.at(-1), 'Callback test: ok. The app verified the question and gave an answer that Sent accepted.');
  });

  test('--test with a 401 from the app fails and gives the hint', async () => {
    standIn.state.callbackTest = { outcome: 'http_error', response: { status_code: 401 } };
    const result = await enable(['--test']);
    assert.equal(result.code, 1);
    assert.equal(result.err[0], 'Callback test: http_error');
    assert.equal(result.err[1], 'The app answered 401. Its SENT_VOICE_CALLBACK_SECRET does not match the number. Run npm run setup:number -- --rotate and update the app.');
  });

  test('--test with an http error other than 401 gives no secret hint', async () => {
    standIn.state.callbackTest = { outcome: 'http_error', response: { status_code: 500 } };
    const result = await enable(['--test']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Callback test: http_error']);
  });

  test('--test with an invalid answer shows the reason, the message and the field', async () => {
    standIn.state.callbackTest = { outcome: 'invalid_answer', error: { reason: 'unknown_action', message: 'The action is not known.', path: 'action.action' } };
    const result = await enable(['--test']);
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, ['Callback test: invalid_answer (unknown_action). The action is not known. Field: action.action.']);
  });

  test('--rotate --test runs the test after the new secret is saved', async () => {
    const result = await run(['number', '--rotate', '--test'], { VOICE_NUMBER });
    assert.equal(result.code, 0);
    assert.equal(existsSync(envFile()), true);
    assert.equal(standIn.requestsTo('POST /v3/channels/voice/:number/test').length, 1);
  });

  test('an account without phone calls gets the Sent support hint', async () => {
    standIn.fail('POST /v3/channels/voice', 403, { code: 'BUSINESS_023', message: 'Voice is not enabled for this account' });
    const result = await enable();
    assert.equal(result.code, 1);
    assert.match(result.err[0] ?? '', /Phone calls must be enabled for the account by Sent support \(support@sent\.dm\)\.$/);
  });

  test('a rejected API key is explained', async () => {
    standIn.fail('POST /v3/channels/voice', 401);
    const result = await enable();
    assert.deepEqual(result.err, ['Sent rejected the API key. Check SENT_DM_API_KEY.']);
  });

  test('the sandbox flag is passed on', async () => {
    await enable([], { SENT_SANDBOX: 'true' });
    assert.equal(standIn.last('POST /v3/channels/voice').body.sandbox, true);
  });
});

describe('doctor on Vercel settings', () => {
  const POSTGRES = 'postgres://tester@localhost/calls';
  const SECRET = 'Zk3pQ9vLm2XcT7bRw5HnY8dA';

  test('with VERCEL set the output includes the database and the periodic checks', async () => {
    const result = await run(['doctor'], configured({ VERCEL: '1', DATABASE_URL: POSTGRES, CRON_SECRET: SECRET }));
    assert.equal(result.code, 0, result.text);
    assert.match(result.text, /\[ok {2}\] Database: Postgres is in use/);
    assert.match(result.text, /\[ok {2}\] Periodic checks: CRON_SECRET is set/);
    assert.ok(!result.text.includes(SECRET));
  });

  test('--vercel checks the local settings as Vercel would read them', async () => {
    const result = await run(['doctor', '--vercel'], configured({ DATABASE_URL: POSTGRES, CRON_SECRET: SECRET }));
    assert.equal(result.code, 0, result.text);
    assert.match(result.text, /\[ok {2}\] Database/);
    assert.match(result.text, /\[ok {2}\] Periodic checks/);
  });

  test('--vercel lists what is missing for Vercel', async () => {
    const result = await run(['doctor', '--vercel'], configured());
    assert.equal(result.code, 1);
    assert.match(result.text, /The configuration has problems/);
    assert.match(result.text, /No Postgres database is set/);
    assert.match(result.text, /CRON_SECRET is not set/);
  });

  test('without the flag no Vercel line appears and a missing cron secret is not a problem', async () => {
    const result = await run(['doctor'], configured());
    assert.equal(result.code, 0, result.text);
    assert.doesNotMatch(result.text, /Periodic checks|Database:/);
  });

  test('the usage text names the flag', () => {
    assert.ok(USAGE.includes('--vercel'));
  });
});

describe('doctor', () => {
  const lines = (result: { out: string[] }) => result.out.slice(0, -1);
  const FIX = 'Something needs your attention. Fix the lines marked FAIL and run the command again.';
  const OK = 'Everything that the command can check is in place.';

  test('a fully configured setup shows every line and exits 0', async () => {
    const result = await run(['doctor'], configured());
    assert.equal(result.code, 0);
    assert.deepEqual(result.out, [
      '[ok  ] Sent API key: Connected to the Sent account "Maple Street Dental".',
      '[ok  ] Voice number: +1 *** *** 0100 takes calls.',
      `[ok  ] Callback address: Sent asks ${PUBLIC}/voice/callback about each call.`,
      '[ok  ] Callback secret: SENT_VOICE_CALLBACK_SECRET is set, so questions are verified.',
      `[ok  ] Webhook: ${PUBLIC}/webhooks/sent receives call and message events.`,
      '[ok  ] Text template: "missed_call_text_back_no_link" is approved.',
      '[ok  ] Replies: The account has a sender that can receive replies.',
      '[ok  ] Phone to ring: Calls ring +1 *** *** 0111 for 20 seconds.',
      '[ok  ] Admin password: The admin page is behind a password.',
      '[info] Alerts: ALERT_WEBHOOK_URL is not set, so no alerts are posted.',
      OK,
    ]);
    assert.deepEqual(result.err, []);
  });

  test('a rejected API key fails the first line and marks the others as not checked', async () => {
    const env = configured();
    standIn.fail('GET /v3/me', 401);
    const result = await run(['doctor'], env);
    assert.equal(result.code, 1);
    assert.equal(result.out[0], '[FAIL] Sent API key: Sent rejected the API key. Check SENT_DM_API_KEY.');
    assert.equal(result.out[1], '[warn] Voice number: Not checked because Sent did not accept the API key.');
    assert.equal(result.out.at(-1), FIX);
  });

  test('an account without calls fails the number line', async () => {
    const env = configured();
    standIn.state.voiceNumbers = [];
    const result = await run(['doctor'], env);
    assert.equal(result.code, 1);
    assert.match(result.out[1] ?? '', /^\[FAIL\] Voice number: No number has phone calls turned on\./);
    assert.equal(result.out.at(-1), FIX);
  });

  test('a number without calls turned on fails with its masked number', async () => {
    const env = configured();
    standIn.state.voiceNumbers = [{ number: '+14155550123', status: 'ACTIVE' }];
    const result = await run(['doctor'], env);
    assert.equal(result.code, 1);
    assert.equal(result.out[1], '[FAIL] Voice number: +1 *** *** 0100 does not have calls turned on. Run npm run setup:number.');
  });

  test('a wrong callback address fails and names both addresses', async () => {
    const env = configured();
    standIn.state.voiceNumbers[0].callback_url = 'https://old.maplestreetdental.test/voice/callback';
    const result = await run(['doctor'], env);
    assert.equal(result.code, 1);
    assert.ok(result.out.includes(`[FAIL] Callback address: The number points at https://old.maplestreetdental.test/voice/callback but this app listens at ${PUBLIC}/voice/callback. Run npm run setup:number.`));
  });

  test('a number routed to a voice agent fails and says to remove the agent', async () => {
    const env = configured();
    standIn.state.voiceNumbers[0].routes_to = 'agent';
    const result = await run(['doctor'], env);
    assert.equal(result.code, 1);
    assert.ok(result.out.includes('[FAIL] Callback address: Calls to this number go to "agent" and not to this app. Remove the voice agent from the number.'));
  });

  test('a missing webhook fails and names the setup command', async () => {
    const env = configured();
    standIn.state.webhooks = [];
    const result = await run(['doctor'], env);
    assert.equal(result.code, 1);
    assert.ok(result.out.some((line) => line.startsWith(`[FAIL] Webhook: No active webhook sends call and message events to ${PUBLIC}/webhooks/sent. Run npm run setup:webhook.`)));
  });

  test('a webhook that misses an event type is a warning and keeps exit code 0', async () => {
    const env = configured();
    standIn.state.webhooks[0].event_types = ['call'];
    const result = await run(['doctor'], env);
    assert.equal(result.code, 0);
    assert.ok(result.out.includes(`[warn] Webhook: ${PUBLIC}/webhooks/sent misses the message events. Run npm run setup:webhook again.`));
    assert.equal(result.out.at(-1), OK);
  });

  test('a pending template is a warning and keeps exit code 0', async () => {
    const env = configured();
    standIn.state.templates = [{ id: '1', name: 'missed_call_text_back_no_link', status: 'PENDING' }];
    const result = await run(['doctor'], env);
    assert.equal(result.code, 0);
    assert.ok(result.out.includes('[warn] Text template: "missed_call_text_back_no_link" is pending. Sent blocks texts until it is approved.'));
  });

  test('a missing template fails and names the setup command', async () => {
    const env = configured();
    standIn.state.templates = [];
    const result = await run(['doctor'], env);
    assert.equal(result.code, 1);
    assert.ok(result.out.includes('[FAIL] Text template: "missed_call_text_back_no_link" does not exist on the account. Run npm run setup:templates.'));
  });

  test('a missing callback secret fails', async () => {
    const result = await run(['doctor'], configured({ SENT_VOICE_CALLBACK_SECRET: '' }));
    assert.equal(result.code, 1);
    assert.ok(result.out.includes('[FAIL] Callback secret: SENT_VOICE_CALLBACK_SECRET is not set, so every question is refused. Run npm run setup:number to get it.'));
  });

  test('a missing webhook secret is a warning', async () => {
    const result = await run(['doctor'], configured({ SENT_DM_WEBHOOK_SECRET: '' }));
    assert.equal(result.code, 0);
    assert.ok(result.out.includes('[warn] Webhook: The webhook exists, but SENT_DM_WEBHOOK_SECRET is not set here, so its events are refused.'));
  });

  test('without PUBLIC_URL the callback address cannot be compared and is a warning', async () => {
    const result = await run(['doctor'], configured({ PUBLIC_URL: '' }));
    assert.equal(result.code, 0);
    assert.ok(result.out.some((line) => line.startsWith('[warn] Callback address: The number points at')));
  });

  test('a short admin password is a warning', async () => {
    const result = await run(['doctor'], configured({ ADMIN_PASSWORD: 'short' }));
    assert.ok(result.out.includes('[warn] Admin password: ADMIN_PASSWORD is shorter than 8 characters.'));
    assert.equal(result.code, 0);
  });

  test('the report never contains a full phone number', async () => {
    const result = await run(['doctor'], configured());
    assert.ok(!result.text.includes(VOICE_NUMBER));
    assert.ok(!result.text.includes('+14155550111'));
  });

  test('--test adds the callback test result', async () => {
    const result = await run(['doctor', '--test'], configured());
    assert.equal(result.code, 0);
    assert.ok(result.out.includes('Callback test: ok. The app verified the question and gave an answer that Sent accepted.'));
    assert.equal(result.out.at(-1), OK);
  });

  test('--test with a 401 from the app fails and gives the hint', async () => {
    const env = configured();
    standIn.state.callbackTest = { outcome: 'http_error', response: { status_code: 401 } };
    const result = await run(['doctor', '--test'], env);
    assert.equal(result.code, 1);
    assert.equal(result.err[0], 'Callback test: http_error');
    assert.match(result.err[1] ?? '', /^The app answered 401\./);
    assert.equal(result.out.at(-1), FIX);
  });

  test('without --test no callback test is requested', async () => {
    await run(['doctor'], configured());
    assert.equal(standIn.requestsTo('POST /v3/channels/voice/:number/test').length, 0);
  });

  test('configuration problems are listed one per line and nothing is requested', async () => {
    const result = await run(['doctor'], configured({ BUSINESS_NAME: undefined, RING_SECONDS: '3', QUIET_HOURS: '9pm-8am' }));
    assert.equal(result.code, 1);
    assert.deepEqual(result.err, [
      'The configuration has problems:',
      '  - BUSINESS_NAME is not set. It appears in the text and in the spoken message, for example "Maple Street Dental"',
      '  - QUIET_HOURS: "9pm" is not a time. Write times as 09:00 or 17:30.',
      '  - RING_SECONDS must be a whole number between 5 and 60 (how long the phone rings before the call counts as missed), got "3"',
    ]);
    assert.equal(standIn.requests.length, 0);
  });

  test('a missing API key is reported as a configuration problem', async () => {
    const result = await run(['doctor'], configured({ SENT_DM_API_KEY: undefined }));
    assert.equal(result.code, 1);
    assert.equal(result.err[1], '  - SENT_DM_API_KEY is not set. Create a key at https://app.sent.dm/dashboard/api-keys');
  });

  test('the lines of the report come before the closing sentence', async () => {
    const result = await run(['doctor'], configured());
    assert.equal(lines(result).length, 10);
  });
});
