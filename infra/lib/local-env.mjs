// The local credentials file: one 0600, git-ignored place for the secrets an
// instance needs before it can be created.
//
// Environment variables still work and win over the file, so `export
// GITHUB_TOKEN=…` or a CI secret store is equally valid. The file exists for the
// case in between: a human has the value, and nobody wants it in argv (visible
// in ps), in a shell history, or in a chat transcript. `setup.mjs --form` writes
// the template; `apply` and `setup` read it.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const LOCAL_ENV_PATH = join(here, '..', 'local.env');

// Deliberately small: KEY=VALUE, `#` comments, optional matching quotes. Values
// may contain anything else, including `=` and spaces.
export function readEnvFile(path = LOCAL_ENV_PATH) {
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
// an explicit export always wins. Returns what it contributed and whether the
// file was there at all, which is what the callers report.
export function loadLocalEnv(path = LOCAL_ENV_PATH) {
  const fromFile = readEnvFile(path);
  const applied = [];
  for (const [key, value] of Object.entries(fromFile)) {
    if (value && !process.env[key]) {
      process.env[key] = value;
      applied.push(key);
    }
  }
  return { applied, found: existsSync(path) };
}

export function missingFrom(keys, environment = process.env) {
  return keys.filter((key) => !environment[key]);
}

export function envFileTemplate({ redirectUri, sandbox = false, tokenLink = '' }) {
  const issuer = sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';
  return `# Credentials for this instance. 0600, never committed.
#
# Fill in the values below; apply reads this file automatically and an explicit
# export of the same name still wins. Check the ORCID pair with
# "node infra/setup.mjs --check-orcid".

# --- ORCID -------------------------------------------------------------------
# The IdP signs people in through ORCID. Register a client at
# ${issuer}/developer-tools with:
#   Redirect URI: ${redirectUri}
#   Scope:        /authenticate
ORCID_CLIENT_ID=
ORCID_CLIENT_SECRET=

# --- GitHub ------------------------------------------------------------------
# The LDP reads the content repo and commits drafts through the GitHub API, so it
# needs a token even when the repo is public: reads are authenticated and the
# draft branches are world-readable in a public repo, which is the usual choice.
# A fine-grained token with
# "Contents: read and write" on the content repo only is enough.
${tokenLink ? `# Create it here (name, expiry and permission prefilled):\n# ${tokenLink}` : '# Create one at https://github.com/settings/personal-access-tokens/new'}
GITHUB_TOKEN=
`;
}
