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

// Writes go to the draft namespace: `<page>/history/draft/<doc>`. A PUT to the
// page path itself is a 405 — that endpoint is reads only, and the draft branch is
// where an unpublished change belongs.
export function draftPath(page, doc = 'index.html') {
  return `/${page}/history/draft/${doc}`;
}

export function contentPath(page, doc = 'index.html') {
  return `${page}/${doc}`;
}

export function draftBranch(page) {
  return `${page}-draft`;
}

// An authenticated read. The pod's root answers 401 without a token, so a 200
// here is the token being accepted: issuer, WebID, and the DPoP binding.
export async function fetchAuthenticated({ ldpUrl, token, key, path = '/' }, { fetchImpl = fetch } = {}) {
  const url = `${ldpUrl.replace(/\/+$/u, '')}${path}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        authorization: `DPoP ${token}`,
        dpop: proofFor({ key, url, method: 'GET', token }),
        accept: 'text/turtle, application/ld+json;q=0.9, */*;q=0.1',
      },
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (error) {
    return { ok: false, status: 0, url, body: error.message };
  }
  const text = await response.text().catch(() => '');
  return { ok: response.ok, status: response.status, url, body: text, headers: response.headers };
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

// The pod bootstraps its ACL once, from OWNER_WEBIDS as they were at the first
// request. An owner added later is in the environment but not in the stored
// policy — except that an owner may always write ACLs, which is the way back in.
export function aclTurtle(owners) {
  const agents = owners.map((webid) => `    acl:agent <${webid}> ;`).join('\n');
  return `@prefix acl: <http://www.w3.org/ns/auth/acl#> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .

<#owners> a acl:Authorization ;
${agents}
    acl:accessTo <./> ;
    acl:default <./> ;
    acl:mode acl:Read, acl:Write, acl:Control .

<#public> a acl:Authorization ;
    acl:agentClass foaf:Agent ;
    acl:accessTo <./> ;
    acl:default <./> ;
    acl:mode acl:Read .
`;
}

export async function putAcl({ ldpUrl, token, key, owners }, { fetchImpl = fetch } = {}) {
  return putPage(
    { ldpUrl, token, key, path: '/.acl', body: aclTurtle(owners), contentType: 'text/turtle' },
    { fetchImpl },
  );
}
