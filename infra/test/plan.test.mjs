import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, planProblems, predictedUrls } from '../lib/plan.mjs';
import { ensureSecrets } from '../lib/state.mjs';

const topology = {
  instance: {
    name: 'wf',
    content_repo: 'jg10/wf-content',
    content_branch: 'main',
    team: 'example',
    owner_webids: ['https://wf-id.netlify.app/profile/0000-0002#me'],
    installation_id: '12345',
  },
  idp: { subdomain: 'wf-id', base: 'sites/idp', orcid_client_id: 'env:ORCID_CLIENT_ID', orcid_client_secret: 'env:ORCID_CLIENT_SECRET' },
  ldp: { subdomain: 'wf-pod', base: 'sites/ldp' },
  ap: { subdomain: 'wf-social', base: 'sites/ap' },
  hooks: { subdomain: 'wf-hooks', base: 'sites/hooks' },
};

function plan(overrides = {}) {
  const { secrets } = ensureSecrets();
  const urls = predictedUrls(topology);
  const env = { ORCID_CLIENT_ID: 'APP-1', ORCID_CLIENT_SECRET: 's3cret' };
  return buildPlan({ topology: { ...topology, ...overrides }, urls, secrets, environment: env });
}

test('origins come from the subdomains', () => {
  const built = plan();
  assert.deepEqual(built.urls, {
    idp: 'https://wf-id.netlify.app',
    ldp: 'https://wf-pod.netlify.app',
    ap: 'https://wf-social.netlify.app',
    hooks: 'https://wf-hooks.netlify.app',
  });
  assert.deepEqual(built.projects.map((p) => p.key), ['idp', 'ldp', 'ap', 'hooks']);
});

test('environment mirrors the dependency order: idp -> ldp -> ap -> hooks', () => {
  const built = plan();
  const env = Object.fromEntries(built.projects.map((p) => [p.key, Object.fromEntries(p.env.map((i) => [i.key, i.value]))]));

  assert.equal(env.idp.ISSUER, 'https://wf-id.netlify.app');
  assert.equal(env.idp.ORCID_CLIENT_ID, 'APP-1', 'env: references read the environment');
  assert.equal(env.ldp.GITHUB_REPO, 'jg10/wf-content');
  assert.equal(env.ap.SOLID_STORAGE_BASE_URL, 'https://wf-pod.netlify.app/');
  assert.equal(env.ap.WHITELISTED_ISSUERS, 'https://wf-id.netlify.app');
  assert.equal(env.hooks.WEBHOOK_CONFIG_URL, 'https://wf-pod.netlify.app/settings/webhooks.ttl');
  assert.equal(env.hooks.WHITELISTED_ISSUERS, 'https://wf-id.netlify.app');
});

test('owner webids are joined for the LDP write allowlist', () => {
  const built = plan({
    instance: { ...topology.instance, owner_webids: ['https://a/#me', 'https://b/#me'] },
  });
  const ldp = built.projects.find((p) => p.key === 'ldp');
  assert.equal(Object.fromEntries(ldp.env.map((i) => [i.key, i.value])).OWNER_WEBIDS, 'https://a/#me,https://b/#me');
});

test('secrets are marked, not inlined twice', () => {
  const built = plan();
  const idp = built.projects.find((p) => p.key === 'idp');
  const jwks = idp.env.find((i) => i.key === 'JWKS');
  assert.equal(jwks.secret, true);
  assert.ok(jwks.value.includes('"kid"'), 'generated JWK carries a kid');
  const ap = built.projects.find((p) => p.key === 'ap');
  assert.ok(ap.env.find((i) => i.key === 'ACTOR_KEY_ENCRYPTION_KEY').secret);
});

test('an empty write allowlist and a missing installation id are hard problems', () => {
  const built = plan({ instance: { ...topology.instance, owner_webids: [], installation_id: '' } });
  const problems = planProblems({ topology: { ...topology, instance: { ...topology.instance, owner_webids: [], installation_id: '' } }, plan: built });
  assert.ok(problems.some((p) => /owner_webids is empty/.test(p)));
  assert.ok(problems.some((p) => /installation_id is empty/.test(p)));
});

test('a complete topology has no problems', () => {
  assert.deepEqual(planProblems({ topology, plan: plan() }), []);
});

test('build settings name the base directory, not the repo', () => {
  const built = plan();
  for (const project of built.projects) {
    assert.equal(project.repo.base, project.base);
    assert.equal(project.repo.dir, 'public');
    assert.equal(project.repo.functions_dir, 'netlify/functions');
    assert.equal(project.repo.repo_path, 'jg10/wf-content');
  }
});
