// The local half of publishing a scaffold: a repository, one commit, nothing
// remote.
//
// `--scaffold` used to stop at writing files, which left the human with three
// commands that cannot go wrong and exist only because nobody wrote them here.
// `git init` and a commit are local and reversible, so they belong in the tool;
// `gh repo create` is visible to other people, so it stays a decision.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

function run(dir, args, { exec = execFile } = {}) {
  return new Promise((resolve, reject) => {
    exec('git', ['-C', dir, ...args], { timeout: 30000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${args.join(' ')}: ${String(stderr || error.message).trim()}`));
      else resolve(String(stdout ?? ''));
    });
  });
}

function isRepo(dir, options) {
  return existsSync(join(dir, '.git'));
}

// Prefers the machine's git identity. Without one, uses the repository owner and
// GitHub's noreply convention, which is a placeholder rather than a lie: it is
// printed, and `git commit --amend --reset-author` fixes it once they have one.
async function identity(dir, { owner, exec }) {
  try {
    const email = (await run(dir, ['config', 'user.email'], { exec })).trim();
    const name = (await run(dir, ['config', 'user.name'], { exec })).trim();
    if (email && name) return { via: 'configured' };
  } catch {
    // No identity configured: fall through to the placeholder.
  }
  if (!owner) return { via: 'missing' };
  return { via: 'placeholder', name: owner, email: `${owner}@users.noreply.github.com` };
}

export async function initAndCommit(dir, { message = 'instance content', owner = '', exec } = {}) {
  const options = { exec };
  const initialised = !isRepo(dir, options);
  if (initialised) await run(dir, ['init', '-b', 'main'], options);

  const status = (await run(dir, ['status', '--porcelain'], options)).trim();
  if (status === '') return { initialised, committed: false, reason: 'nothing to commit' };

  await run(dir, ['add', '-A'], options);
  const who = await identity(dir, { owner, exec });
  if (who.via === 'missing') {
    throw new Error(
      `${dir}: git has no user.name/user.email and the repo owner is unknown, so the commit would fail.\n`
      + 'Set them once: git config --global user.name "…" && git config --global user.email "…"',
    );
  }

  const args = ['commit', '-m', message];
  if (who.via === 'placeholder') args.unshift('-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`);
  await run(dir, args, options);
  const sha = (await run(dir, ['rev-parse', '--short', 'HEAD'], options)).trim();

  return {
    initialised,
    committed: true,
    sha,
    identity: who.via === 'placeholder' ? `${who.name} <${who.email}> (placeholder: no git identity configured)` : who.via,
  };
}
