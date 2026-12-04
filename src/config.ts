import { type QuietHours, type Schedule, parseClosedDates, parseHours, parseQuietHours } from './hours';
import { isE164, normalizePhone } from './phone';

export interface Config {
  port: number;
  webhookSecret: string;
  callbackSecret: string;
  voiceNumber: string;
  forwardTo: string | null;
  ownNumbers: string[];
  ringSeconds: number;
  businessName: string;
  timezone: string;
  schedule: Schedule;
  quiet: QuietHours | null;
  quietHoursText: string;
  businessHoursText: string;
  textWindowHours: number;
  dailyTextCap: number;
  answeredMinSeconds: number;
  bookingLink: string;
  templateName: string;
  templateNoLinkName: string;
  afterHoursMessage: string;
  unavailableMessage: string;
  voiceLocale: string;
  alertWebhookUrl: string;
  publicUrl: string;
  adminPassword: string;
  trustProxy: boolean | number | string;
  defaultCountryCode: string;
  sandbox: boolean;
  databasePath: string;
  databaseUrl: string;
  serverless: boolean;
  cronSecret: string;
}

const MAX_NAME_LENGTH = 40;
const MAX_SPOKEN_LENGTH = 500;

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
  }
}

function validTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems: string[] = [];
  const text = (name: string, fallback = '') => env[name]?.trim() || fallback;

  const required = (name: string, hint: string) => {
    const value = text(name);
    if (!value) problems.push(`${name} is not set. ${hint}`);
    return value;
  };

  const whole = (name: string, fallback: number, min: number, max: number, meaning: string) => {
    const raw = text(name);
    const value = raw === '' ? fallback : Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      problems.push(`${name} must be a whole number between ${min} and ${max} (${meaning}), got "${raw}"`);
      return fallback;
    }
    return value;
  };

  const attempt = <T>(name: string, read: () => T, fallback: T): T => {
    try {
      return read();
    } catch (err) {
      problems.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      return fallback;
    }
  };

  const link = (name: string) => {
    const value = text(name);
    if (value && !/^https?:\/\/[^\s]+$/.test(value)) problems.push(`${name} must be a web address that starts with http:// or https://`);
    return value;
  };

  required('SENT_DM_API_KEY', 'Create a key at https://app.sent.dm/dashboard/api-keys');
  const businessName = required('BUSINESS_NAME', 'It appears in the text and in the spoken message, for example "Maple Street Dental"');
  if (businessName.length > MAX_NAME_LENGTH) {
    problems.push(`BUSINESS_NAME must be ${MAX_NAME_LENGTH} characters or fewer so that it fits the text templates`);
  }

  const defaultCountryCode = text('DEFAULT_COUNTRY_CODE', '+1');
  if (!/^\+[1-9]\d{0,2}$/.test(defaultCountryCode)) problems.push(`DEFAULT_COUNTRY_CODE must look like +1 or +44, got "${defaultCountryCode}"`);

  const phone = (name: string, raw: string): string | null => {
    if (!raw) return null;
    const value = normalizePhone(raw, defaultCountryCode);
    if (!value || !isE164(value)) {
      problems.push(`${name} must be a phone number in international format such as +14155550100, got "${raw}"`);
      return null;
    }
    return value;
  };

  const voiceNumber = phone('VOICE_NUMBER', required('VOICE_NUMBER', 'It is the Sent number that takes the calls, in international format such as +14155550100')) ?? '';
  const forwardTo = phone('FORWARD_TO', text('FORWARD_TO'));
  if (forwardTo && forwardTo === voiceNumber) problems.push('FORWARD_TO must be a different number from VOICE_NUMBER, otherwise the call would ring itself');
  const extraOwn = text('OWN_NUMBERS')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean)
    .map((n) => phone('OWN_NUMBERS', n));
  const ownNumbers = [...new Set([voiceNumber, forwardTo, ...extraOwn].filter((n): n is string => Boolean(n)))];

  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push(`PORT must be a number between 1 and 65535, got "${env.PORT}"`);

  const timezone = text('BUSINESS_TIMEZONE', 'America/New_York');
  if (!validTimezone(timezone)) problems.push(`BUSINESS_TIMEZONE "${timezone}" is not a valid IANA timezone, for example America/New_York`);

  const businessHoursText = text('BUSINESS_HOURS');
  const windows = businessHoursText ? attempt('BUSINESS_HOURS', () => parseHours(businessHoursText), null) : null;
  const closedDates = attempt('CLOSED_DATES', () => parseClosedDates(text('CLOSED_DATES')), []);

  const quietHoursText = env.QUIET_HOURS === undefined ? '21:00-08:00' : text('QUIET_HOURS');
  const quiet = quietHoursText ? attempt('QUIET_HOURS', () => parseQuietHours(quietHoursText), null) : null;

  const windowText = text('TEXT_WINDOW_HOURS', '12');
  const textWindowHours = Number(windowText);
  if (!Number.isFinite(textWindowHours) || textWindowHours < 0.05 || textWindowHours > 720) {
    problems.push(`TEXT_WINDOW_HOURS must be a number of hours between 0.05 and 720, got "${windowText}"`);
  }

  const spoken = (name: string, fallback: string) => {
    const value = text(name, fallback);
    if (value.length > MAX_SPOKEN_LENGTH) problems.push(`${name} must be ${MAX_SPOKEN_LENGTH} characters or fewer so that the caller does not wait through it`);
    return value;
  };

  const templateName = text('SENT_TEMPLATE_NAME', 'missed_call_text_back');
  const templateNoLinkName = text('SENT_TEMPLATE_NO_LINK_NAME', 'missed_call_text_back_no_link');

  const serverless = text('VERCEL') !== '';
  const databaseVariable = ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING'].find((name) => text(name) !== '');
  const databaseUrl = databaseVariable ? text(databaseVariable) : '';
  if (databaseUrl && !/^postgres(ql)?:\/\//.test(databaseUrl)) problems.push(`${databaseVariable} must be a Postgres connection string that starts with postgres:// or postgresql://`);
  if (serverless && !databaseUrl) {
    problems.push(
      'No Postgres database is set. Vercel keeps no files between requests, so the SQLite file cannot be used there. Open the Storage tab of the Vercel project, create a Neon Postgres database, connect it to the project and redeploy. Vercel then sets POSTGRES_URL. You can set DATABASE_URL yourself instead.',
    );
  }

  const cronSecret = env.CRON_SECRET ?? '';
  if (cronSecret !== '' && !/^[\x21-\x7e]{16,}$/.test(cronSecret)) {
    problems.push('CRON_SECRET must be at least 16 characters long and use only letters, numbers and symbols, with no spaces or line breaks, because Vercel sends it in an HTTP header');
  }
  if (serverless && cronSecret === '') {
    problems.push('CRON_SECRET is not set. Vercel Cron sends it to /api/cron/tick, which runs the retries and the status checks, and the route refuses every request without it. Add a random value of at least 16 characters in Settings, Environment Variables, and redeploy.');
  }

  const proxy = text('TRUST_PROXY');
  const trustProxy: boolean | number | string = proxy === '' || proxy === 'false' ? false : proxy === 'true' ? true : /^\d+$/.test(proxy) ? Number(proxy) : proxy;

  const callbackSecret = text('SENT_VOICE_CALLBACK_SECRET');
  const ringSeconds = whole('RING_SECONDS', 20, 5, 60, 'how long the phone rings before the call counts as missed');
  const answeredMinSeconds = whole('ANSWERED_MIN_SECONDS', 1, 0, 600, 'a call that connected for fewer seconds counts as missed');
  const dailyTextCap = whole('DAILY_TEXT_CAP', 200, 1, 100_000, 'the most text-backs sent per business day');

  const afterHoursMessage = spoken('AFTER_HOURS_MESSAGE', `Thank you for calling ${businessName}. We are closed right now. We will text you so that you can tell us what you need, and we will reply when we open.`);
  const unavailableMessage = spoken('UNAVAILABLE_MESSAGE', `Thank you for calling ${businessName}. Nobody can take your call right now. We will text you so that you can tell us what you need.`);
  const bookingLink = link('BOOKING_LINK');
  const alertWebhookUrl = link('ALERT_WEBHOOK_URL');
  const publicUrl = link('PUBLIC_URL').replace(/\/+$/, '');

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    port,
    webhookSecret: text('SENT_DM_WEBHOOK_SECRET'),
    callbackSecret,
    voiceNumber,
    forwardTo,
    ownNumbers,
    ringSeconds,
    businessName,
    timezone,
    schedule: { timezone, windows, closedDates },
    quiet,
    quietHoursText,
    businessHoursText,
    textWindowHours,
    dailyTextCap,
    answeredMinSeconds,
    bookingLink,
    templateName,
    templateNoLinkName,
    afterHoursMessage,
    unavailableMessage,
    voiceLocale: text('VOICE_LOCALE', 'en-US'),
    alertWebhookUrl,
    publicUrl,
    adminPassword: env.ADMIN_PASSWORD ?? '',
    trustProxy,
    defaultCountryCode,
    sandbox: env.SENT_SANDBOX === 'true',
    databasePath: text('DATABASE_PATH', './data/missed-calls.db'),
    databaseUrl,
    serverless,
    cronSecret,
  };
}
