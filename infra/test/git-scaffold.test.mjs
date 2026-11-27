import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initAndCommit } from '../lib/git-scaffold.mjs';

const dir = () => mkdtempSync(join(tmpdir(), 'sfp-git-'));

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

test('a fresh directory becomes a repo with one commit on main', async () => {
  const target = dir();
  writeFileSync(join(target, 'index.html'), '<h1>hi</h1>\n');

  const result = await initAndCommit(target, { owner: 'jg10', message: 'instance content' });

  assert.equal(result.initialised, true);
  assert.equal(result.committed, true);
  assert.match(result.sha, /^[0-9a-f]{7,}$/);
  assert.equal(git(target, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(git(target, 'log', '--format=%s'), 'instance content');
  assert.deepEqual(git(target, 'ls-files').split('\n'), ['index.html']);
});

test('a second run with no changes commits nothing', async () => {
  const target = dir();
  writeFileSync(join(target, 'a.txt'), 'a\n');
  await initAndCommit(target, { owner: 'jg10' });

  const again = await initAndCommit(target, { owner: 'jg10' });
  assert.equal(again.initialised, false);
  assert.equal(again.committed, false);
  assert.match(again.reason, /nothing to commit/);
  assert.equal(git(target, 'rev-list', '--count', 'HEAD'), '1');
});

test('a second run with changes makes a second commit', async () => {
  const target = dir();
  writeFileSync(join(target, 'a.txt'), 'a\n');
  await initAndCommit(target, { owner: 'jg10' });

  writeFileSync(join(target, 'b.txt'), 'b\n');
  const again = await initAndCommit(target, { owner: 'jg10' });

  assert.equal(again.committed, true);
  assert.equal(git(target, 'rev-list', '--count', 'HEAD'), '2');
});

function withEmptyHome(fn) {
  const home = dir();
  const saved = { home: process.env.HOME, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.HOME = home;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  return fn().finally(() => {
    if (saved.home === undefined) delete process.env.HOME;
    else process.env.HOME = saved.home;
    if (saved.nosystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = saved.nosystem;
  });
}

test('without a git identity it commits as the owner placeholder, and says so', async () => {
  const target = dir();
  writeFileSync(join(target, 'a.txt'), 'a\n');

  await withEmptyHome(async () => {
    const result = await initAndCommit(target, { owner: 'jg10' });
    assert.equal(result.committed, true);
    assert.match(result.identity, /placeholder/);
    assert.equal(git(target, 'log', '--format=%ae'), 'jg10@users.noreply.github.com');
    assert.equal(git(target, 'log', '--format=%an'), 'jg10');
  });
});

test('with no identity and no owner it refuses rather than making a bad commit', async () => {
  const target = dir();
  writeFileSync(join(target, 'a.txt'), 'a\n');

  await withEmptyHome(async () => {
    await assert.rejects(() => initAndCommit(target, { owner: '' }), /git has no user\.name\/user\.email/);
    assert.throws(() => git(target, 'rev-parse', '--verify', 'HEAD'), 'no commit was made');
  });
});
