import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { edgeFunctionsProblem, hasEdgeFunctions } from '../lib/deploy.mjs';
import { repoRoot } from '../lib/netlify.mjs';

const site = (key, deployVia = 'native') => ({ key, base: `sites/${key}`, deployVia });

test('edge functions are found in the vendored sites that have them', () => {
  assert.equal(hasEdgeFunctions(join(repoRoot, 'sites/ap')), true);
  assert.equal(hasEdgeFunctions(join(repoRoot, 'sites/ldp')), false);
});

test('proot is never a problem: it bundles in the container', () => {
  assert.equal(edgeFunctionsProblem(site('ap', 'proot')), null);
});

test('a site with no edge functions is never a problem', () => {
  assert.equal(edgeFunctionsProblem(site('ldp')), null);
});

// The guard exists because a deploy that uploads without its edge routes reads as
// success. It must not fire where the native path can bundle them itself, which
// is any platform with a Deno build — otherwise it turns "use proot" into "this
// stack only deploys on Android".
test('a native deploy of sites/ap is refused only where Deno cannot run', () => {
  const problem = edgeFunctionsProblem(site('ap'));
  if (process.platform === 'android') {
    assert.match(problem ?? '', /no Deno/);
  } else {
    assert.equal(problem, null, 'the native path bundles them with netlify build --offline');
  }
});
