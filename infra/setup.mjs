#!/usr/bin/env node
// Configure an instance, and check what can be checked before deploying.
//
// Four ways in, all writing the same local file:
//   (no flags)     interactive prompts, with the ORCID instructions printed first
//   --set k=v      non-interactive, values on the command line
//   --set-stdin    non-interactive, values on stdin (keeps secrets out of ps)
//   --form         write infra/local.env for you to fill in by hand
//
// Checks: owner WebIDs must resolve, serve RDF and advertise an issuer whose
// discovery answers; an ORCID client pair is tested against the real token
// endpoint. Neither is possible for the ORCID client to be *created* here — that
// is a human consent form — so the instructions name the exact redirect URI.

import { execFile } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { parseToml } from './lib/toml.mjs';
import { setTomlValue } from './lib/topology-edit.mjs';
import { checkOrcidClient, checkOrcidReachable, checkWebId } from './lib/liveness.mjs';
import { instructions, missingOrcid, redirectUriFor } from './lib/orcid.mjs';
import { LOCAL_ENV_PATH, envFileTemplate, loadLocalEnv, readEnvFile } from './lib/local-env.mjs';
import { PROJECT_KEYS, defaultContentRepo, defaultSubdomain } from './lib/instance-defaults.mjs';
import { buildStatus } from './lib/status.mjs';
import { closing } from './lib/closing.mjs';
import { createPrivateKey } from 'node:crypto';
import { checkLogin, exchangeCode } from './lib/login-check.mjs';
import { commitExists, contentPath, draftBranch, draftPath, putPage } from './lib/smoke.mjs';
import { openUrl } from './lib/open-url.mjs';
import { loadState } from './lib/state.mjs';
import { NetlifyClient } from './lib/netlify.mjs';
import { checkGithubRepo, tokenInstructions, tokenUrl } from './lib/github-token.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PENDING_LOGIN = join(here, '.login-check.json');
const execFileAsync = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 30000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});
const LOGIN_TOKEN = join(here, '.login-token.json');

