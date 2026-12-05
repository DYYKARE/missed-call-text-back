import type { Api } from './api';
import type { App } from './app';
import { type KeepAlive, createBackground } from './background';

/** Vercel sets VERCEL in every build and function. It selects the serverless mode. */
export const isServerless = (env: Record<string, string | undefined> = process.env): boolean => Boolean(env.VERCEL?.trim());

/** A background runner that hands each task to `waitUntil`, so the function stays alive until the task settles. */
export async function createServerlessBackground(keepAlive?: KeepAlive) {
  const waitUntil = keepAlive ?? (await import('@vercel/functions')).waitUntil;
  return createBackground(waitUntil);
}

export const WEBHOOK_TICK_GAP_MS = 30_000;

/**
 * Serverless mode has no timer, so a webhook also starts the periodic checks, at most once per gap on one instance.
 * The checks run after the answer, so the webhook does not wait for them.
 */
export function tickAfterWebhooks(api: Api, app: Pick<App, 'background' | 'tick'>, gapMs = WEBHOOK_TICK_GAP_MS, clock: () => number = Date.now): Api {
  let last = -Infinity;
  return async (req) => {
    const res = await api(req);
    if (req.method === 'POST' && res.ok && new URL(req.url).pathname.replace(/\/+$/, '') === '/webhooks/sent' && clock() - last >= gapMs) {
      last = clock();
      app.background(() => app.tick());
    }
    return res;
  };
}
