// Opening a URL on whatever this is: Termux first, then the freedesktop opener,
// then macOS, then a bare Android intent. Nothing here waits for the browser; the
// point is only to save a copy and a paste.
//
// Injected `run` so a test can watch the fallback chain without launching
// anything.

const LAUNCHERS = [
  { cmd: 'termux-open-url', args: (url) => [url] },
  { cmd: 'xdg-open', args: (url) => [url] },
  { cmd: 'open', args: (url) => [url] },
  { cmd: 'am', args: (url) => ['start', '-a', 'android.intent.action.VIEW', '-d', url] },
];

export async function openUrl(url, { run } = {}) {
  if (!/^https?:\/\//i.test(String(url))) return { ok: false, reason: `not an http(s) URL: ${url}` };

  const exec = run ?? (await import('node:child_process')).execFile;

  for (const launcher of LAUNCHERS) {
    try {
      await new Promise((resolve, reject) => {
        exec(launcher.cmd, launcher.args(url), { stdio: 'ignore' }, (error) => (error ? reject(error) : resolve()));
      });
      return { ok: true, via: launcher.cmd };
    } catch (error) {
      // Missing launcher: try the next one. A launcher that exists but failed is
      // worth reporting rather than silently escalating.
      if (!/ENOENT|not found/i.test(error.message)) return { ok: false, via: launcher.cmd, reason: error.message };
    }
  }

  return { ok: false, reason: 'no launcher found (tried termux-open-url, xdg-open, open, am)' };
}
