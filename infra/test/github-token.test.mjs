import test from 'node:test';
import assert from 'node:assert/strict';
import { checkGithubRepo, tokenInstructions, tokenUrl } from '../lib/github-token.mjs';

function response(body, { status = 200, expiry = null } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => (name.toLowerCase() === 'github-authentication-token-expiration' ? expiry : null),
    },
    json: async () => body,
  };
}

test('a token with write access to a private repo passes and reports its expiry', async () => {
  const result = await checkGithubRepo(
    { token: 'ghp_x', repo: 'jg10/wf-content' },
    {
      fetchImpl: async () =>
        response(
          { full_name: 'jg10/wf-content', private: true, permissions: { push: true } },
          { expiry: '2027-02-01 12:00:00 UTC' },
        ),
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.private, true);
  assert.equal(result.expires, '2027-02-01 12:00:00 UTC');
  assert.match(result.reason, /private/);
});

test('a read-only token fails: the LDP commits drafts', async () => {
  const result = await checkGithubRepo(
    { token: 'ghp_x', repo: 'jg10/wf-content' },
    { fetchImpl: async () => response({ full_name: 'jg10/wf-content', permissions: { push: false } }) },
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /read but not write/);
});

test('401 and 404 say different things', async () => {
  const bad = await checkGithubRepo(
    { token: 'nope', repo: 'jg10/wf-content' },
    { fetchImpl: async () => response({}, { status: 401 }) },
  );
  assert.match(bad.reason, /rejected the token/);

  const invisible = await checkGithubRepo(
    { token: 'ghp_x', repo: 'jg10/wf-content' },
    { fetchImpl: async () => response({}, { status: 404 }) },
  );
  assert.match(invisible.reason, /not visible to this token/);
});

test('an unreachable API is a failure, not a crash', async () => {
  const result = await checkGithubRepo(
    { token: 'ghp_x', repo: 'jg10/wf-content' },
    { fetchImpl: async () => { throw new Error('offline'); } },
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /offline/);
});

test('a missing token or a repo that is not owner/name fails early, without a request', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return response({}); };
  assert.equal((await checkGithubRepo({ token: '', repo: 'jg10/wf-content' }, { fetchImpl })).ok, false);
  assert.equal((await checkGithubRepo({ token: 'ghp_x', repo: 'wf-content' }, { fetchImpl })).ok, false);
  assert.equal(called, false);
});

test('the token link prefills the fields GitHub allows', () => {
  const url = new URL(tokenUrl({ repo: 'jg10-mastodon-social/wf-content', instance: 'water-futures' }));
  assert.equal(url.origin + url.pathname, 'https://github.com/settings/personal-access-tokens/new');
  assert.equal(url.searchParams.get('name'), 'water-futures ldp');
  assert.equal(url.searchParams.get('target_name'), 'jg10-mastodon-social');
  assert.equal(url.searchParams.get('expires_in'), '90');
  assert.equal(url.searchParams.get('contents'), 'write');
  assert.match(url.searchParams.get('description'), /read and write/);
});

test('the token link survives a repo with no owner and no instance name', () => {
  const url = new URL(tokenUrl({ repo: '' }));
  assert.equal(url.searchParams.has('target_name'), false);
  assert.equal(url.searchParams.get('name'), 'ldp');
});

test('the instructions carry the prefilled link, the repo choice and the check', () => {
  const text = tokenInstructions({ repo: 'jg10/wf-content', instance: 'wf' }).join('\n');
  assert.match(text, /personal-access-tokens\/new\?/);
  assert.match(text, /name=wf\+ldp/);
  assert.match(text, /Only select repositories" → jg10\/wf-content/);
  assert.match(text, /Contents: read and write/);
  assert.match(text, /--check-github/);
});
