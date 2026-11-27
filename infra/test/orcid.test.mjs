import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  envFileTemplate,
  instructions,
  loadOrcidEnv,
  missingOrcid,
  readEnvFile,
  redirectUriFor,
} from '../lib/orcid.mjs';

const dir = mkdtempSync(join(tmpdir(), 'sfp-orcid-'));

test('reads KEY=VALUE, ignoring comments and blank lines', () => {
  const path = join(dir, 'a.env');
  writeFileSync(path, `# comment\nORCID_CLIENT_ID=APP-123\n\nORCID_CLIENT_SECRET="s3cret"\nnot a pair\n`);
  assert.deepEqual(readEnvFile(path), { ORCID_CLIENT_ID: 'APP-123', ORCID_CLIENT_SECRET: 's3cret' });
});

test('a missing file is empty, not an error', () => {
  assert.deepEqual(readEnvFile(join(dir, 'nope.env')), {});
});

test('reports which credentials are missing', () => {
  assert.deepEqual(missingOrcid({}), ['ORCID_CLIENT_ID', 'ORCID_CLIENT_SECRET']);
  assert.deepEqual(missingOrcid({ ORCID_CLIENT_ID: 'APP-1' }), ['ORCID_CLIENT_SECRET']);
  assert.deepEqual(missingOrcid({ ORCID_CLIENT_ID: 'APP-1', ORCID_CLIENT_SECRET: 'x' }), []);
});

test('the file supplies values without overriding the environment', () => {
  const path = join(dir, 'b.env');
  writeFileSync(path, 'ORCID_CLIENT_ID=from-file\nORCID_CLIENT_SECRET=from-file-secret\n');
  const before = { ...process.env };
  try {
    delete process.env.ORCID_CLIENT_ID;
    process.env.ORCID_CLIENT_SECRET = 'from-env';
    const result = loadOrcidEnv(path);
    assert.equal(process.env.ORCID_CLIENT_ID, 'from-file');
    assert.equal(process.env.ORCID_CLIENT_SECRET, 'from-env', 'an explicit export wins');
    assert.deepEqual(result.applied, ['ORCID_CLIENT_ID']);
  } finally {
    process.env.ORCID_CLIENT_ID = before.ORCID_CLIENT_ID;
    process.env.ORCID_CLIENT_SECRET = before.ORCID_CLIENT_SECRET;
    if (before.ORCID_CLIENT_ID === undefined) delete process.env.ORCID_CLIENT_ID;
    if (before.ORCID_CLIENT_SECRET === undefined) delete process.env.ORCID_CLIENT_SECRET;
  }
});

test('instructions name the redirect URI, the developer-tools page and both variables', () => {
  const text = instructions({ redirectUri: redirectUriFor('wf-id'), missing: ['ORCID_CLIENT_SECRET'] }).join('\n');
  assert.match(text, /https:\/\/wf-id\.netlify\.app\/orcid\/cb/);
  assert.match(text, /orcid\.org\/developer-tools/);
  assert.match(text, /ORCID_CLIENT_ID/);
  assert.match(text, /ORCID_CLIENT_SECRET/);
  assert.match(text, /Missing now: ORCID_CLIENT_SECRET/);
});

test('sandbox instructions point at the sandbox', () => {
  const text = instructions({ redirectUri: 'https://x/orcid/cb', sandbox: true }).join('\n');
  assert.match(text, /sandbox\.orcid\.org/);
});

test('the form template carries the redirect URI and empty values', () => {
  const text = envFileTemplate({ redirectUri: 'https://wf-id.netlify.app/orcid/cb' });
  assert.match(text, /https:\/\/wf-id\.netlify\.app\/orcid\/cb/);
  assert.match(text, /^ORCID_CLIENT_ID=$/m);
  assert.match(text, /^ORCID_CLIENT_SECRET=$/m);
  assert.match(text, /0600/);
});

test('redirectUriFor builds the IdP callback', () => {
  assert.equal(redirectUriFor('wf-id'), 'https://wf-id.netlify.app/orcid/cb');
});
