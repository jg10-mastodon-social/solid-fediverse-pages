// The login path, as far as it can be checked without a browser.
//
// An owner logs in with a WebID: the IdP that minted it is the issuer, and the
// services that gate on `iss` (AP, hooks) only accept the instance's own IdP and
// whatever `instance.whitelisted_issuers` names. The pod is laxer — it verifies
// any issuer and then compares the WebID to OWNER_WEBIDS — so a mismatch used to
// deploy cleanly and fail at first use. These tests pin the check that reports it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildStatus } from '../lib/status.mjs';

const WEBID = 'https://owner.example/profile/card#me';
const IDP = 'https://wf-id.netlify.app';
const dir = mkdtempSync(join(tmpdir(), 'sfp-status-'));

function rdf(body, type = 'text/turtle') {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? type : null) },
    text: async () => body,
  };
}

// A WebID document whose issuer answers discovery, and nothing else: every other
// URL 404s, so a check that reaches the network instead of the stub fails.
function fetchAs({ issuer }) {
  const calls = [];
  const impl = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href === WEBID) {
      return rdf(`<${WEBID}> <http://www.w3.org/ns/solid/terms#oidcIssuer> <${issuer}> .`);
    }
    if (href === new URL('/.well-known/openid-configuration', issuer).href) {
      return rdf(JSON.stringify({ issuer }), 'application/json');
    }
    return { ok: false, status: 404, headers: { get: () => null }, text: async () => '' };
  };
  impl.calls = calls;
  return impl;
}

let seq = 0;

function topologyFile({ issuers = '[]', name = 'status-test' } = {}) {
  seq += 1;
  const path = join(dir, `${name}-${seq}.toml`);
  writeFileSync(path, `[instance]
name = "${name}"
content_repo = "owner/content"
owner_webids = ["${WEBID}"]
whitelisted_issuers = ${issuers}

[idp]
subdomain = "wf-id"
base = "sites/idp"

[ldp]
subdomain = "wf-pod"
base = "sites/ldp"
`);
  return path;
}

async function status(options) {
  const saved = {
    ORCID_CLIENT_ID: process.env.ORCID_CLIENT_ID,
    ORCID_CLIENT_SECRET: process.env.ORCID_CLIENT_SECRET,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
  };
  delete process.env.ORCID_CLIENT_ID;
  delete process.env.ORCID_CLIENT_SECRET;
  delete process.env.GITHUB_TOKEN;
  try {
    return await buildStatus({ netlify: false, ...options });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const item = (result, label) => result.items.find((entry) => entry.label === label);

test('an owner WebID minted by this instance IdP passes both checks', async () => {
  const fetchImpl = fetchAs({ issuer: IDP });
  const result = await status({ topologyPath: topologyFile(), fetchImpl });

  assert.equal(item(result, 'owner webid').state, 'ok');
  assert.equal(item(result, 'owner issuer'), undefined, 'no trust warning');
  assert.ok(fetchImpl.calls.includes(WEBID), 'the WebID was fetched, not assumed');
});

test('an owner WebID from another IdP is reported with the one-line fix', async () => {
  const result = await status({
    topologyPath: topologyFile(),
    fetchImpl: fetchAs({ issuer: 'https://pod.example' }),
  });

  const issuer = item(result, 'owner issuer');
  assert.equal(issuer.state, 'bad');
  assert.match(issuer.detail, /https:\/\/pod\.example is not trusted/);
  assert.match(issuer.fix, /instance\.whitelisted_issuers=\["https:\/\/pod\.example"\]/);
});

test('naming that issuer clears the warning, trailing slash and all', async () => {
  const result = await status({
    topologyPath: topologyFile({ issuers: '["https://pod.example/"]' }),
    fetchImpl: fetchAs({ issuer: 'https://pod.example' }),
  });

  assert.equal(item(result, 'owner issuer'), undefined);
  assert.equal(item(result, 'owner webid').state, 'ok');
});

test('the fix suggests the issuer exactly as the document resolved it', async () => {
  const result = await status({
    topologyPath: topologyFile(),
    fetchImpl: fetchAs({ issuer: 'https://pod.example/' }),
  });

  assert.match(item(result, 'owner issuer').fix, /whitelisted_issuers=\["https:\/\/pod\.example\/"\]/);
});

test('the first unfinished line is the next command', async () => {
  const result = await status({
    topologyPath: topologyFile({ issuers: '["https://pod.example"]' }),
    fetchImpl: fetchAs({ issuer: 'https://pod.example' }),
  });

  const unfinished = result.items.find((entry) => entry.state !== 'ok');
  assert.equal(result.next, unfinished);
  assert.match(result.next.fix, /\S/);
});

test('a missing topology is one line, not a stack trace', async () => {
  const result = await status({ topologyPath: join(dir, 'nope.toml') });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].state, 'todo');
  assert.match(result.items[0].fix, /node infra\/setup\.mjs/);
});
