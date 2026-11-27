// ORCID setup: the instructions, and where the credentials are read from.
//
// One copy of the instructions, printed by every path that can notice they are
// missing — the interactive wizard, the non-interactive one, apply's dry run and
// doctor. Each of them knows the instance's redirect URI, so the text can name
// the exact string to paste into ORCID's form.
//
// The credentials are read from the environment, and from
// infra/orcid.local.env when that file exists (0600, git-ignored). The file is
// the convenient path: a human fills it in, and nothing has to travel through a
// command line or an agent's context.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const ORCID_ENV_PATH = join(here, '..', 'orcid.local.env');

export function redirectUriFor(idpSubdomain) {
  return `https://${idpSubdomain}.netlify.app/orcid/cb`;
}

export function instructions({ redirectUri, sandbox = false, missing = [] } = {}) {
  const issuer = sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';
  const lines = [];

  lines.push('ORCID credentials');
  lines.push('');
  lines.push(`1. Open ${issuer.replace('://', '://')}/developer-tools and sign in with an ORCID iD.`);
  lines.push('2. "Register for the free public API" → create a client.');
  lines.push('3. Fill the form with:');
  lines.push('     Name:          anything you recognise, e.g. solid-fediverse-pages');
  lines.push(`     Redirect URI:  ${redirectUri ?? '(compute it: https://<idp subdomain>.netlify.app/orcid/cb)'}`);
  lines.push('     Scope:         /authenticate');
  lines.push('     Description:   a Solid-OIDC issuer for one site');
  lines.push('4. Save, then copy the client id (APP-…) and the client secret.');
  lines.push('');
  lines.push('Where they go — either is enough:');
  lines.push('  a) the environment:  export ORCID_CLIENT_ID=APP-…  and  export ORCID_CLIENT_SECRET=…');
  lines.push('  b) the file:         node infra/setup.mjs --form   writes infra/orcid.local.env (0600,');
  lines.push('                       git-ignored) for you to fill in; apply reads it automatically.');
  lines.push('');
  lines.push('Do not pass the secret with --set: arguments are visible in ps on this device.');
  if (missing.length > 0) {
    lines.push('');
    lines.push(`Missing now: ${missing.join(', ')}.`);
  }
  return lines;
}

export function readEnvFile(path = ORCID_ENV_PATH) {
  if (!existsSync(path)) return {};
  const values = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) values[key] = value;
  }
  return values;
}

// Merges the file into process.env without overwriting anything already set, so
// an explicit export always wins.
export function loadOrcidEnv(path = ORCID_ENV_PATH) {
  const fromFile = readEnvFile(path);
  const applied = [];
  for (const [key, value] of Object.entries(fromFile)) {
    if (value && !process.env[key]) {
      process.env[key] = value;
      applied.push(key);
    }
  }
  return { applied, present: Boolean(fromFile.ORCID_CLIENT_ID || process.env.ORCID_CLIENT_ID) };
}

export function missingOrcid(environment = process.env) {
  const missing = [];
  if (!environment.ORCID_CLIENT_ID) missing.push('ORCID_CLIENT_ID');
  if (!environment.ORCID_CLIENT_SECRET) missing.push('ORCID_CLIENT_SECRET');
  return missing;
}

export function envFileTemplate({ redirectUri, sandbox = false }) {
  const issuer = sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';
  return `# ORCID credentials for this instance. 0600, never committed.
#
# Register a client at ${issuer}/developer-tools with:
#   Redirect URI: ${redirectUri}
#   Scope:        /authenticate
#
# Fill in the two values below. "node infra/setup.mjs --check-orcid" verifies
# them without deploying anything; apply reads this file automatically.

ORCID_CLIENT_ID=
ORCID_CLIENT_SECRET=
`;
}
