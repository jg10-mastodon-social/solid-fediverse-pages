// One answer to "what is left?".
//
// Every check here is something a person would otherwise discover by running a
// different command and reading its failure. They run in parallel, and the list
// is ordered the way the work is done, so the first unfinished line is always the
// next thing to do — which is what the caller prints.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { parseToml } from './toml.mjs';
import { loadState } from './state.mjs';
import { checkOrcidClient, checkWebId } from './liveness.mjs';
import { normalizeIssuer, trustedIssuers } from './issuers.mjs';
import { checkGithubRepo } from './github-token.mjs';
import { checkLogin } from './login-check.mjs';
import { actorName, actorStatus } from './ap-actor.mjs';
import { missingOrcid } from './orcid.mjs';
import { NetlifyClient } from './netlify.mjs';

const TIMEOUT = 12000;

async function head(fetchImpl, url, init = {}) {
  try {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
    return { ok: response.ok, status: response.status, response };
  } catch (error) {
    return { ok: false, status: 0, error: error.message };
  }
}

// Whether the content repo exists is a question for the GitHub CLI the human is
// already logged into, not for the LDP token — and it has to be answered first,
// because a fine-grained token can only be scoped to repositories that exist.
async function repoExists(repo, ghRun) {
  const run = ghRun ?? ((args) => new Promise((resolve, reject) => {
    execFile('gh', args, { timeout: 10000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  }));
  try {
    const out = await run(['api', `repos/${repo}`, '--jq', '.private']);
    return { exists: true, private: String(out).trim() === 'true' };
  } catch {
    return { exists: false };
  }
}

export async function buildStatus({ topologyPath, sandbox = false, netlify = true, fetchImpl = fetch, ghRun }) {
  const items = [];
  const add = (state, label, detail, fix) => items.push({ state, label, detail, fix });
  const todo = (label, detail, fix) => add('todo', label, detail, fix);
  const good = (label, detail) => add('ok', label, detail);

  if (!existsSync(topologyPath)) {
    todo('topology', `${topologyPath} does not exist`, 'node infra/setup.mjs');
    return { instance: null, items, next: items[0] };
  }

  let topology;
  try {
    topology = parseToml(readFileSync(topologyPath, 'utf8'));
  } catch (error) {
    add('bad', 'topology', error.message, `fix ${topologyPath}`);
    return { instance: null, items, next: items[0] };
  }

  const instance = topology.instance ?? {};
  const name = instance.name ?? '(unnamed)';
  const webids = instance.owner_webids ?? [];
  const state = loadState(name);

  // The pod trusts any issuer; AP and hooks only trust the ones named here. An
  // owner WebID from a different IdP reads fine and then cannot act, so the
  // mismatch is reported before a deploy rather than at first use.
  const idpUrl = state.urls?.idp ?? `https://${topology.idp?.subdomain ?? ''}.netlify.app`;
  const trusted = new Set(trustedIssuers({ idpUrl, extra: instance.whitelisted_issuers ?? [] }));

  good('topology', `${topologyPath} parses (${name})`);

  let repo = { exists: false };
  if (!instance.content_repo) {
    todo('content repo', 'not set', 'node infra/setup.mjs --set instance.content_repo=<owner>/<name>');
  } else {
    good('content repo', instance.content_repo);
    repo = await repoExists(instance.content_repo, ghRun);
    if (repo.exists) {
      good('repo on github', `${instance.content_repo} (${repo.private ? 'private' : 'public'})`);
    } else {
      todo(
        'repo on github',
        `${instance.content_repo} does not exist`,
        `gh repo create ${instance.content_repo} --public   (the token can only be scoped to an existing repo)`,
      );
    }
  }

  if (webids.length === 0) {
    todo('owner webids', 'empty — apply refuses to run', 'node infra/setup.mjs --set \'instance.owner_webids=[\"https://…/profile/card#me\"]\'');
  }

  // The four network answers are independent, so they run together.
  const orcidMissing = missingOrcid();
  const probes = await Promise.all([
    ...webids.map((webid) => checkWebId(webid, { fetchImpl })),
    orcidMissing.length > 0
      ? Promise.resolve(null)
      : checkOrcidClient({
        clientId: process.env.ORCID_CLIENT_ID,
        clientSecret: process.env.ORCID_CLIENT_SECRET,
        issuer: sandbox ? 'https://sandbox.orcid.org' : 'https://orcid.org',
      }, { fetchImpl }),
    process.env.GITHUB_TOKEN
      ? checkGithubRepo({ token: process.env.GITHUB_TOKEN, repo: instance.content_repo }, { fetchImpl })
      : Promise.resolve(null),
    netlify
      ? (async () => {
        const client = new NetlifyClient({ log: () => {} });
        const accounts = await client.accounts();
        const first = accounts?.[0];
        if (!first) throw new Error('no account on this token');
        return { name: first.name ?? first.slug ?? 'logged in' };
      })().catch((error) => ({ offline: error.message }))
      : Promise.resolve(null),
  ]);

  let cursor = 0;
  for (const webid of webids) {
    const result = probes[cursor++];
    if (!result.ok) {
      add('bad', 'owner webid', `${webid} — ${result.problems?.join('; ') ?? result.reason}`, 'fix instance.owner_webids');
      continue;
    }
    good('owner webid', `${webid} — issuer ${result.issuer ?? 'unknown'}`);

    // Compare loosely, but suggest the issuer exactly as the document resolved
    // it: that string is what the token's `iss` will be, and the services
    // compare it literally.
    if (result.issuer && !trusted.has(normalizeIssuer(result.issuer))) {
      add(
        'bad',
        'owner issuer',
        `${result.issuer} is not trusted: only ${idpUrl} (and instance.whitelisted_issuers) is, so AP and hooks will refuse this WebID`,
        `node infra/setup.mjs --set 'instance.whitelisted_issuers=["${result.issuer}"]'`,
      );
    }
  }

  const orcid = probes[cursor++];
  if (!orcid) {
    todo('orcid client', `missing ${orcidMissing.join(', ')}`, 'node infra/setup.mjs --form, then --check-orcid');
  } else if (orcid.ok) {
    good('orcid client', process.env.ORCID_CLIENT_ID ?? 'accepted');
  } else {
    add('bad', 'orcid client', orcid.reason, 'node infra/setup.mjs --check-orcid');
  }

  const github = probes[cursor++];
  if (!github) {
    todo(
      'github token',
      'GITHUB_TOKEN is empty',
      repo.exists ? 'node infra/setup.mjs --check-github' : 'create the repo first, then node infra/setup.mjs --check-github',
    );
  } else if (github.ok) {
    good('github token', `${github.repo} ${github.reason}`);
  } else if (github.missingRepo) {
    add('bad', 'github token', github.reason, `gh repo create ${instance.content_repo} --public`);
  } else {
    add('bad', 'github token', github.reason, 'node infra/setup.mjs --check-github');
  }

  const account = probes[cursor++];
  if (!account) {
    good('netlify', 'not checked (--offline)');
  } else if (account.offline) {
    todo('netlify', account.offline, 'netlify login');
  } else {
    good('netlify', account.name ?? 'logged in');
  }

  // Everything past here needs the projects to exist.
  const created = Object.keys(state.sites ?? {}).length === 4;
  if (!created) {
    todo('projects', 'not created', `node infra/apply.mjs --topology ${topologyPath}`);
    return finish({ instance: name, items });
  }
  good('projects', `4 sites (${Object.values(state.sites).map((site) => site.name).join(', ')})`);

  const urls = state.urls ?? {};
  const [idp, ldp, ap, hooks] = await Promise.all([
    urls.idp ? head(fetchImpl, `${urls.idp}/.well-known/openid-configuration`) : Promise.resolve({ status: 0 }),
    urls.ldp ? head(fetchImpl, `${urls.ldp}/`) : Promise.resolve({ status: 0 }),
    urls.ap ? head(fetchImpl, urls.ap) : Promise.resolve({ status: 0 }),
    urls.hooks ? head(fetchImpl, urls.hooks) : Promise.resolve({ status: 0 }),
  ]);

  if (idp.ok) good('idp', `${urls.idp} answers discovery`);
  else todo('idp', `no discovery document (${describe(idp)})`, 'node infra/deploy-one.mjs idp');

  // The login is only checkable once the IdP is up; before that the item would be
  // a permanent unfinished line that no command could clear.
  if (idp.ok) {
    const login = await checkLogin(
      {
        idpUrl: urls.idp,
        clientId: process.env.ORCID_CLIENT_ID ?? '',
        redirectUri: `${urls.idp}/orcid/cb`,
      },
      { fetchImpl },
    );
    if (login.ok) good('login', 'chain verified — node infra/setup.mjs --check-login to sign in');
    else todo('login', login.problems.join('; '), 'node infra/setup.mjs --check-login');
  }

  // 401 is the correct answer for a protected pod: it is running and asking for
  // a token, which is exactly what it should do.
  if (ldp.ok || ldp.status === 401) good('pod', `${urls.ldp} answers (${describe(ldp)})`);
  else todo('pod', `no answer (${describe(ldp)})`, 'node infra/deploy-one.mjs ldp');

  if (ap.status > 0 && ap.status < 500) good('ap', `${urls.ap} answers`);

  // The page names its actor; a 404 here is a discussion panel that cannot load.
  const home = actorName(name);
  if (home && urls.ap) {
    const actor = await actorStatus({ apUrl: urls.ap, name: home }, { fetchImpl });
    if (actor.exists) good('home actor', `${urls.ap}/${home}`);
    else todo('home actor', `${urls.ap}/${home} is missing (HTTP ${actor.status || 'error'})`, `node infra/apply.mjs --topology ${topologyPath} --actor`);
  }
  else todo('actor', `no answer (${describe(ap)})`, 'node infra/deploy-one.mjs ap');

  if (hooks.status > 0 && hooks.status < 500) good('hooks', `${urls.hooks} answers`);
  else todo('hooks', `no answer (${describe(hooks)})`, 'node infra/deploy-one.mjs hooks');

  return finish({ instance: name, items });
}

function describe(result) {
  if (result.status && result.status > 0) return `HTTP ${result.status}`;
  return result.error ?? 'no answer';
}

function finish(status) {
  status.next = status.items.find((item) => item.state !== 'ok') ?? null;
  return status;
}
