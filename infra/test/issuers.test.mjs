import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIssuer, parseIssuerList, trustedIssuers, trustsOnly } from '../lib/issuers.mjs';

test('an issuer keeps its exact form in the list, and compares without the slash', () => {
  assert.equal(normalizeIssuer(' https://pod.example/ '), 'https://pod.example');
  assert.equal(normalizeIssuer('https://pod.example'), 'https://pod.example');
  // Parsing keeps the exact string; normalising is a separate decision.
  assert.deepEqual(parseIssuerList('https://a.example/, https://b.example'), ['https://a.example/', 'https://b.example']);
  assert.deepEqual(parseIssuerList(''), []);
});

test('the trusted set is the IdP plus what the topology names', () => {
  assert.deepEqual(
    trustedIssuers({ idpUrl: 'https://wf-id.netlify.app/', extra: ['https://pod.example/'] }),
    ['https://wf-id.netlify.app', 'https://pod.example'],
  );
});

test('a list must name the IdP and nothing unlisted', () => {
  const options = { idpUrl: 'https://wf-id.netlify.app', extra: ['https://pod.example/'] };

  assert.equal(trustsOnly('https://wf-id.netlify.app', options), true);
  assert.equal(trustsOnly('https://wf-id.netlify.app,https://pod.example', options), true, 'slash forms match');
  assert.equal(trustsOnly('https://wf-id.netlify.app,https://elsewhere.example', options), false, 'unlisted issuer');
  assert.equal(trustsOnly('https://pod.example', options), false, 'the IdP must be there');
  assert.equal(trustsOnly('', options), false);
});
