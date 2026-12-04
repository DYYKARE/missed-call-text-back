import type { Tone } from '@/lib/client/format';

export function Pill({ text, tone = '', className = '' }: { text: string; tone?: Tone; className?: string }) {
  return <span className={`pill ${tone} ${className}`.trim()}>{text}</span>;
}
