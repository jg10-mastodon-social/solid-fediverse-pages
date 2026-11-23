// Per-instance state, 0600 and git-ignored.
//
// Holds the Netlify project ids this tool created and the secrets it generated.
// Keeping the secrets means a destroy/apply cycle reproduces the same keys, so
// an instance can be torn down and stood back up without changing identity.
// Losing the file is not fatal, but the next apply will mint new keys and every
// token issued by the old ones stops verifying.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const STATE_DIR = join(here, '..', 'state');

export function statePath(instance) {
  return join(STATE_DIR, `${instance}.json`);
}

export function loadState(instance) {
  const path = statePath(instance);
  if (!existsSync(path)) return { instance, sites: {}, secrets: {}, urls: {} };
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function saveState(state) {
  mkdirSync(STATE_DIR, { recursive: true });
  const path = statePath(state.instance);
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

// An ES256 private JWK in the shape both identity generators expect: a single
// key, with a kid, alg and use — the ActivityPub generator refuses a key
// without kid.
export function generateJwk() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const kid = createHash('sha256')
    .update(JSON.stringify({ crv: jwk.crv, x: jwk.x, y: jwk.y }))
    .digest('base64url')
    .slice(0, 16);
  return { ...jwk, kid, alg: 'ES256', use: 'sig', key_ops: ['sign'] };
}

export function ensureSecrets(existing = {}) {
  const secrets = {
    idp: { ...(existing.idp ?? {}) },
    ap: { ...(existing.ap ?? {}) },
  };
  let generated = false;

  if (!secrets.idp.JWKS) {
    secrets.idp.JWKS = JSON.stringify(generateJwk());
    generated = true;
  }
  if (!secrets.ap.JWKS) {
    secrets.ap.JWKS = JSON.stringify(generateJwk());
    generated = true;
  }
  if (!secrets.ap.ACTOR_KEY_ENCRYPTION_KEY) {
    secrets.ap.ACTOR_KEY_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    generated = true;
  }

  return { secrets, generated };
}
