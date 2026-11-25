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
  };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--topology': options.target = argv[++i]; break;
      case '--from': options.from = argv[++i]; break;
      case '--sandbox': options.sandbox = true; break;
      case '--no-validate': options.noValidate = true; break;
      case '-h':
      case '--help':
        console.log(`Usage: node infra/setup.mjs [--topology FILE] [--from FILE] [--sandbox] [--no-validate]

Writes instance details into the local topology and checks the parts that can be
checked before deployment: owner WebIDs, and the ORCID client credentials.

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

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (!process.stdin.isTTY) {
    throw new Error('this is interactive: run it in a terminal, or edit the topology file directly');
  }

  console.log('Netlify liveness preflight\n');
  const orcidIssuer = options.sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org';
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
