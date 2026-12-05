import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const read = (file: string) => readFileSync(`${REPO}${file}`, 'utf8');

interface VercelJson {
  $schema?: string;
  crons?: { path: string; schedule: string }[];
  functions?: unknown;
}
const vercel = JSON.parse(read('vercel.json')) as VercelJson;

describe('vercel.json', () => {
  test('it names the schema and one cron job for the tick route', () => {
    assert.equal(vercel.$schema, 'https://openapi.vercel.sh/vercel.json');
    assert.equal(vercel.crons?.length, 1);
    assert.equal(vercel.crons?.[0]?.path, '/api/cron/tick');
  });

  test('the cron path is a route file that answers GET and is never cached', () => {
    const file = 'app/api/cron/tick/route.ts';
    assert.ok(existsSync(`${REPO}${file}`));
    const source = read(file);
    assert.match(source, /export const GET = handle/);
    assert.match(source, /export const dynamic = 'force-dynamic'/);
    assert.match(source, /export const runtime = 'nodejs'/);
  });

  test('the default schedule runs once a day, which every plan accepts', () => {
    const schedule = vercel.crons?.[0]?.schedule ?? '';
    const fields = schedule.split(' ');
    assert.equal(fields.length, 5);
    const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as string[];
    assert.match(minute as string, /^\d{1,2}$/, 'a fixed minute');
    assert.match(hour as string, /^\d{1,2}$/, 'a fixed hour');
    assert.deepEqual([dayOfMonth, month, dayOfWeek], ['*', '*', '*']);
    assert.ok(Number(minute) <= 59 && Number(hour) <= 23);
  });

  test('the function limits are set on the routes, where Next.js reads them', () => {
    assert.equal(vercel.functions, undefined);
    for (const route of ['app/voice/callback/route.ts', 'app/webhooks/sent/route.ts', 'app/api/[...path]/route.ts', 'app/api/cron/tick/route.ts']) {
      const source = read(route);
      assert.match(source, /export const maxDuration = \d+/, route);
      assert.match(source, /export const dynamic = 'force-dynamic'/, route);
      assert.match(source, /export const runtime = 'nodejs'/, route);
    }
  });

  test('the callback and the webhook read the raw body through the route handler', () => {
    assert.match(read('app/voice/callback/route.ts'), /export const POST = handle/);
    assert.match(read('app/webhooks/sent/route.ts'), /export const POST = handle/);
    assert.match(read('src/api.ts'), /readBytes\(req, MAX_QUESTION_BYTES\)/);
  });
});

describe('next.config.ts', () => {
  const load = async (vercelValue: string | undefined) => {
    const saved = process.env.VERCEL;
    if (vercelValue === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = vercelValue;
    try {
      return (await import(`../next.config.ts?vercel=${vercelValue ?? 'unset'}`)).default as { output?: string };
    } finally {
      if (saved === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = saved;
    }
  };

  test('the Docker build keeps the standalone output', async () => {
    assert.equal((await load(undefined)).output, 'standalone');
  });

  test('the Vercel build leaves the output to Vercel', async () => {
    assert.equal((await load('1')).output, undefined);
  });
});

describe('settings files', () => {
  test('.env.example lists the Vercel settings', () => {
    const example = read('.env.example');
    assert.match(example, /^CRON_SECRET=$/m);
    assert.match(example, /^DATABASE_URL=$/m);
    assert.match(example, /POSTGRES_URL/);
  });

  test('.vercelignore keeps secrets and local data out of an upload', () => {
    const lines = read('.vercelignore').split('\n');
    for (const entry of ['.env', '.env.*', 'data', '.git']) assert.ok(lines.includes(entry), entry);
  });

  test('the Render blueprint and the Docker image are unchanged by the Vercel files', () => {
    assert.match(read('render.yaml'), /runtime: docker/);
    assert.match(read('Dockerfile'), /\.next\/standalone/);
  });
});
