import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultContentRepo, defaultSubdomain, slug } from '../lib/instance-defaults.mjs';

test('instance names survive the netlify.app alphabet', () => {
  assert.equal(slug('Water Futures!'), 'waterfutures');
  assert.equal(slug('  '), '');
  assert.equal(slug('a-b_c.d'), 'abcd');
});

test('subdomains follow the instance name', () => {
  assert.equal(defaultSubdomain('water-futures', 'idp'), 'waterfutures-id');
  assert.equal(defaultSubdomain('water-futures', 'ldp'), 'waterfutures-pod');
  assert.equal(defaultSubdomain('water-futures', 'ap'), 'waterfutures-social');
  assert.equal(defaultSubdomain('water-futures', 'hooks'), 'waterfutures-hooks');
  assert.equal(defaultSubdomain('', 'idp'), '');
});

test('the content repo follows the GitHub login, and is not guessed without one', () => {
  assert.equal(defaultContentRepo('water-futures', 'jg10'), 'jg10/waterfutures-content');
  assert.equal(defaultContentRepo('water-futures', ''), '', 'owner/name needs an owner');
  assert.equal(defaultContentRepo('', 'jg10'), '');
});
