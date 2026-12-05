import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createSentClient, explainSentError, type Sent, type SentOptions } from '../src/messenger';
import { CALLER, FRONT_DESK, VOICE_NUMBER } from './helpers';
import { closedPort } from './serve';
import { StandIn } from './standin';

let standIn: StandIn;
before(async () => {
  standIn = await StandIn.start();
});
after(() => standIn.stop());
beforeEach(() => standIn.reset());

const WITH_LINK = 'missed_call_text_back';
const NO_LINK = 'missed_call_text_back_no_link';

const newClient = (overrides: Partial<SentOptions> = {}): Sent =>
  createSentClient({ baseURL: standIn.url, apiKey: 'test-key', maxRetries: 0, sandbox: false, templates: { withLink: WITH_LINK, noLink: NO_LINK }, ...overrides });

const sendRequest = (overrides: Record<string, unknown> = {}) => ({
  to: CALLER,
  template: { name: WITH_LINK, parameters: { business_name: 'Maple Street Dental', booking_link: 'https://maplestreetdental.test/book' } },
  ...overrides,
});

const caught = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (err) {
    return err;
  }
  assert.fail('The call was expected to fail');
};

const explained = async (route: string, status: number, error: { code?: string; message?: string; details?: Record<string, string[]> }, work: (sent: Sent) => Promise<unknown>) => {
  standIn.fail(route, status, error);
  const result = explainSentError(await caught(work(newClient())));
  assert.ok(result, 'the error was not recognised as a Sent error');
  return result;
};

