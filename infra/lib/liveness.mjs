// Liveness checks for the things a topology names but cannot verify by reading.
//
// A WebID is a URL, so "is this owner real?" is a fetch: does it resolve, is it
// RDF, and does it advertise an issuer that answers discovery? An ORCID client
// id/secret can be checked without a user present by attempting a token
// exchange with a deliberately invalid code: a bad secret fails as
// invalid_client, a good one fails later as invalid_grant. The second is the
// answer we want, because it means the client authenticated.

const RDF_TYPES = [
  'text/turtle',
  'application/ld+json',
  'application/n-quads',
  'application/n-triples',
  'application/rdf+xml',
  'text/n3',
];

const WEBID_ACCEPT = `${RDF_TYPES.join(', ')}, */*;q=0.1`;

function contentTypeOf(response) {
  return (response.headers?.get?.('content-type') ?? '').split(';')[0].trim().toLowerCase();
}

// Relative IRIs are resolved against the document, per Turtle's base rules.
// An absolute one is returned untouched: rewriting it would change the
// identifier the issuer publishes.
function resolveIri(value, base) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
  try {
    return new URL(value, base.replace(/#.*$/, '')).href;
  } catch {
    return null;
  }
}

// Depth-limited walk for a key ending in `oidcIssuer`, accepting a bare string,
// an array, or a node with @id/id.
function findIssuer(node, depth = 0) {
  if (depth > 6 || node === null || typeof node !== 'object') return null;
  for (const [key, value] of Object.entries(node)) {
    if (/oidcIssuer$/i.test(key)) {
      const candidate = Array.isArray(value) ? value[0] : value;
      if (typeof candidate === 'string') return candidate;
      if (candidate && typeof candidate === 'object') {
        return candidate['@id'] ?? candidate.id ?? candidate.value ?? null;
      }
    }
    const nested = findIssuer(value, depth + 1);
    if (nested) return nested;
  }
  return null;
}

export async function checkWebId(webid, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const problems = [];
  let response;

  try {
    response = await fetchImpl(webid, {
      headers: { accept: WEBID_ACCEPT },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, status: 0, problems: [`did not resolve: ${error.message}`] };
  }

  if (!response.ok) problems.push(`HTTP ${response.status}`);

  const contentType = contentTypeOf(response);
  if (!RDF_TYPES.includes(contentType)) {
    problems.push(`not RDF (${contentType || 'no content-type'})`);
  }

  const body = await response.text();
  // Turtle profiles commonly write the issuer as a relative IRI (`<../>`), and
  // JSON-LD wraps it in a node, so resolve whatever is found against the
  // document before using it.
  let issuer = null;
  const angle = body.match(/oidcIssuer"?\s*[:>]?\s*<([^>\s]+)>/i)?.[1];
  const quoted = body.match(/oidcIssuer"?\s*[:>]?\s*"?(https?:\/\/[^\s"<>,;]+)/i)?.[1];
  if (angle) issuer = resolveIri(angle, webid);
  else if (quoted) issuer = quoted;

  if (!issuer && contentType.includes('json')) {
    try {
      const found = findIssuer(JSON.parse(body));
      issuer = found ? resolveIri(found, webid) : null;
    } catch {
      // Not parseable as JSON — the matches above are all we have.
    }
  }

  let issuerOk = null;
  if (issuer) {
    try {
      const discovery = await fetchImpl(new URL('/.well-known/openid-configuration', issuer).href, {
        headers: { accept: 'application/json' },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      issuerOk = discovery.ok;
      if (!discovery.ok) problems.push(`issuer discovery returned HTTP ${discovery.status}`);
    } catch (error) {
      issuerOk = false;
      problems.push(`issuer discovery failed: ${error.message}`);
    }
  } else {
    problems.push('no solid:oidcIssuer in the document');
  }

  return {
    ok: problems.length === 0,
    status: response.status,
    contentType,
    issuer,
    issuerOk,
    problems,
  };
}

// ORCID's token endpoint is the only place a client can be authenticated
// without a human: an invalid code proves nothing about the user, but the
// error code distinguishes credentials the server accepted from ones it did not.
export async function checkOrcidClient({ clientId, clientSecret, issuer = 'https://orcid.org' }, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!clientId) return { ok: false, reason: 'no client id' };
  if (!clientSecret) return { ok: false, reason: 'no client secret' };
  if (!/^APP-[A-Z0-9]+$/i.test(clientId)) {
    return { ok: false, reason: `client id does not look like an ORCID client id (APP-…): ${clientId}` };
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'authorization_code',
    code: 'invalid-code-for-credential-check',
    redirect_uri: 'https://example.invalid/cb',
  });

  try {
    const response = await fetchImpl(new URL('/oauth/token', issuer).href, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    const error = text.match(/"(invalid_[a-z_]+|unauthorized_client)"/)?.[1] ?? '';

    if (error === 'invalid_client' || response.status === 401) {
      return { ok: false, reason: 'ORCID rejected the client id or secret (invalid_client)' };
    }
    if (error === 'invalid_grant' || error === 'invalid_request') {
      return { ok: true, reason: 'credentials accepted (the code was rejected, as intended)' };
    }
    return { ok: false, reason: `unexpected response: HTTP ${response.status} ${text.slice(0, 120)}` };
  } catch (error) {
    return { ok: false, reason: `could not reach ${issuer}: ${error.message}` };
  }
}

export async function checkOrcidReachable({ issuer = 'https://orcid.org' } = {}, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  try {
    const response = await fetchImpl(issuer, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) });
    return { ok: response.ok || response.status === 405, status: response.status };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}
