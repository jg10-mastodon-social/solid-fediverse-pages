// Everything about the login that can be checked before a human signs in.
//
// The redirect URI itself cannot be: ORCID renders the authorize request as a
// single-page app whose shell is byte-identical for a real client and a made-up
// one, its validateRedirectUri endpoint answers 403 to anonymous POSTs, and the
// token endpoint rejects the code before it compares redirect_uri. So the last
// step is a person opening one URL — which is why this module builds that URL and
// verifies everything on our side of it: discovery, the signing key, and that the
// callback route exists.

export function authorizeUrl({ clientId, redirectUri, issuer = 'https://orcid.org', state = '' }) {
  const url = new URL('/oauth/authorize', issuer);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', '/authenticate');
  url.searchParams.set('redirect_uri', redirectUri);
  if (state) url.searchParams.set('state', state);
  return url.href;
}

// The IdP answers discovery with its own origin as `issuer`, publishes a JWKS
// with a signing key, and has a route at /orcid/cb. All three break silently:
// a regenerated key set or a wrong ISSUER still returns 200.
export async function checkLogin(
  { idpUrl, clientId, redirectUri, issuer = 'https://orcid.org' },
  { fetchImpl = fetch, timeoutMs = 15000 } = {},
) {
  const problems = [];
  const facts = {};

  const get = async (url, init) => {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      problems.push(`${url} did not answer: ${error.message}`);
      return null;
    }
  };

  const discoveryResponse = await get(`${idpUrl}/.well-known/openid-configuration`, {
    headers: { accept: 'application/json' },
  });
  if (discoveryResponse) {
    if (!discoveryResponse.ok) {
      problems.push(`discovery returned HTTP ${discoveryResponse.status}`);
    } else {
      const doc = await discoveryResponse.json().catch(() => null);
      if (!doc) problems.push('discovery is not JSON');
      else {
        facts.issuer = doc.issuer;
        if (String(doc.issuer ?? '').replace(/\/+$/, '') !== String(idpUrl).replace(/\/+$/, '')) {
          problems.push(`discovery says issuer ${doc.issuer}, but this project is ${idpUrl}`);
        }
        for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
          if (!doc[key]) problems.push(`discovery has no ${key}`);
        }

        if (doc.jwks_uri) {
          const jwksResponse = await get(doc.jwks_uri, { headers: { accept: 'application/json' } });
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

  // The callback must exist before ORCID is pointed at it. Anything but 404 means
  // the route is deployed; 400 or 302 is the normal answer to a request with no
  // code, and 401 would be an IdP that gates the route.
  const callback = await get(redirectUri, { method: 'GET' });
  if (callback) {
    facts.callback = callback.status;
    if (callback.status === 404) problems.push(`${redirectUri} is 404: the callback route is not deployed`);
  }

  return {
    ok: problems.length === 0,
    problems,
    facts,
    authorize: clientId && redirectUri ? authorizeUrl({ clientId, redirectUri, issuer }) : null,
  };
}