describe('send', () => {
  test('the request body has the recipient, the template with its parameters and the sandbox flag', async () => {
    const id = await newClient().send(sendRequest() as never);
    assert.equal(id, 'msg-standin-1');
    const request = standIn.last('POST /v3/messages');
    assert.deepEqual(request.body, {
      to: [CALLER],
      template: { name: WITH_LINK, parameters: { business_name: 'Maple Street Dental', booking_link: 'https://maplestreetdental.test/book' } },
      sandbox: false,
    });
  });

  test('the API key goes out in the request headers', async () => {
    await newClient().send(sendRequest() as never);
    const headers = standIn.last('POST /v3/messages').headers;
    assert.ok(Object.values(headers).some((value) => value.includes('test-key')), JSON.stringify(headers));
  });

  test('a scheduled text carries scheduled_at as an ISO time', async () => {
    const scheduledAt = new Date('2026-12-03T13:00:00.000Z');
    await newClient().send(sendRequest({ scheduledAt }) as never);
    assert.equal(standIn.last('POST /v3/messages').body.scheduled_at, '2026-12-03T13:00:00.000Z');
  });

  test('an immediate text has no scheduled_at', async () => {
    await newClient().send(sendRequest() as never);
    assert.equal('scheduled_at' in standIn.last('POST /v3/messages').body, false);
  });

  test('the idempotency key goes in the header and not in the body', async () => {
    await newClient().send(sendRequest({ idempotencyKey: 'missed-call-call_abc12345' }) as never);
    const request = standIn.last('POST /v3/messages');
    assert.equal(request.headers['idempotency-key'], 'missed-call-call_abc12345');
    assert.equal('Idempotency-Key' in request.body, false);
  });

  test('no idempotency header is sent when the caller gives no key', async () => {
    await newClient().send(sendRequest() as never);
    assert.equal('idempotency-key' in standIn.last('POST /v3/messages').headers, false);
  });

  test('the sandbox flag is true when the client runs in sandbox mode', async () => {
    await newClient({ sandbox: true }).send(sendRequest() as never);
    assert.equal(standIn.last('POST /v3/messages').body.sandbox, true);
  });

  test('a sender that is an active SMS number of the account is sent as channels.sms.from', async () => {
    await newClient().send(sendRequest({ from: VOICE_NUMBER }) as never);
    assert.deepEqual(standIn.last('POST /v3/messages').body.channels, { sms: [{ from: [VOICE_NUMBER] }] });
  });

  test('a request never contains a channel field', async () => {
    await newClient().send(sendRequest({ from: VOICE_NUMBER }) as never);
    await newClient().send(sendRequest() as never);
    for (const request of standIn.requestsTo('POST /v3/messages')) assert.equal('channel' in request.body, false);
  });

  test('a sender that is not a number of the account is left out', async () => {
    await newClient().send(sendRequest({ from: FRONT_DESK }) as never);
    assert.equal('channels' in standIn.last('POST /v3/messages').body, false);
  });

  test('an inactive SMS number is not used as the sender', async () => {
    standIn.state.channels.sms[0].numbers[0].status = 'PENDING';
    await newClient().send(sendRequest({ from: VOICE_NUMBER }) as never);
    assert.equal('channels' in standIn.last('POST /v3/messages').body, false);
  });

  test('an alphanumeric market is not used as the sender', async () => {
    standIn.state.channels.sms = [{ country: 'gb', number_type: 'ALPHANUMERIC', numbers: [{ status: 'ACTIVE', sender_value: VOICE_NUMBER }] }];
    await newClient().send(sendRequest({ from: VOICE_NUMBER }) as never);
    assert.equal('channels' in standIn.last('POST /v3/messages').body, false);
  });

  test('a sender name without a plus sign is not used as the sender', async () => {
    standIn.state.channels.sms = [{ country: 'us', number_type: '10DLC', numbers: [{ status: 'ACTIVE', sender_value: 'MapleDental' }] }];
    await newClient().send(sendRequest({ from: 'MapleDental' }) as never);
    assert.equal('channels' in standIn.last('POST /v3/messages').body, false);
  });

  test('sandbox mode does not look up the account channels', async () => {
    await newClient({ sandbox: true }).send(sendRequest({ from: VOICE_NUMBER }) as never);
    assert.equal(standIn.requestsTo('GET /v3/channels').length, 0);
  });

  test('a text without a sender does not look up the account channels', async () => {
    await newClient().send(sendRequest() as never);
    assert.equal(standIn.requestsTo('GET /v3/channels').length, 0);
  });

  test('a channel lookup that fails still sends the text, without a sender', async () => {
    standIn.fail('GET /v3/channels', 500);
    const id = await newClient().send(sendRequest({ from: VOICE_NUMBER }) as never);
    assert.equal(id, 'msg-standin-1');
    assert.equal('channels' in standIn.last('POST /v3/messages').body, false);
  });

  test('the sender list is cached between sends', async () => {
    const sent = newClient();
    await sent.send(sendRequest({ from: VOICE_NUMBER }) as never);
    await sent.send(sendRequest({ from: VOICE_NUMBER }) as never);
    assert.equal(standIn.requestsTo('GET /v3/channels').length, 1);
  });

  test('an answer without a message id is an error', async () => {
    standIn.on('POST /v3/messages', { recipients: [] });
    await assert.rejects(newClient().send(sendRequest() as never), /without a message id/);
  });
});

