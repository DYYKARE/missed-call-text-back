import SentDm from '@sentdm/sentdm';

export interface SendRequest {
  to: string;
  template: { name: string; parameters: Record<string, string> };
  scheduledAt?: Date;
  idempotencyKey?: string;
  from?: string;
}

export interface MessageStatus {
  status?: string;
  channel?: string;
  reason?: string;
}

export interface RemoteCall {
  id: string;
  direction: string;
  status: string;
  failureReason: string | null;
  fromKind: string;
  fromValue: string | null;
  toKind: string;
  toValue: string | null;
  number: string;
  durationSeconds: number | null;
  connectedNumber: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  startedAt: string | null;
}

export interface ContactInfo {
  optOut: boolean;
  channels: string[];
}

export interface VoiceNumberInfo {
  number: string;
  status: string;
  callbackUrl: string | null;
  routesTo: string | null;
  defaultForAppCalls: boolean;
}

export interface WebhookInfo {
  id: string;
  name: string;
  endpointUrl: string;
  eventTypes: string[];
  active: boolean;
}

export interface TemplateReport {
  purpose: string;
  preferred: string;
  preferredStatus: string;
  using: string;
}

export interface CallbackTest {
  outcome: string;
  reason: string | null;
  message: string | null;
  path: string | null;
  statusCode: number | null;
}

export interface VoiceEnabled {
  number: string;
  status: string;
  callbackUrl: string | null;
  secret: string | null;
}

export interface TemplateDefinition {
  name: string;
  [key: string]: unknown;
}

export interface Sent {
  send(request: SendRequest): Promise<string>;
  cancel(messageId: string): Promise<void>;
  status(messageId: string): Promise<MessageStatus>;
  getCall(callId: string): Promise<RemoteCall | undefined>;
  contact(phone: string): Promise<ContactInfo | undefined>;
  templateReport(): Promise<TemplateReport[]>;
  verify(): Promise<string[]>;
  twoWay(): Promise<boolean>;
  account(): Promise<{ id: string; name: string }>;
  voiceNumbers(): Promise<VoiceNumberInfo[]>;
  webhooks(): Promise<WebhookInfo[]>;
  templateNames(): Promise<Map<string, string>>;
  createTemplate(definition: TemplateDefinition): Promise<string>;
  createWebhook(input: { name: string; url: string; eventTypes: string[] }): Promise<{ url: string; secret: string }>;
  enableVoice(input: { number: string; callbackUrl: string }): Promise<VoiceEnabled>;
  rotateVoiceSecret(number: string): Promise<string>;
  testVoiceCallback(number: string): Promise<CallbackTest>;
}

export interface SentOptions {
  apiKey?: string;
  baseURL?: string;
  sandbox: boolean;
  templates: { withLink: string; noLink: string };
  maxRetries?: number;
  timeoutMs?: number;
}

export interface Explained {
  status: number;
  kind: 'auth' | 'missing' | 'rate_limit' | 'invalid' | 'offline' | 'other';
  message: string;
  code?: string;
  requestId?: string;
}

interface ErrorBody {
  error?: { code?: string; message?: string; details?: Record<string, string[]> };
  meta?: { request_id?: string };
}

export function explainSentError(err: unknown): Explained | undefined {
  if (!(err instanceof SentDm.APIError)) return undefined;
  const body = (err.error ?? {}) as ErrorBody;
  const code = body.error?.code;
  const requestId = body.meta?.request_id;
  const detail = Object.values(body.error?.details ?? {})[0]?.[0];
  const reason = [body.error?.message, detail].filter(Boolean).join(': ');

  if (err instanceof SentDm.AuthenticationError || err instanceof SentDm.PermissionDeniedError) {
    const calls = code === 'BUSINESS_023' || /voice|call/i.test(reason);
    return {
      status: 502,
      kind: 'auth',
      code,
      requestId,
      message: calls && err instanceof SentDm.PermissionDeniedError ? `Sent refused the request${reason ? `: ${reason}` : ''}. Phone calls must be enabled for the account by Sent support (support@sent.dm).` : 'Sent rejected the API key. Check SENT_DM_API_KEY.',
    };
  }
  if (err instanceof SentDm.NotFoundError) return { status: 502, kind: 'missing', code, requestId, message: `Sent could not find what the app asked for${reason ? `: ${reason}` : ''}.` };
  if (err instanceof SentDm.RateLimitError) return { status: 429, kind: 'rate_limit', code, requestId, message: 'Sent is rate limiting requests. Try again in a moment.' };
  if (err instanceof SentDm.BadRequestError || err instanceof SentDm.UnprocessableEntityError) {
    return { status: 400, kind: 'invalid', code, requestId, message: `Sent rejected the request${reason ? `: ${reason}` : ''}` };
  }
  if (err instanceof SentDm.APIConnectionError) return { status: 503, kind: 'offline', message: 'Could not reach Sent. Check the network connection and try again.' };
  return { status: 502, kind: 'other', code, requestId, message: `Sent returned an error${reason ? `: ${reason}` : ` (${err.status})`}` };
}

