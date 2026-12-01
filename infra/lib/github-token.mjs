// The LDP's GitHub credential: how to make one, and whether the one you have
// works.
//
// A token is never created by this tooling. GitHub only mints user tokens from a
// browser consent flow, so the token is a secret that arrives out of band: the
// environment, or infra/local.env. What apply and doctor can do is prove, in one
// request, that the token in hand is valid, actually sees the content repo, and
// still has write access — the three ways this breaks in practice.

// The token form accepts prefill through query parameters: name, description,
// target owner, expiry in days, and per-permission values. Repository selection
// is the one field it cannot prefill, so that stays a single manual choice.
// https://docs.github.com/en/enterprise-cloud@latest/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
import { LOCAL_ENV_PATH } from './local-env.mjs';

export function tokenUrl({ repo = '', instance = '' } = {}) {
  const [owner] = String(repo).split('/');
  const params = new URLSearchParams();
  params.set('name', instance ? `${instance} ldp` : 'ldp');
  params.set('description', 'Contents read and write on the content repo');
  if (owner) params.set('target_name', owner);
  params.set('expires_in', '90');
  params.set('contents', 'write');
  return `https://github.com/settings/personal-access-tokens/new?${params.toString()}`;
}

export function tokenInstructions({ repo = '<owner>/<repo>', instance = '' } = {}) {
  return [
    'GitHub token for the LDP',
    '',
    `The LDP reads ${repo} and commits drafts through the GitHub API, so it needs`,
    'a token with Contents: read and write. Drafts are branches, so a public repo',
    'shows them before they are merged — private avoids that, at no cost to reads.',
    '',
    'Open this — the name, expiry and permission are already filled in:',
    '',
    `  ${tokenUrl({ repo, instance })}`,
    '',
    `1. Repository access: "Only select repositories" → ${repo}`,
    '   (if it is not in the list, the repo does not exist yet: a fine-grained',
    `   token can only be scoped to an existing repo — create it first: gh repo create ${repo} --public)`,
    `2. Generate token, then put it in ${LOCAL_ENV_PATH}`,
    '   as GITHUB_TOKEN=… (or export GITHUB_TOKEN)',
    '',
    'Then: node infra/setup.mjs --check-github',
    '',
    'A GitHub App is the alternative at scale: the app key is the only secret, and',
    'the credential is a one-hour installation token minted per run. It needs JWT',
    'signing inside the function, which is more moving parts than one repo is worth.',
  ];
}

const READ_ONLY =
  'the token can read but not write: the LDP commits drafts, so it needs Contents: read and write';

function headers(token) {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'user-agent': 'solid-fediverse-pages',
  };
}

// `permissions.push` on the repo is the *user's* right, not the token's grant. A
// fine-grained PAT scoped to Contents: read still reports push=true and then
// fails on the first ref with 403 "Resource not accessible by personal access
// token" — a green check over a pod that cannot publish. The only honest test is
// a write, and a blob is the cheapest one that leaves nothing behind: it is
// unreferenced, so it never appears in a listing, a branch or a commit the way a
// probe ref would if cleanup failed.
async function writeProbe({ token, repo, api, fetchImpl, timeoutMs }) {
  try {
    const response = await fetchImpl(`${api}/repos/${repo}/git/blobs`, {
      method: 'POST',
      headers: { ...headers(token), 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'write probe\n', encoding: 'utf-8' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return { ok: true };
    // 403 is a fine-grained token without Contents: write; 404 is a classic token
    // without the repo scope, which GitHub hides rather than refuses.
    if (response.status === 403 || response.status === 404) {
      return { ok: false, reason: `${READ_ONLY} (POST /git/blobs → ${response.status})` };
    }
    if (response.status === 401) return { ok: false, reason: 'GitHub rejected the token (401)' };
    return { ok: false, reason: `could not confirm write access: POST /git/blobs → HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, reason: `could not reach ${api}: ${error.message}` };
  }
}

// Two requests answer: is the token alive and does it see this repo, may it
// write, and when does it expire. The expiry header is only sent for tokens that
// expire, so its absence means "no expiry", not "unknown".
export async function checkGithubRepo(
  { token, repo, api = 'https://api.github.com' },
  { fetchImpl = fetch, timeoutMs = 15000 } = {},
) {
  if (!token) return { ok: false, reason: 'no token' };
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo ?? '')) return { ok: false, reason: `repo is not owner/name: ${repo}` };

  try {
    const response = await fetchImpl(`${api}/repos/${repo}`, {
      headers: headers(token),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status === 401) return { ok: false, reason: 'GitHub rejected the token (401)' };
    if (response.status === 404) {
      return {
        ok: false,
        reason: `${repo} is not visible to this token (404: it does not exist yet, the name is wrong, or the token is scoped elsewhere)`,
        missingRepo: true,
      };
    }
    if (!response.ok) return { ok: false, reason: `unexpected response: HTTP ${response.status}` };

    const body = await response.json();
    const expires = response.headers.get('github-authentication-token-expiration');
    const userCanPush = body.permissions?.push === true;

    // A read-only token is not a warning: publishing needs commits, so it cannot
    // serve drafts and the pod would fail on the first write. Ask the API what it
    // will accept, rather than what the account is allowed to do.
    const probe = userCanPush
      ? await writeProbe({ token, repo, api, fetchImpl, timeoutMs })
      : { ok: false, reason: READ_ONLY };

    return {
      ok: probe.ok,
      repo: body.full_name,
      private: body.private === true,
      canPush: probe.ok,
      writeProbe: probe.ok,
      expires: expires || null,
      reason: probe.ok
        ? `ok (${body.private ? 'private' : 'public'}${expires ? `, expires ${expires}` : ', no expiry'})`
        : probe.reason,
    };
  } catch (error) {
    return { ok: false, reason: `could not reach ${api}: ${error.message}` };
  }
}