describe('template choice', () => {
  const names = 'new_template,old_template';

  test('a single name is used without listing templates', async () => {
    await newClient().send(sendRequest() as never);
    assert.equal(standIn.requestsTo('GET /v3/templates').length, 0);
    assert.equal(standIn.last('POST /v3/messages').body.template.name, WITH_LINK);
  });

  test('the first approved template of a list wins', async () => {
    standIn.state.templates = [
      { id: 'a', name: 'new_template', status: 'APPROVED' },
      { id: 'b', name: 'old_template', status: 'APPROVED' },
    ];
    await newClient().send(sendRequest({ template: { name: names, parameters: {} } }) as never);
    assert.equal(standIn.last('POST /v3/messages').body.template.name, 'new_template');
  });

  test('a pending first template falls to the approved one', async () => {
    standIn.state.templates = [
      { id: 'a', name: 'new_template', status: 'PENDING' },
      { id: 'b', name: 'old_template', status: 'APPROVED' },
    ];
    await newClient().send(sendRequest({ template: { name: names, parameters: {} } }) as never);
    assert.equal(standIn.last('POST /v3/messages').body.template.name, 'old_template');
  });

  test('when no template is approved the last one is used', async () => {
    standIn.state.templates = [
      { id: 'a', name: 'new_template', status: 'PENDING' },
      { id: 'b', name: 'old_template', status: 'PENDING' },
    ];
    await newClient().send(sendRequest({ template: { name: names, parameters: {} } }) as never);
    assert.equal(standIn.last('POST /v3/messages').body.template.name, 'old_template');
  });

  test('templates that do not exist on the account fall to the last one', async () => {
    standIn.state.templates = [];
    await newClient().send(sendRequest({ template: { name: names, parameters: {} } }) as never);
    assert.equal(standIn.last('POST /v3/messages').body.template.name, 'old_template');
  });

  test('a template list that cannot be read falls to the last one', async () => {
    standIn.fail('GET /v3/templates', 500);
    await newClient().send(sendRequest({ template: { name: names, parameters: {} } }) as never);
    assert.equal(standIn.last('POST /v3/messages').body.template.name, 'old_template');
  });

  test('an approved template on a later page is found', async () => {
    standIn.state.pageSize = 2;
    standIn.state.templates = [
      { id: '1', name: 'other_one', status: 'APPROVED' },
      { id: '2', name: 'new_template', status: 'PENDING' },
      { id: '3', name: 'other_two', status: 'APPROVED' },
      { id: '4', name: 'other_three', status: 'APPROVED' },
      { id: '5', name: 'old_template', status: 'APPROVED' },
    ];
    await newClient().send(sendRequest({ template: { name: names, parameters: {} } }) as never);
    assert.equal(standIn.last('POST /v3/messages').body.template.name, 'old_template');
    assert.deepEqual(
      standIn.requestsTo('GET /v3/templates').map((r) => r.query.page),
      ['1', '2', '3'],
    );
  });

  test('template statuses are cached between sends', async () => {
    const sent = newClient();
    await sent.send(sendRequest({ template: { name: names, parameters: {} } }) as never);
    await sent.send(sendRequest({ template: { name: names, parameters: {} } }) as never);
    assert.equal(standIn.requestsTo('GET /v3/templates').length, 1);
  });

  test('spaces around the names in a list are ignored', async () => {
    standIn.state.templates = [{ id: 'b', name: 'old_template', status: 'APPROVED' }];
    await newClient().send(sendRequest({ template: { name: ' new_template , old_template ', parameters: {} } }) as never);
    assert.equal(standIn.last('POST /v3/messages').body.template.name, 'old_template');
  });
});

