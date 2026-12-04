import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { localDate, zonedTime } from '../src/hours';
import { SqliteStore } from '../src/sqlite-store';
import { DEMO_ENV, DemoSent, PUBLIC_URL, SECRETS, STANDIN_PORT, VOICE_NUMBER, serveDemoSent } from './demo-sent';
import { spawn } from 'node:child_process';
import { signBody } from './sign';

function option(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const standin = () => serveDemoSent({ voiceNumber: VOICE_NUMBER, publicUrl: PUBLIC_URL, templateName: 'missed_call_text_back', templateNoLinkName: 'missed_call_text_back_no_link' }, STANDIN_PORT);

if (process.argv.includes('--standin')) {
  standin();
  console.log(`A stand-in for the Sent API listens on http://localhost:${STANDIN_PORT}. Start the app with SENT_BASE_URL set to that address.`);
} else {
  const dbPath = await seed();
  if (process.argv.includes('--serve')) {
    const port = option('--port') ?? '3001';
    const server = standin();
    const root = new URL('..', import.meta.url).pathname;
    const built = existsSync(`${root}.next/BUILD_ID`);
    console.log(`Starting the app on http://localhost:${port} with the sample database. The sign-in password for this sample is listed in the README.`);
    const child = spawn(`${root}node_modules/.bin/next`, [built ? 'start' : 'dev', '-p', port], { cwd: root, stdio: 'inherit', env: { ...process.env, ...DEMO_ENV, DATABASE_PATH: dbPath } });
    child.on('exit', (code) => {
      server.close();
      process.exit(code ?? 0);
    });
  }
}

async function seed(): Promise<string> {
  const dbPath = option('--db') ?? '/tmp/missed-call-demo.db';
  if (existsSync(dbPath)) {
    if (!process.argv.includes('--force')) {
      console.error(`${dbPath} already exists. Pick a new path with --db, or add --force to replace it.`);
      process.exit(1);
    }
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
  }

  const config = loadConfig({ ...DEMO_ENV, DATABASE_PATH: dbPath });
  const anchor = option('--anchor');
  const anchorAt = anchor && /^\d{1,2}:\d{2}$/.test(anchor) ? zonedTime(localDate(new Date(), config.timezone), Number(anchor.split(':')[0]), Number(anchor.split(':')[1]), config.timezone) : new Date();
  let current = anchorAt;
  const minutesAgo = (minutes: number) => new Date(anchorAt.getTime() - minutes * 60_000);

  const sent = new DemoSent({ voiceNumber: VOICE_NUMBER, publicUrl: PUBLIC_URL, templateName: config.templateName, templateNoLinkName: config.templateNoLinkName });
  const store = new SqliteStore(dbPath);
  const alertFetch = (async () => new Response('ok')) as typeof fetch;
  const app = createApp({ config, store, sent, fetcher: alertFetch, now: () => current });

  const post = async (path: string, secret: string, body: unknown) => {
    const raw = JSON.stringify(body);
    const id = randomUUID();
    const timestamp = Math.floor(Date.now() / 1000);
    const response = await app.api(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': signBody(secret, id, timestamp, raw) },
        body: raw,
      }),
    );
    if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
    await app.background.idle();
  };

  const event = (field: string, name: string, payload: Record<string, unknown>) => ({ field, event: name, timestamp: current.toISOString(), payload: { updated_at: current.toISOString(), ...payload } });
  const callEvent = (name: string, callId: string, extra: Record<string, unknown> = {}) => post('/webhooks/sent', SECRETS.webhook, event('call', name, { call_id: callId, channel: 'voice', number: VOICE_NUMBER, mode: 'inapp', ...extra }));
  const messageEvent = (name: string, id: string, extra: Record<string, unknown> = {}) => post('/webhooks/sent', SECRETS.webhook, event('message', name, { message_id: id, channel: 'sms', ...extra }));
  const inbound = (phone: string, text: string) => post('/webhooks/sent', SECRETS.webhook, event('message', 'message.received', { message_id: randomUUID(), inbound_number: phone, outbound_number: VOICE_NUMBER, channel: 'sms', text }));

  const ring = async (ago: number, from: unknown) => {
    current = minutesAgo(ago);
    const callId = `call_${randomUUID()}`;
    await post('/voice/callback', SECRETS.callback, {
      type: 'call.request',
      version: '1',
      callId,
      number: VOICE_NUMBER,
      timestamp: current.toISOString(),
      direction: 'inbound',
      from,
      to: { kind: 'number', number: VOICE_NUMBER },
    });
    return callId;
  };

  const lastMessage = () => sent.sends.at(-1)?.id as string;
  const at = (ago: number, seconds: number) => {
    current = new Date(minutesAgo(ago).getTime() + seconds * 1000);
  };
  const delivered = async (ago: number) => {
    const id = lastMessage();
    at(ago, 4);
    await messageEvent('message.sent', id);
    at(ago, 9);
    await messageEvent('message.delivered', id);
    return id;
  };
  const caller = (last: string) => ({ kind: 'number', number: `+1415555${last}` });

  const early = await ring(432, caller('0132'));
  await callEvent('call.completed', early, { duration_seconds: 9 });
  const earlyCall = await store.getCall(early);
  const scheduledId = lastMessage();
  if (earlyCall?.textStatus === 'scheduled' && earlyCall.textSendAt && new Date(earlyCall.textSendAt) < anchorAt) {
    const released = new Date(earlyCall.textSendAt);
    current = released;
    await messageEvent('message.scheduled', scheduledId, { scheduled_at: released.toISOString() });
    current = new Date(released.getTime() + 3000);
    await messageEvent('message.sent', scheduledId);
    current = new Date(released.getTime() + 8000);
    await messageEvent('message.delivered', scheduledId);
  } else {
    await delivered(432);
  }

  const answered1 = await ring(355, caller('0118'));
  await callEvent('call.answered', answered1);
  at(351, 0);
  await callEvent('call.completed', answered1, { duration_seconds: 212 });

  const missed1 = await ring(329, caller('0127'));
  at(329, 24);
  await callEvent('call.failed', missed1, { reason: 'no_answer' });
  await delivered(329);
  at(322, 0);
  await inbound('+14155550127', 'Thanks, I will book online.');
  const handled = (await store.listReplies(5))[0];
  if (handled) await store.setReplyHandled(handled.id, true, minutesAgo(310));

  const repeat = await ring(326, caller('0127'));
  at(326, 22);
  await callEvent('call.failed', repeat, { reason: 'no_answer' });

  const busy = await ring(288, caller('0163'));
  at(288, 21);
  await callEvent('call.failed', busy, { reason: 'rejected' });
  await delivered(288);
  at(280, 0);
  await inbound('+14155550163', 'Yes, I need a cleaning this week.');

  const answered2 = await ring(253, caller('0171'));
  await callEvent('call.answered', answered2);
  at(252, 0);
  await callEvent('call.completed', answered2, { duration_seconds: 48 });

  const hidden = await ring(220, { kind: 'anonymous' });
  at(220, 25);
  await callEvent('call.failed', hidden, { reason: 'no_answer' });

  const failing = await ring(182, caller('0189'));
  at(182, 23);
  await callEvent('call.failed', failing, { reason: 'no_answer' });
  at(182, 31);
  await messageEvent('message.failed', lastMessage(), { reason_code: 'DELIVERY_003', reason: 'The account has no sender set up for this destination on this channel.' });

  const stopper = await ring(150, caller('0194'));
  at(150, 25);
  await callEvent('call.failed', stopper, { reason: 'no_answer' });
  await delivered(150);
  at(147, 0);
  await inbound('+14155550194', 'STOP');

  const friday = await ring(115, caller('0102'));
  at(115, 23);
  await callEvent('call.failed', friday, { reason: 'no_answer' });
  await delivered(115);
  at(104, 0);
  await inbound('+14155550102', 'Can I come on Friday afternoon instead?');

  const again = await ring(80, caller('0194'));
  at(80, 26);
  await callEvent('call.failed', again, { reason: 'no_answer' });

  const recent = await ring(35, caller('0177'));
  at(35, 24);
  await callEvent('call.failed', recent, { reason: 'no_answer' });
  const recentId = lastMessage();
  at(35, 6);
  await messageEvent('message.sent', recentId);

  await ring(8, caller('0145'));

  current = anchorAt;
  console.log(`Seeded ${(await store.listCalls(100)).length} calls, ${(await store.listReplies(100)).length} reply items and ${sent.sends.length} texts into ${dbPath}.`);
  await store.close();
  return dbPath;
}
