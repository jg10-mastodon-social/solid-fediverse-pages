// Builds a site locally and deploys it with the Netlify CLI.
//
// This is the default path: no Git link, no GitHub app installation, no
// Netlify-side build. The CLI runs the site's own netlify.toml build command,
// bundles functions and edge functions, and uploads the result to the project
// we address by id.
//
// The environment is injected explicitly rather than relying on a linked
// project: the identity generators need URL/DEPLOY_URL/JWKS, and reading them
// from the plan means a manual deploy produces exactly what a Netlify build
// would have.

import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { repoRoot } from './netlify.mjs';

const SKIP_TOP_LEVEL = new Set(['node_modules', '.git', 'public', '.netlify', '.deploy']);

// stdin is ignored rather than inherited: an interactive prompt then fails fast
// instead of hanging a script that may run unattended.
async function run(command, args, { cwd, env, log }) {
  log(`    ${command} ${args.join(' ')}`);
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => resolve({ ok: false, output: error.message }));
    child.on('close', (code) => resolve({ ok: code === 0, output: output.trim(), code }));
  });
}

export function deployEnvironment({ project, site, token, extra = {} }) {
  const env = {
    ...process.env,
    ...(token ? { NETLIFY_AUTH_TOKEN: token } : {}),
    NETLIFY_SITE_ID: site.id,
    CONTEXT: 'production',
    URL: project.url,
    DEPLOY_URL: project.url,
  };
  for (const item of project.env) {
    if (item.value) env[item.key] = item.value;
  }
  return { ...env, ...extra };
}

export async function deployProject({ project, site, token, netlifyBin, log = console.log, install = true, buildOnly = false }) {
  if (project.deployVia === 'proot') {
    return deployViaProot({ project, site, token, log, install, buildOnly });
  }
  return deployNative({ project, site, token, netlifyBin, log, install, buildOnly });
}

async function deployNative({ project, site, token, netlifyBin, log, install, buildOnly }) {
  const cwd = join(repoRoot, project.base);
  if (!existsSync(cwd)) return { ok: false, output: `missing ${cwd}` };

  if (!existsSync(join(cwd, 'node_modules'))) {
    if (!install) return { ok: false, output: `${project.base} has no node_modules (run without --no-install)` };
    const installed = await run('npm', ['install', '--no-audit', '--no-fund'], { cwd, env: process.env, log });
    if (!installed.ok) return { ok: false, output: `npm install failed\n${installed.output}` };
  }

  const env = deployEnvironment({ project, site, token });

  // A prebuilt edge bundle is uploaded as-is by `deploy --no-build`; drop it.
  rmSync(join(cwd, '.netlify', 'edge-functions-dist'), { recursive: true, force: true });

  // `base-url.ts` is generated from URL at build time, and a vendored checkout can
  // ship one from someone else's deployment. Removing it forces the build to write
  // this instance's origin instead of bundling the previous owner's.
  rmSync(join(cwd, 'src', 'base-url.ts'), { force: true });

  // Build here, not through the CLI. `netlify build` and `netlify deploy` fetch
  // the site's environment over the API, and secrets come back masked (`****`),
  // which replaces the real values for the build. Any build command that parses a
  // secret then gets a redaction placeholder — idp and ap both do that with JWKS.
  // Running the command with the plan's environment, then deploying with
  // --no-build, keeps the values real.
  const built = await run('sh', ['-c', project.command], { cwd, env, log });
  if (!built.ok) return { ok: false, output: `build failed\n${built.output}` };
  if (buildOnly) return { ok: true, output: 'built' };

  // A function-only site (the LDP serves everything from its router) declares
  // `publish = "public"` and has no such directory, which the CLI treats as a
  // failed build. An empty directory is the honest answer: there are no static
  // files to publish.
  const publishDir = join(cwd, 'public');
  mkdirSync(publishDir, { recursive: true });

  // Paths are passed explicitly: with --no-build the CLI resolves `publish` from
  // the monorepo root rather than this directory, and then reports the missing
  // directory as if the build had not run.
  const deployed = await run(
    netlifyBin,
    [
      'deploy', '--prod', '--no-build',
      '--message', `apply ${new Date().toISOString()}`,
      '--dir', publishDir,
      '--functions', join(cwd, project.functions),
    ],
    { cwd, env, log },
  );

  if (!deployed.ok) return { ok: false, output: deployed.output };
  const match = deployed.output.match(/https?:\/\/[^\s]+/g);
  return { ok: true, output: match ? match[match.length - 1] : 'deployed' };
}