describe('template report and verify', () => {
  test('the report shows the preferred template, its status and the one in use', async () => {
    standIn.state.templates = [
      { id: 'a', name: 'new_template', status: 'PENDING' },
      { id: 'b', name: 'old_template', status: 'APPROVED' },
    ];
    const report = await newClient({ templates: { withLink: 'new_template,old_template', noLink: NO_LINK } }).templateReport();
    assert.deepEqual(report[0], { purpose: 'Text with a booking link', preferred: 'new_template', preferredStatus: 'PENDING', using: 'old_template' });
  });

  test('when no template is approved the report names the last one, like send does', async () => {
    standIn.state.templates = [
      { id: 'a', name: 'new_template', status: 'PENDING' },
      { id: 'b', name: 'old_template', status: 'PENDING' },
    ];
    const client = newClient({ templates: { withLink: 'new_template,old_template', noLink: NO_LINK } });
    const report = await client.templateReport();
    assert.equal(report[0]?.using, 'old_template');
    await client.send(sendRequest({ template: { name: 'new_template,old_template', parameters: {} } }) as never);
    assert.equal(standIn.last('POST /v3/messages').body.template.name, 'old_template');
  });

  test('a template that is not on the account is reported as missing', async () => {
    standIn.state.templates = [];
    const report = await newClient().templateReport();
    assert.deepEqual(
      report.map((r) => r.preferredStatus),
      ['MISSING', 'MISSING'],
    );
  });

  test('verify has no warning when both templates are approved and replies work', async () => {
    assert.deepEqual(await newClient().verify(), []);
  });

  test('verify warns when no template of a purpose is approved', async () => {
    standIn.state.templates = [{ id: 'a', name: NO_LINK, status: 'APPROVED' }, { id: 'b', name: WITH_LINK, status: 'PENDING' }];
    const warnings = await newClient().verify();
    assert.deepEqual(warnings, ['No approved template for the text with a booking link (missed_call_text_back is pending). Text-backs will be blocked until one is approved.']);
  });

  test('verify names a template that does not exist as missing', async () => {
    standIn.state.templates = [{ id: 'b', name: NO_LINK, status: 'APPROVED' }];
    const [warning] = await newClient().verify();
    assert.match(warning ?? '', /missed_call_text_back is missing/);
  });

  test('verify tells which template is used while the preferred one waits for approval', async () => {
    standIn.state.templates = [
      { id: 'a', name: 'new_template', status: 'PENDING' },
      { id: 'b', name: 'old_template', status: 'APPROVED' },
      { id: 'c', name: NO_LINK, status: 'APPROVED' },
    ];
    const warnings = await newClient({ templates: { withLink: 'new_template,old_template', noLink: NO_LINK } }).verify();
    assert.deepEqual(warnings, ['Using "old_template" for the text with a booking link until "new_template" is approved.']);
  });

  test('verify warns when the account cannot receive replies', async () => {
    standIn.state.channels = { sms: [{ country: 'gb', number_type: 'ALPHANUMERIC', numbers: [{ status: 'ACTIVE', sender_value: 'MapleDental' }] }], whatsapp: null, rcs: null };
    const warnings = await newClient().verify();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /no channel that can receive replies/);
  });

  test('verify warns in sandbox mode that nothing is delivered', async () => {
    const warnings = await newClient({ sandbox: true }).verify();
    assert.deepEqual(warnings, ['SENT_SANDBOX is true: requests are validated but nothing is delivered.']);
  });

  test('verify reads the template list again every time', async () => {
    const sent = newClient();
    await sent.verify();
    await sent.verify();
    assert.equal(standIn.requestsTo('GET /v3/templates').length, 2);
  });

  test('templateNames lists every name with its status', async () => {
    const names = await newClient().templateNames();
    assert.deepEqual([...names], [[WITH_LINK, 'APPROVED'], [NO_LINK, 'APPROVED']]);
  });

  test('createTemplate posts the definition and returns the review status', async () => {
    const status = await newClient().createTemplate({ name: 'missed_call_text_back', category: 'UTILITY' });
    assert.equal(status, 'PENDING');
    assert.equal(standIn.last('POST /v3/templates').body.name, 'missed_call_text_back');
  });

  test('createTemplate in sandbox mode adds the sandbox flag', async () => {
    await newClient({ sandbox: true }).createTemplate({ name: 'missed_call_text_back' });
    assert.equal(standIn.last('POST /v3/templates').body.sandbox, true);
  });
});

describe('message status', () => {
  test('the status is lower case and the channel is kept', async () => {
    standIn.state.messageStatus.msg_1 = { status: 'DELIVERED', channel: 'SMS', events: [] };
    assert.deepEqual(await newClient().status('msg_1'), { status: 'delivered', channel: 'sms' });
  });

  test('the reason comes from the first event that has one, with its code', async () => {
    standIn.state.messageStatus.msg_1 = { status: 'FAILED', channel: 'sms', events: [{ status: 'QUEUED' }, { status: 'FAILED', reason: 'The number is not a mobile phone.', reason_code: 'DELIVERY_003' }] };
    assert.deepEqual(await newClient().status('msg_1'), { status: 'failed', channel: 'sms', reason: 'DELIVERY_003: The number is not a mobile phone.' });
  });

  test('a reason without a code is kept as it is', async () => {
    standIn.state.messageStatus.msg_1 = { status: 'FAILED', events: [{ reason: 'Blocked by the carrier.' }] };
    assert.equal((await newClient().status('msg_1')).reason, 'Blocked by the carrier.');
  });

  test('a channel that is not a delivery channel is dropped', async () => {
    standIn.state.messageStatus.msg_1 = { status: 'SENT', channel: 'telegram' };
    assert.equal((await newClient().status('msg_1')).channel, undefined);
  });

  test('a status request for an unknown message is an error that explains itself', async () => {
    const err = explainSentError(await caught(newClient().status('msg_unknown')));
    assert.equal(err?.kind, 'missing');
  });
});

