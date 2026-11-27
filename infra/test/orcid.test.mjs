import test from 'node:test';
import assert from 'node:assert/strict';
import { instructions, missingOrcid, redirectUriFor } from '../lib/orcid.mjs';

test('reports which credentials are missing', () => {
  assert.deepEqual(missingOrcid({}), ['ORCID_CLIENT_ID', 'ORCID_CLIENT_SECRET']);
  assert.deepEqual(missingOrcid({ ORCID_CLIENT_ID: 'APP-1' }), ['ORCID_CLIENT_SECRET']);
  assert.deepEqual(missingOrcid({ ORCID_CLIENT_ID: 'APP-1', ORCID_CLIENT_SECRET: 'x' }), []);
});

test('instructions name the redirect URI, the developer-tools page and both variables', () => {
  const text = instructions({ redirectUri: redirectUriFor('wf-id'), missing: ['ORCID_CLIENT_SECRET'] }).join('\n');
  assert.match(text, /https:\/\/wf-id\.netlify\.app\/orcid\/cb/);
  assert.match(text, /orcid\.org\/developer-tools/);
  assert.match(text, /ORCID_CLIENT_ID/);
  assert.match(text, /ORCID_CLIENT_SECRET/);
  assert.match(text, /infra\/local\.env/);
  assert.match(text, /Missing now: ORCID_CLIENT_SECRET/);
});

test('sandbox instructions point at the sandbox', () => {
  const text = instructions({ redirectUri: 'https://x/orcid/cb', sandbox: true }).join('\n');
  assert.match(text, /sandbox\.orcid\.org/);
});

test('redirectUriFor builds the IdP callback', () => {
  assert.equal(redirectUriFor('wf-id'), 'https://wf-id.netlify.app/orcid/cb');
});
