import { createHmac } from 'node:crypto';

export function signBody(secret: string, id: string, timestamp: number, raw: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.`).update(Buffer.from(raw, 'utf8')).digest('base64')}`;
}
