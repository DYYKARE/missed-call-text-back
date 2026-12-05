import { explainReason } from './fixes';
import { lengthOf, plural, sentence, timeShort, type Tone } from './format';
import type { CallRow, Check, ReplyRow, Settings, Summary } from './types';

const SKIP_REASONS: Record<string, string> = {
  hidden_number: 'The caller hid their number.',
  unknown_caller: 'Sent did not report who called.',
  invalid_number: 'The number is not a valid mobile number.',
  not_mobile: 'The number cannot receive texts.',
  own_number: 'The number belongs to the business.',
  opted_out: 'The caller opted out of texts.',
  recent_text: 'The caller already got a text within the text window.',
  daily_cap: 'The daily limit of texts was reached.',
  not_textable: 'Sent says this number cannot receive texts.',
  not_inbound: 'Only incoming calls get a text.',
};

const MISS_REASONS: Record<string, string> = {
  no_answer: 'Nobody picked up.',
  rejected: 'The phone was busy or declined the call.',
  after_hours: 'The call came after hours.',
  no_phones: 'No phone is set up to ring.',
  short_call: 'The call ended at once.',
  callback_timeout: 'Sent could not use the answer of this app. This is a setup problem.',
  invalid_answer: 'Sent could not use the answer of this app. This is a setup problem.',
  failed: 'The call ended without being answered.',
};

const humanize = (code: string): string => sentence(code.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase()));

export function skipReasonText(code: string | null): string | null {
  if (!code) return null;
  return SKIP_REASONS[code] ?? humanize(code);
}

export function missReasonText(code: string | null): string | null {
  if (!code) return null;
  return MISS_REASONS[code] ?? humanize(code);
}

export const callerName = (call: { phone: string; hidden: boolean }): string => (call.hidden ? 'Hidden number' : call.phone);

export function statusTone(status: string | null | undefined): Tone {
  switch (status) {
    case 'delivered':
    case 'read':
    case 'sent':
      return 'good';
    case 'failed':
    case 'blocked':
    case 'filtered':
      return 'bad';
    case 'pending':
    case 'sending':
    case 'scheduled':
    case 'queued':
    case 'processed':
    case 'routed':
      return 'info';
    default:
      return '';
  }
}

export function outcomeLabel(call: CallRow): string {
  switch (call.outcome) {
    case 'live':
      return call.state === 'answered' ? 'On a call' : 'Ringing now';
    case 'missed':
      return 'Missed';
    case 'answered':
      return 'Answered';
    case 'ignored':
      return 'Not tracked';
  }
}

export function outcomeTone(call: CallRow): Tone {
  switch (call.outcome) {
    case 'live':
      return 'info';
    case 'missed':
      return 'warn';
    case 'answered':
      return 'good';
    case 'ignored':
      return '';
  }
}

export function textPill(call: CallRow, timezone: string): { text: string; tone: Tone } | null {
  const { status, sendAt } = call.text;
  const tone = statusTone(status);
  switch (status) {
    case 'none':
      return call.outcome === 'live' ? null : { text: 'No text', tone };
    case 'skipped':
      return { text: 'No text', tone };
    case 'pending':
    case 'sending':
      return { text: 'Text sending', tone };
    case 'scheduled':
      return { text: sendAt ? `Text scheduled for ${timeShort(timezone, sendAt)}` : 'Text scheduled', tone };
    case 'queued':
    case 'processed':
    case 'routed':
      return { text: 'Text queued', tone };
    case 'sent':
      return { text: 'Text sent', tone };
    case 'delivered':
    case 'read':
      return { text: 'Text delivered', tone };
    case 'failed':
      return { text: 'Text failed', tone };
    case 'blocked':
    case 'filtered':
      return { text: 'Text blocked', tone };
    case 'cancelled':
      return { text: 'Text called off', tone };
    default:
      return { text: humanize(status).replace(/\.$/, ''), tone };
  }
}

