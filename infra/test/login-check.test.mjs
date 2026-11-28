import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLogin, pkce, startLogin } from '../lib/login-check.mjs';

const IDP = 'https://wf-id.netlify.app';

const discovery = {
  issuer: IDP,
  authorization_endpoint: `${IDP}/authorize`,
  token_endpoint: `${IDP}/token`,
  registration_endpoint: `${IDP}/register`,
  jwks_uri: `${IDP}/.well-known/jwks.json`,
};

function json(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

// Options as an object, because RequestInit is not enumerable.
function stub({ doc = discovery, keys = [{ kid: 'k1', alg: 'ES256', kty: 'EC' }], callback = 400, register = { client_id: 'client-1' }, registerStatus = 201 } = {}) {
  return async (url, init) => {
    const href = String(url);
    if (href === `${IDP}/.well-known/openid-configuration`) return json(doc);
    if (href === `${IDP}/.well-known/jwks.json`) return json({ keys });
    if (href === `${IDP}/orcid/cb`) return json({}, callback);
    if (href === `${IDP}/register` && init?.method === 'POST') return json(register, registerStatus);
    return json({}, 404);
  };
}

test('a deployed IdP passes the checks and produces a real authorization request', async () => {
  const result = await checkLogin({ idpUrl: IDP, fetchImpl: stub() });

  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  assert.equal(result.facts.issuer, IDP);
  assert.equal(result.facts.alg, 'ES256');
  assert.equal(result.facts.callback, 400, 'a callback with no code answers 400, not 404');

  const url = new URL(result.login.authorize);
  assert.equal(`${url.origin}${url.pathname}`, `${IDP}/authorize`, 'the flow starts at the IdP, not at ORCID');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), 'client-1');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('scope'), /openid/);
  assert.ok(url.searchParams.get('state'));
  assert.equal(result.login.redirectUri, `${IDP}/`);
});

test('the state and the PKCE challenge are fresh every time', async () => {
  const a = await checkLogin({ idpUrl: IDP, fetchImpl: stub() });
  const b = await checkLogin({ idpUrl: IDP, fetchImpl: stub() });
  assert.notEqual(new URL(a.login.authorize).searchParams.get('state'), new URL(b.login.authorize).searchParams.get('state'));
  assert.notEqual(
    new URL(a.login.authorize).searchParams.get('code_challenge'),
    new URL(b.login.authorize).searchParams.get('code_challenge'),
  );
});

test('pkce produces a verifier and its S256 challenge', async () => {
  const { verifier, challenge } = pkce();
  assert.match(verifier, /^[A-Za-z0-9_-]{43,}$/);
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(verifier, challenge);
});

test('an issuer that does not match the origin is a failure', async () => {
  const result = await checkLogin({ idpUrl: IDP, fetchImpl: stub({ doc: { ...discovery, issuer: 'https://elsewhere.example' } }) });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /discovery says issuer/);
});

test('a key set without a kid fails', async () => {
  const result = await checkLogin({ idpUrl: IDP, fetchImpl: stub({ keys: [{ kty: 'EC' }] }) });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /no key with a kid/);
});

test('a 404 callback means the route never deployed', async () => {
  const result = await checkLogin({ idpUrl: IDP, fetchImpl: stub({ callback: 404 }) });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /callback route is not deployed/);
});

test('a refused registration is reported, not swallowed', async () => {
  const result = await checkLogin({
    idpUrl: IDP,
    fetchImpl: stub({ register: { error: 'invalid_client_metadata' }, registerStatus: 400 }),
  });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /registration failed/);
});

test('discovery without a registration endpoint cannot start a login', async () => {
  const { registration_endpoint, ...rest } = discovery;
  const result = await checkLogin({ idpUrl: IDP, fetchImpl: stub({ doc: rest }) });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /no registration_endpoint/);
});

test('an unreachable IdP fails without throwing', async () => {
  const result = await checkLogin({ idpUrl: IDP, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(result.ok, false);
  assert.equal(result.login, null);
});
