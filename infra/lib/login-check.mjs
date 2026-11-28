// The login test, done the way a login actually happens.
//
// Hitting ORCID directly cannot work: the IdP's callback looks up the ORCID
// `state` in its own store, and only /authorize ever puts one there (with the PKCE
// verifier it later needs). So a real test is: register a client, start the flow
// at /authorize with PKCE and a state, let the human sign in, and watch the
// browser arrive back at the client's redirect URI with a code.
//
// Before that boundary everything is checkable: the IdP answers discovery, names
// itself as the issuer, publishes a signing key, and has a live callback route.

import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';

export function pkce() {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function base64url(buffer) {
  return buffer.toString('base64').replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

async function jsonRequest(url, init, fetchImpl) {
  const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15000) });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Recorded by the caller as "not JSON".
  }
  return { ok: response.ok, status: response.status, body, text };
}

// Dynamic client registration, then an authorization request the IdP will accept.
// The redirect URI is the IdP's own root: the point of the test is to see a code
// arrive there, and nothing else is deployed to receive one.
export async function startLogin({ idpUrl, fetchImpl = fetch, discovery, redirectUri: requested }) {
  const doc = discovery;
  if (!doc?.authorization_endpoint) return { ok: false, problems: ['discovery has no authorization_endpoint'] };
  if (!doc?.registration_endpoint) return { ok: false, problems: ['discovery has no registration_endpoint'] };

  // A local listener for an end-to-end run; the IdP's own root otherwise.
  const redirectUri = requested ?? `${idpUrl.replace(/\/+$/u, '')}/`;
  let registered;
  try {
    registered = await jsonRequest(doc.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'solid-fediverse-pages login test',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: 'openid',
        token_endpoint_auth_method: 'none',
      }),
    }, fetchImpl);
  } catch (error) {
    return { ok: false, problems: [`registration did not answer: ${error.message}`] };
  }

  const clientId = registered.body?.client_id;
  if (!registered.ok || !clientId) {
    return { ok: false, problems: [`registration failed: HTTP ${registered.status} ${registered.text.slice(0, 120)}`] };
  }

  const { verifier, challenge } = pkce();
  const state = base64url(randomBytes(18));
  const url = new URL(doc.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', 'openid');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');

  return { ok: true, problems: [], authorize: url.href, clientId, state, verifier, redirectUri };
}

// Solid-OIDC, not plain OAuth: the token endpoint wants a DPoP proof, and the
// access token it returns is bound to that proof's key. One ES256 key per
// exchange is enough — nothing here reuses the token.
export function dpopProof({ key, htu, htm = 'POST', ath }) {
  const header = { alg: 'ES256', typ: 'dpop+jwt', jwk: key.jwk };
  const payload = {
    jti: randomUUID(),
    htm,
    htu,
    iat: Math.floor(Date.now() / 1000),
    // RFC 9449: a proof for a protected resource names the access token it is
    // used with, so a proof cannot be replayed against a different token.
    ...(ath ? { ath } : {}),
  };
  const input = `${base64url(Buffer.from(JSON.stringify(header)))}.${base64url(Buffer.from(JSON.stringify(payload)))}`;
  const signature = sign('sha256', Buffer.from(input), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${base64url(signature)}`;
}

export function accessTokenHash(token) {
  return base64url(createHash('sha256').update(token).digest());
}

export function dpopKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { privateKey, publicKey, jwk: publicKey.export({ format: 'jwk' }) };
}

// Completes the flow with the code the browser carries. The PKCE verifier is the
// one /authorize chose, so this is only possible for the request that produced the
// code — which is why the caller stores it.
export async function exchangeCode({ discovery, clientId, verifier, code, redirectUri }, { fetchImpl = fetch } = {}) {
  if (!discovery?.token_endpoint) return { ok: false, problems: ['discovery has no token_endpoint'] };
  const key = dpopKey();
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
  });

  let response;
  try {
    response = await fetchImpl(discovery.token_endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        dpop: dpopProof({ key, htu: discovery.token_endpoint }),
      },
      body,
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    return { ok: false, problems: [`token endpoint did not answer: ${error.message}`] };
  }

  const text = await response.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Reported as a non-JSON answer below.
  }
  if (!response.ok) {
    const reason = parsed?.error_description ?? parsed?.error ?? text.slice(0, 120);
    return { ok: false, problems: [`token endpoint ${response.status}: ${reason}`] };
  }

  // Two shapes in the wild: an IdP that mints WebIDs from a subject
  // (<issuer>/profile/<sub>#me, as this repo's ORCID issuer does) and a Solid-OIDC
  // provider that puts the WebID in a claim (CommunitySolidServer). Prefer the
  // claim; fall back to the convention.
  const claims = parsed?.id_token ? claimsOf(parsed.id_token) : null;
  if (!claims) return { ok: false, problems: ['token response has no id_token'] };
  // A provider may put the WebID in `sub` outright (CommunitySolidServer), which
  // must not then be wrapped in this repo's /profile/<sub>#me convention.
  const webid = claims.webid
    ?? (claims.sub
      ? (/^https?:\/\//u.test(claims.sub)
        ? claims.sub
        : `${String(discovery.issuer).replace(/\/+$/u, '')}/profile/${claims.sub}#me`)
      : null);
  if (!webid) return { ok: false, problems: ['id_token names neither a webid nor a sub'] };

  return {
    ok: true,
    key,
    orcid: claims.sub ?? null,
    webid,
    token: parsed.access_token,
  };
}

