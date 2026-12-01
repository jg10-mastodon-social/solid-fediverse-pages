#!/usr/bin/env node
// Creates or reconciles the four Netlify projects for one instance.
//
// Three passes, because the environment of one project names the origins of
// the others and an origin only exists once its project does:
//
//   1. create   — every project, unlinked, so nothing builds against a
//                 half-configured environment
//   2. resolve  — read back the real origins, rebuild the plan, write env
//   3. link     — attach the content repo to each project, which triggers the
//                 first build now that the environment is in place
//
// Re-running is safe: existing projects are found by id in the state file and
// updated in place. Secrets are generated once and reused, so a destroy/apply
// cycle does not change identity.

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseToml } from './lib/toml.mjs';
import { buildPlan, planProblems, predictedUrls } from './lib/plan.mjs';
import { ensureSecrets, loadState, saveState } from './lib/state.mjs';
import { NetlifyClient, NetlifyError, repoRoot, netlifyBin } from './lib/netlify.mjs';
import { deployProject, edgeFunctionsProblem } from './lib/deploy.mjs';
import { initAndCommit } from './lib/git-scaffold.mjs';
import { closing } from './lib/closing.mjs';
import { actorName, actorStatus, createActor, loadLoginToken } from './lib/ap-actor.mjs';
import { instructions, missingOrcid, redirectUriFor } from './lib/orcid.mjs';
import { loadLocalEnv } from './lib/local-env.mjs';
import { tokenInstructions } from './lib/github-token.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const options = {
    topology: join(here, 'topology.toml'),
    instance: null,
    contentRepo: null,
    actor: false,
    noActor: false,
    ownerWebids: [],
    installationId: null,
    scaffold: null,
    force: false,
    linkRepo: false,
    deploy: true,
    includeProot: false,
    install: true,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--topology': options.topology = next(); break;
      case '--instance': options.instance = next(); break;
      case '--content-repo': options.contentRepo = next(); break;
      case '--actor': options.actor = true; break;
      case '--no-actor': options.noActor = true; break;
      case '--owner-webid': options.ownerWebids.push(next()); break;
      case '--installation-id': options.installationId = next(); break;
      case '--scaffold': options.scaffold = next(); break;
      case '--link-repo': options.linkRepo = true; break;
      case '--no-deploy': options.deploy = false; break;
      case '--deploy': options.deploy = true; break;
      case '--include-proot': options.includeProot = true; break;
      case '--no-install': options.install = false; break;
      case '--force': options.force = true; break;
      case '--dry-run': options.dryRun = true; break;
      case '-h':
      case '--help': printHelp(); process.exit(0); break;
      default: throw new Error(`unknown argument ${arg}`);
    }
  }

  return options;
}

function printHelp() {
  console.log(`Usage: node infra/apply.mjs [options]

  --topology <file>       topology to read (default infra/topology.toml)
  --instance <name>       override instance.name
  --content-repo <o/r>    override instance.content_repo
  --owner-webid <webid>   add a writable WebID (repeatable)
  --installation-id <id>  Netlify's GitHub app installation id
  --scaffold <dir>        write a content repo from starter/ into <dir>
  --no-deploy             configure only; do not build and deploy
  --include-proot         also deploy projects whose deploy_via is proot
  --actor                 create the home page's ActivityPub actor (asks first,
                          needs an owner login from infra/e2e.mjs --as)
  --no-actor              skip that step without asking
                          (slow: builds inside the Ubuntu container)
  --link-repo             link the content repo to each project instead of
                          deploying (needs the GitHub app installation id)
  --no-install            do not run npm install in a site that lacks node_modules
  --force                 allow --scaffold to write into a non-empty directory
  --dry-run               print the desired state and stop
`);
}

function loadTopology(path) {
  if (!existsSync(path)) throw new Error(`no topology at ${path}`);
  return parseToml(readFileSync(path, 'utf8'));
}

function applyOverrides(topology, options) {
  const instance = topology.instance;
  if (!instance) throw new Error('topology is missing [instance]');
  if (options.instance) instance.name = options.instance;
  if (options.contentRepo) instance.content_repo = options.contentRepo;
  if (options.installationId) instance.installation_id = options.installationId;
  if (options.ownerWebids.length > 0) instance.owner_webids = options.ownerWebids;
  return topology;
}

