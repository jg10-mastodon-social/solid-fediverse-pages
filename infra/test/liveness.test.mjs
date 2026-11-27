import test from 'node:test';
import assert from 'node:assert/strict';
import { checkOrcidClient, checkOrcidReachable, checkWebId } from '../lib/liveness.mjs';

function response(body, { status = 200, type = 'text/turtle' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? type : null) },
    text: async () => body,
  };
}

const WEBID_DOC = `@prefix solid: <http://www.w3.org/ns/solid/terms#> .
<#me> solid:oidcIssuer <https://id.example> .`;

test('a WebID that resolves, serves RDF and has a live issuer passes', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('openid-configuration')) return response('{"issuer":"https://id.example"}', { type: 'application/json' });
    return response(WEBID_DOC);
  };
  const result = await checkWebId('https://id.example/profile/1#me', { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.issuer, 'https://id.example');
  assert.equal(result.issuerOk, true);
});

test('HTML, a 404, or no issuer are each failures', async () => {
  const html = await checkWebId('https://x/#me', { fetchImpl: async () => response('<html>', { type: 'text/html' }) });
  assert.equal(html.ok, false);
  assert.match(html.problems.join(' '), /not RDF/);

  const missing = await checkWebId('https://x/#me', { fetchImpl: async () => response('nope', { status: 404 }) });
  assert.equal(missing.ok, false);
  assert.match(missing.problems.join(' '), /HTTP 404/);

  const noIssuer = await checkWebId('https://x/#me', { fetchImpl: async () => response('@prefix a: <b>. <> a:name "x" .') });
  assert.equal(noIssuer.ok, false);
  assert.match(noIssuer.problems.join(' '), /no solid:oidcIssuer/);
});

test('an unreachable issuer is reported, not thrown', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('openid-configuration')) throw new Error('ECONNREFUSED');
    return response(WEBID_DOC);
  };
  const result = await checkWebId('https://id.example/profile/1#me', { fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.issuerOk, false);
  assert.match(result.problems.join(' '), /discovery failed/);
});

test('a JSON-LD WebID with the issuer wrapped in a node is understood', async () => {
  const doc = JSON.stringify({
    '@context': { solid: 'http://www.w3.org/ns/solid/terms#' },
    '@id': '#this',
    'solid:oidcIssuer': { '@id': 'https://solidcommunity.net' },
  });
  const fetchImpl = async (url) => {
    if (url.includes('openid-configuration')) return response('{"issuer":"https://solidcommunity.net"}', { type: 'application/json' });
    return response(doc, { type: 'application/ld+json' });
  };
  const result = await checkWebId('https://id.example/webid#this', { fetchImpl });
  assert.equal(result.issuer, 'https://solidcommunity.net');
  assert.equal(result.ok, true);
});

test('a relative oidcIssuer is resolved against the document', async () => {
  const doc = `<#me> <http://www.w3.org/ns/solid/terms#oidcIssuer> <../> .`;
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.includes('openid-configuration')) return response('{"issuer":"https://pod.example/"}', { type: 'application/json' });
    return response(doc);
  };
  const result = await checkWebId('https://pod.example/profile/card#me', { fetchImpl });
  assert.equal(result.issuer, 'https://pod.example/');
  assert.equal(result.ok, true);
  assert.ok(seen.some((url) => url === 'https://pod.example/.well-known/openid-configuration'));
});

test('a network failure on the WebID itself is a clean result', async () => {
  const result = await checkWebId('https://x/#me', { fetchImpl: async () => { throw new Error('ENOTFOUND'); } });
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.match(result.problems[0], /did not resolve/);
});

test('an accepted client is distinguished from rejected credentials', async () => {
  const accepted = await checkOrcidClient(
    { clientId: 'APP-1234', clientSecret: 's' },
    { fetchImpl: async () => response('{"error":"invalid_grant"}', { status: 400, type: 'application/json' }) },
  );
  assert.equal(accepted.ok, true);

  const rejected = await checkOrcidClient(
    { clientId: 'APP-1234', clientSecret: 'bad' },
    { fetchImpl: async () => response('{"error":"invalid_client"}', { status: 401, type: 'application/json' }) },
  );
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /invalid_client/);
});

test('a malformed client id is refused before any request', async () => {
  let called = false;
  const result = await checkOrcidClient(
    { clientId: 'nope', clientSecret: 's' },
    { fetchImpl: async () => { called = true; return response(''); } },
  );
  assert.equal(result.ok, false);
  assert.equal(called, false);
});

test('ORCID reachability tolerates a HEAD rejection', async () => {
  const ok = await checkOrcidReachable({}, { fetchImpl: async () => response('', { status: 405 }) });
  assert.equal(ok.ok, true);
  const bad = await checkOrcidReachable({}, { fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(bad.ok, false);
});
