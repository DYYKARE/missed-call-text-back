import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const CLIENT = join(REPO, 'lib', 'client');
const HAS_NODE = spawnSync(process.execPath, ['--version']).status === 0;
const HAS_TSX = existsSync(join(REPO, 'node_modules', 'tsx'));
const SKIP = !HAS_NODE ? 'Node is not available' : !HAS_TSX ? 'tsx is not installed' : false;

type Case = [name: string, expression: string, expected: unknown];
interface Evaluated {
  value?: unknown;
  error?: string;
}

const PRELUDE = `
const call = (over = {}, text = {}) => ({
  id: 'call_aaaa0000-0000-4000-8000-000000000001', phone: '+1 *** *** 0142', hidden: false, direction: 'inbound', decision: 'ring',
  state: 'missed', outcome: 'missed', missReason: 'no_answer', failureReason: null, durationSeconds: null,
  receivedAt: '2026-12-02T15:00:00.000Z', endedAt: null, note: null,
  text: { status: 'queued', skipReason: null, channel: null, reason: null, sendAt: null, updatedAt: null, ...text }, ...over,
});
const summary = (used, cap, optOuts) => ({ today: {}, allTime: {}, repliesOpen: 0, optOuts, dailyTexts: { used, cap }, alerts: { configured: false, pending: 0, failed: 0 } });
const settings = (over = {}) => ({
  businessName: 'Maple Street Dental', voiceNumber: '+1 *** *** 0100', forwardTo: '+1 *** *** 0111', ringSeconds: 20, timezone: 'America/New_York',
  businessHours: 'Always open', closedDates: [], quietHours: 'Off', textWindowHours: 12, dailyTextCap: 200, answeredMinSeconds: 1,
  bookingLink: null, template: 'missed_call_text_back_no_link', alertsConfigured: false, sandbox: false, publicUrl: null, ...over,
});
`;