const STATUS_TTL_MS = 5 * 60_000;
export const DELIVERY_CHANNELS = new Set(['sms', 'mms', 'whatsapp', 'rcs']);
const names = (list: string) => list.split(',').map((n) => n.trim()).filter(Boolean);

export function createSentClient(options: SentOptions): Sent {
  const client = new SentDm({
    timeout: options.timeoutMs ?? 15_000,
    ...(options.apiKey !== undefined && { apiKey: options.apiKey }),
    ...(options.baseURL !== undefined && { baseURL: options.baseURL }),
    ...(options.maxRetries !== undefined && { maxRetries: options.maxRetries }),
  });
  const { sandbox, templates } = options;

  let statuses = new Map<string, string>();
  let loadedAt = 0;
  let sendersCache: { list: string[]; at: number } | undefined;
  let twoWayCache: { value: boolean; at: number } | undefined;

  async function templateStatuses(force = false) {
    if (!force && Date.now() - loadedAt < STATUS_TTL_MS) return statuses;
    const fresh = new Map<string, string>();
    for (let page = 1; page <= 20; page++) {
      const response = await client.templates.list({ page, page_size: 100 });
      for (const template of response.data?.templates ?? []) {
        if (template.name) fresh.set(template.name, template.status ?? 'UNKNOWN');
      }
      if (!response.data?.pagination?.has_more) break;
    }
    statuses = fresh;
    loadedAt = Date.now();
    return statuses;
  }

  async function smsSenders(): Promise<string[]> {
    if (sendersCache && Date.now() - sendersCache.at < STATUS_TTL_MS) return sendersCache.list;
    const channels = (await client.channels.list()).data;
    const list = (channels?.sms ?? [])
      .filter((market) => market.number_type !== 'ALPHANUMERIC')
      .flatMap((market) => (market.numbers ?? []).filter((n) => n.status === 'ACTIVE' && n.sender_value?.startsWith('+')).map((n) => n.sender_value as string));
    sendersCache = { list, at: Date.now() };
    return list;
  }

  async function resolve(list: string): Promise<string> {
    const candidates = names(list);
    if (candidates.length <= 1) return candidates[0] ?? list;
    try {
      const known = await templateStatuses();
      return candidates.find((n) => known.get(n) === 'APPROVED') ?? (candidates.at(-1) as string);
    } catch {
      return candidates.at(-1) as string;
    }
  }

  const sent: Sent = {
    async send(request) {
      const name = await resolve(request.template.name);
      const from = sandbox || !request.from ? undefined : (await smsSenders().catch(() => [] as string[])).find((n) => n === request.from);
      const response = await client.messages.send({
        to: [request.to],
        // `channels` only limits which numbers may send. Leaving `channel` out keeps Sent's own routing.
        ...(from && { channels: { sms: [{ from: [from] }] } }),
        template: { name, parameters: request.template.parameters },
        ...(request.scheduledAt && { scheduled_at: request.scheduledAt.toISOString() }),
        sandbox,
        ...(request.idempotencyKey && { 'Idempotency-Key': request.idempotencyKey }),
      });
      const id = response.data?.recipients?.[0]?.message_id;
      if (!id) throw new Error('Sent accepted the request without a message id');
      return id;
    },

    async cancel(messageId) {
      try {
        await client.messages.cancel(messageId, { sandbox });
      } catch (err) {
        if (!(err instanceof SentDm.ConflictError || err instanceof SentDm.NotFoundError)) throw err;
      }
    },

    async status(messageId) {
      const response = await client.messages.retrieveStatus(messageId);
      const channel = response.data?.channel?.toLowerCase();
      const found = response.data?.events?.find((event) => event.reason);
      const reason = found?.reason ? (found.reason_code ? `${found.reason_code}: ${found.reason}` : found.reason) : undefined;
      return { status: response.data?.status?.toLowerCase(), channel: channel && DELIVERY_CHANNELS.has(channel) ? channel : undefined, ...(reason && { reason }) };
    },

    async getCall(callId) {
      try {
        const call = (await client.voice.calls.retrieve(callId)).data;
        if (!call?.id) return undefined;
        return {
          id: call.id,
          direction: (call.direction ?? '').toLowerCase(),
          status: (call.status ?? '').toUpperCase(),
          failureReason: call.failure_reason ?? null,
          fromKind: call.from?.kind ?? 'unknown',
          fromValue: call.from?.value ?? null,
          toKind: call.to?.kind ?? 'unknown',
          toValue: call.to?.value ?? null,
          number: call.number ?? '',
          durationSeconds: call.duration_seconds ?? null,
          connectedNumber: call.connected_number ?? null,
          answeredAt: call.answered_at ?? null,
          endedAt: call.ended_at ?? null,
          startedAt: call.started_at ?? null,
        };
      } catch (err) {
        if (err instanceof SentDm.NotFoundError) return undefined;
        throw err;
      }
    },

    async contact(phone) {
      const found = (await client.contacts.list({ phone })).data?.contacts?.[0];
      if (!found) return undefined;
      return { optOut: found.opt_out === true, channels: (found.available_channels ?? '').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean) };
    },

    async templateReport() {
      const known = await templateStatuses();
      return [
        { purpose: 'Text with a booking link', list: templates.withLink },
        { purpose: 'Text without a booking link', list: templates.noLink },
      ].flatMap(({ purpose, list }) => {
        const candidates = names(list);
        const [preferred] = candidates;
        if (!preferred) return [];
        return [{ purpose, preferred, preferredStatus: known.get(preferred) ?? 'MISSING', using: candidates.find((n) => known.get(n) === 'APPROVED') ?? (candidates.at(-1) as string) }];
      });
    },

    async twoWay() {
      if (sandbox) return true;
      if (twoWayCache && Date.now() - twoWayCache.at < STATUS_TTL_MS) return twoWayCache.value;
      const channels = (await client.channels.list()).data;
      const value = Boolean(channels?.sms?.some((market) => market.number_type !== 'ALPHANUMERIC' && market.numbers?.some((n) => n.status === 'ACTIVE')) || channels?.whatsapp || channels?.rcs);
      twoWayCache = { value, at: Date.now() };
      return value;
    },

    async verify() {
      const warnings: string[] = [];
      const known = await templateStatuses(true);
      for (const { purpose, list } of [
        { purpose: 'text with a booking link', list: templates.withLink },
        { purpose: 'text without a booking link', list: templates.noLink },
      ]) {
        const candidates = names(list);
        if (candidates.length === 0) continue;
        const approved = candidates.find((n) => known.get(n) === 'APPROVED');
        if (!approved) {
          warnings.push(`No approved template for the ${purpose} (${candidates.map((n) => `${n} is ${known.get(n)?.toLowerCase() ?? 'missing'}`).join(', ')}). Text-backs will be blocked until one is approved.`);
        } else if (approved !== candidates[0]) {
          warnings.push(`Using "${approved}" for the ${purpose} until "${candidates[0]}" is approved.`);
        }
      }
      if (!(await sent.twoWay().catch(() => true))) {
        warnings.push('Your Sent account has no channel that can receive replies. A sender name sends one way, so callers cannot answer the text until you add an SMS number, WhatsApp or RCS in the Sent dashboard.');
      }
      if (sandbox) warnings.push('SENT_SANDBOX is true: requests are validated but nothing is delivered.');
      return warnings;
    },

    async account() {
      const me = (await client.me.retrieve()).data;
      return { id: me?.id ?? '', name: me?.name ?? '' };
    },

    async voiceNumbers() {
      const list = (await client.channels.voice.list()).data ?? [];
      return list.map((n) => ({
        number: n.number ?? '',
        status: (n.status ?? '').toUpperCase(),
        callbackUrl: n.callback_url ?? null,
        routesTo: n.routes_to ?? null,
        defaultForAppCalls: n.default_for_app_calls === true,
      }));
    },

    async webhooks() {
      const found: WebhookInfo[] = [];
      for (let page = 1; page <= 10; page++) {
        const response = await client.webhooks.list({ page, page_size: 100 });
        for (const hook of response.data?.webhooks ?? []) {
          found.push({ id: hook.id ?? '', name: hook.display_name ?? '', endpointUrl: hook.endpoint_url ?? '', eventTypes: hook.event_types ?? [], active: hook.is_active !== false });
        }
        if (!response.data?.pagination?.has_more) break;
      }
      return found;
    },

    async templateNames() {
      return new Map(await templateStatuses(true));
    },

    async createTemplate(definition) {
      const response = await client.templates.create({ ...(definition as unknown as Parameters<typeof client.templates.create>[0]), ...(sandbox && { sandbox: true }) });
      return response.data?.status ?? 'unknown';
    },

    async createWebhook({ name, url, eventTypes }) {
      const response = await client.webhooks.create({ display_name: name, endpoint_url: url, event_types: eventTypes, ...(sandbox && { sandbox: true }) });
      const secret = response.data?.signing_secret;
      if (!secret) throw new Error('Sent did not return a signing secret.');
      return { url: response.data?.endpoint_url ?? url, secret };
    },

    async enableVoice({ number, callbackUrl }) {
      const response = await client.channels.voice.create({ number, callback_url: callbackUrl, sandbox });
      const data = response.data;
      return { number: data?.number ?? number, status: data?.status ?? '', callbackUrl: data?.callback_url ?? null, secret: data?.callback_secret ?? null };
    },

    async rotateVoiceSecret(number) {
      const response = await client.channels.voice.rotateSecret(number, { sandbox });
      const secret = response.data?.callback_secret;
      if (!secret) throw new Error('Sent did not return a callback secret.');
      return secret;
    },

    async testVoiceCallback(number) {
      const result = (await client.channels.voice.test(number, { sandbox })).data;
      return {
        outcome: result?.outcome ?? 'unknown',
        reason: result?.error?.reason ?? null,
        message: result?.error?.message ?? null,
        path: result?.error?.path ?? null,
        statusCode: result?.response?.status_code ?? null,
      };
    },
  };
  return sent;
}
