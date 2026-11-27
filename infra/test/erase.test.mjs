import test from 'node:test';
import assert from 'node:assert/strict';
import { eraseCaveats, erasePlan, parseRepo, sameRepo, scaffoldBelongs } from '../lib/erase.mjs';

test('parses the three ways a repo is written', () => {
  assert.equal(parseRepo('https://github.com/jg10/wf-content'), 'jg10/wf-content');
  assert.equal(parseRepo('https://github.com/jg10/wf-content.git'), 'jg10/wf-content');
  assert.equal(parseRepo('https://github.com/jg10/wf-content/'), 'jg10/wf-content');
  assert.equal(parseRepo('git@github.com:jg10/wf-content.git'), 'jg10/wf-content');
  assert.equal(parseRepo('jg10/wf-content'), 'jg10/wf-content');
});

test('refuses anything that is not a repo', () => {
  for (const value of ['', null, undefined, 'wf-content', 'https://gitlab.com/a/b', '../somewhere']) {
    assert.equal(parseRepo(value), null, String(value));
  }
});

test('repo comparison ignores the form and the case', () => {
  assert.equal(sameRepo('git@github.com:JG10/WF-content.git', 'jg10/wf-content'), true);
  assert.equal(sameRepo('https://github.com/jg10/other', 'jg10/wf-content'), false);
  assert.equal(sameRepo('', 'jg10/wf-content'), false);
});

test('a directory belongs to the instance only if its origin says so', () => {
  const repo = 'jg10/water-futures-content';
  assert.equal(scaffoldBelongs({ origin: 'https://github.com/jg10/water-futures-content.git', repo }), true);
  assert.equal(scaffoldBelongs({ origin: '', repo }), false, 'no origin, no delete');
  assert.equal(scaffoldBelongs({ origin: 'https://github.com/jg10/something-else', repo }), false);
});

test('the plan names the repo only when it is going to be deleted', () => {
  const sites = { idp: { name: 'wf-id', id: '1' } };
  const plain = erasePlan({ sites, repo: 'jg10/c', purgeRepo: false, purgeDir: null, purgeState: false, purgeSecrets: false });
  assert.equal(plain.some((line) => /github/.test(line)), false);

  const erasing = erasePlan({
    sites,
    repo: 'jg10/c',
    purgeRepo: true,
    purgeDir: '/home/x/content',
    purgeState: true,
    purgeSecrets: true,
  });
  assert.deepEqual(erasing, [
    'netlify  idp    wf-id (1)',
    'github   jg10/c — the repo and every branch in it, drafts included',
    'local    /home/x/content',
    'state    deleted',
  ]);
});

test('the caveats match what was actually erased', () => {
  const priv = eraseCaveats({ repo: 'jg10/c', isPrivate: true }).join('\n');
  assert.match(priv, /90 days/);
  assert.match(priv, /forks/);
  assert.equal(/GH Archive/.test(priv), false, 'a repo that was never public is not in GH Archive');

  const pub = eraseCaveats({ repo: 'jg10/c', isPrivate: false }).join('\n');
  assert.match(pub, /GH Archive/);
});
