import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { accessTokenHash, dpopKey, dpopProof } from '../lib/login-check.mjs';
import { commitExists, contentPath, draftBranch, draftPath, putPage } from '../lib/smoke.mjs';

const LDP = 'https://wf-pod.netlify.app';

test('a write goes to the draft namespace and the page-named branch', () => {
  assert.equal(draftPath('smoke-abc'), '/smoke-abc/history/draft/index.html');
  assert.equal(contentPath('smoke-abc'), 'smoke-abc/index.html');
  assert.equal(draftBranch('smoke-abc'), 'smoke-abc-draft');
});

test('a DPoP proof for a resource names the token it belongs to', () => {
  const key = dpopKey();
  const token = 'an-access-token';
  const proof = dpopProof({ key, htu: `${LDP}/smoke/index.html`, htm: 'PUT', ath: accessTokenHash(token) });
  const payload = JSON.parse(Buffer.from(proof.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(payload.htm, 'PUT');
  assert.equal(payload.htu, `${LDP}/smoke/index.html`);
  assert.equal(payload.ath, createHash('sha256').update(token).digest('base64url'));
});

test('putPage sends the token and a bound proof, and accepts a 2xx', async () => {
  const key = dpopKey();
  let seen;
  const result = await putPage(
    { ldpUrl: LDP, token: 'tok', key, path: draftPath('smoke-1'), body: '<h1>x</h1>', contentType: 'text/html' },
    {
      fetchImpl: async (url, init) => {
        seen = { url: String(url), init };
        return { status: 201, ok: true, text: async () => '' };
      },
    },
  );

  assert.equal(result.ok, true);
  assert.equal(result.status, 201);
  assert.equal(seen.url, `${LDP}/smoke-1/history/draft/index.html`);
  assert.equal(seen.init.method, 'PUT');
  assert.equal(seen.init.headers.authorization, 'DPoP tok');
  const proof = JSON.parse(Buffer.from(seen.init.headers.dpop.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(proof.htu, `${LDP}/smoke-1/history/draft/index.html`);
  assert.ok(proof.ath);
});

test('a refused write is reported with the status and body', async () => {
  const key = dpopKey();
  const result = await putPage(
    { ldpUrl: LDP, token: 'tok', key, path: draftPath('x'), body: 'x' },
    { fetchImpl: async () => ({ status: 403, ok: false, text: async () => 'Forbidden' }) },
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.match(result.body, /Forbidden/);
});

test('the commit check looks for the file on the draft branch', async () => {
  const seen = [];
  const ok = await commitExists(
    { repo: 'jg10/content', branch: 'smoke-1-draft', path: '/smoke-1/index.html', token: 'ghp_x' },
    { fetchImpl: async (url) => { seen.push(String(url)); return { status: 200 }; } },
  );
  assert.equal(ok.ok, true);
  assert.equal(
    seen[0],
    'https://api.github.com/repos/jg10/content/contents/smoke-1/index.html?ref=smoke-1-draft',
  );
});
