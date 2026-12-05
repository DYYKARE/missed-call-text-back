import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { setEnvValue } from '../scripts/env-file';

const dirs: string[] = [];
const mode = (file: string) => statSync(file).mode & 0o777;
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-'));
  dirs.push(dir);
  return join(dir, '.env');
};

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('setEnvValue', () => {
  test('creates the file with owner-only permissions', () => {
    const file = fresh();
    setEnvValue(file, 'SENT_DM_WEBHOOK_SECRET', 'whsec_one');
    assert.equal(readFileSync(file, 'utf8'), 'SENT_DM_WEBHOOK_SECRET=whsec_one\n');
    assert.equal(mode(file), 0o600);
  });

  test('tightens the permissions of an existing file', () => {
    const file = fresh();
    writeFileSync(file, 'A=1\n');
    chmodSync(file, 0o644);
    setEnvValue(file, 'B', '2');
    assert.equal(mode(file), 0o600);
  });

  test('keeps owner-only permissions when a value is replaced', () => {
    const file = fresh();
    setEnvValue(file, 'A', '1');
    setEnvValue(file, 'A', '2');
    assert.equal(mode(file), 0o600);
  });

  test('replaces an existing value and keeps the other lines', () => {
    const file = fresh();
    writeFileSync(file, 'A=1\nSENT_DM_WEBHOOK_SECRET=old\nB=2');
    setEnvValue(file, 'SENT_DM_WEBHOOK_SECRET', 'whsec_new');
    setEnvValue(file, 'C', '3');
    assert.equal(readFileSync(file, 'utf8'), 'A=1\nSENT_DM_WEBHOOK_SECRET=whsec_new\nB=2\nC=3\n');
  });

  test('replaces an empty value', () => {
    const file = fresh();
    writeFileSync(file, 'SENT_VOICE_CALLBACK_SECRET=\nOTHER=1\n');
    setEnvValue(file, 'SENT_VOICE_CALLBACK_SECRET', 'whsec_new');
    assert.equal(readFileSync(file, 'utf8'), 'SENT_VOICE_CALLBACK_SECRET=whsec_new\nOTHER=1\n');
  });

  test('values with replacement characters are written as they are', () => {
    const file = fresh();
    writeFileSync(file, 'SECRET=old\n');
    setEnvValue(file, 'SECRET', 'a$&b$1$$c');
    assert.equal(readFileSync(file, 'utf8'), 'SECRET=a$&b$1$$c\n');
  });

  test('a secret with a dollar and ampersand is also written as it is when appended', () => {
    const file = fresh();
    setEnvValue(file, 'SECRET', "whsec_$&$`$'");
    assert.equal(readFileSync(file, 'utf8'), "SECRET=whsec_$&$`$'\n");
  });

  test('a file with Windows line endings keeps them around a replaced value', () => {
    const file = fresh();
    writeFileSync(file, 'A=1\r\nSECRET=old\r\nB=2\r\n');
    setEnvValue(file, 'SECRET', 'new');
    assert.equal(readFileSync(file, 'utf8'), 'A=1\r\nSECRET=new\r\nB=2\r\n');
  });

  test('a new value is appended after a file with Windows line endings', () => {
    const file = fresh();
    writeFileSync(file, 'A=1\r\n');
    setEnvValue(file, 'B', '2');
    const text = readFileSync(file, 'utf8');
    assert.ok(text.startsWith('A=1\r\n'));
    assert.ok(text.endsWith('B=2\n'));
  });

  test('a file that does not end in a newline gets one before the new line', () => {
    const file = fresh();
    writeFileSync(file, 'A=1');
    setEnvValue(file, 'B', '2');
    assert.equal(readFileSync(file, 'utf8'), 'A=1\nB=2\n');
  });

  test('an empty file gets the line without a blank line before it', () => {
    const file = fresh();
    writeFileSync(file, '');
    setEnvValue(file, 'A', '1');
    assert.equal(readFileSync(file, 'utf8'), 'A=1\n');
  });

  test('a key that only starts like another key is left alone', () => {
    const file = fresh();
    writeFileSync(file, 'SECRET_BACKUP=keep\n');
    setEnvValue(file, 'SECRET', 'new');
    assert.equal(readFileSync(file, 'utf8'), 'SECRET_BACKUP=keep\nSECRET=new\n');
  });

  test('a commented line with the same key is left alone and the value is added', () => {
    const file = fresh();
    writeFileSync(file, '# SECRET=old\n');
    setEnvValue(file, 'SECRET', 'new');
    assert.equal(readFileSync(file, 'utf8'), '# SECRET=old\nSECRET=new\n');
  });

  test('comments and blank lines survive a replacement', () => {
    const file = fresh();
    writeFileSync(file, '# Sent account\nSECRET=old\n\n# Business\nNAME=Maple Street Dental\n');
    setEnvValue(file, 'SECRET', 'new');
    assert.equal(readFileSync(file, 'utf8'), '# Sent account\nSECRET=new\n\n# Business\nNAME=Maple Street Dental\n');
  });

  test('a file name without a directory is created in the working directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'env-cwd-'));
    dirs.push(dir);
    const before = process.cwd();
    process.chdir(dir);
    try {
      setEnvValue('.env', 'A', '1');
      assert.equal(existsSync(join(dir, '.env')), true);
      assert.equal(mode(join(dir, '.env')), 0o600);
    } finally {
      process.chdir(before);
    }
  });

  test('a file in a directory that does not exist is an error and creates nothing', () => {
    const file = join(fresh(), '..', 'missing', '.env');
    assert.throws(() => setEnvValue(file, 'A', '1'), /ENOENT/);
    assert.equal(existsSync(file), false);
  });

  test('a file in a nested directory that exists is written', () => {
    const file = fresh();
    const nested = join(file, '..', 'config');
    mkdirSync(nested);
    setEnvValue(join(nested, '.env'), 'A', '1');
    assert.equal(readFileSync(join(nested, '.env'), 'utf8'), 'A=1\n');
  });
});
