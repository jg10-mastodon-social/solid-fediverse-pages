#!/usr/bin/env node
// Deletes the Netlify projects this tool created for one instance — and, when
// asked, the content repository and local copies that belong to it.
//
// It only deletes projects recorded in the state file — it will not guess at
// sites by name — so an instance created in the dashboard is untouched.
//
// The content repository is the instance's data, so it survives a plain destroy.
// --purge-repo erases it too, which is what a test run wants; --purge-dir removes
// the scaffold that was pushed to it, and refuses unless that directory's git
// origin is the repository about to be deleted.
//
// Secrets are kept in the state file by default. Re-applying after a destroy then
// reuses the same JWKS and actor encryption key, so identities survive the round
// trip. Pass --purge-secrets to drop them, or --purge-state to forget the
// instance entirely.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseToml } from './lib/toml.mjs';
import { loadState, saveState, statePath } from './lib/state.mjs';
import { NetlifyClient } from './lib/netlify.mjs';
import { eraseCaveats, erasePlan, sameRepo, scaffoldBelongs } from './lib/erase.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const options = {
    instance: null,
    topology: join(here, 'topology.toml'),
    yes: false,
    purgeSecrets: false,
    purgeRepo: false,
    purgeDir: null,
    purgeState: false,
    forceDir: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--instance': options.instance = argv[++i]; break;
      case '--topology': options.topology = argv[++i]; break;
      case '--yes': options.yes = true; break;
      case '--purge-secrets': options.purgeSecrets = true; break;
      case '--purge-repo': options.purgeRepo = true; break;
      case '--purge-dir': options.purgeDir = argv[++i]; break;
      case '--purge-state': options.purgeState = true; break;
      case '--force-dir': options.forceDir = true; break;
      case '-h':
      case '--help':
        console.log(`Usage: node infra/destroy.mjs [--instance name] [--topology FILE] [--yes]
         [--purge-secrets] [--purge-repo] [--purge-dir DIR] [--purge-state] [--force-dir]

Deletes the recorded Netlify projects. With --purge-repo also deletes the content
repository (needs a gh login with the delete_repo scope), and with --purge-dir the
local scaffold, which must have that repository as its git origin.

Nothing is deleted without --yes; without it the plan is printed.`);
        process.exit(0);
        break;
      default: throw new Error(`unknown argument ${arg}`);
    }
  }
  return options;
}

// gh prints scopes to stderr, so both streams count as output.
function gh(args) {
  return new Promise((resolve, reject) => {
    execFile('gh', args, { timeout: 60000 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${error.message}\n${String(stderr ?? '').trim()}`.trim()));
        return;
      }
      resolve(`${stdout ?? ''}${stderr ?? ''}`);
    });
  });
}

async function deleteScopes() {
  try {
    const status = await gh(['auth', 'status']);
    const account = status.match(/account (\S+)/)?.[1] ?? 'gh is not logged in';
    return { ok: /delete_repo/.test(status), account };
  } catch (error) {
    return { ok: false, account: error.message.split('\n')[0] };
  }
}

async function gitOrigin(dir) {
  try {
    return (await new Promise((resolve, reject) => {
      execFile('git', ['-C', dir, 'remote', 'get-url', 'origin'], { timeout: 15000 }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
    })).trim();
  } catch {
    return '';
  }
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
  const repo = state.contentRepo ?? null;

  // Everything has to be checkable before the first delete: a teardown that
  // removes three projects and then discovers it cannot delete the repo leaves
  // half an instance behind.
  if (options.purgeRepo && !repo) {
    throw new Error('no content repo recorded in state (apply records it); pass --purge-repo only for an instance apply created');
  }
  if (options.purgeDir) {
    if (!existsSync(options.purgeDir)) throw new Error(`--purge-dir ${options.purgeDir} does not exist`);
    if (!options.forceDir) {
      const origin = await gitOrigin(options.purgeDir);
      if (!scaffoldBelongs({ origin, repo })) {
        throw new Error(
          `--purge-dir ${options.purgeDir} does not have ${repo ?? 'the content repo'} as its git origin`
          + `${origin ? ` (it has ${origin})` : ' (it has no origin)'}.\nRefusing to delete a checkout that is not a scaffold of this instance.`,
        );
      }
    }
  }

  const plan = erasePlan({
    sites: Object.fromEntries(sites),
    repo,
    purgeRepo: options.purgeRepo,
    purgeDir: options.purgeDir,
    purgeState: options.purgeState,
    purgeSecrets: options.purgeSecrets,
  });

  if (!options.yes) {
    console.log(`Would delete, for instance ${instanceName}:`);
    for (const line of plan) console.log(`  ${line}`);
    console.log('\nNothing was deleted. Re-run with --yes.');
    return;
  }

  // The credential check happens here rather than before the plan: previewing a
  // teardown should not require the permission to perform it. It still runs
  // before the first delete, so a missing scope cannot leave sites behind and a
  // repository in place.
  if (options.purgeRepo) {
    const scopes = await deleteScopes();
    if (!scopes.ok) {
      throw new Error(
        `gh cannot delete repositories (${scopes.account}); no delete_repo scope.\n`
        + 'Run: gh auth refresh -s delete_repo',
      );
    }
  }

  // Sites first: while they exist they are reading the repo, and deleting the
  // data out from under a running function is the avoidable kind of mess.
  const client = new NetlifyClient();
  for (const [key, site] of sites) {
    try {
      await client.deleteSite(site.id);
      console.log(`${key}: deleted ${site.name}`);
    } catch (error) {
      if (/404|not found/i.test(error.message)) console.log(`${key}: already gone`);
      else throw error;
    }
  }

  if (options.purgeRepo) {
    try {
      await gh(['repo', 'delete', repo, '--yes']);
      console.log(`github: deleted ${repo}`);
    } catch (error) {
      if (/404|not found/i.test(error.message)) console.log(`github: ${repo} already gone`);
      else throw error;
    }
  }

  if (options.purgeDir) {
    rmSync(options.purgeDir, { recursive: true, force: true });
    console.log(`local: removed ${options.purgeDir}`);
  }

  state.sites = {};
  state.urls = {};
  if (options.purgeSecrets) state.secrets = {};
  if (options.purgeState) {
    rmSync(statePath(instanceName), { force: true });
    console.log(`state: removed ${statePath(instanceName)}`);
  } else {
    console.log(`state: kept at ${saveState(state)}`);
  }

  console.log(`\n${instanceName} destroyed.`);
  if (options.purgeRepo) {
    for (const line of eraseCaveats({ repo })) console.log(line);
  } else if (!options.purgeSecrets) {
    console.log('Secrets retained: a later apply reuses the same keys, so WebIDs and actors keep working.');
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
