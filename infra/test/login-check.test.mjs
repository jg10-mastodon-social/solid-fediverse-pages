import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeUrl, checkLogin } from '../lib/login-check.mjs';

const IDP = 'https://wf-id.netlify.app';
const CB = `${IDP}/orcid/cb`;

function json(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function stub({ issuer = IDP, keys = [{ kid: 'k1', alg: 'RS256', kty: 'RSA' }], callback = 302, discovery = null } = {}) {
  return async (url) => {
    const href = String(url);
    if (href === `${IDP}/.well-known/openid-configuration`) {
      return discovery ?? json({
        issuer,
        authorization_endpoint: 'https://orcid.org/oauth/authorize',
        token_endpoint: 'https://orcid.org/oauth/token',
        jwks_uri: `${IDP}/.well-known/jwks.json`,
      });
    }
    if (href === `${IDP}/.well-known/jwks.json`) return json({ keys });
    if (href === CB) return json({}, callback);
    return json({}, 404);
  };
}

test('a deployed IdP with matching issuer, a signing key and a callback passes', async () => {
  const result = await checkLogin({ idpUrl: IDP, clientId: 'APP-1', redirectUri: CB }, { fetchImpl: stub() });
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  assert.equal(result.facts.issuer, IDP);
  assert.equal(result.facts.alg, 'RS256');
  assert.equal(result.facts.callback, 302);
});

test('the authorize URL carries the client, the scope and the exact callback', async () => {
  const result = await checkLogin({ idpUrl: IDP, clientId: 'APP-1', redirectUri: CB }, { fetchImpl: stub() });
  const url = new URL(result.authorize);
  assert.equal(url.origin + url.pathname, 'https://orcid.org/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'APP-1');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('scope'), '/authenticate');
  assert.equal(url.searchParams.get('redirect_uri'), CB);
});

test('an issuer that does not match the origin is a failure', async () => {
  const result = await checkLogin(
    { idpUrl: IDP, clientId: 'APP-1', redirectUri: CB },
    { fetchImpl: stub({ issuer: 'https://elsewhere.example' }) },
  );
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /discovery says issuer https:\/\/elsewhere\.example/);
});

test('a key set without a kid is a failure: nothing could verify a token', async () => {
  const result = await checkLogin(
    { idpUrl: IDP, clientId: 'APP-1', redirectUri: CB },
    { fetchImpl: stub({ keys: [{ kty: 'RSA' }] }) },
  );
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /no key with a kid/);
});

test('a 404 callback means the route never deployed, and says so', async () => {
  const result = await checkLogin(
    { idpUrl: IDP, clientId: 'APP-1', redirectUri: CB },
    { fetchImpl: stub({ callback: 404 }) },
  );
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /callback route is not deployed/);
});

test('an unreachable IdP fails without throwing', async () => {
  const result = await checkLogin(
    { idpUrl: IDP, clientId: 'APP-1', redirectUri: CB },
    { fetchImpl: async () => { throw new Error('offline'); } },
  );
  assert.equal(result.ok, false);
  assert.equal(result.facts.issuer, undefined);
});

test('authorizeUrl omits an empty state and encodes the scope', () => {
  const url = authorizeUrl({ clientId: 'APP-1', redirectUri: CB });
  assert.match(url, /scope=%2Fauthenticate/);
  assert.equal(url.includes('state='), false);
  assert.match(authorizeUrl({ clientId: 'APP-1', redirectUri: CB, state: 'abc' }), /state=abc/);
});