describe('cancel', () => {
  test('a cancel posts to the message with the sandbox flag', async () => {
    await newClient({ sandbox: true }).cancel('msg_1');
    const request = standIn.last('POST /v3/messages/:id/cancel');
    assert.equal(request.path, '/v3/messages/msg_1/cancel');
    assert.equal(request.body.sandbox, true);
  });

  test('a conflict answer counts as success', async () => {
    standIn.fail('POST /v3/messages/:id/cancel', 409, { message: 'The message has already been sent.' });
    await newClient().cancel('msg_1');
  });

  test('a not found answer counts as success', async () => {
    standIn.fail('POST /v3/messages/:id/cancel', 404);
    await newClient().cancel('msg_1');
  });

  test('a server error is raised', async () => {
    standIn.fail('POST /v3/messages/:id/cancel', 500);
    await assert.rejects(newClient().cancel('msg_1'));
  });

  test('an authentication error is raised', async () => {
    standIn.fail('POST /v3/messages/:id/cancel', 401);
    assert.equal(explainSentError(await caught(newClient().cancel('msg_1')))?.kind, 'auth');
  });
});

describe('calls', () => {
  const remote = {
    id: 'call_9f2ab000-0000-4000-8000-000000000001',
    direction: 'INBOUND',
    status: 'no_answer',
    failure_reason: 'no_answer',
    from: { kind: 'number', value: CALLER },
    to: { kind: 'number', value: VOICE_NUMBER },
    number: VOICE_NUMBER,
    duration_seconds: 0,
    connected_number: FRONT_DESK,
    answered_at: null,
    ended_at: '2026-12-02T15:00:30.000Z',
    started_at: '2026-12-02T15:00:00.000Z',
  };

  test('a call is mapped with a lower case direction and an upper case status', async () => {
    standIn.state.calls[remote.id] = remote;
    assert.deepEqual(await newClient().getCall(remote.id), {
      id: remote.id,
      direction: 'inbound',
      status: 'NO_ANSWER',
      failureReason: 'no_answer',
      fromKind: 'number',
      fromValue: CALLER,
      toKind: 'number',
      toValue: VOICE_NUMBER,
      number: VOICE_NUMBER,
      durationSeconds: 0,
      connectedNumber: FRONT_DESK,
      answeredAt: null,
      endedAt: '2026-12-02T15:00:30.000Z',
      startedAt: '2026-12-02T15:00:00.000Z',
    });
  });

  test('missing fields become null or unknown', async () => {
    standIn.state.calls.call_sparse = { id: 'call_sparse' };
    const call = await newClient().getCall('call_sparse');
    assert.equal(call?.fromKind, 'unknown');
    assert.equal(call?.fromValue, null);
    assert.equal(call?.durationSeconds, null);
    assert.equal(call?.number, '');
    assert.equal(call?.direction, '');
  });

  test('a call that Sent does not know gives undefined', async () => {
    assert.equal(await newClient().getCall('call_unknown'), undefined);
  });

  test('a server error while reading a call is raised', async () => {
    standIn.fail('GET /v3/voice/calls/:id', 500);
    await assert.rejects(newClient().getCall('call_any'));
  });

  test('a call id is sent in the path', async () => {
    await newClient().getCall('call_unknown');
    assert.equal(standIn.last('GET /v3/voice/calls/:id').path, '/v3/voice/calls/call_unknown');
  });
});

describe('contacts', () => {
  test('the contact is looked up by phone number', async () => {
    await newClient().contact(CALLER);
    assert.equal(standIn.last('GET /v3/contacts').query.phone, CALLER);
  });

  test('an opted out contact with channels is mapped', async () => {
    standIn.state.contacts[CALLER] = { id: 'c1', opt_out: true, available_channels: 'SMS, rcs' };
    assert.deepEqual(await newClient().contact(CALLER), { optOut: true, channels: ['sms', 'rcs'] });
  });

  test('a contact without the opt out flag or channels has an empty channel list', async () => {
    standIn.state.contacts[CALLER] = { id: 'c1' };
    assert.deepEqual(await newClient().contact(CALLER), { optOut: false, channels: [] });
  });

  test('an unknown phone gives undefined', async () => {
    assert.equal(await newClient().contact(CALLER), undefined);
  });
});

