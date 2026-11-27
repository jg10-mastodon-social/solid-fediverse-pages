import test from 'node:test';
import assert from 'node:assert/strict';
import { ENV_CONTEXTS, envEntry } from '../lib/netlify.mjs';

test('a plain variable uses the all-contexts shorthand', () => {
  assert.deepEqual(envEntry({ key: 'ISSUER', value: 'https://id' }), {
    key: 'ISSUER',
    values: [{ value: 'https://id', context: 'all' }],
  });
});

test('a secret gets explicit contexts, because "all" is rejected', () => {
  const entry = envEntry({ key: 'ORCID_CLIENT_SECRET', value: 's3cret', secret: true });
  assert.equal(entry.is_secret, true);
  assert.deepEqual(entry.values.map((item) => item.context), ENV_CONTEXTS);
  assert.equal(entry.values.every((item) => item.value === 's3cret'), true);
  assert.equal(entry.values.some((item) => item.context === 'all'), false);
});

test('a secret never asks for post_processing, which Netlify refuses', () => {
  const entry = envEntry({ key: 'JWKS', value: '{}', secret: true });
  assert.deepEqual(entry.scopes, ['builds', 'functions', 'runtime']);
  assert.equal(entry.scopes.includes('post_processing'), false);
});
