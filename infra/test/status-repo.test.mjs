// The content repo has to exist before the token can be scoped to it, and that
// ordering is the difference between a link that works and a token form with an
// empty repository picker.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildStatus } from '../lib/status.mjs';

const dir = mkdtempSync(join(tmpdir(), 'sfp-repo-'));

function topologyFile() {
  const path = join(dir, 'repo.toml');
  writeFileSync(path, `[instance]
name = "status-repo-test"
content_repo = "owner/content"
owner_webids = []

[idp]
subdomain = "wf-id"
base = "sites/idp"
`);
  return path;
}

const offline = async () => ({ ok: false, status: 404, headers: { get: () => null }, text: async () => '' });

const item = (result, label) => result.items.find((entry) => entry.label === label);

test('an existing private repo is reported, and the token check comes next', async () => {
  const result = await buildStatus({
    topologyPath: topologyFile(),
    netlify: false,
    fetchImpl: offline,
    ghRun: async () => 'true\n',
  });

  assert.equal(item(result, 'repo on github').state, 'ok');
  assert.match(item(result, 'repo on github').detail, /private/);
  assert.match(item(result, 'github token').fix, /--check-github/);
});

test('a missing repo stops before the token, and says why', async () => {
  const result = await buildStatus({
    topologyPath: topologyFile(),
    netlify: false,
    fetchImpl: offline,
    ghRun: async () => { throw new Error('HTTP 404'); },
  });

  const repo = item(result, 'repo on github');
  assert.equal(repo.state, 'todo');
  assert.match(repo.fix, /gh repo create owner\/content --private/);
  assert.match(repo.fix, /only be scoped to an existing repo/);
  assert.match(item(result, 'github token').fix, /create the repo first/);
});

test('the missing repo is the first thing to do', async () => {
  const result = await buildStatus({
    topologyPath: topologyFile(),
    netlify: false,
    fetchImpl: offline,
    ghRun: async () => { throw new Error('HTTP 404'); },
  });
  assert.equal(result.next.label, 'repo on github');
});