/** Loads modules from lib/client in a separate Node process, evaluates each expression there and returns the JSON results. */
function evaluate(modules: string[], expressions: string[]): Evaluated[] {
  const imports = modules.map((name) => `import * as ${name} from ${JSON.stringify(pathToFileURL(join(CLIENT, `${name}.ts`)).href)};`).join('\n');
  const script = `${imports}
${PRELUDE}
const scope = { ${modules.join(', ')}, call, summary, settings };
const results = JSON.parse(process.env.EXPRESSIONS).map((expression) => {
  try {
    const value = new Function(...Object.keys(scope), 'return (' + expression + ')')(...Object.values(scope));
    return { value: value === undefined ? null : value };
  } catch (error) {
    return { error: String(error) };
  }
});
process.stdout.write(JSON.stringify(results));`;
  const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: REPO, encoding: 'utf8', env: { ...process.env, EXPRESSIONS: JSON.stringify(expressions) } });
  if (run.status !== 0) throw new Error(`The helper script failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

function suite(title: string, modules: string[], cases: Case[]) {
  describe(title, { skip: SKIP }, () => {
    let results: Evaluated[];
    before(() => {
      results = evaluate(
        modules,
        cases.map((c) => c[1]),
      );
    });
    cases.forEach(([name, , expected], index) => {
      test(name, () => {
        const result = results[index];
        assert.equal(result?.error, undefined, result?.error);
        assert.deepEqual(result?.value, expected);
      });
    });
  });
}

suite('format helpers', ['format'], [
  ['whenMedium shows date and time in the business timezone', "format.whenMedium('America/New_York', '2026-12-02T15:00:00.000Z')", 'Dec 2, 2026, 10:00 AM'],
  ['whenMedium follows daylight saving time', "format.whenMedium('America/New_York', '2026-07-01T15:00:00.000Z')", 'Jul 1, 2026, 11:00 AM'],
  ['whenMedium uses plain spaces', "/[\\u202f\\u00a0]/.test(format.whenMedium('America/New_York', '2026-12-02T15:00:00.000Z'))", false],
  ['whenMedium moves to the next day in a zone ahead of UTC', "format.whenMedium('Australia/Adelaide', '2026-12-02T22:00:00.000Z')", 'Dec 3, 2026, 8:30 AM'],
  ['timeShort shows only the time', "format.timeShort('America/New_York', '2026-12-03T13:00:00.000Z')", '8:00 AM'],
  ['timeShort uses plain spaces', "/[\\u202f\\u00a0]/.test(format.timeShort('Europe/London', '2026-12-02T15:00:00.000Z'))", false],
  ['timeShort reads the timezone of London', "format.timeShort('Europe/London', '2026-12-02T15:00:00.000Z')", '3:00 PM'],
  ['ago says just now under a minute', "format.ago('2026-12-02T15:00:00.000Z', Date.parse('2026-12-02T15:00:59.000Z'))", 'just now'],
  ['ago counts minutes from 60 seconds', "format.ago('2026-12-02T15:00:00.000Z', Date.parse('2026-12-02T15:01:00.000Z'))", '1 min ago'],
  ['ago counts minutes up to an hour', "format.ago('2026-12-02T15:00:00.000Z', Date.parse('2026-12-02T15:59:59.000Z'))", '59 min ago'],
  ['ago counts hours from 3600 seconds', "format.ago('2026-12-02T15:00:00.000Z', Date.parse('2026-12-02T16:00:00.000Z'))", '1 h ago'],
  ['ago counts hours up to a day', "format.ago('2026-12-02T00:00:00.000Z', Date.parse('2026-12-02T23:59:59.000Z'))", '23 h ago'],
  ['ago counts days from 86400 seconds', "format.ago('2026-12-02T15:00:00.000Z', Date.parse('2026-12-03T15:00:00.000Z'))", '1 d ago'],
  ['ago treats a time in the future as just now', "format.ago('2026-12-02T16:00:00.000Z', Date.parse('2026-12-02T15:00:00.000Z'))", 'just now'],
  ['lengthOf shows seconds under a minute', 'format.lengthOf(59)', '59 s'],
  ['lengthOf shows zero seconds', 'format.lengthOf(0)', '0 s'],
  ['lengthOf shows whole minutes without seconds', 'format.lengthOf(120)', '2 min'],
  ['lengthOf shows minutes and seconds', 'format.lengthOf(94)', '1 min 34 s'],
  ['plural uses the singular for one', "format.plural(1, 'second')", '1 second'],
  ['plural uses the plural for zero', "format.plural(0, 'second')", '0 seconds'],
  ['plural uses the plural for many', "format.plural(2, 'alert')", '2 alerts'],
  ['plural accepts an irregular plural', "format.plural(2, 'entry', 'entries')", '2 entries'],
  ['sentence adds a full stop', "format.sentence('The call ended')", 'The call ended.'],
  ['sentence keeps an existing full stop', "format.sentence('The call ended.')", 'The call ended.'],
  ['sentence keeps a question mark and an exclamation mark', "[format.sentence('Ready?'), format.sentence('Ready!')]", ['Ready?', 'Ready!']],
  ['sentence trims spaces', "format.sentence('  Hello  ')", 'Hello.'],
  ['formatPhone groups a US number', "format.formatPhone('+14155550142')", '+1 415 555 0142'],
  ['formatPhone leaves other numbers as they are', "format.formatPhone('+442079460123')", '+442079460123'],
  ['formatPhone leaves an incomplete number as it is', "format.formatPhone('+1415')", '+1415'],
  ['errorMessage reads an Error', "format.errorMessage(new Error('The server is down'))", 'The server is down'],
  ['errorMessage turns other values into text', "[format.errorMessage('plain'), format.errorMessage(42)]", ['plain', '42']],
]);

suite('call descriptions', ['describe'], [
  ['skipReasonText has no text without a code', 'describe.skipReasonText(null)', null],
  ['skipReasonText explains a hidden number', "describe.skipReasonText('hidden_number')", 'The caller hid their number.'],
  ['skipReasonText explains a recent text', "describe.skipReasonText('recent_text')", 'The caller already got a text within the text window.'],
  ['skipReasonText explains the daily cap', "describe.skipReasonText('daily_cap')", 'The daily limit of texts was reached.'],
  ['skipReasonText explains an opt-out', "describe.skipReasonText('opted_out')", 'The caller opted out of texts.'],
  ['skipReasonText turns an unknown code into a sentence', "describe.skipReasonText('something_new')", 'Something new.'],
  ['missReasonText has no text without a code', 'describe.missReasonText(null)', null],
  ['missReasonText explains no answer', "describe.missReasonText('no_answer')", 'Nobody picked up.'],
  ['missReasonText explains a busy phone', "describe.missReasonText('rejected')", 'The phone was busy or declined the call.'],
  ['missReasonText explains a short call', "describe.missReasonText('short_call')", 'The call ended at once.'],
  ['missReasonText turns an unknown code into a sentence', "describe.missReasonText('other_thing')", 'Other thing.'],
  ['callerName shows the masked number', "describe.callerName({ phone: '+1 *** *** 0142', hidden: false })", '+1 *** *** 0142'],
  ['callerName shows a hidden caller', "describe.callerName({ phone: 'Hidden number', hidden: true })", 'Hidden number'],
  ['statusTone is good for delivered, read and sent', "['delivered', 'read', 'sent'].map(describe.statusTone)", ['good', 'good', 'good']],
  ['statusTone is bad for failed, blocked and filtered', "['failed', 'blocked', 'filtered'].map(describe.statusTone)", ['bad', 'bad', 'bad']],
  ['statusTone is info for statuses on the way', "['pending', 'sending', 'scheduled', 'queued', 'processed', 'routed'].map(describe.statusTone)", ['info', 'info', 'info', 'info', 'info', 'info']],
  ['statusTone is empty for none, cancelled and unknown values', "['none', 'cancelled', 'other', null, undefined].map(describe.statusTone)", ['', '', '', '', '']],
  ['outcomeLabel says Ringing now for a live ringing call', "describe.outcomeLabel(call({ outcome: 'live', state: 'ringing' }))", 'Ringing now'],
  ['outcomeLabel says On a call for a live answered call', "describe.outcomeLabel(call({ outcome: 'live', state: 'answered' }))", 'On a call'],
  ['outcomeLabel names missed, answered and ignored calls', "['missed', 'answered', 'ignored'].map((outcome) => describe.outcomeLabel(call({ outcome })))", ['Missed', 'Answered', 'Not tracked']],
  ['outcomeTone follows the outcome', "['live', 'missed', 'answered', 'ignored'].map((outcome) => describe.outcomeTone(call({ outcome })))", ['info', 'warn', 'good', '']],
  ['textPill has nothing for a live call without a text', "describe.textPill(call({ outcome: 'live' }, { status: 'none' }), 'America/New_York')", null],
  ['textPill says No text for a finished call without a text', "describe.textPill(call({}, { status: 'none' }), 'America/New_York')", { text: 'No text', tone: '' }],
  ['textPill says No text for a skipped call', "describe.textPill(call({}, { status: 'skipped' }), 'America/New_York')", { text: 'No text', tone: '' }],
  ['textPill says Text sending while pending or sending', "['pending', 'sending'].map((status) => describe.textPill(call({}, { status }), 'America/New_York'))", [{ text: 'Text sending', tone: 'info' }, { text: 'Text sending', tone: 'info' }]],
  ['textPill shows the scheduled time in the business timezone', "describe.textPill(call({}, { status: 'scheduled', sendAt: '2026-12-03T13:00:00.000Z' }), 'America/New_York')", { text: 'Text scheduled for 8:00 AM', tone: 'info' }],
  ['textPill says Text scheduled when the time is unknown', "describe.textPill(call({}, { status: 'scheduled' }), 'America/New_York')", { text: 'Text scheduled', tone: 'info' }],
  ['textPill says Text queued while Sent works on it', "['queued', 'processed', 'routed'].map((status) => describe.textPill(call({}, { status }), 'America/New_York')?.text)", ['Text queued', 'Text queued', 'Text queued']],
  ['textPill says Text sent', "describe.textPill(call({}, { status: 'sent' }), 'America/New_York')", { text: 'Text sent', tone: 'good' }],
  ['textPill says Text delivered for delivered and read', "['delivered', 'read'].map((status) => describe.textPill(call({}, { status }), 'America/New_York')?.text)", ['Text delivered', 'Text delivered']],
  ['textPill says Text failed in the bad tone', "describe.textPill(call({}, { status: 'failed' }), 'America/New_York')", { text: 'Text failed', tone: 'bad' }],
  ['textPill says Text blocked for blocked and filtered', "['blocked', 'filtered'].map((status) => describe.textPill(call({}, { status }), 'America/New_York')?.text)", ['Text blocked', 'Text blocked']],
  ['textPill says Text called off for a cancelled text', "describe.textPill(call({}, { status: 'cancelled' }), 'America/New_York')", { text: 'Text called off', tone: '' }],
  ['textPill turns an unknown status into words', "describe.textPill(call({}, { status: 'weird_state' }), 'America/New_York')", { text: 'Weird state', tone: '' }],
  ['callSentence describes a ringing call', "describe.callSentence(call({ outcome: 'live', state: 'ringing' }))", 'The phone is ringing now.'],
  ['callSentence describes a call in progress', "describe.callSentence(call({ outcome: 'live', state: 'answered' }))", 'The call is in progress.'],
  ['callSentence gives the reason of a missed call', "describe.callSentence(call({ outcome: 'missed', missReason: 'no_answer' }))", 'Nobody picked up.'],
  ['callSentence has a fallback for a missed call without a reason', "describe.callSentence(call({ outcome: 'missed', missReason: null }))", 'Nobody answered the call.'],
  ['callSentence gives the length of an answered call', "describe.callSentence(call({ outcome: 'answered', durationSeconds: 94 }))", 'The call was answered and lasted 1 min 34 s.'],
  ['callSentence handles an answered call without a length', "describe.callSentence(call({ outcome: 'answered', durationSeconds: null }))", 'The call was answered.'],
  ['callSentence explains an ignored call', "describe.callSentence(call({ outcome: 'ignored' }))", 'This call is not tracked, so no text is sent.'],
  ['textNote explains why a call was skipped', "describe.textNote(call({}, { status: 'skipped', skipReason: 'hidden_number' }))", 'The caller hid their number.'],
  ['textNote adds the fix for a known failure code', "describe.textNote(call({}, { status: 'failed', reason: 'DELIVERY_003: The number cannot receive texts.' }))", 'Sent says: The number cannot receive texts. No sender on the account covers this country. Add a sender for the country in Sent. US numbers need a registered 10DLC sender.'],
  ['textNote has no fix for an unknown failure code', "describe.textNote(call({}, { status: 'blocked', reason: 'BUSINESS_999: Something broke' }))", 'Sent says: Something broke.'],
  ['textNote keeps a reason that has no code', "describe.textNote(call({}, { status: 'filtered', reason: 'Blocked by the carrier' }))", 'Sent says: Blocked by the carrier.'],
  ['textNote admits when Sent gave no reason', "describe.textNote(call({}, { status: 'failed', reason: null }))", 'Sent did not say why.'],
  ['textNote has nothing for a delivered or queued text', "['delivered', 'queued'].map((status) => describe.textNote(call({}, { status })))", [null, null]],
  ['CALL_FILTERS lists the five filters in order', 'describe.CALL_FILTERS.map((f) => f.key)', ['all', 'missed', 'answered', 'problems', 'skipped']],
  ['every filter has a label and an empty message', 'describe.CALL_FILTERS.every((f) => f.label.length > 0 && f.empty.length > 0)', true],
  ['matchesFilter all accepts every call', "describe.matchesFilter(call({ outcome: 'ignored' }), 'all')", true],
  ['matchesFilter missed accepts only missed calls', "['missed', 'answered', 'live'].map((outcome) => describe.matchesFilter(call({ outcome }), 'missed'))", [true, false, false]],
  ['matchesFilter answered accepts only answered calls', "['missed', 'answered', 'live'].map((outcome) => describe.matchesFilter(call({ outcome }), 'answered'))", [false, true, false]],
  ['matchesFilter problems accepts failed, blocked and filtered texts', "['failed', 'blocked', 'filtered', 'delivered', 'skipped'].map((status) => describe.matchesFilter(call({}, { status }), 'problems'))", [true, true, true, false, false]],
  ['matchesFilter skipped accepts only skipped texts', "['skipped', 'failed', 'none'].map((status) => describe.matchesFilter(call({}, { status }), 'skipped'))", [true, false, false]],
  ['checkTone maps each status to a tone', "['ok', 'warn', 'fail', 'info'].map(describe.checkTone)", ['good', 'warn', 'bad', 'info']],
  ['checkLabel maps each status to a word', "['ok', 'warn', 'fail', 'info'].map(describe.checkLabel)", ['OK', 'Warning', 'Problem', 'Note']],
  ['keywordLabel names each keyword', "['opt_out', 'opt_in', 'help', null].map(describe.keywordLabel)", ['Opted out', 'Opted back in', 'Asked for help', 'Keyword']],
  ['usageLine says one caller has opted out', 'describe.usageLine(summary(3, 200, 1))', 'Texts today: 3 of 200. 1 caller has opted out.'],
  ['usageLine says many callers have opted out', 'describe.usageLine(summary(0, 50, 2))', 'Texts today: 0 of 50. 2 callers have opted out.'],
  ['usageLine says zero callers have opted out', 'describe.usageLine(summary(0, 50, 0))', 'Texts today: 0 of 50. 0 callers have opted out.'],
  ['settingsRows lists thirteen rows', 'describe.settingsRows(settings()).length', 13],
  ['settingsRows shows the ring time with a unit', "describe.settingsRows(settings()).find((r) => r.label === 'Ring time').value", '20 seconds'],
  ['settingsRows uses the singular for one second', "describe.settingsRows(settings({ ringSeconds: 1 })).find((r) => r.label === 'Ring time').value", '1 second'],
  ['settingsRows says that no phone rings when FORWARD_TO is not set', "describe.settingsRows(settings({ forwardTo: null })).find((r) => r.label === 'Phone that rings').value", 'No phone is set up to ring'],
  ['settingsRows lists closed dates', "describe.settingsRows(settings({ closedDates: ['2026-12-25', '2026-12-26'] })).find((r) => r.label === 'Closed dates').value", '2026-12-25, 2026-12-26'],
  ['settingsRows says None without closed dates', "describe.settingsRows(settings()).find((r) => r.label === 'Closed dates').value", 'None'],
  ['settingsRows says that the text has no link without a booking link', "describe.settingsRows(settings()).find((r) => r.label === 'Booking link').value", 'Not set, so the text has no link'],
  ['settingsRows shows the daily cap per day', "describe.settingsRows(settings()).find((r) => r.label === 'Daily cap').value", '200 texts a day'],
  ['settingsRows says Off when alerts are not set', "describe.settingsRows(settings()).find((r) => r.label === 'Alerts').value", 'Off'],
  ['settingsRows says On when alerts are set', "describe.settingsRows(settings({ alertsConfigured: true })).find((r) => r.label === 'Alerts').value", 'On'],
  ['settingsRows reports failed alerts', "describe.settingsRows(settings({ alertsConfigured: true }), { configured: true, pending: 0, failed: 2 }).find((r) => r.label === 'Alerts').value", 'On, 2 alerts failed to send'],
  ['settingsRows uses the singular for one failed alert', "describe.settingsRows(settings({ alertsConfigured: true }), { configured: true, pending: 0, failed: 1 }).find((r) => r.label === 'Alerts').value", 'On, 1 alert failed to send'],
]);

suite('failure reasons', ['fixes'], [
  ['explainReason has nothing without a reason', '[fixes.explainReason(null), fixes.explainReason(undefined), fixes.explainReason(\'\')]', [null, null, null]],
  ['explainReason splits the code from the message and adds the fix', "fixes.explainReason('DELIVERY_003: The number cannot receive texts.')", { message: 'The number cannot receive texts.', fix: 'No sender on the account covers this country. Add a sender for the country in Sent. US numbers need a registered 10DLC sender.' }],
  ['explainReason knows the onboarding code', "fixes.explainReason('BUSINESS_035: Account is not onboarded').fix", 'The Sent account is not onboarded yet, so it can only text its verified number. Finish onboarding in the Sent dashboard or ask Sent support.'],
  ['explainReason knows the template code', "fixes.explainReason('BUSINESS_005: Template pending').fix", 'The template is not approved yet. Wait for Sent to approve it.'],
  ['explainReason knows the sender code', "fixes.explainReason('BUSINESS_029: Bad sender').fix", 'The number the text was sent from is not an active sender on the account.'],
  ['explainReason has no fix for an unknown code', "fixes.explainReason('BUSINESS_999: Something else')", { message: 'Something else', fix: null }],
  ['explainReason keeps a reason without a code as it is', "fixes.explainReason('Blocked by the carrier')", { message: 'Blocked by the carrier', fix: null }],
  ['explainReason does not read a lower case code', "fixes.explainReason('delivery_003: text')", { message: 'delivery_003: text', fix: null }],
]);