export function callSentence(call: CallRow): string {
  switch (call.outcome) {
    case 'live':
      return call.state === 'answered' ? 'The call is in progress.' : 'The phone is ringing now.';
    case 'missed':
      return missReasonText(call.missReason) ?? 'Nobody answered the call.';
    case 'answered':
      return call.durationSeconds ? `The call was answered and lasted ${lengthOf(call.durationSeconds)}.` : 'The call was answered.';
    case 'ignored':
      return 'This call is not tracked, so no text is sent.';
  }
}

export function textNote(call: CallRow): string | null {
  const { status, skipReason, reason } = call.text;
  if (status === 'skipped') return skipReasonText(skipReason);
  if (status === 'failed' || status === 'blocked' || status === 'filtered') {
    const explained = explainReason(reason);
    if (!explained) return 'Sent did not say why.';
    return `Sent says: ${sentence(explained.message)}${explained.fix ? ` ${explained.fix}` : ''}`;
  }
  return null;
}

export type CallFilter = 'all' | 'missed' | 'answered' | 'problems' | 'skipped';

export const CALL_FILTERS: readonly { key: CallFilter; label: string; empty: string }[] = [
  { key: 'all', label: 'All', empty: 'No calls yet. Every call to the business number shows up here.' },
  { key: 'missed', label: 'Missed', empty: 'No missed calls. Calls that nobody picked up show up here.' },
  { key: 'answered', label: 'Answered', empty: 'No answered calls yet.' },
  { key: 'problems', label: 'Text problems', empty: 'No text problems. Texts that failed or were blocked show up here.' },
  { key: 'skipped', label: 'Not texted', empty: 'No calls without a text. Callers who were skipped show up here with the reason.' },
];

export function matchesFilter(call: CallRow, filter: CallFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'missed':
      return call.outcome === 'missed';
    case 'answered':
      return call.outcome === 'answered';
    case 'problems':
      return ['failed', 'blocked', 'filtered'].includes(call.text.status);
    case 'skipped':
      return call.text.status === 'skipped';
  }
}

export function checkTone(status: Check['status']): Tone {
  return { ok: 'good', warn: 'warn', fail: 'bad', info: 'info' }[status] as Tone;
}

export function checkLabel(status: Check['status']): string {
  return { ok: 'OK', warn: 'Warning', fail: 'Problem', info: 'Note' }[status];
}

export function keywordLabel(keyword: ReplyRow['keyword']): string {
  switch (keyword) {
    case 'opt_out':
      return 'Opted out';
    case 'opt_in':
      return 'Opted back in';
    case 'help':
      return 'Asked for help';
    default:
      return 'Keyword';
  }
}

export function usageLine(summary: Summary): string {
  const { used, cap } = summary.dailyTexts;
  const opted = summary.optOuts;
  return `Texts today: ${used} of ${cap}. ${opted} ${opted === 1 ? 'caller has' : 'callers have'} opted out.`;
}

export function settingsRows(settings: Settings, alerts?: Summary['alerts']): { label: string; value: string }[] {
  const alertText = settings.alertsConfigured ? (alerts && alerts.failed > 0 ? `On, ${plural(alerts.failed, 'alert')} failed to send` : 'On') : 'Off';
  return [
    { label: 'Voice number', value: settings.voiceNumber },
    { label: 'Phone that rings', value: settings.forwardTo ?? 'No phone is set up to ring' },
    { label: 'Ring time', value: plural(settings.ringSeconds, 'second') },
    { label: 'Business hours', value: settings.businessHours },
    { label: 'Closed dates', value: settings.closedDates.length ? settings.closedDates.join(', ') : 'None' },
    { label: 'Time zone', value: settings.timezone },
    { label: 'Quiet hours', value: settings.quietHours },
    { label: 'Text window', value: plural(settings.textWindowHours, 'hour') },
    { label: 'Daily cap', value: `${plural(settings.dailyTextCap, 'text')} a day` },
    { label: 'Counts as answered after', value: plural(settings.answeredMinSeconds, 'second') },
    { label: 'Booking link', value: settings.bookingLink ?? 'Not set, so the text has no link' },
    { label: 'Template', value: settings.template },
    { label: 'Alerts', value: alertText },
  ];
}
