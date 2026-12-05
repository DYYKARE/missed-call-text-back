export interface AppConfig {
  businessName: string;
  timezone: string;
  sandbox: boolean;
}

export type CallOutcome = 'live' | 'missed' | 'answered' | 'ignored';

export interface TextInfo {
  status: string;
  skipReason: string | null;
  channel: string | null;
  reason: string | null;
  sendAt: string | null;
  updatedAt: string | null;
}

export interface CallRow {
  id: string;
  phone: string;
  hidden: boolean;
  direction: 'inbound' | 'outbound';
  decision: string;
  state: string;
  outcome: CallOutcome;
  missReason: string | null;
  failureReason: string | null;
  durationSeconds: number | null;
  receivedAt: string;
  endedAt: string | null;
  note: string | null;
  text: TextInfo;
}

export interface ReplyRow {
  id: string;
  phone: string;
  callId: string | null;
  text: string;
  channel: string | null;
  kind: 'reply' | 'keyword';
  keyword: 'opt_out' | 'opt_in' | 'help' | null;
  status: 'open' | 'handled' | 'flagged';
  receivedAt: string;
  handledAt: string | null;
}

export interface CallDetail extends CallRow {
  phoneFull: string | null;
  optedOut: boolean;
  history: CallRow[];
  replies: ReplyRow[];
}

export interface ReplyDetail extends ReplyRow {
  phoneFull: string;
}

export interface Summary {
  today: { calls: number; missed: number; answered: number; texted: number; delivered: number; failed: number; skipped: number };
  allTime: { failed: number };
  repliesOpen: number;
  optOuts: number;
  dailyTexts: { used: number; cap: number };
  alerts: { configured: boolean; pending: number; failed: number };
}

export interface Check {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'fail' | 'info';
  detail: string;
}

export interface Settings {
  businessName: string;
  voiceNumber: string;
  forwardTo: string | null;
  ringSeconds: number;
  timezone: string;
  businessHours: string;
  closedDates: string[];
  quietHours: string;
  textWindowHours: number;
  dailyTextCap: number;
  answeredMinSeconds: number;
  bookingLink: string | null;
  template: string;
  alertsConfigured: boolean;
  sandbox: boolean;
  publicUrl: string | null;
}