// Some projects cannot be built where this tool runs: Netlify bundles edge
// functions with Deno, and Deno has no Android build, so the CLI downloads an
// x86_64 binary on this ARM phone and fails. The Ubuntu container has Deno, but
// its glibc esbuild cannot use the Android binaries in this checkout's
// node_modules — hence a staged copy with its own dependency tree.
async function deployViaProot({ project, site, token, log, install, buildOnly }) {
  const source = join(repoRoot, project.base);
  const stage = join(repoRoot, '.deploy', project.key);
  const env = deployEnvironment({ project, site, token });

  mkdirSync(stage, { recursive: true });
  rmSync(join(stage, 'src', 'base-url.ts'), { force: true });
  // A prebuilt edge bundle in the stage is uploaded as-is by `deploy --no-build`,
  // so a stale one keeps beating a fresh build. Start from source every time.
  rmSync(join(stage, '.netlify'), { recursive: true, force: true });
  cpSync(source, stage, {
    recursive: true,
    filter: (path) => {
      if (path === source) return true;
      const top = relative(source, path).split(sep)[0];
      return !SKIP_TOP_LEVEL.has(top);
    },
  });

  // Values may contain quotes, hashes (WebIDs) and JSON (JWKS), so each is
  // single-quoted; a literal quote inside a value is escaped the POSIX way.
  const lines = Object.entries(env)
    .filter(([key]) => ['NETLIFY_AUTH_TOKEN', 'NETLIFY_SITE_ID', 'CONTEXT', 'URL', 'DEPLOY_URL'].includes(key)
      || project.env.some((item) => item.key === key))
    .map(([key, value]) => `export ${key}='${String(value).replace(/'/g, `'\\''`)}'`);
  const envFile = join(stage, '.env.deploy');
  writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });

  if (!existsSync(join(stage, 'node_modules'))) {
    if (!install) return { ok: false, output: `${project.base} has no glibc node_modules (run without --no-install)` };
  }

  // The container's global prefix is not on PATH, so resolve the CLI from
  // `npm config get prefix` and run it with the container's node explicitly.
  // Falling back to npx works but installs the whole CLI on a cold cache.
  // Same reason as the native path: the CLI would fetch masked secrets, so the
  // build command runs first with the real environment and the deploy skips it.
  const args = buildOnly
    ? null
    : `deploy --prod --no-build --message 'apply ${new Date().toISOString()}'`
      + ` --dir '${join(stage, 'public')}' --functions '${join(stage, 'netlify/functions')}'`;
  const script = [
    `cd '${stage}'`,
    'set -a; . ./.env.deploy; set +a',
    'npm install --no-audit --no-fund',
    project.command,
    'PREFIX="$(npm config get prefix 2>/dev/null)"',
    'CLI_JS="$PREFIX/lib/node_modules/netlify-cli/bin/run.js"',
    'if [ -f "$CLI_JS" ] && command -v node >/dev/null 2>&1; then CLI="node $CLI_JS"; else echo "(no netlify-cli in the container; using npx — install once with: npm i -g netlify-cli@27.20.1)"; CLI="npx --yes --prefer-offline netlify-cli@27.20.1"; fi',
    // Bundling has to happen here: `deploy --no-build` uploads a prebuilt edge
    // bundle and will not produce one. The site's identity is unset for the build
    // so the CLI cannot fetch the site environment, where secrets come back as
    // `****` and would replace the values the build needs.
    '(unset NETLIFY_SITE_ID NETLIFY_AUTH_TOKEN; $CLI build --offline)',
    ...(args ? [`$CLI ${args}`] : ['echo built in proot']),
  ].join(' && ');

  const result = await run('proot-distro', ['login', 'ubuntu', '--', 'bash', '-lc', script], {
    cwd: repoRoot,
    env: process.env,
    log,
  });

  if (!result.ok) return { ok: false, output: `${result.output}\n(edge functions require Deno; see sites/README.md)` };
  if (buildOnly) return { ok: true, output: 'built in proot' };
  const match = result.output.match(/https?:\/\/[^\s]+/g);
  return { ok: true, output: match ? match[match.length - 1] : 'deployed from proot' };
}
