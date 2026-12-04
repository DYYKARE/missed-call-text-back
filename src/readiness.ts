import type { Config } from './config';
import { explainSentError, type Sent } from './messenger';
import { maskPhone } from './phone';

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'info';

export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

const make = (id: string, label: string, status: CheckStatus, detail: string): Check => ({ id, label, status, detail });

async function attempt<T>(read: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; message: string; auth: boolean }> {
  try {
    return { ok: true, value: await read() };
  } catch (err) {
    const explained = explainSentError(err);
    return { ok: false, message: explained?.message ?? (err instanceof Error ? err.message : String(err)), auth: explained?.kind === 'auth' };
  }
}

export async function checkReadiness(deps: { config: Config; sent: Sent; origin?: string }): Promise<Check[]> {
  const { config, sent } = deps;
  const base = config.publicUrl || deps.origin || '';
  const callbackUrl = base ? `${base}/voice/callback` : '';
  const webhookUrl = base ? `${base}/webhooks/sent` : '';
  const checks: Check[] = [];

  const account = await attempt(() => sent.account());
  if (!account.ok) {
    checks.push(make('key', 'Sent API key', 'fail', account.message));
    if (account.auth) {
      for (const [id, label] of [['number', 'Voice number'], ['callback', 'Callback address'], ['webhook', 'Webhook'], ['template', 'Text template'], ['replies', 'Replies']] as const) {
        checks.push(make(id, label, 'warn', 'Not checked because Sent did not accept the API key.'));
      }
    }
  } else {
    checks.push(make('key', 'Sent API key', 'ok', `Connected to the Sent account "${account.value.name}".`));
  }

  if (!account.ok && account.auth) return withLocal(checks, config);

  const numbers = await attempt(() => sent.voiceNumbers());
  const mine = numbers.ok ? numbers.value.find((n) => n.number === config.voiceNumber) : undefined;
  if (!numbers.ok) checks.push(make('number', 'Voice number', 'fail', numbers.message));
  else if (numbers.value.length === 0) {
    checks.push(make('number', 'Voice number', 'fail', 'No number has phone calls turned on. Phone calls must be enabled for the account by Sent support (support@sent.dm), then run npm run setup:number.'));
  } else if (!mine) {
    checks.push(make('number', 'Voice number', 'fail', `${maskPhone(config.voiceNumber)} does not have calls turned on. Run npm run setup:number.`));
  } else if (mine.status !== 'ACTIVE') {
    checks.push(make('number', 'Voice number', 'fail', `${maskPhone(config.voiceNumber)} is ${mine.status.toLowerCase()} on Sent.`));
  } else {
    checks.push(make('number', 'Voice number', 'ok', `${maskPhone(config.voiceNumber)} takes calls.`));
  }

  if (mine) {
    if (mine.routesTo && mine.routesTo !== 'callback') {
      checks.push(make('callback', 'Callback address', 'fail', `Calls to this number go to "${mine.routesTo}" and not to this app. Remove the voice agent from the number.`));
    } else if (!mine.callbackUrl) {
      checks.push(make('callback', 'Callback address', 'fail', 'The number has no callback address, so Sent declines every call. Run npm run setup:number.'));
    } else if (!callbackUrl) {
      checks.push(make('callback', 'Callback address', 'warn', `The number points at ${mine.callbackUrl}. Set PUBLIC_URL to check that this is the address of this app.`));
    } else if (mine.callbackUrl.replace(/\/+$/, '') !== callbackUrl) {
      checks.push(make('callback', 'Callback address', 'fail', `The number points at ${mine.callbackUrl} but this app listens at ${callbackUrl}. Run npm run setup:number.`));
    } else {
      checks.push(make('callback', 'Callback address', 'ok', `Sent asks ${callbackUrl} about each call.`));
    }
  }

  checks.push(
    config.callbackSecret
      ? make('secret', 'Callback secret', 'ok', 'SENT_VOICE_CALLBACK_SECRET is set, so questions are verified.')
      : make('secret', 'Callback secret', 'fail', 'SENT_VOICE_CALLBACK_SECRET is not set, so every question is refused. Run npm run setup:number to get it.'),
  );

  const hooks = await attempt(() => sent.webhooks());
  if (!hooks.ok) checks.push(make('webhook', 'Webhook', 'fail', hooks.message));
  else {
    const wanted = ['call', 'message'];
    const active = hooks.value.filter((h) => h.active);
    const covers = (types: string[]) => wanted.every((t) => types.includes(t));
    const exact = webhookUrl ? active.find((h) => h.endpointUrl.replace(/\/+$/, '') === webhookUrl) : undefined;
    const any = active.find((h) => covers(h.eventTypes));
    if (exact && covers(exact.eventTypes)) {
      checks.push(
        config.webhookSecret
          ? make('webhook', 'Webhook', 'ok', `${webhookUrl} receives call and message events.`)
          : make('webhook', 'Webhook', 'warn', 'The webhook exists, but SENT_DM_WEBHOOK_SECRET is not set here, so its events are refused.'),
      );
    } else if (exact) {
      checks.push(make('webhook', 'Webhook', 'warn', `${webhookUrl} misses the ${wanted.filter((t) => !exact.eventTypes.includes(t)).join(' and ')} events. Run npm run setup:webhook again.`));
    } else if (any && !webhookUrl) {
      checks.push(make('webhook', 'Webhook', 'warn', `A webhook for call and message events exists at ${any.endpointUrl}. Set PUBLIC_URL to check that it is this app.`));
    } else {
      checks.push(make('webhook', 'Webhook', 'fail', `No active webhook sends call and message events to ${webhookUrl || 'this app'}. Run npm run setup:webhook. Until then the app only learns about a missed call by asking Sent about calls that are still ringing after the ring time, and replies and delivery updates do not arrive.`));
    }
  }

  const templates = await attempt(() => sent.templateReport());
  const wanted = config.bookingLink ? 'Text with a booking link' : 'Text without a booking link';
  const entry = templates.ok ? templates.value.find((t) => t.purpose === wanted) : undefined;
  if (!templates.ok) checks.push(make('template', 'Text template', 'fail', templates.message));
  else if (!entry) checks.push(make('template', 'Text template', 'fail', 'No template name is configured.'));
  else if (entry.preferredStatus === 'APPROVED') checks.push(make('template', 'Text template', 'ok', `"${entry.preferred}" is approved.`));
  else if (entry.using !== entry.preferred) checks.push(make('template', 'Text template', 'warn', `"${entry.preferred}" is ${entry.preferredStatus.toLowerCase()}, so texts use "${entry.using}" for now.`));
  else if (entry.preferredStatus === 'MISSING') checks.push(make('template', 'Text template', 'fail', `"${entry.preferred}" does not exist on the account. Run npm run setup:templates.`));
  else checks.push(make('template', 'Text template', 'warn', `"${entry.preferred}" is ${entry.preferredStatus.toLowerCase()}. Sent blocks texts until it is approved.`));

  const two = await attempt(() => sent.twoWay());
  if (two.ok) {
    checks.push(
      two.value
        ? make('replies', 'Replies', 'ok', 'The account has a sender that can receive replies.')
        : make('replies', 'Replies', 'warn', 'The account only has a sender name, which sends one way. Callers cannot answer until you add an SMS number, WhatsApp or RCS.'),
    );
  }
  return withLocal(checks, config);
}

