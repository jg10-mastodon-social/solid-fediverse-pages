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

// One request answers: is the token alive, does it see this repo, can it write,
// and when does it expire. The expiry header is only sent for tokens that
// expire, so its absence means "no expiry", not "unknown".
export async function checkGithubRepo(
  { token, repo, api = 'https://api.github.com' },
  { fetchImpl = fetch, timeoutMs = 15000 } = {},
) {
  if (!token) return { ok: false, reason: 'no token' };
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo ?? '')) return { ok: false, reason: `repo is not owner/name: ${repo}` };

  try {
    const response = await fetchImpl(`${api}/repos/${repo}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'user-agent': 'solid-fediverse-pages',
      },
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
    const canPush = body.permissions?.push === true;

    // A read-only token is not a warning: publishing needs commits, so it cannot
    // serve drafts and the pod would fail on the first write.
    return {
      ok: canPush,
      repo: body.full_name,
      private: body.private === true,
      canPush,
      expires: expires || null,
      reason: canPush
        ? `ok (${body.private ? 'private' : 'public'}${expires ? `, expires ${expires}` : ', no expiry'})`
        : 'the token can read but not write: the LDP commits drafts, so it needs Contents: read and write',
    };
  } catch (error) {
    return { ok: false, reason: `could not reach ${api}: ${error.message}` };
  }
}