function claimsOf(jwt) {
  try {
    const payload = jwt.split('.')[1];
    const json = Buffer.from(payload.replace(/-/gu, '+').replace(/_/gu, '/'), 'base64').toString('utf8');
    const claims = JSON.parse(json);
    return { sub: claims.sub ?? null, webid: claims.webid ?? null };
  } catch {
    return null;
  }
}

export async function checkLogin({ idpUrl, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const problems = [];
  const facts = {};
  const origin = idpUrl.replace(/\/+$/u, '');

  const get = async (url, init) => {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      problems.push(`${url} did not answer: ${error.message}`);
      return null;
    }
  };

  let discovery = null;
  const discoveryResponse = await get(`${origin}/.well-known/openid-configuration`, {
    headers: { accept: 'application/json' },
  });
  if (discoveryResponse) {
    if (!discoveryResponse.ok) {
      problems.push(`discovery returned HTTP ${discoveryResponse.status}`);
    } else {
      discovery = await discoveryResponse.json().catch(() => null);
      if (!discovery) problems.push('discovery is not JSON');
      else {
        facts.issuer = discovery.issuer;
        if (String(discovery.issuer ?? '').replace(/\/+$/u, '') !== origin) {
          problems.push(`discovery says issuer ${discovery.issuer}, but this project is ${origin}`);
        }
        for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'registration_endpoint']) {
          if (!discovery[key]) problems.push(`discovery has no ${key}`);
        }

        if (discovery.jwks_uri) {
          const jwksResponse = await get(discovery.jwks_uri, { headers: { accept: 'application/json' } });
          if (jwksResponse) {
            if (!jwksResponse.ok) problems.push(`jwks returned HTTP ${jwksResponse.status}`);
            else {
              const jwks = await jwksResponse.json().catch(() => null);
              const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
              facts.keys = keys.length;
              const signing = keys.find((key) => key.kid && (key.alg || key.kty));
              if (!signing) problems.push('jwks has no key with a kid (logins cannot be verified)');
              else facts.alg = signing.alg ?? signing.kty;
            }
          }
        }
      }
    }
  }

  // The test's redirect target. A 404 here is not a broken callback, but it is
  // where the browser lands, so it is checked too.
  const landing = await get(`${origin}/`, { method: 'GET' });
  if (landing) {
    facts.landing = landing.status;
    if (landing.status === 404) problems.push(`${origin}/ is 404: the landing page is missing, so a login ends on an empty page`);
  }

  const callback = await get(`${origin}/orcid/cb`, { method: 'GET' });
  if (callback) {
    facts.callback = callback.status;
    if (callback.status === 404) problems.push(`${origin}/orcid/cb is 404: the callback route is not deployed`);
  }

  let login = null;
  if (discovery) {
    login = await startLogin({ idpUrl: origin, fetchImpl, discovery });
    if (!login.ok) problems.push(...login.problems);
  }

  return { ok: problems.length === 0, problems, facts, login, discovery };
}
