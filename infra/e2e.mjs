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
import { NetlifyClient } from './lib/netlify.mjs';
import { startCallbackServer } from './lib/local-callback.mjs';
import { exchangeCode, startLogin } from './lib/login-check.mjs';
import { openUrl } from './lib/open-url.mjs';
import { commitExists, draftBranch, putPage } from './lib/smoke.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const options = { topology: join(here, 'topology.local.toml'), timeout: 240000, addOwner: false };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--topology': options.topology = argv[++i]; break;
      case '--timeout': options.timeout = Number(argv[++i]) * 1000; break;
      case '--add-owner': options.addOwner = true; break;
      case '-h':
      case '--help':
        console.log('Usage: node infra/e2e.mjs [--topology FILE] [--timeout SECONDS] [--add-owner]');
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

    // The pod grants owners directly, so the WebID has to be in its environment.
    // It is read back from the deployed project, and added there if missing.
    const client = new NetlifyClient({ log: () => {} });
    const site = await client.site(state.sites.ldp.id);
    const vars = await client.envVars(site);
    const owners = String(vars.find((item) => item.key === 'OWNER_WEBIDS')?.values?.[0]?.value ?? '')
      .split(',').map((item) => item.trim()).filter(Boolean);
    if (!owners.includes(token.webid)) {
      if (!options.addOwner) {
        line('✗', 'acl', `${token.webid} is not an owner of the pod, so the write would be a 403`);
        console.log('');
        console.log('grant it, then run this again:');
        console.log(`  node infra/setup.mjs --set 'instance.owner_webids=["${[...owners, token.webid].join('","')}"]'`);
        console.log(`  node infra/apply.mjs --topology ${options.topology} --no-deploy`);
        console.log('or pass --add-owner to set it on the deployed project for this run');
        process.exitCode = 1;
        return;
      }
      await client.setEnv(site, { key: 'OWNER_WEBIDS', value: [...owners, token.webid].join(',') });
      line('·', 'acl', `${token.webid} added to the deployed OWNER_WEBIDS (add it to the topology to keep it)`);
    } else {
      line('✓', 'acl', `this WebID is one of ${owners.length} owner(s)`);
    }

    const stamp = Date.now().toString(36);
    const path = `/e2e-${stamp}/index.html`;
    const written = await putPage({
      ldpUrl,
      token: token.token,
      key: token.key,
      path,
      body: '<h1>end to end</h1>',
      contentType: 'text/html',
    });
    if (!written.ok) throw new Error(`PUT ${path} → ${written.status || 'no answer'} ${written.body.slice(0, 160)}`);
    line('✓', 'write', `PUT ${path} → ${written.status}`);

    const branch = draftBranch(path);
    const committed = await commitExists({ repo, branch, path, token: process.env.GITHUB_TOKEN });
    if (!committed.ok) throw new Error(`${branch} has no ${path} (HTTP ${committed.status})`);
    line('✓', 'storage', `${repo} ${branch} holds ${path}`);

    await new Promise((resolve) => {
      execFile('gh', ['api', '-X', 'DELETE', `repos/${repo}/git/refs/heads/${branch}`], () => resolve());
    });
    line('·', 'cleanup', `deleted ${branch}`);

    console.log('\nthe whole chain works: ORCID → IdP → token → ACL → pod → commit.');
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  process.exit(1);
});
