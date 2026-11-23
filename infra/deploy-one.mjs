#!/usr/bin/env node
// Deploy one project by hand.
//
// `apply` deploys all four, but deploys are manual by default, so this is the
// command to reach for when only one site changed:
//
//   node infra/deploy-one.mjs ldp
//   node infra/deploy-one.mjs ap --build-only
//
// It reads the same topology and state as apply, so the environment a manual
// deploy sees is the environment Netlify would have injected.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseToml } from './lib/toml.mjs';
import { buildPlan } from './lib/plan.mjs';
import { loadState, statePath } from './lib/state.mjs';
import { NetlifyClient, netlifyBin } from './lib/netlify.mjs';
import { deployProject } from './lib/deploy.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function usage(message) {
  if (message) console.error(message);
  console.error('Usage: node infra/deploy-one.mjs <idp|ldp|ap|hooks> [--topology FILE] [--build-only] [--no-install]');
  process.exit(message ? 2 : 0);
}

async function main() {
  const argv = process.argv.slice(2);
  const key = argv.find((arg) => !arg.startsWith('--'));
  const topologyPath = argv.includes('--topology')
    ? argv[argv.indexOf('--topology') + 1]
    : join(here, 'topology.toml');
  const buildOnly = argv.includes('--build-only');
  const install = !argv.includes('--no-install');

  if (!key) usage('which project?');
  if (!['idp', 'ldp', 'ap', 'hooks'].includes(key)) usage(`unknown project ${key}`);
  if (!existsSync(topologyPath)) usage(`no topology at ${topologyPath}`);

  const topology = parseToml(readFileSync(topologyPath, 'utf8'));
  const instance = topology.instance;
  if (!existsSync(statePath(instance.name))) usage(`no state for ${instance.name}: run apply first`);

  const state = loadState(instance.name);
  if (!state.urls?.idp) usage(`state for ${instance.name} has no origins: run apply first`);

  const plan = buildPlan({ topology, urls: state.urls, secrets: state.secrets ?? {}, environment: process.env });
  const project = plan.projects.find((item) => item.key === key);
  const record = state.sites?.[key];
  if (!record?.id) usage(`${key} is not recorded in state: run apply first`);

  const client = new NetlifyClient();
  const site = await client.site(record.id);
  if (!site) usage(`${key} no longer exists on Netlify`);

  console.log(`${key}: ${project.url} (${project.deployVia})`);
  const result = await deployProject({
    project,
    site,
    token: client.token,
    netlifyBin: netlifyBin(),
    install,
    buildOnly,
  });

  if (!result.ok) {
    console.error(`\n${key} failed\n\n${result.output}`);
    process.exit(1);
  }

  console.log(`${key}: ${result.output}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
