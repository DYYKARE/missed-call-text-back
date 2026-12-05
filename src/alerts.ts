import type { Background } from './background';
import type { Config } from './config';
import type { Store } from './store';

const LOCK_MS = 60_000;
const MAX_ATTEMPTS = 8;
const TIMEOUT_MS = 5000;

export interface Alerts {
  notify(id: string, text: string): Promise<void>;
  drain(): Promise<number>;
}

export function createAlerts(deps: { store: Store; config: Pick<Config, 'alertWebhookUrl'>; fetcher?: typeof fetch; now?: () => Date; background: Background }): Alerts {
  const { store, config, background } = deps;
  const send = deps.fetcher ?? fetch;
  const now = deps.now ?? (() => new Date());
  let draining: Promise<number> | undefined;

  async function run(): Promise<number> {
    if (!config.alertWebhookUrl) return 0;
    const due = await store.claimAlerts(now(), LOCK_MS, 10);
    let delivered = 0;
    for (const alert of due) {
      try {
        const response = await send(config.alertWebhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: alert.text }),
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`The alert endpoint answered ${response.status}.`);
        await store.finishAlert(alert.id, { ok: true, at: now() });
        delivered++;
      } catch (err) {
        const attempts = alert.attempts + 1;
        const retryAt = attempts >= MAX_ATTEMPTS ? null : new Date(now().getTime() + Math.min(2 ** attempts * 60_000, 3_600_000));
        await store.finishAlert(alert.id, { ok: false, error: err instanceof Error ? err.message : String(err), retryAt });
      }
    }
    return delivered;
  }

  const api: Alerts = {
    async notify(id, text) {
      if (!config.alertWebhookUrl) return;
      if (await store.enqueueAlert(id, text, now())) background(() => api.drain());
    },
    drain() {
      draining ??= run().finally(() => {
        draining = undefined;
      });
      return draining;
    },
  };
  return api;
}
