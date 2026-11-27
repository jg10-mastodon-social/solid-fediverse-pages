#!/usr/bin/env node
// Interactive configuration, with the checks that stop a typo becoming a
// deployment.
//
// Three things it can verify without deploying anything:
//   - a WebID is a URL that resolves, serves RDF, and advertises an issuer
//     whose discovery document answers;
//   - an ORCID client id/secret pair is accepted by ORCID (by attempting a
//     token exchange with a deliberately invalid code);
//   - ORCID itself is reachable from this device.
//
// It edits infra/topology.local.toml in place, preserving the comments that
// explain each field. The ORCID secret is read without echo and never printed.

import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { parseToml } from './lib/toml.mjs';
import { setTomlValue } from './lib/topology-edit.mjs';
import { checkOrcidClient, checkOrcidReachable, checkWebId } from './lib/liveness.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const options = {
    target: join(here, 'topology.local.toml'),
    from: join(here, 'topology.toml'),
    sandbox: false,
    noValidate: false,
    sets: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--topology': options.target = argv[++i]; break;
      case '--from': options.from = argv[++i]; break;
      case '--sandbox': options.sandbox = true; break;
      case '--no-validate': options.noValidate = true; break;
      case '--set': options.sets.push(argv[++i]); break;
      case '-h':
      case '--help':
        console.log(`Usage: node infra/setup.mjs [--topology FILE] [--from FILE] [--sandbox] [--no-validate]
       node infra/setup.mjs --set section.key=value [...] [--no-validate]

Interactive by default: prompts for each field, checks owner WebIDs and the
ORCID client, and writes the local topology 0600.

Non-interactive with --set, so scripts and agents can drive it. Values are
strings unless they parse as JSON, which is how you set an array:

  --set instance.owner_webids='["https://id.example/profile/1#me"]'

Do not pass a secret on the command line (it is visible in ps); leave the
topology pointing at env:ORCID_CLIENT_SECRET instead.

  --sandbox      point the IdP at sandbox.orcid.org
  --no-validate  write values without fetching anything`);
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

async function applySets(options, orcidIssuer) {
  const { text } = loadTopology(options.target, options.from);
  let next = text;

  for (const assignment of options.sets) {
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

  const parsed = parseToml(next);
  const webids = parsed.instance?.owner_webids ?? [];
  const rawId = parsed.idp?.orcid_client_id ?? '';
  const rawSecret = parsed.idp?.orcid_client_secret ?? '';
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
      const client = await checkOrcidClient({ clientId, clientSecret, issuer: orcidIssuer });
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
  console.log(`next:\n  node infra/apply.mjs --dry-run --topology ${options.target}\n  node infra/apply.mjs --topology ${options.target}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const orcidIssuer = options.sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';

  if (options.sets.length > 0) {
    await applySets(options, orcidIssuer);
    return;
  }

  if (!process.stdin.isTTY) {
    throw new Error('this is interactive: run it in a terminal, or pass --set to configure without prompts');
  }

  console.log('Netlify liveness preflight\n');
  const reachable = await checkOrcidReachable({ issuer: orcidIssuer });
  console.log(`ORCID (${orcidIssuer}): ${reachable.ok ? `reachable (HTTP ${reachable.status})` : `UNREACHABLE — ${reachable.reason}`}`);
  console.log('Registering a client needs a human at https://orcid.org/developer-tools;');
  console.log('this wizard checks the pair and the callback URL, it cannot create one.\n');

  const { text, parsed } = loadTopology(options.target, options.from);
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

    // The callback is fixed by the deployed IdP, so show it before asking for
    // credentials: it is the value ORCID's registration form wants.
    const idpSubdomain = parseToml(next).idp.subdomain;
    console.log(`\nORCID redirect URI to register: https://${idpSubdomain}.netlify.app/orcid/cb`);

    const clientId = await ask(rl, 'ORCID client id', (parsed.idp?.orcid_client_id ?? '').replace(/^env:/, ''));
    const secretLabel = (parsed.idp?.orcid_client_secret ?? '').startsWith('env:')
      ? `read from ${parsed.idp.orcid_client_secret.slice(4)}`
      : 'leave blank to keep the current value';
    const typedSecret = await askHidden(rl, `ORCID client secret (${secretLabel}): `);

    if (clientId) next = setTomlValue(next, 'idp', 'orcid_client_id', clientId);
    if (typedSecret) next = setTomlValue(next, 'idp', 'orcid_client_secret', typedSecret);

    const webidsAnswer = await ask(
      rl,
      'Owner WebIDs, comma separated',
      (instance.owner_webids ?? []).join(', '),
    );
    const webids = webidsAnswer.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
    next = setTomlValue(next, 'instance', 'owner_webids', webids);

    if (!options.noValidate) {
      if (webids.length === 0) {
        console.log('\nno WebIDs given: apply will refuse to run until the write allowlist is non-empty');
      } else {
        console.log('\nWebID liveness');
        const results = await validateWebIds(webids);
        const failed = results.filter((item) => !item.ok);
        if (failed.length > 0) {
          const keep = await ask(rl, `${failed.length} WebID(s) failed; keep them anyway? (yes/no)`, 'no');
          if (!/^y/i.test(keep)) {
            console.log('not writing. Re-run with corrected WebIDs.');
            return;
          }
        }
      }

      if (clientId && typedSecret) {
        console.log('\nORCID client');
        const client = await checkOrcidClient({ clientId, clientSecret: typedSecret, issuer: orcidIssuer });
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
    console.log('next:');
    console.log(`  node infra/apply.mjs --dry-run --topology ${options.target}`);
    console.log(`  node infra/apply.mjs --topology ${options.target}`);
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