describe('account and voice setup', () => {
  test('the account is read from /v3/me', async () => {
    assert.deepEqual(await newClient().account(), { id: 'acct-1', name: 'Maple Street Dental' });
  });

  test('voice numbers are mapped with an upper case status', async () => {
    standIn.state.voiceNumbers = [
      { number: VOICE_NUMBER, status: 'active', callback_url: 'https://calls.maplestreetdental.test/voice/callback', routes_to: 'callback', default_for_app_calls: true },
      { number: FRONT_DESK, status: 'inactive' },
    ];
    assert.deepEqual(await newClient().voiceNumbers(), [
      { number: VOICE_NUMBER, status: 'ACTIVE', callbackUrl: 'https://calls.maplestreetdental.test/voice/callback', routesTo: 'callback', defaultForAppCalls: true },
      { number: FRONT_DESK, status: 'INACTIVE', callbackUrl: null, routesTo: null, defaultForAppCalls: false },
    ]);
  });

  test('webhooks are read across every page', async () => {
    standIn.state.pageSize = 2;
    standIn.state.webhooks = [1, 2, 3, 4, 5].map((n) => ({ id: `hook-${n}`, display_name: `Hook ${n}`, endpoint_url: `https://h${n}.maplestreetdental.test`, event_types: ['call'], is_active: true }));
    const hooks = await newClient().webhooks();
    assert.deepEqual(
      hooks.map((h) => h.id),
      ['hook-1', 'hook-2', 'hook-3', 'hook-4', 'hook-5'],
    );
    assert.equal(standIn.requestsTo('GET /v3/webhooks').length, 3);
  });

  test('a webhook is active unless Sent says otherwise', async () => {
    standIn.state.webhooks = [
      { id: 'a', endpoint_url: 'https://a.maplestreetdental.test', event_types: [] },
      { id: 'b', endpoint_url: 'https://b.maplestreetdental.test', event_types: [], is_active: false },
    ];
    assert.deepEqual(
      (await newClient().webhooks()).map((h) => h.active),
      [true, false],
    );
  });

  test('createWebhook sends the name, address and event types and returns the secret', async () => {
    const created = await newClient().createWebhook({ name: 'Missed call text-back', url: 'https://calls.maplestreetdental.test/webhooks/sent', eventTypes: ['call', 'message'] });
    assert.deepEqual(standIn.last('POST /v3/webhooks').body, { display_name: 'Missed call text-back', endpoint_url: 'https://calls.maplestreetdental.test/webhooks/sent', event_types: ['call', 'message'] });
    assert.equal(created.url, 'https://calls.maplestreetdental.test/webhooks/sent');
    assert.equal(created.secret, standIn.state.createdWebhookSecret);
  });

  test('createWebhook in sandbox mode adds the sandbox flag', async () => {
    await newClient({ sandbox: true }).createWebhook({ name: 'n', url: 'https://calls.maplestreetdental.test/webhooks/sent', eventTypes: ['call'] });
    assert.equal(standIn.last('POST /v3/webhooks').body.sandbox, true);
  });

  test('createWebhook without a secret in the answer is an error', async () => {
    standIn.state.createdWebhookSecret = null;
    await assert.rejects(newClient().createWebhook({ name: 'n', url: 'https://calls.maplestreetdental.test/webhooks/sent', eventTypes: ['call'] }), /did not return a signing secret/);
  });

  test('enableVoice posts the number and callback address and maps the answer', async () => {
    const enabled = await newClient().enableVoice({ number: VOICE_NUMBER, callbackUrl: 'https://calls.maplestreetdental.test/voice/callback' });
    assert.deepEqual(standIn.last('POST /v3/channels/voice').body, { number: VOICE_NUMBER, callback_url: 'https://calls.maplestreetdental.test/voice/callback', sandbox: false });
    assert.deepEqual(enabled, { number: VOICE_NUMBER, status: 'ACTIVE', callbackUrl: 'https://calls.maplestreetdental.test/voice/callback', secret: standIn.state.voiceSecret });
  });

  test('enableVoice passes the sandbox flag', async () => {
    await newClient({ sandbox: true }).enableVoice({ number: VOICE_NUMBER, callbackUrl: 'https://calls.maplestreetdental.test/voice/callback' });
    assert.equal(standIn.last('POST /v3/channels/voice').body.sandbox, true);
  });

  test('enableVoice has a null secret when Sent shows none', async () => {
    standIn.state.voiceSecret = null;
    const enabled = await newClient().enableVoice({ number: VOICE_NUMBER, callbackUrl: 'https://calls.maplestreetdental.test/voice/callback' });
    assert.equal(enabled.secret, null);
  });

  test('rotateVoiceSecret returns the new secret and addresses the number in the path', async () => {
    const secret = await newClient({ sandbox: true }).rotateVoiceSecret(VOICE_NUMBER);
    assert.equal(secret, standIn.state.rotatedSecret);
    const request = standIn.last('POST /v3/channels/voice/:number/rotate-secret');
    assert.equal(request.path, `/v3/channels/voice/${VOICE_NUMBER}/rotate-secret`);
    assert.equal(request.body.sandbox, true);
  });

  test('rotateVoiceSecret without a secret in the answer is an error', async () => {
    standIn.state.rotatedSecret = null;
    await assert.rejects(newClient().rotateVoiceSecret(VOICE_NUMBER), /did not return a callback secret/);
  });
});