function parseArgs(argv) {
  const options = {
    target: join(here, 'topology.local.toml'),
    from: join(here, 'topology.toml'),
    sandbox: false,
    noValidate: false,
    force: false,
    sets: [],
    setFromStdin: false,
    form: false,
    checkOrcid: false,
    checkGithub: false,
    checkStatus: false,
    checkLogin: false,
    open: false,
    finish: null,
    smoke: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--topology': options.target = argv[++i]; break;
      case '--from': options.from = argv[++i]; break;
      case '--sandbox': options.sandbox = true; break;
      case '--no-validate': options.noValidate = true; break;
      case '--force': options.force = true; break;
      case '--set': options.sets.push(argv[++i]); break;
      case '--set-stdin': options.setFromStdin = true; break;
      case '--form': options.form = true; break;
      case '--check-orcid': options.checkOrcid = true; break;
      case '--check-github': options.checkGithub = true; break;
      case '--status': options.checkStatus = true; break;
      case '--check-login': options.checkLogin = true; break;
      case '--open': options.open = true; break;
      case '--finish': options.finish = argv[++i]; break;
      case '--smoke': options.smoke = true; break;
      case '-h':
      case '--help':
        console.log(`Usage: node infra/setup.mjs [--topology FILE] [--from FILE] [--sandbox]
       node infra/setup.mjs --set section.key=value [...] [--no-validate]
       node infra/setup.mjs --set-stdin [--no-validate]
       node infra/setup.mjs --form [--force]
       node infra/setup.mjs --check-orcid
       node infra/setup.mjs --check-github
       node infra/setup.mjs --status
       node infra/setup.mjs --check-login [--open] [--finish URL]
       node infra/setup.mjs --smoke

Interactive by default: prompts for each field, prints the ORCID instructions
with this instance's redirect URI, checks owner WebIDs and the ORCID client, and
writes the local topology 0600.

--set applies section.key=value. Values are strings unless they parse as JSON,
which is how you set an array:

  --set instance.owner_webids='["https://id.example/profile/1#me"]'

--set-stdin reads the same assignments from stdin, one per line, so a secret can
be supplied without appearing in the process list:

  printf 'idp.orcid_client_secret=%s\\n' "$SECRET" | node infra/setup.mjs --set-stdin

--form writes ${LOCAL_ENV_PATH} (0600, git-ignored) with the redirect URI in a
comment and the values blank, for a human to fill in. apply reads it
automatically, so nothing has to be exported or typed again.

--check-orcid validates the ORCID pair currently visible to the environment or
that file, and exits 1 if it is missing or rejected.

--check-github checks GITHUB_TOKEN the same way: alive, scoped to the content
repo, able to write, and when it expires. The LDP commits drafts through the
API, so a read-only token fails here rather than on the first publish.

--status is the summary: every step from the topology to a live pod, each with
its current state, and the next command to run. Exit 1 while anything is
unfinished, so it works as a preflight in a script.

--check-login is deferred until the IdP is deployed: before that there is nothing
to test. Once it is, the command verifies our half — discovery, issuer, signing
key, callback route — registers a throwaway client, and starts a real
authorization request (PKCE, state) against the IdP. Signing in is the test: the
browser comes back with a code.

--open skips the question, for agents. --finish URL completes the exchange with
the URL the browser landed on and prints the WebID the IdP minted, which needs
the PKCE verifier from the same run — it is kept in infra/.login-check.json
until used.

--smoke is the end-to-end write: it takes the access token from --finish, checks
the WebID is an owner of the pod, PUTs a page with a DPoP proof, and looks for the
commit the pod made in <page>-draft. The branch is deleted afterwards.`);
        process.exit(0);
        break;
      default: throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return options;
}

function ask(rl, question, current) {
  const shown = current === '' || current === undefined ? '' : ` [${current}]`;
  return rl.question(`${question}${shown}: `).then((answer) => {
    const trimmed = answer.trim();
    return trimmed === '' ? current ?? '' : trimmed;
  });
}

function loadTopology(path, template) {
  if (!existsSync(path)) {
    if (!existsSync(template)) throw new Error(`no topology template at ${template}`);
    copyFileSync(template, path);
    chmodSync(path, 0o600);
    console.log(`created ${path} from ${template}`);
  }
  const text = readFileSync(path, 'utf8');
  return { text, parsed: parseToml(text) };
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

// The topology decides which ORCID the deployment talks to; --sandbox only
// changes it when nothing is stated, so checks and deployment agree.
function orcidIssuerFor(parsed, sandbox) {
  const stated = (parsed?.idp?.orcid_issuer ?? '').trim();
  if (stated) return stated;
  return sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';
}

function logInstructions(parsed, sandbox, missing) {
  const redirectUri = redirectUriFor(parsed.idp?.subdomain ?? '<idp subdomain>');
  for (const line of instructions({ redirectUri, sandbox, missing })) console.log(line);
}

async function validateWebIds(webids) {
  const results = [];
  for (const webid of webids) {
    process.stdout.write(`  ${webid} … `);
    const result = await checkWebId(webid);
    results.push({ webid, ...result });
    console.log(result.ok ? `ok${result.issuer ? ` (issuer ${result.issuer})` : ''}` : `FAILED — ${result.problems.join('; ')}`);
  }
  return results;
}

async function writeForm(options, parsed) {
  const redirectUri = redirectUriFor(parsed.idp?.subdomain ?? '<idp subdomain>');
  if (existsSync(LOCAL_ENV_PATH) && !options.force) {
    console.log(`${LOCAL_ENV_PATH} already exists (use --force to overwrite)`);
  } else {
    writeFileSync(
      LOCAL_ENV_PATH,
      envFileTemplate({
        redirectUri,
        sandbox: options.sandbox,
        tokenLink: tokenUrl({ repo: parsed.instance?.content_repo, instance: parsed.instance?.name }),
      }),
      { mode: 0o600 },
    );
    chmodSync(LOCAL_ENV_PATH, 0o600);
    console.log(`wrote ${LOCAL_ENV_PATH} (0600)`);
  }
  console.log(`\nredirect URI: ${redirectUri}`);
  console.log('fill in the ORCID pair and GITHUB_TOKEN, then:');
  console.log('  node infra/setup.mjs --check-orcid');
  console.log('  node infra/apply.mjs --topology infra/topology.local.toml');
}

async function checkOrcidOnly(options, parsed) {
  const { applied } = loadLocalEnv();
  if (applied.length > 0) console.log(`read ${applied.join(', ')} from ${LOCAL_ENV_PATH}`);
  const missing = missingOrcid();
  if (missing.length > 0) {
    logInstructions(parsed, options.sandbox, missing);
    process.exit(1);
  }
  if (!process.env.GITHUB_TOKEN) {
    console.log('note: GITHUB_TOKEN is not set yet; check it with node infra/setup.mjs --check-github');
  }

  const issuer = orcidIssuerFor(parsed, options.sandbox);
  const result = await checkOrcidClient({
    clientId: process.env.ORCID_CLIENT_ID,
    clientSecret: process.env.ORCID_CLIENT_SECRET,
    issuer,
  });
  console.log(`ORCID client ${process.env.ORCID_CLIENT_ID}: ${result.ok ? 'ok' : 'FAILED'} — ${result.reason}`);
  if (!result.ok) process.exit(1);
}

async function checkGithubOnly(options, parsed) {
  const { applied } = loadLocalEnv();
  if (applied.length > 0) console.log(`read ${applied.join(', ')} from ${LOCAL_ENV_PATH}`);
  const repo = parsed.instance?.content_repo ?? '';
  const token = process.env.GITHUB_TOKEN ?? '';

  if (!token) {
    for (const line of tokenInstructions({ repo, instance: parsed.instance?.name })) console.log(line);
    process.exit(1);
  }

  const result = await checkGithubRepo({ token, repo });
  console.log(`GITHUB_TOKEN → ${repo}: ${result.reason}`);
  if (!result.ok) process.exit(1);
}

async function applySets(options, parsed, assignments) {
  const { text } = loadTopology(options.target, options.from);
  let next = text;
  if (options.sandbox) next = setTomlValue(next, 'idp', 'orcid_issuer', 'https://sandbox.orcid.org');

  for (const assignment of assignments) {
    const eq = assignment.indexOf('=');
    if (eq < 0) throw new Error(`--set wants section.key=value, got ${assignment}`);
    const [section, key, ...rest] = assignment.slice(0, eq).trim().split('.');
    if (!section || !key || rest.length > 0) throw new Error(`--set wants section.key, got ${assignment}`);
    const raw = assignment.slice(eq + 1);
    // JSON when it parses, so arrays and numbers arrive as such.
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    next = setTomlValue(next, section, key, value);
  }

  const updated = parseToml(next);
  const webids = updated.instance?.owner_webids ?? [];
  const rawId = updated.idp?.orcid_client_id ?? '';
  const rawSecret = updated.idp?.orcid_client_secret ?? '';
  const idFromEnv = rawId.startsWith('env:');
  const secretFromEnv = rawSecret.startsWith('env:');
  const clientId = idFromEnv ? '' : rawId;
  const clientSecret = secretFromEnv ? '' : rawSecret;
  let failed = false;

  if (!options.noValidate) {
    if (webids.length === 0) {
      console.error('note: instance.owner_webids is empty — apply will refuse to run');
    } else {
      console.log('WebID liveness');
      for (const webid of webids) {
        const result = await checkWebId(webid);
        console.log(`  ${result.ok ? 'ok  ' : 'FAIL'} ${webid}${result.issuer ? ` — issuer ${result.issuer}` : ''}`);
        if (!result.ok) {
          console.log(`         ${result.problems.join('; ')}`);
          failed = true;
        }
      }
    }

    if (idFromEnv) {
      console.log(`ORCID client: id comes from ${rawId.slice(4)}, not checked here`);
    } else if (clientId && clientSecret) {
      const issuer = options.sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';
      const client = await checkOrcidClient({ clientId, clientSecret, issuer });
      console.log(`ORCID client ${clientId}: ${client.ok ? 'ok' : 'FAILED'} — ${client.reason}`);
      if (!client.ok) failed = true;
    } else if (clientId) {
      console.log(`ORCID client ${clientId}: secret comes from ${rawSecret.slice(4)}, not checked here`);
    }

    if (failed) {
      console.error(`\nnot writing ${options.target}: fix the failures above, or pass --no-validate`);
      process.exit(1);
    }
  }

  writeFileSync(options.target, next, { mode: 0o600 });
  chmodSync(options.target, 0o600);
  console.log(`wrote ${options.target}`);

  if (!idFromEnv && !clientId) {
    console.log('');
    logInstructions(updated, options.sandbox, missingOrcid());
    console.log('\nThen: node infra/setup.mjs --form, or --set-stdin with the values.');
  }
  if (!process.env.GITHUB_TOKEN) {
    console.log('note: GITHUB_TOKEN is not set — the LDP commits to the content repo with it');
  }

  console.log(`next:\n  node infra/apply.mjs --dry-run --topology ${options.target}\n  node infra/apply.mjs --topology ${options.target}`);
}

// Everything the wizard can derive, it derives: the content repo from the
// GitHub login `gh` already has, the four subdomains from the instance name.
// What it cannot derive is put in one file — a blank key beats a blind prompt,
// and checking the values is --status's job, not a mid-wizard interruption.
async function ghLogin() {
  try {
    const { execFileSync } = await import('node:child_process');
    return execFileSync('gh', ['api', 'user', '-q', '.login'], { timeout: 8000, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

async function takenNames() {
  try {
    const client = new NetlifyClient({ log: () => {} });
    const sites = await client.sites();
    return new Set((sites ?? []).map((site) => site.name));
  } catch {
    return new Set();
  }
}

async function resolvesElsewhere(subdomain) {
  try {
    const response = await fetch(`https://${subdomain}.netlify.app/`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(8000),
    });
    return response.status !== 404;
  } catch {
    // No answer is not evidence the name is taken; the account check decides.
    return false;
  }
}

// Creates the file if needed and appends any key that is neither in it nor in
// the environment. Existing values are never touched, so re-running the wizard
// cannot blank a credential someone just filled in.
function ensureCredentialsFile({ redirectUri, sandbox, tokenLink }) {
  const fromFile = readEnvFile();
  const missing = ['ORCID_CLIENT_ID', 'ORCID_CLIENT_SECRET', 'GITHUB_TOKEN']
    .filter((key) => !fromFile[key] && !process.env[key]);

  if (!existsSync(LOCAL_ENV_PATH)) {
    writeFileSync(LOCAL_ENV_PATH, envFileTemplate({ redirectUri, sandbox, tokenLink }), { mode: 0o600 });
    chmodSync(LOCAL_ENV_PATH, 0o600);
    return { created: true, missing };
  }
  if (missing.length > 0) {
    const lines = missing.map((key) => (
      key === 'GITHUB_TOKEN' && tokenLink
        ? `# Create it here (name, expiry and permission prefilled):\n# ${tokenLink}\nGITHUB_TOKEN=`
        : `${key}=`
    ));
    appendFileSync(LOCAL_ENV_PATH, `\n${lines.join('\n')}\n`, { mode: 0o600 });
  }
  return { created: false, missing };
}

function errands({ redirectUri, missing }) {
  console.log('\ntwo things need a browser:');
  if (missing.some((key) => key.startsWith('ORCID_'))) {
    console.log('  orcid client   https://orcid.org/developer-tools');
    console.log(`                 redirect URI ${redirectUri}, scope /authenticate`);
  }
  if (missing.includes('GITHUB_TOKEN')) {
    console.log('  github token   https://github.com/settings/personal-access-tokens/new');
    console.log('                 select the content repo, contents: read and write');
  }
  console.log(`  put both in    ${LOCAL_ENV_PATH}`);
  console.log('  then           node infra/setup.mjs --status');
}

async function interactive(options, parsed, text) {
  const issuer = orcidIssuerFor(parsed, options.sandbox);
  const reachable = await checkOrcidReachable({ issuer });
  console.log(reachable.ok
    ? `${issuer} reachable`
    : `${issuer} unreachable (${reachable.reason}) — configuring anyway`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let next = text;

  try {
    const instance = parsed.instance ?? {};

    if (options.sandbox) next = setTomlValue(next, 'idp', 'orcid_issuer', 'https://sandbox.orcid.org');

    const name = await ask(rl, 'Instance name', instance.name || 'my-instance');
    next = setTomlValue(next, 'instance', 'name', name);

    const login = instance.content_repo ? '' : await ghLogin();
    const contentRepo = await ask(
      rl,
      'Content repo (owner/name)',
      instance.content_repo || defaultContentRepo(name, login),
    );
    next = setTomlValue(next, 'instance', 'content_repo', contentRepo);

    const names = await takenNames();
    for (const key of PROJECT_KEYS) {
      const initial = parsed[key]?.subdomain || defaultSubdomain(name, key);
      let current = initial;
      for (let attempt = 0; ; attempt += 1) {
        const value = await ask(rl, `${key} subdomain`, current);
        if (!names.has(value) && !(await resolvesElsewhere(value))) {
          console.log(`    ${value}.netlify.app is free`);
          next = setTomlValue(next, key, 'subdomain', value);
          break;
        }
        if (attempt >= 2) throw new Error(`${value} is taken; pass another with --set ${key}.subdomain=…`);
        console.log(`    ${value}.netlify.app is taken — try another`);
        current = '';
      }
    }

    const webidsAnswer = await ask(rl, 'Owner WebIDs, comma separated', (instance.owner_webids ?? []).join(', '));
    const webids = webidsAnswer.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
    next = setTomlValue(next, 'instance', 'owner_webids', webids);

    if (!options.noValidate) {
      if (webids.length === 0) {
        console.log('\nno WebIDs given: apply will refuse to run until the write allowlist is non-empty');
      } else {
        console.log('\nWebID liveness');
        const results = await validateWebIds(webids);
        if (results.some((item) => !item.ok)) {
          const keep = await ask(rl, 'some WebIDs failed; keep them anyway? (yes/no)', 'no');
          if (!/^y/i.test(keep)) {
            console.log('not writing. Re-run with corrected WebIDs.');
            return;
          }
        }
      }
    }
  } finally {
    rl.close();
  }

  writeFileSync(options.target, next, { mode: 0o600 });
  chmodSync(options.target, 0o600);
  const written = parseToml(next);
  const redirectUri = redirectUriFor(written.idp?.subdomain ?? '');
  console.log(`\nwrote ${options.target}`);

  const { missing } = ensureCredentialsFile({
    redirectUri,
    sandbox: options.sandbox,
    tokenLink: tokenUrl({ repo: written.instance?.content_repo, instance: written.instance?.name }),
  });
  if (missing.length > 0) errands({ redirectUri, missing });

  console.log(`\nnext:\n  node infra/setup.mjs --status\n  node infra/apply.mjs --topology ${options.target}`);
}

async function checkLoginOnly(options, parsed) {
  loadLocalEnv();
  const state = loadState(parsed.instance?.name ?? '');
  const idpUrl = state.urls?.idp;

  // Deferred on purpose. Before the IdP exists, the only observable is whether
  // ORCID is willing to send a browser to the callback, which says nothing about
  // this code — the real test is a sign-in that ends at a working callback.
  if (!idpUrl) {
    const predicted = `https://${parsed.idp?.subdomain ?? '<idp>'}.netlify.app`;
    console.log(`deferred: the IdP is not deployed yet (no state for ${parsed.instance?.name}).`);
    console.log(`the login test needs it: node infra/apply.mjs --topology ${options.target}`);
    console.log(`it will be available at ${predicted} afterwards.`);
    console.log('');
    console.log('what can be checked now is ORCID\'s half: node infra/setup.mjs --check-orcid');
    return;
  }

  const result = await checkLogin({ idpUrl });

  console.log(`login chain ${idpUrl}`);
  const broken = (needle) => result.problems.some((problem) => problem.includes(needle));
  const mark = (present, needle) => (!present ? '·' : broken(needle) ? '✗' : '✓');
  const line = (glyph, label, detail) => console.log(`  ${glyph} ${label.padEnd(10)} ${detail}`);
  line(mark(result.facts.issuer, 'discovery'), 'discovery', result.facts.issuer ? `issuer ${result.facts.issuer}` : 'not read');
  line(mark(result.facts.keys, 'jwks'), 'jwks', result.facts.keys ? `${result.facts.keys} key(s), ${result.facts.alg ?? 'no alg'}` : 'not read');
  line(mark(result.facts.callback, 'callback'), 'callback', result.facts.callback ? `HTTP ${result.facts.callback}` : 'not read');
  line(mark(result.facts.landing, 'landing'), 'landing', result.facts.landing ? `HTTP ${result.facts.landing} at the redirect target` : 'not read');

  for (const problem of result.problems) console.log(`\n  ! ${problem}`);

  if (result.login?.authorize) {
    console.log('\nthe chain above is ours; the sign-in is the test:');
    console.log(`\n  ${result.login.authorize}\n`);

    let go = options.open;
    if (!go && process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await rl.question('open it in a browser now? [Y/n]: ');
        go = !/^n/i.test(answer.trim());
      } finally {
        rl.close();
      }
    }
    if (go) {
      const opened = await openUrl(result.login.authorize);
      if (opened.ok && opened.via !== 'file') {
        console.log(`opened with ${opened.via}\n`);
      } else if (opened.ok) {
        // Delivery without a browser: say which one, never "opened".
        console.log(`${opened.reason}\n`);
      } else {
        console.log(`no launcher accepted it: ${opened.reason}`);
        console.log(`open the URL above by hand, or paste it into a browser on another machine.\n`);
      }
    }

    console.log(`what you should see: ORCID sends you back to the IdP, which forwards your`);
    console.log(`browser to ${result.login.redirectUri}?code=…&iss=…`);
    console.log('a code there means the whole chain worked: ORCID, the IdP, and its storage.');
    console.log('');
    console.log('to finish it and see the WebID, paste that URL:');
    console.log(`  node infra/setup.mjs --finish '<the URL you landed on>'`);

    // The verifier only exists in this process, so it is kept for --finish.
    writeFileSync(PENDING_LOGIN, JSON.stringify({
      clientId: result.login.clientId,
      verifier: result.login.verifier,
      redirectUri: result.login.redirectUri,
      discovery: result.discovery,
      createdAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600 });
  }

  if (!result.ok) process.exitCode = 1;
}

async function finishLogin(options) {
  if (!existsSync(PENDING_LOGIN)) {
    throw new Error('no pending login: run node infra/setup.mjs --check-login --open first');
  }
  const pending = JSON.parse(readFileSync(PENDING_LOGIN, 'utf8'));
  let code;
  try {
    code = new URL(options.finish).searchParams.get('code');
  } catch {
    throw new Error(`--finish wants the URL the browser landed on, got ${options.finish}`);
  }
  if (!code) throw new Error('that URL has no code — it is the landing page, not the redirect');

  const result = await exchangeCode({
    discovery: pending.discovery,
    clientId: pending.clientId,
    verifier: pending.verifier,
    code,
    redirectUri: pending.redirectUri,
  });
  if (!result.ok) throw new Error(result.problems.join('; '));

  rmSync(PENDING_LOGIN, { force: true });
  console.log('login complete');
  console.log(`  orcid  ${result.orcid}`);
  console.log(`  webid  ${result.webid}`);
  console.log('');
  // Kept for --smoke: a token plus the key it is bound to, which is the only way
  // to make a DPoP request later.
  writeFileSync(LOGIN_TOKEN, JSON.stringify({
    webid: result.webid,
    orcid: result.orcid,
    token: result.token,
    jwk: result.key.jwk,
    privateJwk: result.key.privateKey.export({ format: 'jwk' }),
    createdAt: new Date().toISOString(),
  }, null, 2), { mode: 0o600 });

  console.log('that WebID is this instance\'s identity for you. To let it write to the pod:');
  console.log(`  node infra/setup.mjs --set 'instance.owner_webids=["${result.webid}"]'`);
  console.log('then: node infra/setup.mjs --smoke');
}

// The end-to-end write. Four independent systems, so four independent lines: the
// token, the ACL decision, the pod's answer, and the commit GitHub actually has.
async function runSmoke(options, parsed) {
  loadLocalEnv();
  const state = loadState(parsed.instance?.name ?? '');
  const ldpUrl = state.urls?.ldp;
  if (!ldpUrl) throw new Error('the pod is not deployed yet: run apply first');
  if (!existsSync(LOGIN_TOKEN)) {
    console.log('no login token: run node infra/setup.mjs --check-login --open');
    console.log('then finish it with --finish <the URL you landed on>');
    process.exitCode = 1;
    return;
  }

  const saved = JSON.parse(readFileSync(LOGIN_TOKEN, 'utf8'));
  const key = {
    privateKey: createPrivateKey({ key: saved.privateJwk, format: 'jwk' }),
    jwk: saved.jwk,
  };

  const line = (glyph, label, detail) => console.log(`  ${glyph} ${label.padEnd(10)} ${detail}`);
  console.log(`smoke ${ldpUrl}`);
  line('✓', 'token', `${saved.webid}${saved.orcid ? ` (${saved.orcid})` : ''}`);

  // Does the pod accept this WebID? Its OWNER_WEBIDS decides; reading it back
  // from the deployed project is the only way to know what the function sees.
  const client = new NetlifyClient({ log: () => {} });
  const site = await client.site(state.sites.ldp.id);
  const vars = await client.envVars(site);
  const owners = String(vars.find((item) => item.key === 'OWNER_WEBIDS')?.values?.[0]?.value ?? '')
    .split(',').map((item) => item.trim()).filter(Boolean);

  if (!owners.includes(saved.webid)) {
    line('✗', 'acl', "this WebID is not in the pod's OWNER_WEBIDS, so a write is a 403");
    console.log('');
    console.log('allow it, then re-run:');
    console.log(`  node infra/setup.mjs --set 'instance.owner_webids=["${owners.join('","')}"${owners.length ? ',' : ''}"${saved.webid}"]'`);
    console.log(`  node infra/apply.mjs --topology ${options.target} --no-deploy`);
    process.exitCode = 1;
    return;
  }
  line('✓', 'acl', `${owners.length} owner(s), this WebID among them`);

  const stamp = Date.now().toString(36);
  const page = `smoke-${stamp}`;
  const written = await putPage({
    ldpUrl,
    token: saved.token,
    key,
    path: draftPath(page),
    body: '<h1>smoke</h1>',
    contentType: 'text/html',
  });
  if (!written.ok) {
    line('✗', 'write', `PUT ${draftPath(page)} → ${written.status || 'no answer'} ${written.body.slice(0, 120)}`);
    process.exitCode = 1;
    return;
  }
  line('✓', 'write', `PUT ${draftPath(page)} → ${written.status}`);

  const branch = draftBranch(page);
  const committed = await commitExists({
    repo: parsed.instance?.content_repo,
    branch,
    path: contentPath(page),
    token: process.env.GITHUB_TOKEN ?? '',
  });
  if (committed.ok) line('✓', 'storage', `${parsed.instance.content_repo} ${branch} holds ${contentPath(page)}`);
  else {
    line('✗', 'storage', `${branch} has no ${contentPath(page)} (HTTP ${committed.status})`);
    process.exitCode = 1;
  }

  // The draft branch is test debris in the content repo; remove it, and say if
  // that failed rather than leaving it silently.
  try {
    await execFileAsync('gh', ['api', '-X', 'DELETE', `repos/${parsed.instance.content_repo}/git/refs/heads/${branch}`]);
    line('·', 'cleanup', `deleted ${branch}`);
  } catch (error) {
    line('·', 'cleanup', `could not delete ${branch}: ${String(error.message).split('\n')[0]}`);
  }

  if (process.exitCode === 1) return;
  console.log('');
  console.log('the write path works: token, ACL, pod, commit.');
}

async function showStatus(options) {
  loadLocalEnv();
  const status = await buildStatus({ topologyPath: options.target, sandbox: options.sandbox });
  console.log(status.instance ?? options.target);
  console.log('');
  const width = Math.max(...status.items.map((item) => item.label.length));
  for (const item of status.items) {
    const mark = item.state === 'ok' ? '✓' : item.state === 'bad' ? '✗' : '·';
    console.log(`  ${mark} ${item.label.padEnd(width)}  ${item.detail ?? ''}`.trimEnd());
  }
  if (status.next) {
    console.log(`\nnext: ${status.next.fix}`);
    process.exitCode = 1;
  } else {
    const state = loadState(status.instance ?? '');
    // A finished login leaves the WebID behind; naming it makes the next command
    // the one that exercises *your* identity rather than a fresh one.
    let signInAs;
    if (existsSync(LOGIN_TOKEN)) {
      try {
        signInAs = JSON.parse(readFileSync(LOGIN_TOKEN, 'utf8')).webid;
      } catch {
        signInAs = undefined;
      }
    }
    if (state.urls?.ldp) {
      for (const line of closing({
        instance: status.instance,
        urls: state.urls,
        statePath: join(here, 'state', `${status.instance}.json`),
        signInAs,
      })) {
        console.log(line);
      }
    } else {
      console.log('\neverything checks out.');
    }
  }
}

function effectiveOrcid(text) {
  const parsed = parseToml(text);
  const id = parsed.idp?.orcid_client_id ?? '';
  const secret = parsed.idp?.orcid_client_secret ?? '';
  const resolvedId = id.startsWith('env:') ? process.env[id.slice(4)] : id;
  const resolvedSecret = secret.startsWith('env:') ? process.env[secret.slice(4)] : secret;
  return Boolean(resolvedId && resolvedSecret);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  loadLocalEnv();

  const { text, parsed } = loadTopology(options.target, options.from);

  if (options.form) {
    await writeForm(options, parsed);
    return;
  }

  if (options.checkOrcid) {
    await checkOrcidOnly(options, parsed);
    return;
  }

  if (options.checkGithub) {
    await checkGithubOnly(options, parsed);
    return;
  }

  if (options.checkStatus) {
    await showStatus(options);
    return;
  }

  if (options.finish) {
    await finishLogin(options);
    return;
  }

  if (options.smoke) {
    await runSmoke(options, parsed);
    return;
  }

  if (options.checkLogin) {
    await checkLoginOnly(options, parsed);
    return;
  }

  if (options.setFromStdin) {
    const assignments = (await readStdin())
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    await applySets(options, parsed, assignments);
    return;
  }

  if (options.sets.length > 0) {
    await applySets(options, parsed, options.sets);
    return;
  }

  if (!process.stdin.isTTY) {
    throw new Error('this is interactive: run it in a terminal, or use --set, --set-stdin, --form, --check-orcid or --check-github');
  }

  await interactive(options, parsed, text);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
