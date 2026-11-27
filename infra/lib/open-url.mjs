// Opening a URL on whatever this is: Termux first, then the freedesktop opener,
// then macOS, then a bare Android intent. Nothing here waits for the browser; the
// point is only to save a copy and a paste.
//
// Every launcher is tried, not just the first that exists: a launcher can exist
// and still be refused (Android blocks activity starts from a background
// process, which is what Termux is), and the next one may still work.
//
// Injected `run` so a test can watch the chain without launching anything.

// On Termux, `xdg-open` is a wrapper around `termux-open`, which asks the Termux
// app to open the URL over a broadcast — the one route that works from a
// background process. `termux-open-url` looks like the obvious choice and is the
// wrong one: it calls `am start`, which Android refuses with error code 102.
const LAUNCHERS = [
  { cmd: 'xdg-open', args: (url) => [url] },
  { cmd: 'open', args: (url) => [url] },
  { cmd: 'termux-open-url', args: (url) => [url] },
  { cmd: 'am', args: (url) => ['start', '-a', 'android.intent.action.VIEW', '-d', url] },
];

export async function openUrl(url, { run } = {}) {
  if (!/^https?:\/\//i.test(String(url))) return { ok: false, reason: `not an http(s) URL: ${url}` };

  const exec = run ?? (await import('node:child_process')).execFile;

  const failures = [];
  for (const launcher of LAUNCHERS) {
    try {
      await new Promise((resolve, reject) => {
        exec(launcher.cmd, launcher.args(url), { stdio: 'ignore' }, (error) => (error ? reject(error) : resolve()));
      });
      return { ok: true, via: launcher.cmd, failures };
    } catch (error) {
      failures.push({ via: launcher.cmd, reason: error.message.replace(/\s+/g, ' ').trim() });
    }
  }

  return {
    ok: false,
    reason: failures.at(-1)?.reason ?? 'no launcher available',
    failures,
  };
}
