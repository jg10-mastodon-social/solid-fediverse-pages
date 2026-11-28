import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLogin, exchangeCode, pkce, startLogin } from '../lib/login-check.mjs';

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
function stub({ doc = discovery, keys = [{ kid: 'k1', alg: 'ES256', kty: 'EC' }], callback = 400, landing = 200, register = { client_id: 'client-1' }, registerStatus = 201 } = {}) {
  return async (url, init) => {
    const href = String(url);
    if (href === `${IDP}/.well-known/openid-configuration`) return json(doc);
    if (href === `${IDP}/.well-known/jwks.json`) return json({ keys });
    if (href === `${IDP}/`) return json({}, landing);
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

test('a 404 landing page is reported, since that is where a login ends', async () => {
  const result = await checkLogin({ idpUrl: IDP, fetchImpl: stub({ landing: 404 }) });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /the landing page is missing/);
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

function idToken(sub) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${b64({ alg: 'ES256' })}.${b64({ sub, iss: IDP })}.signature`;
}

test('the code exchange yields the WebID the IdP minted', async () => {
  const result = await exchangeCode(
    {
      discovery,
      clientId: 'client-1',
      verifier: 'v',
      code: 'c',
      redirectUri: `${IDP}/`,
    },
    {
      fetchImpl: async (url, init) => {
        assert.equal(String(url), discovery.token_endpoint);
        assert.match(String(init.body), /code_verifier=v/);
        assert.match(String(init.body), /grant_type=authorization_code/);
        return json({ access_token: 'at', id_token: idToken('0000-0002-1825-0097') });
      },
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.orcid, '0000-0002-1825-0097');
  assert.equal(result.webid, `${IDP}/profile/0000-0002-1825-0097#me`);
});

test('a rejected code is reported with the IdP’s own reason', async () => {
  const result = await exchangeCode(
    { discovery, clientId: 'client-1', verifier: 'v', code: 'stale', redirectUri: `${IDP}/` },
    { fetchImpl: async () => json({ error: 'invalid_grant', error_description: 'code expired' }, 400) },
  );
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /code expired/);
});

test('a token response without an id_token cannot name a WebID', async () => {
  const result = await exchangeCode(
    { discovery, clientId: 'client-1', verifier: 'v', code: 'c', redirectUri: `${IDP}/` },
    { fetchImpl: async () => json({ access_token: 'at' }) },
  );
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /no id_token/);
});

test('the exchange carries a DPoP proof the token endpoint can verify', async () => {
  let proof;
  const result = await exchangeCode(
    { discovery, clientId: 'client-1', verifier: 'v', code: 'c', redirectUri: `${IDP}/` },
    {
      fetchImpl: async (url, init) => {
        proof = init.headers.dpop;
        return json({ access_token: 'at', id_token: idToken('0000-0002-1825-0097') });
      },
    },
  );
  assert.equal(result.ok, true);

  const [header, payload, signature] = proof.split('.');
  const decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  const decodedPayload = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.equal(decodedHeader.typ, 'dpop+jwt');
  assert.equal(decodedHeader.alg, 'ES256');
  assert.equal(decodedHeader.jwk.crv, 'P-256');
  assert.equal(decodedPayload.htm, 'POST');
  assert.equal(decodedPayload.htu, discovery.token_endpoint);
  assert.ok(decodedPayload.jti && decodedPayload.iat);

  const { createPublicKey, verify } = await import('node:crypto');
  const publicKey = createPublicKey({ key: decodedHeader.jwk, format: 'jwk' });
  const ok = verify(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  assert.equal(ok, true, 'the proof signature verifies against its own jwk');
});

test('a caller can register its own loopback redirect for an end-to-end run', async () => {
  const registered = [];
  const redirectUri = 'http://127.0.0.1:41234/callback';
  const login = await startLogin({
    idpUrl: IDP,
    discovery,
    redirectUri,
    fetchImpl: async (url, init) => {
      if (String(url) === discovery.registration_endpoint) {
        registered.push(JSON.parse(init.body));
        return json({ client_id: 'client-local' }, 201);
      }
      return json({}, 404);
    },
  });

  assert.equal(login.ok, true);
  assert.deepEqual(registered[0].redirect_uris, [redirectUri]);
  const url = new URL(login.authorize);
  assert.equal(url.searchParams.get('redirect_uri'), redirectUri);
  assert.equal(login.redirectUri, redirectUri);
});

test('a Solid-OIDC provider that puts the WebID in a claim is understood', async () => {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = `${b64({ alg: 'ES256' })}.${b64({ sub: 'abc123', webid: 'https://pod.example/profile/card#me' })}.sig`;
  const result = await exchangeCode(
    { discovery: { ...discovery, issuer: 'https://pod.example/' }, clientId: 'c', verifier: 'v', code: 'c', redirectUri: 'http://127.0.0.1/cb' },
    { fetchImpl: async () => json({ access_token: 'at', id_token: claims }) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.webid, 'https://pod.example/profile/card#me', 'the claim wins over the convention');
});

test('a provider whose sub is already a WebID is taken at its word', async () => {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const webid = 'https://pod.example/profile/card#me';
  const claims = `${b64({ alg: 'ES256' })}.${b64({ sub: webid })}.sig`;
  const result = await exchangeCode(
    { discovery: { ...discovery, issuer: 'https://pod.example/' }, clientId: 'c', verifier: 'v', code: 'c', redirectUri: 'http://127.0.0.1/cb' },
    { fetchImpl: async () => json({ access_token: 'at', id_token: claims }) },
  );
  assert.equal(result.webid, webid);
});
