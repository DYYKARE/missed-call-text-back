import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Config, ConfigError, loadConfig } from '../src/config';
import { type Sent, createSentClient, explainSentError } from '../src/messenger';
import { maskPhone, normalizePhone } from '../src/phone';
import { checkReadiness } from '../src/readiness';
import { setEnvValue } from './env-file';
import { signBody } from './sign';

export interface CliContext {
  env: NodeJS.ProcessEnv;
  root: string;
  out: (line: string) => void;
  err: (line: string) => void;
  sent?: Sent;
  fetcher?: typeof fetch;
}

export const USAGE = `Usage:
  npm run setup:templates
  npm run setup:webhook -- https://your-public-address
  npm run setup:number -- [+14155550100] [--url https://your-public-address] [--rotate] [--test]
  npm run doctor -- [--test] [--vercel]
  npm run simulate -- <missed|answered|voicemail|hidden|repeat|reply|stop|status> [--url http://localhost:3000] [--from +14155550142] [--text "..."] [--message <id>] [--allow-live]`;

const WEBHOOK_EVENTS = ['call', 'message', 'contact'];

function clientFor(ctx: CliContext): Sent | undefined {
  if (ctx.sent) return ctx.sent;
  const apiKey = ctx.env.SENT_DM_API_KEY?.trim();
  if (!apiKey) {
    ctx.err('SENT_DM_API_KEY is not set. Add it to .env first.');
    return undefined;
  }
  return createSentClient({
    apiKey,
    ...(ctx.env.SENT_BASE_URL && { baseURL: ctx.env.SENT_BASE_URL }),
    sandbox: ctx.env.SENT_SANDBOX === 'true',
    templates: { withLink: ctx.env.SENT_TEMPLATE_NAME || 'missed_call_text_back', noLink: ctx.env.SENT_TEMPLATE_NO_LINK_NAME || 'missed_call_text_back_no_link' },
    maxRetries: 1,
  });
}

const flag = (args: string[], name: string) => args.includes(name);

const isSandbox = (ctx: CliContext) => ctx.env.SENT_SANDBOX === 'true';
const SANDBOX_NOTE = 'SENT_SANDBOX is true, so Sent only validated the request and changed nothing on the account. Nothing was written to .env.';

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function positional(args: string[], valued: string[]): string[] {
  const found: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (valued.includes(arg)) i++;
    else if (!arg.startsWith('--')) found.push(arg);
  }
  return found;
}

function explain(err: unknown): string {
  return explainSentError(err)?.message ?? (err instanceof Error ? err.message : String(err));
}

async function templates(ctx: CliContext): Promise<number> {
  const sent = clientFor(ctx);
  if (!sent) return 1;
  const dir = join(ctx.root, 'docs', 'templates');
  const existing = await sent.templateNames();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const definition = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    if (existing.has(definition.name)) {
      ctx.out(`${definition.name}: already exists with status ${existing.get(definition.name)?.toLowerCase()}, skipped`);
      continue;
    }
    ctx.out(`${definition.name}: created, status ${(await sent.createTemplate(definition)).toLowerCase()}`);
  }
  ctx.out(isSandbox(ctx) ? SANDBOX_NOTE : 'Sent reviews each new template before it can be used. Until the template is approved, Sent blocks the text-back.');
  return 0;
}

