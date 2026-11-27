// Opening a URL on whatever this is: the Android shell on Termux, the
// freedesktop opener on Linux, `open` on macOS. When none of them opens it, put
// it somewhere the human can reach — a .url file — and say so.
//
// Exit 0 is not evidence that a browser opened. On Termux both `xdg-open` and
// `termux-open-url` hand the URL to the Termux app over a broadcast and report
// success even when nothing handles the resulting VIEW intent; `termux-open-url`
// and a bare `am start` from Termux's app uid are also refused outright with
// "Activity not started, unknown error code 102" (checked 2026-11-28). The route
// that actually works is the shell uid: `rish -c 'am start …'`, which prints
// "Starting: Intent { … }" only after the activity manager accepts it.
//
// So a launcher is trusted only when its own output proves delivery: on Termux
// the VIEW intent is resolved first (so "no app handles this" is a named reason
// rather than a silent no-op), then the am-start banner is required. The 102
// message is a failure even on exit 0.
//
// Result: { ok, via, reason, failures, path? }. `ok` means the URL reached the
// human by some route, so read `via` before saying a browser opened:
//   'rish' | 'xdg-open' | 'open'  opened it,
//   'file'                        written to `path` for them to open later.
// `failures` keeps every attempt, in order, with the reason it was refused.
//
// Injected `run` so a test can watch the chain without launching anything, and
// injected `platform`/`dir` so a test does not depend on this device.

import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const INTENT_ACTION = 'android.intent.action.VIEW';
const REFUSED = /activity not started|no activity found|error:/iu;
// The one "Activity not started" that means the opposite: when the browser already
// holds the top activity, am prints "intent has been delivered to currently
// running top-most instance" — delivered is delivered.
const DELIVERED = /intent has been delivered/iu;
const ACCEPTED = /starting: intent/iu;

export function detectPlatform(env = process.env, platform = process.platform) {
  if (env.TERMUX_VERSION || /com\.termux/u.test(env.PREFIX ?? '')) return 'termux';
  return platform;
}

/** Shell-quote for `rish -c`, which hands the string to sh on the other side. */
function quote(value) {
  return `'${String(value).replace(/'/gu, `'\\''`)}'`;
}

function execText(exec, cmd, args) {
  return new Promise((resolve) => {
    exec(cmd, args, {}, (error, stdout, stderr) => {
      resolve({
        error: error ?? null,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      });
    });
  });
}

function oneLine(text) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim();
}

/**
 * Termux: resolve, then start. Both go through `rish`, because Termux's own uid
 * cannot start an activity and its broadcast wrapper reports success regardless.
 */
async function openWithRish(exec, url, failures) {
  const resolveArgs = ['-c', `cmd package resolve-activity --brief -a ${INTENT_ACTION} -d ${quote(url)}`];
  const resolved = await execText(exec, 'rish', resolveArgs);
  const resolvedText = `${resolved.stdout}\n${resolved.stderr}`;
  if (resolved.error || !/^priority=/mu.test(resolvedText) || REFUSED.test(resolvedText)) {
    failures.push({
      via: 'rish',
      reason: resolved.error
        ? `resolve-activity: ${oneLine(resolved.error.message)}`
        : `no app handles ${INTENT_ACTION} for this URL`,
    });
    return null;
  }

  const startArgs = ['-c', `am start -a ${INTENT_ACTION} -d ${quote(url)}`];
  const started = await execText(exec, 'rish', startArgs);
  const startedText = `${started.stdout}\n${started.stderr}`;
  if (started.error || !ACCEPTED.test(startedText) || (REFUSED.test(startedText) && !DELIVERED.test(startedText))) {
    failures.push({
      via: 'rish',
      reason: oneLine(started.error?.message ?? startedText) || 'am start did not confirm the intent',
    });
    return null;
  }
  return 'rish';
}

/** Linux and macOS: these report refusal through the exit status, so it means something. */
async function openWithDesktop(exec, url, failures) {
  for (const via of ['xdg-open', 'open']) {
    const { error } = await execText(exec, via, [url]);
    if (!error) return via;
    failures.push({ via, reason: oneLine(error.message) });
  }
  return null;
}

/**
 * The fallback that needs nothing installed: a shortcut file the human can open
 * when a browser exists. NotFound is kept because the file is the evidence.
 */
async function writeShortcut(url, dir) {
  let host = 'link';
  try {
    host = new URL(url).hostname.replace(/[^\w.-]/gu, '_') || host;
  } catch {
    // A URL that passed the http(s) check but will not parse still gets a file.
  }
  const directory = dir ?? join(homedir(), '.local', 'state', 'open-url');
  await mkdir(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  const path = join(directory, `${stamp}-${host}.url`);
  await writeFile(path, `[InternetShortcut]\nURL=${url}\n`, 'utf8');
  return path;
}

export async function openUrl(url, { run, platform, dir } = {}) {
  if (!/^https?:\/\//iu.test(String(url))) return { ok: false, reason: `not an http(s) URL: ${url}`, failures: [] };

  const exec = run ?? execFile;
  const where = platform ?? detectPlatform();
  const failures = [];

  const via = where === 'termux'
    ? await openWithRish(exec, url, failures)
    : await openWithDesktop(exec, url, failures);

  if (via) return { ok: true, via, reason: null, failures };

  try {
    const path = await writeShortcut(url, dir);
    return {
      ok: true,
      via: 'file',
      reason: `no app opened the URL; wrote ${path} — open it once a browser is available`,
      path,
      failures,
    };
  } catch (error) {
    return {
      ok: false,
      via: null,
      reason: failures.at(-1)?.reason ?? oneLine(error.message) ?? 'no launcher available',
      failures,
    };
  }
}
