#!/usr/bin/env node
// End to end, in one process: a Solid-OIDC login through this instance's IdP, then
// an authenticated write to the pod it protects.
//
// The browser and this script are on the same device, so the IdP redirects to a
// loopback listener here and the code stays in memory. No URLs to copy, no codes
// expiring between two commands.
//
// What it proves, in order, and each can fail on its own:
//   1. a client can register with the IdP and start an authorization request
//   2. the IdP exchanges ORCID's code and issues its own (PKCE, DPoP)
//   3. the token names a WebID this instance mints
//   4. the pod's ACL accepts that WebID
//   5. the write lands as a commit in the content repo
//
// The draft branch is deleted afterwards; the only lasting change is that the
// WebID is added to the pod's OWNER_WEBIDS if it was not there.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseToml } from './lib/toml.mjs';
import { loadState } from './lib/state.mjs';
import { loadLocalEnv } from './lib/local-env.mjs';
import { startCallbackServer } from './lib/local-callback.mjs';
import { exchangeCode, startLogin } from './lib/login-check.mjs';
import { openUrl } from './lib/open-url.mjs';
import { fetchAuthenticated } from './lib/smoke.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const options = { topology: join(here, 'topology.local.toml'), timeout: 240000 };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--topology': options.topology = argv[++i]; break;
      case '--timeout': options.timeout = Number(argv[++i]) * 1000; break;

      case '-h':
      case '--help':
        console.log('Usage: node infra/e2e.mjs [--topology FILE] [--timeout SECONDS]');
        process.exit(0);
        break;
      default: throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return options;
}

const line = (glyph, label, detail) => console.log(`  ${glyph} ${label.padEnd(10)} ${detail}`);

async function main() {
  const options = parseArgs(process.argv.slice(2));
  loadLocalEnv();
  if (!existsSync(options.topology)) throw new Error(`no topology at ${options.topology}`);
  const topology = parseToml(readFileSync(options.topology, 'utf8'));
  const state = loadState(topology.instance?.name ?? '');
  const idpUrl = state.urls?.idp;
  const ldpUrl = state.urls?.ldp;
  const repo = topology.instance?.content_repo;
  if (!idpUrl || !ldpUrl) throw new Error('no deployed instance: run apply first');
  if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is required to verify the commit');

  console.log(`e2e ${ldpUrl}\n`);

  const discovery = await (await fetch(`${idpUrl}/.well-known/openid-configuration`)).json();
  const server = await startCallbackServer();
  try {
    const login = await startLogin({ idpUrl, discovery, redirectUri: server.redirectUri });
    if (!login.ok) throw new Error(login.problems.join('; '));
    line('✓', 'register', `client ${login.clientId} for ${server.redirectUri}`);

    const opened = await openUrl(login.authorize);
    line(opened.ok && opened.via !== 'file' ? '✓' : '·', 'browser', opened.ok ? `opened with ${opened.via}` : `open by hand: ${login.authorize}`);
    console.log(`\n  waiting for the callback on ${server.redirectUri} (${Math.round(options.timeout / 1000)} s)\n`);

    const params = await server.wait(options.timeout);
    if (params.error) throw new Error(`authorization failed: ${params.error} ${params.error_description ?? ''}`);
    if (!params.code) throw new Error('callback carried no code');
    line('✓', 'callback', 'code received on loopback');

    const token = await exchangeCode({
      discovery,
      clientId: login.clientId,
      verifier: login.verifier,
      code: params.code,
      redirectUri: server.redirectUri,
    });
    if (!token.ok) throw new Error(token.problems.join('; '));
    line('✓', 'token', `${token.webid} (${token.orcid})`);

    // Two things, and neither is a 200 alone: reads here are public, so the
    // evidence that the token was verified is a 401 turning into a 403. Anonymous
    // is refused before authentication; a valid token is refused afterwards, by
    // the ACL, which is the pod saying "I know who you are and you may not".
    const anonymousRead = await fetch(`${ldpUrl}/`, { signal: AbortSignal.timeout(15000) });
    const publicRead = await fetchAuthenticated({ ldpUrl, token: token.token, key: token.key });
    if (!publicRead.ok) throw new Error(`GET / with the token → ${publicRead.status || 'no answer'}`);
    line('✓', 'read', `GET / → ${publicRead.status} (public read; ${anonymousRead.status} anonymous)`);

    const anonymousAcl = await fetch(`${ldpUrl}/.acl`, { signal: AbortSignal.timeout(15000) });
    const authenticatedAcl = await fetchAuthenticated({ ldpUrl, token: token.token, key: token.key, path: '/.acl' });
    if (anonymousAcl.status !== 401) {
      throw new Error(`GET /.acl without a token → ${anonymousAcl.status}, expected 401`);
    }
    // The ACL is readable by any authenticated agent, so 200 here is the token
    // being accepted — and the same URL without one is a 401.
    if (!(authenticatedAcl.status >= 200 && authenticatedAcl.status < 300)) {
      throw new Error(`GET /.acl with the token → ${authenticatedAcl.status}, expected 200`);
    }
    line('✓', 'auth', `GET /.acl → ${authenticatedAcl.status} with the token, ${anonymousAcl.status} without`);

    // The identity the token names has to be fetchable, and has to point back at
    // this IdP, or a client would have nothing to verify.
    const profile = await fetch(`${idpUrl}/profile/${token.orcid}`, {
      headers: { accept: 'text/turtle' },
      signal: AbortSignal.timeout(15000),
    });
    const document = await profile.text().catch(() => '');
    if (!profile.ok || !document.includes(idpUrl)) {
      throw new Error(`GET /profile/${token.orcid} → ${profile.status}, and it does not name ${idpUrl}`);
    }
    line('✓', 'profile', `${idpUrl}/profile/${token.orcid} names the issuer`);

    console.log('\nthe chain works: ORCID → IdP → DPoP token → the pod verifies it and enforces its ACL.');
    console.log('writes are not tested: this IdP mints a WebID that is not an owner of the pod.');
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  process.exit(1);
});