async function webhook(ctx: CliContext, args: string[]): Promise<number> {
  const sent = clientFor(ctx);
  if (!sent) return 1;
  const base = (positional(args, [])[0] ?? ctx.env.PUBLIC_URL ?? '').replace(/\/+$/, '');
  if (!base) {
    ctx.err('Give the public address of this app, for example: npm run setup:webhook -- https://calls.example.org');
    return 1;
  }
  if (!/^https:\/\//.test(base)) {
    ctx.err('The webhook address must start with https://');
    return 1;
  }
  const url = `${base}/webhooks/sent`;
  const duplicate = (await sent.webhooks()).find((h) => h.endpointUrl.replace(/\/+$/, '') === url && h.active);
  if (duplicate && !flag(args, '--force')) {
    ctx.err(`A webhook for ${url} already exists (${duplicate.id}). Sent shows its signing secret only once, so delete that webhook in the Sent dashboard and run this command again, or add --force to create a second one.`);
    return 1;
  }
  const created = await sent.createWebhook({ name: 'Missed call text-back', url, eventTypes: WEBHOOK_EVENTS });
  ctx.out(`Webhook registered for ${WEBHOOK_EVENTS.join(', ')} events: ${created.url}`);
  if (isSandbox(ctx)) {
    ctx.out(SANDBOX_NOTE);
    return 0;
  }
  setEnvValue(join(ctx.root, '.env'), 'SENT_DM_WEBHOOK_SECRET', created.secret);
  ctx.out('The signing secret was saved to .env as SENT_DM_WEBHOOK_SECRET. Restart the app so that it reads it.');
  return 0;
}

async function number(ctx: CliContext, args: string[]): Promise<number> {
  const sent = clientFor(ctx);
  if (!sent) return 1;
  const defaultCode = ctx.env.DEFAULT_COUNTRY_CODE || '+1';
  const number = normalizePhone(positional(args, ['--url'])[0] ?? ctx.env.VOICE_NUMBER, defaultCode);
  if (!number) {
    ctx.err('Give the Sent number in international format, for example: npm run setup:number -- +14155550100');
    return 1;
  }
  const base = (option(args, '--url') ?? ctx.env.PUBLIC_URL ?? '').replace(/\/+$/, '');
  const envFile = join(ctx.root, '.env');
  let secret: string | null = null;

  if (flag(args, '--rotate')) {
    secret = await sent.rotateVoiceSecret(number);
    if (!isSandbox(ctx)) ctx.out(`New callback secret for ${maskPhone(number)}. The old one stopped working the moment Sent answered, so update the app now.`);
  } else {
    if (!/^https?:\/\//.test(base)) {
      ctx.err('Give the public address of this app with --url or PUBLIC_URL, for example: npm run setup:number -- --url https://calls.example.org');
      return 1;
    }
    const enabled = await sent.enableVoice({ number, callbackUrl: `${base}/voice/callback` });
    ctx.out(`${isSandbox(ctx) ? 'Sandbox: calls would be turned on' : 'Calls are on'} for ${maskPhone(enabled.number)} (${enabled.status.toLowerCase() || 'status unknown'}). Sent asks ${enabled.callbackUrl ?? `${base}/voice/callback`} about each call.`);
    secret = enabled.secret;
    if (!secret) ctx.out('Sent keeps the secret that it showed when calls were first turned on. If you lost it, run npm run setup:number -- --rotate.');
    ctx.out('A callback address change takes effect right away. Binding a voice agent to a number instead would take about an hour.');
  }

  if (secret && isSandbox(ctx)) {
    ctx.out(SANDBOX_NOTE);
  } else if (secret) {
    setEnvValue(envFile, 'SENT_VOICE_CALLBACK_SECRET', secret);
    ctx.out(`The callback secret was saved to ${envFile} as SENT_VOICE_CALLBACK_SECRET (mode 0600) and is not printed. Sent shows it only once, so copy it from that file into the settings of your host as well.`);
  }
  if (flag(args, '--test')) return runCallbackTest(ctx, sent, number);
  ctx.out('Start the app, then run npm run doctor -- --test to have Sent send a test question to it.');
  return 0;
}

async function runCallbackTest(ctx: CliContext, sent: Sent, number: string): Promise<number> {
  if (isSandbox(ctx)) {
    ctx.out('Callback test skipped: with SENT_SANDBOX=true Sent does not contact the app. Turn the sandbox off to run it.');
    return 0;
  }
  const result = await sent.testVoiceCallback(number);
  if (result.outcome === 'ok') {
    ctx.out('Callback test: ok. The app verified the question and gave an answer that Sent accepted.');
    return 0;
  }
  ctx.err(`Callback test: ${result.outcome}${result.reason ? ` (${result.reason})` : ''}${result.message ? `. ${result.message}` : ''}${result.path ? ` Field: ${result.path}.` : ''}`);
  if (result.outcome === 'http_error' && result.statusCode === 401) ctx.err('The app answered 401. Its SENT_VOICE_CALLBACK_SECRET does not match the number. Run npm run setup:number -- --rotate and update the app.');
  return 1;
}

