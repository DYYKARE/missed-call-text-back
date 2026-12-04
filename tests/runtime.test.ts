import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { StartupError, createRuntime, startupWarnings } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { baseEnv, quietConsole } from './helpers';

let restore: () => void;
let saved: NodeJS.ProcessEnv;
beforeEach(() => {
  restore = quietConsole();
  saved = { ...process.env };
});
afterEach(() => {
  restore();
  process.env = saved;
});

describe('runtime start', () => {
  test('the app refuses to start on Vercel with a plain explanation', async () => {
    Object.assign(process.env, baseEnv(), { VERCEL: '1' });
    await assert.rejects(createRuntime(), (err: unknown) => err instanceof StartupError && /Render or Docker/.test(err.message));
  });

  test('a configuration problem stops the start and lists every problem', async () => {
    process.env = { NODE_ENV: 'test', PATH: process.env.PATH ?? '' };
    await assert.rejects(createRuntime(), (err: unknown) => err instanceof StartupError && /SENT_DM_API_KEY is not set/.test(err.message) && /VOICE_NUMBER is not set/.test(err.message) && /BUSINESS_NAME is not set/.test(err.message));
  });

  test('startup warnings name each missing secret and the open admin page', () => {
    const warnings = startupWarnings(loadConfig(baseEnv({ SENT_VOICE_CALLBACK_SECRET: '', SENT_DM_WEBHOOK_SECRET: '', FORWARD_TO: '' })));
    assert.equal(warnings.length, 4);
    assert.match(warnings.join('\n'), /SENT_VOICE_CALLBACK_SECRET/);
    assert.match(warnings.join('\n'), /SENT_DM_WEBHOOK_SECRET/);
    assert.match(warnings.join('\n'), /FORWARD_TO/);
    assert.match(warnings.join('\n'), /ADMIN_PASSWORD is not set/);
  });

  test('a short admin password is called out', () => {
    assert.match(startupWarnings(loadConfig(baseEnv({ ADMIN_PASSWORD: 'short' }))).join('\n'), /shorter than 8/);
  });

  test('a fully configured app has no warnings', () => {
    assert.deepEqual(startupWarnings(loadConfig(baseEnv({ ADMIN_PASSWORD: 'a long enough password' }))), []);
  });
});