function withLocal(checks: Check[], config: Config): Check[] {
  checks.push(
    config.forwardTo
      ? make('forward', 'Phone to ring', 'ok', `Calls ring ${maskPhone(config.forwardTo)} for ${config.ringSeconds} seconds.`)
      : make('forward', 'Phone to ring', 'warn', 'FORWARD_TO is not set, so every call hears the unavailable message and the caller gets a text.'),
  );
  checks.push(
    config.adminPassword
      ? make('admin', 'Admin password', config.adminPassword.length < 8 ? 'warn' : 'ok', config.adminPassword.length < 8 ? 'ADMIN_PASSWORD is shorter than 8 characters.' : 'The admin page is behind a password.')
      : make('admin', 'Admin password', 'warn', 'ADMIN_PASSWORD is not set, so the admin page is open to anyone who can reach this server.'),
  );
  if (config.serverless) {
    checks.push(
      config.databaseUrl
        ? make('database', 'Database', 'ok', 'Postgres is in use, so the data stays between requests.')
        : make('database', 'Database', 'fail', 'No Postgres URL is set. Vercel keeps no files between requests. Connect a Postgres database in the Storage tab or set DATABASE_URL, then redeploy.'),
    );
    checks.push(
      config.cronSecret
        ? make('cron', 'Periodic checks', 'ok', 'CRON_SECRET is set, so Vercel Cron can run /api/cron/tick for the retries and the status checks.')
        : make('cron', 'Periodic checks', 'fail', 'CRON_SECRET is not set, so /api/cron/tick refuses Vercel Cron. Retries, status checks and alerts then wait for a webhook. Set CRON_SECRET and redeploy.'),
    );
  }
  checks.push(
    config.alertWebhookUrl ? make('alerts', 'Alerts', 'info', 'New missed calls and replies are posted to ALERT_WEBHOOK_URL.') : make('alerts', 'Alerts', 'info', 'ALERT_WEBHOOK_URL is not set, so no alerts are posted.'),
  );
  if (config.sandbox) checks.push(make('sandbox', 'Sandbox', 'warn', 'SENT_SANDBOX is true, so texts are validated but never delivered.'));
  return checks;
}
