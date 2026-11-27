import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectPlatform, openUrl } from '../lib/open-url.mjs';

const RESOLVED = 'priority=0 preferredOrder=0 match=0x208000 specificIndex=-1 isDefault=true\ncom.vivaldi.browser/com.google.android.apps.chrome.IntentDispatcher';
const STARTED = 'Starting: Intent { act=android.intent.action.VIEW dat=https://example.org/... }';
const REFUSED_102 = 'Error: Activity not started, unknown error code 102';

/**
 * A runner that answers per command, in call order. A string answer is a
 * failure with that message; an object is { error, stdout, stderr }.
 */
function runner(responses) {
  const calls = [];
  const run = (cmd, args, options, callback) => {
    calls.push({ cmd, args });
    const scripted = responses[cmd];
    const outcome = Array.isArray(scripted) ? scripted.shift() : scripted;
    const record = typeof outcome === 'string' ? { error: new Error(outcome) } : outcome ?? {};
    setImmediate(() => callback(record.error ?? null, record.stdout ?? '', record.stderr ?? ''));
  };
  run.calls = calls;
  run.tried = () => calls.map((call) => call.cmd);
  return run;
}

test('Termux opens through rish once the intent resolves and am start confirms it', async () => {
  const run = runner({ rish: [{ stdout: RESOLVED }, { stdout: STARTED }] });
  const result = await openUrl('https://example.org/', { run, platform: 'termux' });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'rish');
  assert.deepEqual(result.failures, []);
  assert.deepEqual(run.tried(), ['rish', 'rish']);
  assert.match(run.calls[0].args[1], /resolve-activity/u);
  assert.match(run.calls[1].args[1], /am start/u);
});

test('Termux never asks xdg-open: its exit 0 is not evidence of a browser', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-url-'));
  const run = runner({ rish: [{ stdout: 'No activity found' }] });
  const result = await openUrl('https://example.org/', { run, platform: 'termux', dir });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'file');
  assert.ok(!run.tried().includes('xdg-open'));
  assert.ok(!run.tried().includes('termux-open-url'));
});

test('a VIEW intent no app handles is a named reason, not a silent success', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-url-'));
  const run = runner({ rish: [{ stdout: 'No activity found' }] });
  const result = await openUrl('https://example.org/', { run, platform: 'termux', dir });
  assert.match(result.failures[0].reason, /no app handles android\.intent\.action\.VIEW/u);
  assert.match(result.reason, /wrote .*\.url/u);
});

test('the 102 refusal fails even when the command exits 0', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-url-'));
  const run = runner({ rish: [{ stdout: RESOLVED }, { error: null, stdout: REFUSED_102 }] });
  const result = await openUrl('https://example.org/', { run, platform: 'termux', dir });
  assert.equal(result.via, 'file');
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].reason, /unknown error code 102/u);
});

test('am start exiting non-zero is kept as the failure reason', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-url-'));
  const run = runner({ rish: [{ stdout: RESOLVED }, REFUSED_102] });
  const result = await openUrl('https://example.org/', { run, platform: 'termux', dir });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'file');
  assert.match(result.failures[0].reason, /102/u);
});

test('missing rish is a failure, and the file fallback still names the URL', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-url-'));
  const run = runner({ rish: 'spawn rish ENOENT' });
  const result = await openUrl('https://example.org/authorize?x=1', { run, platform: 'termux', dir });
  assert.equal(result.via, 'file');
  assert.match(result.failures[0].reason, /resolve-activity: .*ENOENT/u);
  assert.match(await readFile(result.path, 'utf8'), /URL=https:\/\/example\.org\/authorize\?x=1/u);
});

test('the shortcut file is written under the injected directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-url-'));
  const run = runner({ rish: 'nope' });
  const result = await openUrl('https://orcid.org/oauth/authorize?client_id=APP-1', { run, platform: 'termux', dir });
  assert.ok(result.path.startsWith(dir));
  assert.match(result.path, /orcid\.org\.url$/u);
});

test('a desktop opener that exits 0 opened it', async () => {
  const run = runner({});
  const result = await openUrl('https://example.org/', { run, platform: 'linux' });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'xdg-open');
  assert.deepEqual(result.failures, []);
});

test('a desktop opener that fails falls through to open, keeping the failure', async () => {
  const run = runner({ 'xdg-open': 'exit code 3' });
  const result = await openUrl('https://example.org/', { run, platform: 'linux' });
  assert.equal(result.via, 'open');
  assert.equal(result.failures[0].via, 'xdg-open');
});

test('when every opener fails the file is the delivery, and the last reason is kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-url-'));
  const run = runner({ 'xdg-open': 'exit code 3', open: 'no such file' });
  const result = await openUrl('https://example.org/', { run, platform: 'darwin', dir });
  assert.equal(result.via, 'file');
  assert.equal(result.failures.length, 2);
  assert.match(result.failures.at(-1).reason, /no such file/u);
});

test('nothing delivered and no file written is a failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-url-'));
  const blocker = join(dir, 'not-a-directory');
  await writeFile(blocker, '');
  const run = runner({ 'xdg-open': 'exit code 3', open: 'no such file' });
  const result = await openUrl('https://example.org/', { run, platform: 'linux', dir: join(blocker, 'x') });
  assert.equal(result.ok, false);
  assert.equal(result.via, null);
  assert.match(result.reason, /no such file/u);
});

test('refuses anything that is not http(s) and launches nothing', async () => {
  const run = runner({});
  const result = await openUrl('file:///etc/passwd', { run });
  assert.equal(result.ok, false);
  assert.deepEqual(run.tried(), []);
});

test('detectPlatform reads Termux from the environment, not the host name', () => {
  assert.equal(detectPlatform({ TERMUX_VERSION: '0.118' }, 'linux'), 'termux');
  assert.equal(detectPlatform({ PREFIX: '/data/data/com.termux/files/usr' }, 'linux'), 'termux');
  assert.equal(detectPlatform({}, 'linux'), 'linux');
  assert.equal(detectPlatform({}, 'darwin'), 'darwin');
});

test('the "already top-most" warning counts as delivered, not refused', async () => {
  const run = (cmd, args, options, callback) => {
    const script = args.join(' ');
    if (script.includes('resolve-activity')) {
      setImmediate(() => callback(null, 'priority=0 isDefault=true\ncom.vivaldi.browser/com.google.android.apps.chrome.IntentDispatcher\n', ''));
      return;
    }
    setImmediate(() => callback(
      null,
      'Starting: Intent { act=android.intent.action.VIEW }\nWarning: Activity not started, intent has been delivered to currently running top-most instance.\n',
      '',
    ));
  };
  const result = await openUrl('https://example.org/', { run, platform: 'termux', dir: '/nonexistent' });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'rish');
});

test('a resolve with no handler is named, and falls back to a file in the given dir', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sfp-open-'));
  const run = (cmd, args, options, callback) => {
    setImmediate(() => callback(null, 'No activity found to handle Intent\n', ''));
  };
  const result = await openUrl('https://example.org/', { run, platform: 'termux', dir });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'file');
  assert.match(result.reason, /wrote/);
  assert.ok(result.path.startsWith(dir), result.path);
  assert.deepEqual(result.failures.map((f) => f.via), ['rish']);
});
