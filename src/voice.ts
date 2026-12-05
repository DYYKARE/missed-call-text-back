import type { Config } from './config';
import { isOpen } from './hours';
import { normalizePhone } from './phone';
import type { Decision } from './store';

export type Address = { kind: 'number'; number: string } | { kind: 'user'; identity: string } | { kind: 'conference'; name: string } | { kind: 'anonymous' } | { kind: 'unknown' };

export interface Question {
  type: string;
  version: string;
  callId: string;
  number: string;
  timestamp: string;
  direction: 'inbound' | 'outbound' | 'unknown';
  from: Address;
  to: Address;
  test: boolean;
  digits: string | null;
}

export type Action =
  | { action: 'connectToNumber'; number: string; callerId?: string; dialTimeoutSeconds?: number; record: false }
  | { action: 'connectToUser'; identity: string; record: false }
  | { action: 'connectToConference'; name: string; record: false }
  | { action: 'hangup' };

export interface Answer {
  instructions?: { instruction: 'say'; text: string; locale: string }[];
  action: Action;
}

export interface Decided {
  decision: Decision;
  answer: Answer;
  missReason: string | null;
}

export type Parsed = { ok: true; question: Question } | { ok: false; status: number; error: string };

const CALL_ID = /^call_[A-Za-z0-9-]{8,64}$/;
const IDENTITY = /^[A-Za-z0-9_-]{1,200}$/;
const ROOM = /^[A-Za-z0-9_-]{1,27}$/;

function address(value: unknown, defaultCountryCode: string): Address {
  if (!value || typeof value !== 'object') return { kind: 'unknown' };
  const entry = value as Record<string, unknown>;
  if (entry.kind === 'anonymous') return { kind: 'anonymous' };
  if (entry.kind === 'number') {
    const number = normalizePhone(entry.number, defaultCountryCode);
    return number ? { kind: 'number', number } : { kind: 'unknown' };
  }
  if (entry.kind === 'user' && typeof entry.identity === 'string') return { kind: 'user', identity: entry.identity };
  if (entry.kind === 'conference' && typeof entry.name === 'string') return { kind: 'conference', name: entry.name };
  return { kind: 'unknown' };
}

export function parseQuestion(raw: string, defaultCountryCode: string): Parsed {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, error: 'The question is not valid JSON.' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, status: 400, error: 'The question must be a JSON object.' };
  const q = body as Record<string, unknown>;
  if (typeof q.type !== 'string' || q.type === '') return { ok: false, status: 400, error: 'The question has no type.' };
  if (q.version !== '1') return { ok: false, status: 400, error: `Question version "${String(q.version)}" is not supported. This app reads version 1.` };
  if (typeof q.callId !== 'string' || !CALL_ID.test(q.callId)) return { ok: false, status: 400, error: 'The question has no valid callId.' };
  const number = normalizePhone(q.number, defaultCountryCode);
  if (!number) return { ok: false, status: 400, error: 'The question has no valid number.' };
  return {
    ok: true,
    question: {
      type: q.type,
      version: q.version,
      callId: q.callId,
      number,
      timestamp: typeof q.timestamp === 'string' ? q.timestamp : '',
      direction: q.direction === 'inbound' || q.direction === 'outbound' ? q.direction : 'unknown',
      from: address(q.from, defaultCountryCode),
      to: address(q.to, defaultCountryCode),
      test: q.test === true,
      digits: typeof q.digits === 'string' ? q.digits : null,
    },
  };
}

const hangup = (): Answer => ({ action: { action: 'hangup' } });

const say = (config: Config, text: string): Answer => ({ instructions: [{ instruction: 'say', text, locale: config.voiceLocale }], action: { action: 'hangup' } });

function passThrough(question: Question): Answer {
  const target = question.to;
  if (target.kind === 'number') return { action: { action: 'connectToNumber', number: target.number, callerId: question.number, record: false } };
  if (target.kind === 'user' && IDENTITY.test(target.identity)) return { action: { action: 'connectToUser', identity: target.identity, record: false } };
  if (target.kind === 'conference' && ROOM.test(target.name)) return { action: { action: 'connectToConference', name: target.name, record: false } };
  return hangup();
}

export function decide(question: Question, config: Config, now: Date): Decided {
  if (question.type !== 'call.request') return { decision: 'passthrough', answer: hangup(), missReason: null };
  if (question.direction !== 'inbound') return { decision: 'passthrough', answer: passThrough(question), missReason: null };

  if (!isOpen(now, config.schedule)) return { decision: 'after_hours', answer: say(config, config.afterHoursMessage), missReason: 'after_hours' };
  if (!config.forwardTo) return { decision: 'no_phones', answer: say(config, config.unavailableMessage), missReason: 'no_phones' };
  return {
    decision: 'ring',
    missReason: null,
    answer: { action: { action: 'connectToNumber', number: config.forwardTo, callerId: question.number, dialTimeoutSeconds: config.ringSeconds, record: false } },
  };
}
