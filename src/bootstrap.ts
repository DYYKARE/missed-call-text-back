import { type App, createApp } from './app';
import { ConfigError, type Config, loadConfig } from './config';
import { explainSentError, createSentClient } from './messenger';
import { createServerlessBackground, tickAfterWebhooks } from './serverless';
import { openStore, type Store } from './store';

export class StartupError extends Error {}

export interface Runtime {
  config: Config;
  store: Store;
  app: App;
  api: App['api'];
  stop(): void;
}

const TICK_MS = 15_000;

function readConfig(): Config {
  try {
    return loadConfig();
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    const problems = err.problems.map((p) => `  - ${p}`).join('\n');
    throw new StartupError(`Cannot start, fix the configuration:\n${problems}\n\nSee .env.example for every setting.`);
  }
}

export function startupWarnings(config: Config): string[] {
  const warnings: string[] = [];
  if (!config.callbackSecret) warnings.push('SENT_VOICE_CALLBACK_SECRET is not set, so every call question is refused. Run npm run setup:number to turn calls on for the number and get the secret.');
  if (!config.webhookSecret) warnings.push('SENT_DM_WEBHOOK_SECRET is not set, so webhooks are refused. The app still finds missed calls by asking Sent, but replies and delivery updates will not arrive until you run npm run setup:webhook.');
  if (!config.forwardTo) warnings.push('FORWARD_TO is not set, so no phone rings. Every call hears the unavailable message and the caller gets a text.');
  if (!config.adminPassword) warnings.push('ADMIN_PASSWORD is not set, so /admin is open to anyone who can reach this server.');
  else if (config.adminPassword.length < 8) warnings.push('ADMIN_PASSWORD is shorter than 8 characters. Use a longer password before you deploy.');
  return warnings;
}

export async function createRuntime(): Promise<Runtime> {
  const config = readConfig();
  let store: Store;
  try {
    store = await openStore(config);
  } catch (err) {
    throw new StartupError(`Cannot open the database at ${config.databaseUrl ? 'the Postgres URL' : config.databasePath}: ${err instanceof Error ? err.message : String(err)}. Check the setting and that the database is reachable and writable.`);
  }

  const sent = createSentClient({ sandbox: config.sandbox, templates: { withLink: config.templateName, noLink: config.templateNoLinkName } });
  if (!config.serverless) {
    try {
      for (const warning of await sent.verify()) console.warn(`Warning: ${warning}`);
    } catch (err) {
      const explained = explainSentError(err);
      if (explained?.kind === 'auth') throw new StartupError(`Cannot start: ${explained.message}`);
      console.warn(`Warning: could not verify the Sent setup. ${explained?.message ?? String(err)}`);
    }
  }
  for (const warning of startupWarnings(config)) console.warn(`Warning: ${warning}`);

  if (config.serverless) {
    // A cold start must not delay the answer to a call, so it makes no extra call to Sent. Background work goes to waitUntil,
    // and the periodic checks run from the cron route and after webhooks, because no timer survives between requests.
    const app = createApp({ config, store, sent, background: await createServerlessBackground() });
    return { config, store, app, api: tickAfterWebhooks(app.api, app), stop: () => undefined };
  }

  const app = createApp({ config, store, sent });
  const timer = setInterval(() => void app.tick(), TICK_MS);
  timer.unref();
  void app.tick();
  return { config, store, app, api: app.api, stop: () => clearInterval(timer) };
}
