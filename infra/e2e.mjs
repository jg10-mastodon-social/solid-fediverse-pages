#!/usr/bin/env node
// End to end, in one process: a Solid-OIDC login, then the pod answering for
// that identity.
//
// The browser and this script are on the same device, so the IdP redirects to a
// loopback listener here and the code never leaves memory. No URLs to copy.
//
// Default: log in through this instance's own IdP, which mints a WebID for the
// ORCID iD that signs in. With --as <webid>, log in through whichever IdP issues
// that WebID instead — an owner's identity usually comes from somewhere else, and
// nothing here is tied to one IdP.
//
// The pod decides what that identity may do, so the tail of the test depends on
// it: an owner gets a write (and the commit it produces is checked on GitHub),
// anyone else gets an authenticated read. Both are real assertions; neither
// changes the pod's configuration.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseToml } from './lib/toml.mjs';
import { loadState } from './lib/state.mjs';
import { loadLocalEnv } from './lib/local-env.mjs';
import { NetlifyClient } from './lib/netlify.mjs';
import { checkWebId } from './lib/liveness.mjs';
import { startCallbackServer } from './lib/local-callback.mjs';
import { exchangeCode, startLogin } from './lib/login-check.mjs';
import { openUrl } from './lib/open-url.mjs';
import { commitExists, contentPath, draftBranch, draftPath, fetchAuthenticated, putPage } from './lib/smoke.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const options = { topology: join(here, 'topology.local.toml'), timeout: 240000, as: null };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--topology': options.topology = argv[++i]; break;
      case '--timeout': options.timeout = Number(argv[++i]) * 1000; break;
      case '--as': options.as = argv[++i]; break;
      case '-h':
      case '--help':
        console.log(`Usage: node infra/e2e.mjs [--topology FILE] [--timeout SECONDS] [--as WEBID]

Logs in with Solid-OIDC and then exercises the pod as that identity. Without --as
it uses this instance's own IdP; with --as it uses whichever IdP issues that
WebID. An owner of the pod gets a write test; anyone else gets an authenticated
read.`);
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
  if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is required to verify a commit');

  console.log(`e2e ${ldpUrl}`);

  // Which IdP? The one this instance runs, or the one that issues the WebID the
  // caller asked to be.
  let expectedWebId = null;
  let discoveryUrl = `${idpUrl}/.well-known/openid-configuration`;
  if (options.as) {
    const resolved = await checkWebId(options.as);
    if (!resolved.ok) throw new Error(`${options.as} does not resolve: ${resolved.problems.join('; ')}`);
    if (!resolved.issuer) throw new Error(`${options.as} advertises no solid:oidcIssuer`);
    expectedWebId = options.as;
    discoveryUrl = `${String(resolved.issuer).replace(/\/+$/u, '')}/.well-known/openid-configuration`;
    console.log(`  as ${options.as}\n     issuer ${resolved.issuer}`);
  }
  console.log('');

  const discovery = await (await fetch(discoveryUrl)).json();
  const server = await startCallbackServer();
  try {
    const login = await startLogin({ idpUrl: discovery.issuer, discovery, redirectUri: server.redirectUri });
    if (!login.ok) throw new Error(login.problems.join('; '));
    line('✓', 'register', `client ${login.clientId} for ${server.redirectUri}`);

    const opened = await openUrl(login.authorize);
    line(opened.ok && opened.via !== 'file' ? '✓' : '·', 'browser',
      opened.ok && opened.via !== 'file' ? `opened with ${opened.via}` : `open by hand: ${login.authorize}`);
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
    line('✓', 'token', token.webid);

    // Kept for --smoke and for --status naming the identity: a token without the
    // key it is bound to cannot make a DPoP request, so both are stored.
    writeFileSync(join(here, '.login-token.json'), JSON.stringify({
      webid: token.webid,
      orcid: token.orcid,
      token: token.token,
      jwk: token.key.jwk,
      privateJwk: token.key.privateKey.export({ format: 'jwk' }),
      createdAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600 });

    if (expectedWebId && token.webid !== expectedWebId) {
      throw new Error(`logged in as ${token.webid}, which is not the requested ${expectedWebId}`);
    }

    // What the pod grants this identity. Reads are public here, so a 200 on /
    // proves nothing; /.acl answers 401 unauthenticated and 200 to a verified
    // agent, which is the token being accepted.
    const anonymousAcl = await fetch(`${ldpUrl}/.acl`, { signal: AbortSignal.timeout(15000) });
    const authenticatedAcl = await fetchAuthenticated({ ldpUrl, token: token.token, key: token.key, path: '/.acl' });
    if (anonymousAcl.status !== 401) throw new Error(`GET /.acl without a token → ${anonymousAcl.status}, expected 401`);
    if (!(authenticatedAcl.status >= 200 && authenticatedAcl.status < 300)) {
      throw new Error(`GET /.acl with the token → ${authenticatedAcl.status}, expected 200`);
    }
    line('✓', 'auth', `GET /.acl → ${authenticatedAcl.status} with the token, 401 without`);

    const client = new NetlifyClient({ log: () => {} });
    const site = await client.site(state.sites.ldp.id);
    const vars = await client.envVars(site);
    const owners = String(vars.find((item) => item.key === 'OWNER_WEBIDS')?.values?.[0]?.value ?? '')
      .split(',').map((item) => item.trim()).filter(Boolean);

    if (!owners.includes(token.webid)) {
      console.log('');
      console.log('this identity is not an owner of the pod, so writes are not tested:');
      console.log(`  owners are ${owners.join(', ')}`);
      console.log('run again with --as <one of those WebIDs> to exercise the write path.');
      return;
    }
    line('✓', 'owner', 'this identity may write to the pod');

    const page = `e2e-${Date.now().toString(36)}`;
    const written = await putPage({
      ldpUrl,
      token: token.token,
      key: token.key,
      path: draftPath(page),
      body: '<h1>end to end</h1>',
      contentType: 'text/html',
    });
    if (!written.ok) throw new Error(`PUT ${draftPath(page)} → ${written.status || 'no answer'} ${written.body.slice(0, 160)}`);
    line('✓', 'write', `PUT ${draftPath(page)} → ${written.status}`);

    const branch = draftBranch(page);
    const committed = await commitExists({ repo, branch, path: contentPath(page), token: process.env.GITHUB_TOKEN });
    if (!committed.ok) throw new Error(`${branch} has no ${contentPath(page)} (HTTP ${committed.status})`);
    line('✓', 'storage', `${repo} ${branch} holds ${contentPath(page)}`);

    await new Promise((resolve) => {
      execFile('gh', ['api', '-X', 'DELETE', `repos/${repo}/git/refs/heads/${branch}`], () => resolve());
    });
    line('·', 'cleanup', `deleted ${branch}`);

    console.log('\nthe whole chain works: login → DPoP token → ACL → write → commit on GitHub.');
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  process.exit(1);
});
