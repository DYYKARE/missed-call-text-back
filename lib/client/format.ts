export type Tone = 'good' | 'warn' | 'bad' | 'info' | '';

const formatter = (timeZone: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone, ...options });

const tidy = (text: string): string => text.replace(/[\u202f\u00a0]/g, ' ');

export const whenMedium = (timeZone: string, iso: string): string => tidy(formatter(timeZone, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)));

export const timeShort = (timeZone: string, iso: string): string => tidy(formatter(timeZone, { timeStyle: 'short' }).format(new Date(iso)));

export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

export function lengthOf(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds} s`;
  const minutes = Math.floor(totalSeconds / 60);
  const rest = totalSeconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

export const sentence = (text: string): string => {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

export function formatPhone(e164: string): string {
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return match ? `+1 ${match[1]} ${match[2]} ${match[3]}` : e164;
}

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
