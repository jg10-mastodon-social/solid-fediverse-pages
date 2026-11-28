// A throwaway HTTP server on loopback, so a login can finish inside one process.
//
// The browser and this process are on the same device, so the IdP can redirect
// straight back here and the code never has to be copied anywhere. Port 0 asks
// the OS for a free one; the redirect URI is built after listening, before the
// client registers, so the registration names the real port.

import { createServer } from 'node:http';

export function startCallbackServer({ host = '127.0.0.1' } = {}) {
  let settle;
  const arrived = new Promise((resolve) => {
    settle = resolve;
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? host}`);
    const params = Object.fromEntries(url.searchParams);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(params.error
      ? `<h1>Login failed</h1><p>${params.error}</p><p>You can close this tab.</p>`
      : '<h1>Login complete</h1><p>You can close this tab.</p>');
    settle(params);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      resolve({
        redirectUri: `http://${host}:${port}/callback`,
        wait: (timeoutMs = 180000) => Promise.race([
          arrived,
          new Promise((_, fail) => setTimeout(() => fail(new Error(`no callback within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs)),
        ]),
        close: () => server.close(),
      });
    });
  });
}