describe('callback test', () => {
  test('an ok outcome has no error fields', async () => {
    assert.deepEqual(await newClient().testVoiceCallback(VOICE_NUMBER), { outcome: 'ok', reason: null, message: null, path: null, statusCode: 200 });
  });

  test('an http error reports the status code that the app gave', async () => {
    standIn.state.callbackTest = { outcome: 'http_error', response: { status_code: 401 } };
    const result = await newClient().testVoiceCallback(VOICE_NUMBER);
    assert.equal(result.outcome, 'http_error');
    assert.equal(result.statusCode, 401);
  });

  test('an invalid answer reports the reason, message and field', async () => {
    standIn.state.callbackTest = { outcome: 'invalid_answer', error: { reason: 'unknown_action', message: 'The action is not known.', path: 'action.action' }, response: { status_code: 200 } };
    assert.deepEqual(await newClient().testVoiceCallback(VOICE_NUMBER), { outcome: 'invalid_answer', reason: 'unknown_action', message: 'The action is not known.', path: 'action.action', statusCode: 200 });
  });

  test('a missing outcome is reported as unknown', async () => {
    standIn.state.callbackTest = {};
    assert.equal((await newClient().testVoiceCallback(VOICE_NUMBER)).outcome, 'unknown');
  });

  test('the test request goes to the number and carries the sandbox flag', async () => {
    await newClient({ sandbox: true }).testVoiceCallback(VOICE_NUMBER);
    const request = standIn.last('POST /v3/channels/voice/:number/test');
    assert.equal(request.path, `/v3/channels/voice/${VOICE_NUMBER}/test`);
    assert.equal(request.body.sandbox, true);
  });
});

describe('twoWay', () => {
  test('an active SMS number means replies work', async () => {
    assert.equal(await newClient().twoWay(), true);
  });

  test('only an alphanumeric sender means replies do not work', async () => {
    standIn.state.channels = { sms: [{ country: 'gb', number_type: 'ALPHANUMERIC', numbers: [{ status: 'ACTIVE', sender_value: 'MapleDental' }] }], whatsapp: null, rcs: null };
    assert.equal(await newClient().twoWay(), false);
  });

  test('no channels at all means replies do not work', async () => {
    standIn.state.channels = { sms: [], whatsapp: null, rcs: null };
    assert.equal(await newClient().twoWay(), false);
  });

  test('an SMS number that is not active does not count', async () => {
    standIn.state.channels.sms[0].numbers[0].status = 'PENDING';
    assert.equal(await newClient().twoWay(), false);
  });

  test('a WhatsApp account means replies work', async () => {
    standIn.state.channels = { sms: [], whatsapp: { status: 'ACTIVE' }, rcs: null };
    assert.equal(await newClient().twoWay(), true);
  });

  test('an RCS agent means replies work', async () => {
    standIn.state.channels = { sms: [], whatsapp: null, rcs: { status: 'ACTIVE' } };
    assert.equal(await newClient().twoWay(), true);
  });

  test('sandbox mode answers true without asking Sent', async () => {
    assert.equal(await newClient({ sandbox: true }).twoWay(), true);
    assert.equal(standIn.requests.length, 0);
  });

  test('the answer is cached between calls', async () => {
    const sent = newClient();
    await sent.twoWay();
    await sent.twoWay();
    assert.equal(standIn.requestsTo('GET /v3/channels').length, 1);
  });
});

