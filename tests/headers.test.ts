import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import config from '../next.config';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const TSX = join(REPO, 'node_modules', '.bin', 'tsx');

describe('next.config', () => {
  test('the powered-by header is off', () => {
    assert.equal(config.poweredByHeader, false);
  });

  test('the build output is standalone', () => {
    assert.equal(config.output, 'standalone');
  });

  test('the postgres driver stays outside the bundle', () => {
    assert.ok(config.serverExternalPackages?.includes('pg'));
  });

  test('the headers apply to every path', async () => {
    const rules = (await config.headers?.()) ?? [];
    assert.equal(rules.length, 1);
    assert.equal(rules[0]?.source, '/:path*');
  });

  test('the four security headers are set with their values', async () => {
    const [rule] = (await config.headers?.()) ?? [];
    const headers = Object.fromEntries((rule?.headers ?? []).map((h) => [h.key, h.value]));
    assert.deepEqual(headers, {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
  });

  test('no security header is listed twice', async () => {
    const [rule] = (await config.headers?.()) ?? [];
    const keys = (rule?.headers ?? []).map((h) => h.key);
    assert.equal(new Set(keys).size, keys.length);
  });
});

describe('prose check', () => {
  const roots: string[] = [];
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** Runs the prose check on a temporary copy of the repo layout that holds only the given files. */
  function lint(files: Record<string, string>) {
    const root = mkdtempSync(join(tmpdir(), 'prose-'));
    roots.push(root);
    mkdirSync(join(root, 'scripts'));
    copyFileSync(join(REPO, 'scripts', 'lint-prose.ts'), join(root, 'scripts', 'lint-prose.ts'));
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), content);
    }
    const result = spawnSync(TSX, [join(root, 'scripts', 'lint-prose.ts')], { encoding: 'utf8' });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
  }

  const available = existsSync(TSX);
  const options = { skip: available ? false : 'the tsx binary is not installed' };

  test('plain prose passes', options, () => {
    const result = lint({ 'docs/guide.md': 'We text the caller back within seconds.\n' });
    assert.equal(result.code, 0);
    assert.match(result.out, /Prose check passed/);
  });

  test('an en dash is flagged with the file and line', options, () => {
    const result = lint({ 'docs/guide.md': 'First line.\nOpen 9\u201317 daily.\n' });
    assert.equal(result.code, 1);
    assert.match(result.out, /docs\/guide\.md:2 {2}em or en dash/);
  });

  test('an em dash is flagged', options, () => {
    const result = lint({ 'docs/guide.md': 'We call back \u2014 soon.\n' });
    assert.equal(result.code, 1);
    assert.match(result.out, /em or en dash/);
  });

  test('a dash inside a string of a source file is flagged', options, () => {
    const result = lint({ 'src/message.ts': "export const text = 'Closed \u2013 back at nine';\n" });
    assert.equal(result.code, 1);
    assert.match(result.out, /src\/message\.ts:1/);
  });

  test('a marketing word is flagged', options, () => {
    const result = lint({ 'docs/guide.md': 'A seamless way to call back.\n' }); // lint-prose: ignore
    assert.equal(result.code, 1);
    assert.match(result.out, /overused marketing word "seamless"/); // lint-prose: ignore
  });

  test('a marketing word in a source file is flagged too', options, () => {
    const result = lint({ 'src/note.ts': '// a robust helper\n' }); // lint-prose: ignore
    assert.equal(result.code, 1);
    assert.match(result.out, /"robust"/); // lint-prose: ignore
  });

  test('a placeholder business name is flagged', options, () => {
    const result = lint({ 'docs/guide.md': 'Welcome to Acme Dental.\n' }); // lint-prose: ignore
    assert.equal(result.code, 1);
    assert.match(result.out, /placeholder name/);
  });

  test('a placeholder text in a source string is flagged', options, () => {
    const result = lint({ 'tests/sample.ts': "const body = 'Lorem ipsum dolor';\n" }); // lint-prose: ignore
    assert.equal(result.code, 1);
    assert.match(result.out, /placeholder name/);
  });

  test('an unfinished marker in prose is flagged', options, () => {
    const result = lint({ 'docs/guide.md': 'TODO write this part.\n' }); // lint-prose: ignore
    assert.equal(result.code, 1);
    assert.match(result.out, /unfinished marker/);
  });

  test('a stock opener is flagged', options, () => {
    const result = lint({ 'docs/guide.md': "In today's world, calls get missed.\n" });
    assert.equal(result.code, 1);
    assert.match(result.out, /"in today's" opener/);
  });

  test('a heading that is a question is flagged', options, () => {
    const result = lint({ 'docs/guide.md': '# Why text back?\n' });
    assert.equal(result.code, 1);
    assert.match(result.out, /question as a heading/);
  });

  test('a line with the ignore marker is skipped', options, () => {
    const result = lint({ 'docs/guide.md': 'A seamless way. lint-prose: ignore\n' });
    assert.equal(result.code, 0);
  });

  test('the template definitions are not checked', options, () => {
    const result = lint({ 'docs/templates/one.json': '{"text": "A seamless \u2013 text"}\n' }); // lint-prose: ignore
    assert.equal(result.code, 0);
  });

  test('node_modules and build folders are not checked', options, () => {
    const result = lint({ 'node_modules/pkg/readme.md': 'seamless \u2013\n', '.next/notes.md': 'seamless\n', 'data/notes.md': 'seamless\n' }); // lint-prose: ignore
    assert.equal(result.code, 0);
  });

  test('files of other types are not checked', options, () => {
    const result = lint({ 'notes.txt': 'seamless \u2013\n' }); // lint-prose: ignore
    assert.equal(result.code, 0);
  });

  test('every problem is counted in the summary', options, () => {
    const result = lint({ 'docs/a.md': 'seamless\n', 'docs/b.md': 'robust\n' }); // lint-prose: ignore
    assert.equal(result.code, 1);
    assert.match(result.out, /2 writing problems found/);
  });
});
