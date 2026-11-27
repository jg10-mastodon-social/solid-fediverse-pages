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
  assert.equal(result.ok, true);
  assert.equal(result.via, 'termux-open-url');
  assert.deepEqual(result.failures, []);
  assert.deepEqual(run.tried, ['termux-open-url']);
});

test('falls through a missing launcher to the next one', async () => {
  const run = runner({
    'termux-open-url': 'spawn termux-open-url ENOENT',
    'xdg-open': undefined,
  });
  const result = await openUrl('https://example.org/', { run });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'xdg-open');
  assert.equal(result.failures[0].via, 'termux-open-url');
  assert.deepEqual(run.tried, ['termux-open-url', 'xdg-open']);
});

test('a refused launcher falls through to the next, and the failure is kept', async () => {
  const run = runner({
    'termux-open-url': 'Activity not started, unknown error code 102',
    'xdg-open': undefined,
  });
  const result = await openUrl('https://example.org/', { run });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'xdg-open');
  assert.match(result.failures[0].reason, /unknown error code 102/);
});

test('when every launcher refuses, the last reason is the one reported', async () => {
  const run = runner({
    'termux-open-url': 'Activity not started, unknown error code 102',
    'xdg-open': 'exit code 1',
    open: 'exit code 1',
    am: 'exit code 1',
  });
  const result = await openUrl('https://example.org/', { run });
  assert.equal(result.ok, false);
  assert.match(result.reason, /exit code 1/);
  assert.equal(result.failures.length, 4);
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
  assert.equal(result.failures.length, 4);
  assert.match(result.reason, /not found/);
});

test('refuses anything that is not http(s) and launches nothing', async () => {
  const run = runner({});
  const result = await openUrl('file:///etc/passwd', { run });
  assert.equal(result.ok, false);
  assert.deepEqual(run.tried, []);
});
