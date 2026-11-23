#!/usr/bin/env node
// Deletes the Netlify projects this tool created for one instance.
//
// It only deletes projects recorded in the state file — it will not guess at
// sites by name — so an instance created in the dashboard is untouched. The
// content repository is never deleted: it is the instance's data.
//
// Secrets are kept in the state file by default. Re-applying after a destroy
// then reuses the same JWKS and actor encryption key, so identities survive the
// round trip. Pass --purge-secrets when the instance is finished for good.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseToml } from './lib/toml.mjs';
import { loadState, saveState, statePath } from './lib/state.mjs';
import { NetlifyClient } from './lib/netlify.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const options = { instance: null, topology: join(here, 'topology.toml'), yes: false, purgeSecrets: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--instance': options.instance = argv[++i]; break;
      case '--topology': options.topology = argv[++i]; break;
      case '--yes': options.yes = true; break;
      case '--purge-secrets': options.purgeSecrets = true; break;
      case '-h':
      case '--help':
        console.log('Usage: node infra/destroy.mjs [--instance name] [--yes] [--purge-secrets]');
        process.exit(0);
        break;
      default: throw new Error(`unknown argument ${arg}`);
    }
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  let instanceName = options.instance;
  if (!instanceName) {
    if (!existsSync(options.topology)) throw new Error(`no topology at ${options.topology}`);
    instanceName = parseToml(readFileSync(options.topology, 'utf8')).instance?.name;
  }
  if (!instanceName) throw new Error('no instance name: pass --instance or set [instance].name');

  if (!existsSync(statePath(instanceName))) {
    throw new Error(`no state for ${instanceName} at ${statePath(instanceName)} — nothing this tool created is known`);
  }

  const state = loadState(instanceName);
  const sites = Object.entries(state.sites ?? {});
  if (sites.length === 0) {
    console.log(`${instanceName}: no projects recorded; nothing to delete`);
    return;
  }

  const client = new NetlifyClient();
  if (!options.yes) {
    console.log(`Would delete, for instance ${instanceName}:`);
    for (const [key, site] of sites) console.log(`  ${key.padEnd(6)} ${site.name}  ${site.id}`);
    console.log(`\nSecrets: ${options.purgeSecrets ? 'purged from state' : 'kept in state'}`);
    console.log(`Content repo: untouched (${state.contentRepo ?? 'see topology'})`);
    console.log('\nNothing was deleted. Re-run with --yes.');
    return;
  }

  for (const [key, site] of sites) {
    try {
      await client.deleteSite(site.id);
      console.log(`${key}: deleted ${site.name}`);
    } catch (error) {
      if (/404|not found/i.test(error.message)) {
        console.log(`${key}: already gone`);
      } else {
        throw error;
      }
    }
  }

  state.sites = {};
  state.urls = {};
  if (options.purgeSecrets) state.secrets = {};
  const path = saveState(state);
  console.log(`\n${instanceName} destroyed. State kept at ${path}`);
  if (!options.purgeSecrets) {
    console.log('Secrets retained: a later apply reuses the same keys, so WebIDs and actors keep working.');
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