function sameRepo(site, contentRepo) {
  const linked = site?.build_settings ?? {};
  return (linked.repo_url ?? '').toLowerCase().includes(contentRepo.toLowerCase())
    || (linked.repo_path ?? '').toLowerCase() === contentRepo.toLowerCase();
}

function formatPlan(plan) {
  const lines = [];
  for (const project of plan.projects) {
    lines.push(`  ${project.key.padEnd(6)} ${project.name}  ${project.url}`);
    lines.push(`         base ${project.base} · publish ${project.publish} · functions ${project.functions}`);
    lines.push(`         build ${project.command}`);
    for (const item of project.env) {
      const shown = item.secret ? '<secret>' : item.value;
      lines.push(`         env ${item.key}=${shown}`);
    }
  }
  return lines.join('\n');
}

// --- scaffold -------------------------------------------------------------

const TEXT_EXTENSIONS = new Set(['.html', '.ttl', '.js', '.mjs', '.css', '.json', '.md', '.toml', '.txt']);

function substitutions(topology, urls) {
  const { instance } = topology;
  return {
    instance: instance.name,
    content_repo: instance.content_repo,
    ldp: urls.ldp,
    idp: urls.idp,
    ap: urls.ap,
    hooks: urls.hooks,
    ap_actor: `${urls.ap}/${instance.name}`,
    ap_outbox: `${urls.ap}/${instance.name}/outbox/`,
  };
}

function fill(text, values) {
  return text.replace(/\{\{([a-z_]+)\}\}/g, (match, key) => (key in values ? values[key] : match));
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function scaffold(target, topology, urls, { force }) {
  const destination = resolve(target);
  if (existsSync(destination) && readdirSync(destination).length > 0 && !force) {
    throw new Error(`${destination} is not empty (use --force to write into it)`);
  }
  const source = join(repoRoot, 'starter');
  const values = substitutions(topology, urls);
  let written = 0;

  for (const file of walk(source)) {
    // The path is substituted too, so the starter can ship per-actor collections
    // ({{instance}}/outbox/…) that are named after the instance that creates them.
    const rel = fill(relative(source, file), values);
    const to = join(destination, rel);
    mkdirSync(dirname(to), { recursive: true });
    if (TEXT_EXTENSIONS.has(extname(file))) {
      writeFileSync(to, fill(readFileSync(file, 'utf8'), values));
    } else {
      cpSync(file, to);
    }
    written += 1;
  }

  return { destination, written, values };
}

// The local commit is automatic: it is reversible and nobody should have to type
// it. Creating the repository is not — that is visible to other people.
async function commitScaffold(destination, instance) {
  const owner = String(instance.content_repo ?? '').split('/')[0];
  try {
    const git = await initAndCommit(destination, { owner });
    if (!git.committed) {
      console.log(`git: ${git.reason}`);
      return;
    }
    console.log(`git: ${git.initialised ? 'initialised and committed' : 'committed'} ${git.sha}${git.identity ? ` as ${git.identity}` : ''}`);
  } catch (error) {
    console.log(`git: could not commit — ${error.message}`);
  }
}

// The page names its actor, so an absent one is a 404 behind the discussion panel.
// Creating it is a data write in the AP's store, and it needs an owner's token —
// hence a question rather than something apply does on its own.
async function ensureHomeActor({ instance, topology, urls, options }) {
  const name = actorName(instance.name);
  if (!name) {
    console.log(`actor: ${instance.name} is not a valid actor name; skipping`);
    return;
  }
  const url = `${urls.ap.replace(/\/+$/u, '')}/${name}`;
  const status = await actorStatus({ apUrl: urls.ap, name });
  if (status.exists) {
    console.log(`actor: ${url} exists`);
    return;
  }
  if (options.noActor) {
    console.log(`actor: ${url} is missing (--no-actor); create it with --actor`);
    return;
  }

  const admin = (topology.instance.owner_webids ?? [])[0];
  const login = loadLoginToken(join(here, '.login-token.json'));
  if (!login) {
    console.log(`actor: ${url} is missing, and creating it needs an owner login:`);
    console.log(`  node infra/e2e.mjs --as '${admin}'`);
    return;
  }
  if (login.webid !== admin) {
    console.log(`actor: ${url} is missing; the stored login is ${login.webid}, but the admin is ${admin}`);
    return;
  }

  let go = options.actor;
  if (!go && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      go = !/^n/i.test((await rl.question(`create the home page actor at ${url}? [Y/n]: `)).trim());
    } finally {
      rl.close();
    }
  }
  if (!go) {
    console.log(`actor: skipped (${url}); create it later with --actor`);
    return;
  }

  const created = await createActor({ apUrl: urls.ap, name, token: login.token, key: login.key });
  console.log(created.ok
    ? `actor: created ${url}`
    : `actor: could not create ${url} — ${created.status} ${created.body}`);
}

