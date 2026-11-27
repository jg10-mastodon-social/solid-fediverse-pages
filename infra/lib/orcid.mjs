// The ORCID half of the setup story: instructions, and what "missing" means.
//
// One copy of the instructions, printed by every path that can notice they are
// missing — the interactive wizard, the non-interactive one, --check-orcid and
// apply's dry run. Each of them knows the instance's redirect URI, so the text
// can name the exact string to paste into ORCID's form. The values themselves
// live in the environment or in infra/local.env (see local-env.mjs); this module
// never reads them.

import { LOCAL_ENV_PATH } from './local-env.mjs';

export function redirectUriFor(idpSubdomain) {
  return `https://${idpSubdomain}.netlify.app/orcid/cb`;
}

export function instructions({ redirectUri, sandbox = false, missing = [] } = {}) {
  const issuer = sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';
  const lines = [];

  lines.push('ORCID credentials');
  lines.push('');
  lines.push(`1. Open ${issuer}/developer-tools and sign in with an ORCID iD.`);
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
  lines.push('  b) the file:         node infra/setup.mjs --form writes');
  lines.push(`                       ${LOCAL_ENV_PATH}`);
  lines.push('                       (0600, git-ignored) for you to fill in; apply reads it.');
  lines.push('');
  lines.push('Do not pass the secret with --set: arguments are visible in ps on this device.');
  if (missing.length > 0) {
    lines.push('');
    lines.push(`Missing now: ${missing.join(', ')}.`);
  }
  return lines;
}

export function missingOrcid(environment = process.env) {
  const missing = [];
  if (!environment.ORCID_CLIENT_ID) missing.push('ORCID_CLIENT_ID');
  if (!environment.ORCID_CLIENT_SECRET) missing.push('ORCID_CLIENT_SECRET');
  return missing;
}
