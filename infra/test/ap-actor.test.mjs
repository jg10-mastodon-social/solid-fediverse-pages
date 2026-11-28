import test from 'node:test';
import assert from 'node:assert/strict';
import { actorName, actorStatus, createActor } from '../lib/ap-actor.mjs';
import { dpopKey } from '../lib/login-check.mjs';

test('an instance name becomes a valid actor name', () => {
  assert.equal(actorName('water-futures'), 'water-futures');
  assert.equal(actorName('Water Futures!'), 'water-futures');
  assert.equal(actorName('  '), null);
  assert.equal(actorName('admin'), null, 'reserved by the AP service');
  // The service compares names exactly, so a sanitised form of a reserved name is
  // a different name and is allowed.
  assert.equal(actorName('index.html'), 'index-html');
});

test('actor status is a GET of the actor, with the AS2 accept header', async () => {
  const seen = [];
  const exists = await actorStatus(
    { apUrl: 'https://wf-social.netlify.app', name: 'wf' },
    { fetchImpl: async (url, init) => { seen.push([String(url), init.headers.accept]); return { ok: true, status: 200 }; } },
  );
  assert.equal(exists.exists, true);
  assert.deepEqual(seen[0], ['https://wf-social.netlify.app/wf', 'application/activity+json']);
});

test('a missing actor is not an error', async () => {
  const result = await actorStatus(
    { apUrl: 'https://wf-social.netlify.app', name: 'wf' },
    { fetchImpl: async () => ({ ok: false, status: 404 }) },
  );
  assert.equal(result.exists, false);
  assert.equal(result.status, 404);
});

test('creating an actor posts the name with a bound DPoP proof', async () => {
  let seen;
  const key = dpopKey();
  const result = await createActor(
    { apUrl: 'https://wf-social.netlify.app', name: 'wf', token: 'tok', key },
    { fetchImpl: async (url, init) => { seen = { url: String(url), init }; return { ok: true, status: 200, text: async () => '{"name":"wf"}' }; } },
  );
  assert.equal(result.ok, true);
  assert.equal(seen.url, 'https://wf-social.netlify.app/admin/actors');
  assert.equal(JSON.parse(seen.init.body).name, 'wf');
  assert.equal(seen.init.headers.authorization, 'DPoP tok');
  const proof = JSON.parse(Buffer.from(seen.init.headers.dpop.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(proof.htm, 'POST');
  assert.equal(proof.htu, 'https://wf-social.netlify.app/admin/actors');
  assert.ok(proof.ath);
});

test('a refused creation is reported, not thrown', async () => {
  const result = await createActor(
    { apUrl: 'https://wf-social.netlify.app', name: 'wf', token: 'tok', key: dpopKey() },
    { fetchImpl: async () => ({ ok: false, status: 403, text: async () => 'Forbidden' }) },
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
});