// --- main -----------------------------------------------------------------

async function main() {
  const options = parseArgs(process.argv.slice(2));
  loadLocalEnv();
  const topology = applyOverrides(loadTopology(options.topology), options);
  const { instance } = topology;

  const state = loadState(instance.name);
  const { secrets, generated } = ensureSecrets(state.secrets);
  state.secrets = secrets;
  // Recorded so teardown can delete exactly the repo this instance used, rather
  // than whatever the topology happens to say later.
  state.contentRepo = instance.content_repo;

  const known = Object.keys(state.sites ?? {}).length === 4;
  const urls = known
    ? Object.fromEntries(Object.entries(state.urls ?? {}))
    : predictedUrls(topology);

  const makePlan = () => buildPlan({ topology, urls, secrets, environment: process.env });
  const currentProblems = () => planProblems({
    topology,
    plan: makePlan(),
    projectProblem: edgeFunctionsProblem,
  });

  if (options.dryRun) {
    const plan = makePlan();
    const problems = currentProblems();
    console.log(`instance ${instance.name}`);
    if (generated) console.log('  (new secrets would be generated on a real apply)');
    console.log(formatPlan(plan));
    if (problems.length > 0) {
      console.log('\nwould stop because:');
      for (const problem of problems) console.log(`  ! ${problem}`);
      const orcidMissing = problems.some((problem) => /ORCID_/.test(problem));
      if (orcidMissing) {
        console.log('');
        for (const line of instructions({
          redirectUri: redirectUriFor(topology.idp.subdomain),
          missing: missingOrcid(),
        })) {
          console.log(`  ${line}`);
        }
      }
      if (problems.some((problem) => /GITHUB_TOKEN/.test(problem))) {
        console.log('');
        for (const line of tokenInstructions({ repo: instance.content_repo, instance: instance.name })) {
          console.log(`  ${line}`);
        }
      }
    }
    if (options.scaffold) {
      const result = scaffold(options.scaffold, topology, urls, { force: options.force });
      console.log(`\nscaffolded ${result.written} files into ${result.destination}`);
      await commitScaffold(result.destination, instance);
    }
    return;
  }

  const client = new NetlifyClient();

  if (!(await client.status())) {
    console.error(
      'not logged in to Netlify: run `netlify login`, or export NETLIFY_AUTH_TOKEN (a token in ~/.config/netlify/token is used automatically)',
    );
    process.exit(2);
  }

  // Opt-in only: linking makes Netlify build on push, which needs the team's
  // GitHub app installation. The default path never asks for it.
  if (options.linkRepo && !instance.installation_id) {
    const sites = await client.sites();
    const linked = sites.find((site) => site.build_settings?.installation_id);
    if (linked) {
      instance.installation_id = String(linked.build_settings.installation_id);
      console.log(`installation id ${instance.installation_id} (read from ${linked.name})`);
    } else {
      console.error(
        '--link-repo needs a GitHub app installation: link one repository in the Netlify dashboard once, or drop the flag and deploy by CLI (the default)',
      );
      process.exit(2);
    }
  }

  const problems = currentProblems();
  if (problems.length > 0) {
    console.error(`cannot apply ${instance.name}:`);
    for (const problem of problems) console.error(`  ! ${problem}`);
    console.error('\nFix these in the topology (or pass the matching flag) and run again.');
    process.exit(2);
  }

  let plan = makePlan();

  if (generated) {
    saveState(state);
    console.log(`generated secrets -> ${saveState(state)}`);
  }

  let accountSlug = instance.team;
  if (!accountSlug) {
    const accounts = await client.accounts();
    if (!accounts.length) throw new Error('no Netlify team found; set instance.team in the topology');
    accountSlug = accounts[0].slug;
    console.log(`team: ${accountSlug} (first of ${accounts.length}; set instance.team to pin it)`);
  }

  // Pass 1: create any project that does not exist yet, unlinked.
  for (const project of plan.projects) {
    const record = state.sites?.[project.key];
    if (record?.id) {
      const site = await client.site(record.id);
      if (site) {
        console.log(`${project.key}: exists (${site.name})`);
        state.sites[project.key] = { id: site.id, name: site.name, url: site.ssl_url ?? site.url };
        continue;
      }
      console.log(`${project.key}: id in state is stale, creating again`);
    }

    try {
      const site = await client.createSite({ accountSlug, name: project.name });
      state.sites = { ...(state.sites ?? {}), [project.key]: { id: site.id, name: site.name, url: site.ssl_url ?? site.url } };
      saveState(state);
      console.log(`${project.key}: created ${site.name} (${site.id})`);
    } catch (error) {
      if (error instanceof NetlifyError && /already|exists|taken/i.test(error.message)) {
        console.error(`${project.key}: the name ${project.name} is taken. Origins are identities — pick
another subdomain in the topology rather than letting the tool suffix it.`);
      }
      throw error;
    }
  }

  // Pass 2: resolve the real origins, then write environment.
  urls.idp = state.sites.idp.url;
  urls.ldp = state.sites.ldp.url;
  urls.ap = state.sites.ap.url;
  urls.hooks = state.sites.hooks.url;
  state.urls = urls;
  saveState(state);

  plan = buildPlan({ topology, urls, secrets, environment: process.env });
  console.log('\nenvironment');
  for (const project of plan.projects) {
    const site = await client.site(state.sites[project.key].id);
    let written = 0;
    for (const item of project.env) {
      if (!item.value) {
        console.log(`  ${project.key}: skipped ${item.key} (empty)`);
        continue;
      }
      await client.setEnv(site, item);
      written += 1;
    }
    console.log(`  ${project.key}: ${written} variables`);
  }

  // Pass 3: get the code onto the projects. The default is a local build and a
  // manual deploy through the CLI — no Git link, no GitHub app installation.
  // `--link-repo` is the opt-in alternative for push-to-deploy.
  if (options.linkRepo) {
    console.log('\nlink');
    for (const project of plan.projects) {
      const record = state.sites[project.key];
      const site = await client.site(record.id);
      if (sameRepo(site, instance.content_repo)) {
        console.log(`  ${project.key}: already linked to ${instance.content_repo}`);
        continue;
      }
      await client.linkRepo({ siteId: record.id, repo: project.repo });
      console.log(`  ${project.key}: linked, build queued`);
    }
  } else if (options.deploy) {
    console.log('\ndeploy');
    const failures = [];
    let deployed = 0;
    for (const project of plan.projects) {
      if (project.deployVia === 'proot' && !options.includeProot) {
        console.log(`  ${project.key}: skipped — deploy_via is proot (node infra/deploy-one.mjs ${project.key}, or --include-proot)`);
        continue;
      }
      const site = await client.site(state.sites[project.key].id);
      console.log(`  ${project.key} (${project.base}, ${project.deployVia})`);
      const result = await deployProject({
        project,
        site,
        token: client.token,
        netlifyBin: netlifyBin(),
        install: options.install,
      });
      if (result.ok) {
        console.log(`    ok ${result.output}`);
        deployed += 1;
      } else {
        console.log('    failed');
        failures.push({ key: project.key, output: result.output });
      }
    }
    if (failures.length > 0) {
      console.error(`\n${failures.length} deploy(s) failed:`);
      for (const failure of failures) console.error(`\n--- ${failure.key}\n${failure.output}`);
      process.exit(1);
    }
    console.log(`\n${deployed} project(s) deployed`);
  } else {
    console.log('\ndeploy: skipped (--no-deploy); deploy later with `netlify deploy --prod` in each sites/<key>');
  }

  saveState(state);

  if (options.scaffold) {
    const result = scaffold(options.scaffold, topology, urls, { force: options.force });
    console.log(`\nscaffolded ${result.written} files into ${result.destination}`);
    await commitScaffold(result.destination, instance);
    console.log('next:');
    console.log(`  cd ${result.destination}`);
    console.log(`  gh repo create ${instance.content_repo} --public --source=. --push`);
    console.log('  # then re-run apply so the LDP builds against a repo that has a first commit');
  } else {
    console.log(`\nnext: node infra/apply.mjs --scaffold ../${instance.name}-content`);
  }

  await ensureHomeActor({ instance, topology, urls, options });

  // Last, so the site is the final thing on screen.
  for (const line of closing({
    instance: instance.name,
    urls,
    statePath: saveState(state),
  })) {
    console.log(line);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
