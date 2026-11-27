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

import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { parseToml } from './lib/toml.mjs';
import { setTomlValue } from './lib/topology-edit.mjs';
import { checkOrcidClient, checkOrcidReachable, checkWebId } from './lib/liveness.mjs';
import { instructions, missingOrcid, redirectUriFor } from './lib/orcid.mjs';
import { LOCAL_ENV_PATH, envFileTemplate, loadLocalEnv } from './lib/local-env.mjs';
import { checkGithubRepo, tokenInstructions } from './lib/github-token.mjs';

const here = dirname(fileURLToPath(import.meta.url));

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
      case '-h':
      case '--help':
        console.log(`Usage: node infra/setup.mjs [--topology FILE] [--from FILE] [--sandbox]
       node infra/setup.mjs --set section.key=value [...] [--no-validate]
       node infra/setup.mjs --set-stdin [--no-validate]
       node infra/setup.mjs --form [--force]
       node infra/setup.mjs --check-orcid
       node infra/setup.mjs --check-github

Interactive by default: prompts for each field, prints the ORCID instructions
with this instance's redirect URI, checks owner WebIDs and the ORCID client, and
writes the local topology 0600.

--set applies section.key=value. Values are strings unless they parse as JSON,
which is how you set an array:

  --set instance.owner_webids='["https://id.example/profile/1#me"]'

--set-stdin reads the same assignments from stdin, one per line, so a secret can
be supplied without appearing in the process list:

  printf 'idp.orcid_client_secret=%s\\n' "$SECRET" | node infra/setup.mjs --set-stdin

--form writes infra/local.env (0600, git-ignored) with the redirect URI in a
comment and the values blank, for a human to fill in. apply reads it
automatically, so nothing has to be exported or typed again.

--check-orcid validates the ORCID pair currently visible to the environment or
that file, and exits 1 if it is missing or rejected.

--check-github checks GITHUB_TOKEN the same way: alive, scoped to the content
repo, able to write, and when it expires. The LDP commits drafts through the
API, so a read-only token fails here rather than on the first publish.`);
        process.exit(0);
        break;
      default: throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return options;
}

// Reads a line without echoing it. Readline is paused so the two readers do not
// fight over stdin.
async function askHidden(rl, question) {
  process.stdout.write(question);
  const stdin = process.stdin;
  rl.pause();
  stdin.resume();
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');

  return new Promise((resolve) => {
    let value = '';
    const finish = (result) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
      rl.resume();
      resolve(result);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish(value);
        if (ch === '\u0003') {
          process.stdout.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value) {
            value = value.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        value += ch;
        process.stdout.write('*');
      }
      return undefined;
    };
    stdin.on('data', onData);
  });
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
      envFileTemplate({ redirectUri, sandbox: options.sandbox }),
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

  const issuer = options.sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';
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
    for (const line of tokenInstructions({ repo })) console.log(line);
    process.exit(1);
  }

  const result = await checkGithubRepo({ token, repo });
  console.log(`GITHUB_TOKEN → ${repo}: ${result.reason}`);
  if (!result.ok) process.exit(1);
}

async function applySets(options, parsed, assignments) {
  const { text } = loadTopology(options.target, options.from);
  let next = text;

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

async function interactive(options, parsed, text) {
  const redirectUri = redirectUriFor(parsed.idp?.subdomain ?? '<idp subdomain>');
  console.log('Netlify liveness preflight\n');

  const issuer = options.sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';
  const reachable = await checkOrcidReachable({ issuer });
  console.log(`ORCID (${issuer}): ${reachable.ok ? `reachable (HTTP ${reachable.status})` : `UNREACHABLE — ${reachable.reason}`}\n`);

  logInstructions(parsed, options.sandbox, missingOrcid());
  console.log('');

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let next = text;

  try {
    const instance = parsed.instance ?? {};
    const name = await ask(rl, 'Instance name', instance.name);
    next = setTomlValue(next, 'instance', 'name', name);

    const contentRepo = await ask(rl, 'Content repo (owner/name)', instance.content_repo);
    next = setTomlValue(next, 'instance', 'content_repo', contentRepo);

    for (const key of ['idp', 'ldp', 'ap', 'hooks']) {
      const current = parsed[key]?.subdomain ?? '';
      const value = await ask(rl, `  ${key} subdomain`, current);
      next = setTomlValue(next, key, 'subdomain', value);
    }

    const currentId = (parsed.idp?.orcid_client_id ?? '').startsWith('env:')
      ? ''
      : parsed.idp?.orcid_client_id ?? '';
    const clientId = await ask(rl, 'ORCID client id (blank to use the environment or file)', currentId);
    const typedSecret = await askHidden(rl, 'ORCID client secret (blank to keep using the environment or file): ');

    if (clientId) next = setTomlValue(next, 'idp', 'orcid_client_id', clientId);
    if (typedSecret) next = setTomlValue(next, 'idp', 'orcid_client_secret', typedSecret);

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

      const effectiveId = typedSecret ? clientId : (process.env.ORCID_CLIENT_ID ?? clientId);
      const effectiveSecret = typedSecret || process.env.ORCID_CLIENT_SECRET;
      if (effectiveId && effectiveSecret) {
        console.log('\nORCID client');
        const client = await checkOrcidClient({ clientId: effectiveId, clientSecret: effectiveSecret, issuer });
        console.log(`  ${client.ok ? 'ok' : 'FAILED'} — ${client.reason}`);
        if (!client.ok) {
          const keep = await ask(rl, 'keep these credentials anyway? (yes/no)', 'no');
          if (!/^y/i.test(keep)) return;
        }
      }
    }

    writeFileSync(options.target, next, { mode: 0o600 });
    chmodSync(options.target, 0o600);
    console.log(`\nwrote ${options.target}`);
    if (!effectiveOrcid(next)) {
      console.log('\nORCID is not set yet: node infra/setup.mjs --form writes a file to fill in.');
    }
    console.log('next:');
    console.log(`  node infra/apply.mjs --dry-run --topology ${options.target}`);
    console.log(`  node infra/apply.mjs --topology ${options.target}`);
  } finally {
    rl.close();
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
