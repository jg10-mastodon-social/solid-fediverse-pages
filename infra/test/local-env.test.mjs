import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envFileTemplate, loadLocalEnv, readEnvFile } from '../lib/local-env.mjs';

const dir = mkdtempSync(join(tmpdir(), 'sfp-env-'));

test('reads KEY=VALUE, ignoring comments and blank lines', () => {
  const path = join(dir, 'a.env');
  writeFileSync(path, `# comment\nORCID_CLIENT_ID=APP-123\n\nORCID_CLIENT_SECRET="s3cret"\nnot a pair\n`);
  assert.deepEqual(readEnvFile(path), { ORCID_CLIENT_ID: 'APP-123', ORCID_CLIENT_SECRET: 's3cret' });
});

test('values may contain = and spaces', () => {
  const path = join(dir, 'b.env');
  writeFileSync(path, "GITHUB_TOKEN='ghp_a=b c'\n");
  assert.deepEqual(readEnvFile(path), { GITHUB_TOKEN: 'ghp_a=b c' });
});

test('a missing file is empty, not an error', () => {
  assert.deepEqual(readEnvFile(join(dir, 'nope.env')), {});
});

test('the file supplies values without overriding the environment', () => {
  const path = join(dir, 'c.env');
  writeFileSync(path, 'ORCID_CLIENT_ID=from-file\nORCID_CLIENT_SECRET=from-file-secret\n');
  const before = { ...process.env };
  try {
    delete process.env.ORCID_CLIENT_ID;
    process.env.ORCID_CLIENT_SECRET = 'from-env';
    const result = loadLocalEnv(path);
    assert.equal(process.env.ORCID_CLIENT_ID, 'from-file');
    assert.equal(process.env.ORCID_CLIENT_SECRET, 'from-env', 'an explicit export wins');
    assert.deepEqual(result.applied, ['ORCID_CLIENT_ID']);
    assert.equal(result.found, true);
  } finally {
    process.env.ORCID_CLIENT_ID = before.ORCID_CLIENT_ID;
    process.env.ORCID_CLIENT_SECRET = before.ORCID_CLIENT_SECRET;
    if (before.ORCID_CLIENT_ID === undefined) delete process.env.ORCID_CLIENT_ID;
    if (before.ORCID_CLIENT_SECRET === undefined) delete process.env.ORCID_CLIENT_SECRET;
  }
});

test('the form template carries the redirect URI and empty values', () => {
  const text = envFileTemplate({ redirectUri: 'https://wf-id.netlify.app/orcid/cb' });
  assert.match(text, /https:\/\/wf-id\.netlify\.app\/orcid\/cb/);
  assert.match(text, /^ORCID_CLIENT_ID=$/m);
  assert.match(text, /^ORCID_CLIENT_SECRET=$/m);
  assert.match(text, /^GITHUB_TOKEN=$/m);
  assert.match(text, /personal-access-tokens\/new/);
  assert.match(text, /0600/);
});

test('a prefilled token link replaces the bare token page in the template', () => {
  const link = 'https://github.com/settings/personal-access-tokens/new?name=wf+ldp&contents=write';
  const text = envFileTemplate({ redirectUri: 'https://wf-id.netlify.app/orcid/cb', tokenLink: link });
  assert.match(text, /Create it here/);
  assert.ok(text.includes(link));
  assert.match(text, /^GITHUB_TOKEN=$/m);
});
