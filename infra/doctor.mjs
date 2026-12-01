#!/usr/bin/env node
// Checks that the deployed instance matches the topology.
//
// Two kinds of check, and both matter: what the projects *are* (linked repo,
// base directory, build settings, environment) and what they *answer* (issuer
// discovery, a container listing, an actor route, a webhook preflight).
//
// Exits 1 if anything fails. Read-only: no writes, no deploys.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseToml } from './lib/toml.mjs';
import { buildPlan } from './lib/plan.mjs';
import { loadState, statePath } from './lib/state.mjs';
import { NetlifyClient } from './lib/netlify.mjs';
import { trustsOnly } from './lib/issuers.mjs';
import { actorName } from './lib/ap-actor.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const TIMEOUT_MS = 15000;

function parseArgs(argv) {
  const options = { instance: null, topology: join(here, 'topology.toml') };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--instance': options.instance = argv[++i]; break;
      case '--topology': options.topology = argv[++i]; break;
      case '-h':
      case '--help':
        console.log('Usage: node infra/doctor.mjs [--instance name]');
        process.exit(0);
        break;
      default: throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return options;
}

const checks = [];
function check(ok, label, detail = '') {
  checks.push({ ok, label, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
}

async function probe(url, { accept, method = 'GET' } = {}) {
  try {
    const response = await fetch(url, {
      method,
      headers: accept ? { accept } : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = method === 'GET' ? await response.text() : '';
    return { ok: true, status: response.status, body, headers: response.headers };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (!existsSync(options.topology)) throw new Error(`no topology at ${options.topology}`);
  const topology = parseToml(readFileSync(options.topology, 'utf8'));
  if (options.instance) topology.instance.name = options.instance;
  const { instance } = topology;

  if (!existsSync(statePath(instance.name))) {
    throw new Error(`no state for ${instance.name}: run apply first`);
  }

  const state = loadState(instance.name);
  const urls = state.urls;
  if (!urls?.idp) throw new Error(`state for ${instance.name} has no origins: run apply first`);

  const plan = buildPlan({ topology, urls, secrets: state.secrets ?? {} });
  const client = new NetlifyClient();

  // --- what the projects are ------------------------------------------------
  const sites = {};
  for (const project of plan.projects) {
    const record = state.sites?.[project.key];
    if (!record?.id) {
      check(false, `${project.key}: recorded in state`);
      continue;
    }
    const site = await client.site(record.id);
    if (!site) {
      check(false, `${project.key}: exists on Netlify`, record.id);
      continue;
    }
    sites[project.key] = site;

    const build = site.build_settings ?? {};
    check(site.name === project.name, `${project.key}: name`, `${site.name}`);

    // A manual deploy links nothing, so there are no build settings to compare:
    // the code is built here and uploaded, and Netlify never sees a repo. That is
    // the default path, so it is reported as such rather than as four failures.
    const linked = Boolean(build.repo_url);
    if (!linked) {
      check(true, `${project.key}: manual deploy (no repo linked)`, `${project.base} → ${project.publish}`);
    } else {
      check(
        (build.repo_url ?? '').toLowerCase().includes(instance.content_repo.toLowerCase()),
        `${project.key}: linked to ${instance.content_repo}`,
        build.repo_url,
      );
      check(build.base === project.base, `${project.key}: base directory`, `${build.base ?? '(unset)'}`);
      check(build.dir === project.publish, `${project.key}: publish directory`, `${build.dir ?? '(unset)'}`);
      check(
        build.functions_dir === project.functions,
        `${project.key}: functions directory`,
        `${build.functions_dir ?? '(unset)'}`,
      );
    }
  }

  // --- what the projects answer --------------------------------------------
  const idp = await probe(`${urls.idp}/.well-known/openid-configuration`);
  check(idp.ok && idp.status === 200, 'idp: openid-configuration reachable', idp.error ?? `HTTP ${idp.status}`);
  if (idp.ok && idp.status === 200) {
    try {
      const doc = JSON.parse(idp.body);
      check(doc.issuer?.startsWith(urls.idp), 'idp: issuer matches origin', doc.issuer);
    } catch {
      check(false, 'idp: openid-configuration is JSON');
    }
  }

  const jwks = await probe(`${urls.idp}/jwks.json`);
  check(jwks.ok && jwks.status === 200, 'idp: jwks published', jwks.error ?? `HTTP ${jwks.status}`);

  // ORCID sends people here; a 404 means every login ends at a missing page.
  const callback = await probe(`${urls.idp}/orcid/cb`);
  check(
    callback.ok && callback.status !== 404,
    'idp: /orcid/cb route exists',
    callback.error ?? `HTTP ${callback.status}`,
  );

  const ldp = await probe(`${urls.ldp}/`, { accept: 'text/turtle' });
  check(ldp.ok && ldp.status === 200, 'ldp: container listing', ldp.error ?? `HTTP ${ldp.status}`);
  if (ldp.ok && ldp.status === 200) {
    check(/ldp:(Basic)?Container/.test(ldp.body), 'ldp: listing is an LDP container');
  }

  const html = await probe(`${urls.ldp}/`, { accept: 'text/html' });
  check(
    html.ok && html.status === 200 && /text\/html/.test(html.headers?.get('content-type') ?? ''),
    'ldp: serves the page as HTML when asked',
    html.headers?.get('content-type') ?? html.error,
  );

  const webhooks = await probe(`${urls.ldp}/settings/webhooks.ttl`, { accept: 'text/turtle' });
  check(webhooks.ok && webhooks.status === 200, 'ldp: settings/webhooks.ttl exists', webhooks.error ?? `HTTP ${webhooks.status}`);

  // The handle the page tells people to search for, not a made-up one: a 404 for
  // `acct:doctor@…` proves nothing and stays green when webfinger is missing
  // altogether, which is how ap deployed without its edge functions.
  const handle = `acct:${actorName(instance.name)}@${new URL(urls.ap).host}`;
  const webfinger = await probe(`${urls.ap}/.well-known/webfinger?resource=${encodeURIComponent(handle)}`);
  check(
    webfinger.ok && webfinger.status === 200 && webfinger.body.includes(`${urls.ap}/${actorName(instance.name)}`),
    'ap: webfinger resolves the home actor',
    webfinger.error ?? `HTTP ${webfinger.status} for ${handle}`,
  );

  const preflight = await probe(`${urls.hooks}/webhook`, { method: 'OPTIONS' });
  check(
    preflight.ok && (preflight.status === 204 || preflight.status === 200),
    'hooks: webhook preflight',
    preflight.error ?? `HTTP ${preflight.status}`,
  );

  // --- environment ----------------------------------------------------------
  const envOf = async (key) => {
    const site = sites[key];
    if (!site) return {};
    const vars = await client.envVars(site);
    return Object.fromEntries(
      vars.map((item) => [item.key, item.is_secret ? '<secret>' : (item.values?.[0]?.value ?? '')]),
    );
  };

  const ldpEnv = await envOf('ldp');
  check((ldpEnv.OWNER_WEBIDS ?? '').trim() !== '', 'ldp: OWNER_WEBIDS is not empty');
  check(
    ldpEnv.GITHUB_REPO === instance.content_repo,
    'ldp: GITHUB_REPO is the content repo',
    ldpEnv.GITHUB_REPO ?? '(unset)',
  );
  check(Boolean(ldpEnv.GITHUB_TOKEN), 'ldp: GITHUB_TOKEN is set (no API read works without it)');

  const extraIssuers = instance.whitelisted_issuers ?? [];
  const apEnv = await envOf('ap');
  check(
    trustsOnly(apEnv.WHITELISTED_ISSUERS, { idpUrl: urls.idp, extra: extraIssuers }),
    'ap: trusts the instance IdP and nothing unlisted',
    apEnv.WHITELISTED_ISSUERS ?? '(unset)',
  );
  check(apEnv.SOLID_STORAGE_BASE_URL === `${urls.ldp}/`, 'ap: storage base is the LDP', apEnv.SOLID_STORAGE_BASE_URL ?? '(unset)');

  const hooksEnv = await envOf('hooks');
  check(
    hooksEnv.WEBHOOK_CONFIG_URL === `${urls.ldp}/settings/webhooks.ttl`,
    'hooks: config URL points at the LDP',
    hooksEnv.WEBHOOK_CONFIG_URL ?? '(unset)',
  );
  check(
    trustsOnly(hooksEnv.WHITELISTED_ISSUERS, { idpUrl: urls.idp, extra: extraIssuers }),
    'hooks: trusts the instance IdP and nothing unlisted',
    hooksEnv.WHITELISTED_ISSUERS ?? '(unset)',
  );

  const failed = checks.filter((item) => !item.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