async function doctor(ctx: CliContext, args: string[]): Promise<number> {
  let config: Config;
  try {
    config = loadConfig(flag(args, '--vercel') ? { ...ctx.env, VERCEL: ctx.env.VERCEL || '1' } : ctx.env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    ctx.err('The configuration has problems:');
    for (const problem of err.problems) ctx.err(`  - ${problem}`);
    return 1;
  }
  const sent = clientFor(ctx);
  if (!sent) return 1;
  const checks = await checkReadiness({ config, sent });
  const labels = { ok: 'ok  ', warn: 'warn', fail: 'FAIL', info: 'info' };
  for (const check of checks) ctx.out(`[${labels[check.status]}] ${check.label}: ${check.detail}`);
  let failed = checks.some((c) => c.status === 'fail');
  if (flag(args, '--test')) failed = (await runCallbackTest(ctx, sent, config.voiceNumber)) !== 0 || failed;
  ctx.out(failed ? 'Something needs your attention. Fix the lines marked FAIL and run the command again.' : 'Everything that the command can check is in place.');
  return failed ? 1 : 0;
}

interface Posted {
  status: number;
  body: unknown;
}

async function simulate(ctx: CliContext, args: string[]): Promise<number> {
  const scenario = positional(args, ['--url', '--from', '--text', '--message'])[0];
  const names = ['missed', 'answered', 'voicemail', 'hidden', 'repeat', 'reply', 'stop', 'status'];
  if (!scenario || !names.includes(scenario)) {
    ctx.err(USAGE);
    return 1;
  }
  const base = (option(args, '--url') ?? `http://localhost:${ctx.env.PORT || 3000}`).replace(/\/+$/, '');
  const callbackSecret = ctx.env.SENT_VOICE_CALLBACK_SECRET ?? '';
  const webhookSecret = ctx.env.SENT_DM_WEBHOOK_SECRET ?? '';
  const voiceNumber = normalizePhone(ctx.env.VOICE_NUMBER, ctx.env.DEFAULT_COUNTRY_CODE || '+1');
  if (!callbackSecret || !webhookSecret || !voiceNumber) {
    ctx.err('Set VOICE_NUMBER, SENT_VOICE_CALLBACK_SECRET and SENT_DM_WEBHOOK_SECRET in .env, the same values that the running app uses.');
    return 1;
  }
  const post = ctx.fetcher ?? fetch;

  const info = (await post(`${base}/api/config`).then((r) => r.json(), () => undefined)) as { sandbox?: boolean } | undefined;
  if (!info) {
    ctx.err(`Cannot reach the app at ${base}. Start it first with npm run dev.`);
    return 1;
  }
  if (info.sandbox !== true && !flag(args, '--allow-live')) {
    ctx.err('The app is not in sandbox mode, so a simulated missed call would send a real text through your Sent account. Start the app with SENT_SANDBOX=true, or add --allow-live if you really want that.');
    return 1;
  }

  const send = async (path: string, secret: string, body: unknown): Promise<Posted> => {
    const raw = JSON.stringify(body);
    const id = randomUUID();
    const timestamp = Math.floor(Date.now() / 1000);
    const response = await post(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-id': id, 'x-webhook-timestamp': String(timestamp), 'x-webhook-signature': signBody(secret, id, timestamp, raw) },
      body: raw,
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };

  const caller = normalizePhone(option(args, '--from') ?? '+14155550142', ctx.env.DEFAULT_COUNTRY_CODE || '+1');
  if (!caller) {
    ctx.err('--from must be a phone number in international format.');
    return 1;
  }
  const event = (field: string, name: string, payload: Record<string, unknown>) => ({ field, event: name, timestamp: new Date().toISOString(), payload: { updated_at: new Date().toISOString(), ...payload } });
  const callEvent = (name: string, callId: string, extra: Record<string, unknown> = {}) => event('call', name, { call_id: callId, channel: 'voice', number: voiceNumber, mode: 'inapp', ...extra });
  const show = (label: string, posted: Posted) => ctx.out(`${label}: HTTP ${posted.status} ${JSON.stringify(posted.body)}`);

  const ask = async (from: unknown) => {
    const callId = `call_${randomUUID()}`;
    const answer = await send('/voice/callback', callbackSecret, {
      type: 'call.request',
      version: '1',
      callId,
      number: voiceNumber,
      timestamp: new Date().toISOString(),
      direction: 'inbound',
      from,
      to: { kind: 'number', number: voiceNumber },
    });
    show(`Question for ${callId}`, answer);
    return { callId, answer };
  };

  let worst = 0;
  const check = (posted: Posted) => {
    if (posted.status >= 400) worst = 1;
  };

  if (scenario === 'missed' || scenario === 'repeat') {
    for (let round = 0; round < (scenario === 'repeat' ? 3 : 1); round++) {
      const { callId, answer } = await ask({ kind: 'number', number: caller });
      check(answer);
      const failed = await send('/webhooks/sent', webhookSecret, callEvent('call.failed', callId, { reason: 'no_answer' }));
      show('call.failed no_answer', failed);
      check(failed);
    }
  } else if (scenario === 'answered') {
    const { callId, answer } = await ask({ kind: 'number', number: caller });
    check(answer);
    for (const posted of [await send('/webhooks/sent', webhookSecret, callEvent('call.answered', callId)), await send('/webhooks/sent', webhookSecret, callEvent('call.completed', callId, { duration_seconds: 94 }))]) {
      show('call event', posted);
      check(posted);
    }
  } else if (scenario === 'voicemail') {
    const { callId, answer } = await ask({ kind: 'number', number: caller });
    check(answer);
    const done = await send('/webhooks/sent', webhookSecret, callEvent('call.completed', callId, { duration_seconds: 0 }));
    show('call.completed with no connected time', done);
    check(done);
  } else if (scenario === 'hidden') {
    const { callId, answer } = await ask({ kind: 'anonymous' });
    check(answer);
    const failed = await send('/webhooks/sent', webhookSecret, callEvent('call.failed', callId, { reason: 'no_answer' }));
    show('call.failed no_answer', failed);
    check(failed);
  } else if (scenario === 'reply' || scenario === 'stop') {
    const text = scenario === 'stop' ? 'STOP' : (option(args, '--text') ?? 'Can I come in tomorrow morning?');
    const posted = await send('/webhooks/sent', webhookSecret, event('message', 'message.received', { message_id: randomUUID(), inbound_number: caller, outbound_number: voiceNumber, channel: 'sms', text }));
    show(`message.received "${text}"`, posted);
    check(posted);
  } else {
    const message = option(args, '--message');
    if (!message) {
      ctx.err('Give the id of the text with --message <id>. The admin page and the app log show it.');
      return 1;
    }
    const posted = await send('/webhooks/sent', webhookSecret, event('message', 'message.delivered', { message_id: message, channel: 'sms', message_status: 'DELIVERED' }));
    show('message.delivered', posted);
    check(posted);
  }
  ctx.out(worst === 0 ? 'Done. Open the admin page to see the result.' : 'The app refused at least one request. Check the secrets and the address.');
  return worst;
}

export async function runCli(argv: string[], ctx: CliContext): Promise<number> {
  const [command, ...args] = argv;
  try {
    if (command === 'templates') return await templates(ctx);
    if (command === 'webhook') return await webhook(ctx, args);
    if (command === 'number') return await number(ctx, args);
    if (command === 'doctor') return await doctor(ctx, args);
    if (command === 'simulate') return await simulate(ctx, args);
  } catch (err) {
    ctx.err(explain(err));
    return 1;
  }
  ctx.err(USAGE);
  return 1;
}
