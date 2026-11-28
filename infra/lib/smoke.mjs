// The write half of an end-to-end test.
//
// Everything up to here proves the pod reads: the container lists, a page comes
// back, the actor answers. A write is the part that exercises auth at all — a
// DPoP-bound token from this instance's IdP, a WebID the ACL accepts, and a
// commit on GitHub. Those are three different systems, and each can fail on its
// own, so each is checked separately.

import { accessTokenHash, dpopKey, dpopProof } from './login-check.mjs';

const TIMEOUT = 20000;

export function newKey() {
  return dpopKey();
}

function proofFor({ key, url, method, token }) {
  return dpopProof({ key, htu: url, htm: method, ath: accessTokenHash(token) });
}

export async function putPage({ ldpUrl, token, key, path, body, contentType = 'text/plain' }, { fetchImpl = fetch } = {}) {
  const url = `${ldpUrl.replace(/\/+$/u, '')}${path}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'PUT',
      headers: {
        authorization: `DPoP ${token}`,
        dpop: proofFor({ key, url, method: 'PUT', token }),
        'content-type': contentType,
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (error) {
    return { ok: false, status: 0, url, body: error.message };
  }
  const text = await response.text().catch(() => '');
  return { ok: response.status >= 200 && response.status < 300, status: response.status, url, body: text };
}

// The pod commits writes to <page>-draft, so the branch name is derived from the
// path rather than guessed at: /smoke-123/index.html → smoke-123-draft.
export function draftBranch(path) {
  const page = String(path).replace(/^\/+/u, '').split('/')[0];
  return page ? `${page}-draft` : 'draft';
}

// GitHub's contents endpoint answers 200 with the file, 404 without it. The
// commit is the proof the write reached storage, independent of what the pod
// said about the request.
export async function commitExists({ repo, branch, path, token, api = 'https://api.github.com' }, { fetchImpl = fetch } = {}) {
  const clean = String(path).replace(/^\/+/u, '');
  const url = `${api}/repos/${repo}/contents/${clean}?ref=${encodeURIComponent(branch)}`;
  try {
    const response = await fetchImpl(url, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'user-agent': 'solid-fediverse-pages',
      },
      signal: AbortSignal.timeout(TIMEOUT),
    });
    return { ok: response.status === 200, status: response.status };
  } catch (error) {
    return { ok: false, status: 0, reason: error.message };
  }
}
