// Issuer lists, read strictly and compared loosely.
//
// The value that goes into the environment is the exact string the services
// compare against a token's `iss`, so it is passed through as written. Comparison
// here is different: a trailing slash is a formatting choice, not a different
// trust decision, and the same IdP is published both ways depending on whether it
// writes `<../>` or an absolute IRI.

export function normalizeIssuer(value) {
  return String(value ?? '').trim().replace(/\/+$/, '');
}

export function parseIssuerList(value) {
  return String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function trustedIssuers({ idpUrl, extra = [] }) {
  return [idpUrl, ...extra].map(normalizeIssuer).filter(Boolean);
}

// True when a deployed list names this instance's IdP and nothing beyond what the
// topology allows. This is the difference between "the owner can log in" and
// "the owner can log in and every other issuer on the list can too".
export function trustsOnly(value, { idpUrl, extra = [] }) {
  const list = parseIssuerList(value).map(normalizeIssuer);
  const allowed = trustedIssuers({ idpUrl, extra });
  return list.includes(normalizeIssuer(idpUrl)) && list.every((issuer) => allowed.includes(issuer));
}
