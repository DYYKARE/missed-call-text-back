import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { type Config, loadConfig } from '../src/config';
import { type Check, checkReadiness } from '../src/readiness';
import { baseEnv, FakeSent } from './helpers';

const POSTGRES = 'postgres://tester@localhost/calls';
const SECRET = 'Zk3pQ9vLm2XcT7bRw5HnY8dA';

const run = async (config: Config): Promise<Check[]> => checkReadiness({ config, sent: new FakeSent(config), origin: 'https://calls.maple-street-dental.example' });
const find = (checks: Check[], id: string) => checks.find((c) => c.id === id);

describe('readiness on Vercel', () => {
  test('Postgres and the cron secret are checked and ok when both are set', async () => {
    const checks = await run(loadConfig(baseEnv({ VERCEL: '1', DATABASE_URL: POSTGRES, CRON_SECRET: SECRET })));
    assert.equal(find(checks, 'database')?.status, 'ok');
    assert.match(find(checks, 'database')?.detail ?? '', /Postgres is in use/);
    assert.equal(find(checks, 'cron')?.status, 'ok');
    assert.match(find(checks, 'cron')?.detail ?? '', /\/api\/cron\/tick/);
  });

  test('the checks never show the secret or the connection string', async () => {
    const checks = await run(loadConfig(baseEnv({ VERCEL: '1', DATABASE_URL: POSTGRES, CRON_SECRET: SECRET })));
    const text = JSON.stringify(checks);
    assert.ok(!text.includes(SECRET));
    assert.ok(!text.includes(POSTGRES));
  });

  test('a missing cron secret fails the check and names the fix', async () => {
    const config = { ...loadConfig(baseEnv({ VERCEL: '1', DATABASE_URL: POSTGRES, CRON_SECRET: SECRET })), cronSecret: '' };
    const check = find(await run(config), 'cron');
    assert.equal(check?.status, 'fail');
    assert.match(check?.detail ?? '', /CRON_SECRET is not set/);
  });

  test('a missing Postgres URL fails the check and names the fix', async () => {
    const config = { ...loadConfig(baseEnv({ VERCEL: '1', DATABASE_URL: POSTGRES, CRON_SECRET: SECRET })), databaseUrl: '' };
    const check = find(await run(config), 'database');
    assert.equal(check?.status, 'fail');
    assert.match(check?.detail ?? '', /Storage tab/);
  });

  test('the Vercel checks also run when Sent did not accept the API key', async () => {
    const config = loadConfig(baseEnv({ VERCEL: '1', DATABASE_URL: POSTGRES, CRON_SECRET: SECRET }));
    const sent = new FakeSent(config);
    sent.accountFailure = Object.assign(new Error('bad key'), { status: 401 });
    const checks = await checkReadiness({ config, sent });
    assert.ok(find(checks, 'cron'));
    assert.ok(find(checks, 'database'));
  });
});

describe('readiness when always on', () => {
  test('no Vercel check appears', async () => {
    const checks = await run(loadConfig(baseEnv()));
    assert.equal(find(checks, 'database'), undefined);
    assert.equal(find(checks, 'cron'), undefined);
  });
});