describe('explainSentError', () => {
  test('a 401 says that the key was rejected', async () => {
    const result = await explained('GET /v3/me', 401, { code: 'AUTH_001', message: 'Invalid API key.' }, (sent) => sent.account());
    assert.equal(result.kind, 'auth');
    assert.equal(result.status, 502);
    assert.equal(result.code, 'AUTH_001');
    assert.equal(result.requestId, 'req_standin');
    assert.equal(result.message, 'Sent rejected the API key. Check SENT_DM_API_KEY.');
  });

  test('a 403 about calls says that Sent support must enable phone calls', async () => {
    const result = await explained('GET /v3/channels/voice', 403, { code: 'BUSINESS_023', message: 'Voice calls are not enabled for this account' }, (sent) => sent.voiceNumbers());
    assert.equal(result.kind, 'auth');
    assert.equal(result.message, 'Sent refused the request: Voice calls are not enabled for this account. Phone calls must be enabled for the account by Sent support (support@sent.dm).');
  });

  test('a 403 that is not about calls says that the key was rejected', async () => {
    const result = await explained('GET /v3/me', 403, { code: 'AUTH_002', message: 'This key cannot read the account.' }, (sent) => sent.account());
    assert.equal(result.message, 'Sent rejected the API key. Check SENT_DM_API_KEY.');
  });

  test('a 404 says that Sent could not find the resource', async () => {
    const result = await explained('GET /v3/me', 404, { message: 'No such account' }, (sent) => sent.account());
    assert.equal(result.kind, 'missing');
    assert.equal(result.message, 'Sent could not find what the app asked for: No such account.');
  });

  test('a 429 says that Sent is rate limiting and maps to status 429', async () => {
    const result = await explained('GET /v3/me', 429, { message: 'Slow down' }, (sent) => sent.account());
    assert.equal(result.kind, 'rate_limit');
    assert.equal(result.status, 429);
    assert.equal(result.message, 'Sent is rate limiting requests. Try again in a moment.');
  });

  test('a 400 carries the message and the first detail', async () => {
    const result = await explained('POST /v3/messages', 400, { code: 'VALIDATION_001', message: 'Invalid request', details: { to: ['must be a mobile number'] } }, (sent) => sent.send(sendRequest() as never));
    assert.equal(result.kind, 'invalid');
    assert.equal(result.status, 400);
    assert.equal(result.message, 'Sent rejected the request: Invalid request: must be a mobile number');
  });

  test('a 422 is reported as an invalid request', async () => {
    const result = await explained('POST /v3/messages', 422, { message: 'Template parameter missing' }, (sent) => sent.send(sendRequest() as never));
    assert.equal(result.kind, 'invalid');
    assert.equal(result.message, 'Sent rejected the request: Template parameter missing');
  });

  test('a 500 is reported as another error with its message', async () => {
    const result = await explained('GET /v3/me', 500, { message: 'Internal problem' }, (sent) => sent.account());
    assert.equal(result.kind, 'other');
    assert.equal(result.status, 502);
    assert.equal(result.message, 'Sent returned an error: Internal problem');
  });

  test('a 500 without a message names the status', async () => {
    standIn.onRaw('GET /v3/me', () => ({ status: 500, body: {} }));
    const result = explainSentError(await caught(newClient().account()));
    assert.equal(result?.message, 'Sent returned an error (500)');
  });

  test('a refused connection is reported as offline', async () => {
    const port = await closedPort();
    const err = await caught(newClient({ baseURL: `http://127.0.0.1:${port}` }).account());
    const result = explainSentError(err);
    assert.equal(result?.kind, 'offline');
    assert.equal(result?.status, 503);
    assert.equal(result?.message, 'Could not reach Sent. Check the network connection and try again.');
  });

  test('an error that did not come from Sent is not explained', () => {
    assert.equal(explainSentError(new Error('plain')), undefined);
    assert.equal(explainSentError('text'), undefined);
    assert.equal(explainSentError(undefined), undefined);
  });
});
