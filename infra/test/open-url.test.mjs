import test from 'node:test';
import assert from 'node:assert/strict';
import { openUrl } from '../lib/open-url.mjs';

function runner(responses) {
  const tried = [];
  const run = (cmd, args, options, callback) => {
    tried.push(cmd);
    const outcome = responses[cmd];
    setImmediate(() => callback(outcome ? new Error(outcome) : null));
  };
  run.tried = tried;
  return run;
}

test('opens with the first launcher that exists', async () => {
  const run = runner({ 'termux-open-url': undefined });
  const result = await openUrl('https://orcid.org/oauth/authorize?client_id=APP-1', { run });
  assert.deepEqual(result, { ok: true, via: 'termux-open-url' });
  assert.deepEqual(run.tried, ['termux-open-url']);
});

test('falls through a missing launcher to the next one', async () => {
  const run = runner({
    'termux-open-url': 'spawn termux-open-url ENOENT',
    'xdg-open': undefined,
  });
  const result = await openUrl('https://example.org/', { run });
  assert.deepEqual(result, { ok: true, via: 'xdg-open' });
  assert.deepEqual(run.tried, ['termux-open-url', 'xdg-open']);
});

test('a launcher that exists but fails is reported, not skipped', async () => {
  const run = runner({ 'termux-open-url': 'exit code 1' });
  const result = await openUrl('https://example.org/', { run });
  assert.equal(result.ok, false);
  assert.equal(result.via, 'termux-open-url');
  assert.match(result.reason, /exit code 1/);
});

test('no launcher at all says so', async () => {
  const missing = 'not found';
  const run = runner({
    'termux-open-url': missing,
    'xdg-open': missing,
    open: missing,
    am: missing,
  });
  const result = await openUrl('https://example.org/', { run });
  assert.equal(result.ok, false);
  assert.match(result.reason, /no launcher found/);
  assert.equal(run.tried.length, 4);
});

test('refuses anything that is not http(s) and launches nothing', async () => {
  const run = runner({});
  const result = await openUrl('file:///etc/passwd', { run });
  assert.equal(result.ok, false);
  assert.deepEqual(run.tried, []);
});
