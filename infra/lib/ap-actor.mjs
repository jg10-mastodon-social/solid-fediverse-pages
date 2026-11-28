// The ActivityPub actor for a page, created the way the AP service expects:
// POST /admin/actors with an owner's DPoP token.
//
// The page HTML names its actor (`<pos-app actor="…">`), so an actor that does not
// exist is a 404 behind a discussion panel that cannot work. Creating it is a data
// write in the AP's own store — not a deploy — but it needs a token for ADMIN_WEBID,
// which is why it happens after a login rather than during apply.

import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { accessTokenHash, dpopKey, dpopProof } from './login-check.mjs';

// Mirrors sites/ap/src/actors/naming.ts: the same rules, so a name that is created
// here cannot be one the service would refuse.
const RESERVED = new Set([
  'inbox', 'outbox', 'followers', 'following', 'admin', 'webid', 'jwks.json',
  '.well-known', 'index.html', 'components', 'templates', 'assets',
]);

export function actorName(instance) {
  const name = String(instance ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 64);
  if (!/^[a-z0-9]/u.test(name) || RESERVED.has(name)) return null;
  return name;
}

export async function actorStatus({ apUrl, name }, { fetchImpl = fetch } = {}) {
  try {
    const response = await fetchImpl(`${apUrl.replace(/\/+$/u, '')}/${name}`, {
      headers: { accept: 'application/activity+json' },
      signal: AbortSignal.timeout(15000),
    });
    return { exists: response.ok, status: response.status };
  } catch (error) {
    return { exists: false, status: 0, reason: error.message };
  }
}

export async function createActor({ apUrl, name, token, key }, { fetchImpl = fetch } = {}) {
  const url = `${apUrl.replace(/\/+$/u, '')}/admin/actors`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `DPoP ${token}`,
        dpop: dpopProof({ key, htu: url, htm: 'POST', ath: accessTokenHash(token) }),
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    return { ok: false, status: 0, body: error.message };
  }
  const body = await response.text().catch(() => '');
  return { ok: response.ok, status: response.status, body: body.slice(0, 200) };
}

// The token a finished login leaves behind, with the key it is bound to.
export function loadLoginToken(path) {
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    if (!saved.token || !saved.privateJwk) return null;
    return {
      webid: saved.webid,
      token: saved.token,
      key: {
        privateKey: createPrivateKey({ key: saved.privateJwk, format: 'jwk' }),
        jwk: saved.jwk,
      },
    };
  } catch {
    return null;
  }
}

export { dpopKey };
