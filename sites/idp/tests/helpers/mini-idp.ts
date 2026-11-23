import { createServer, type Server } from 'node:http'

export interface MiniIdpStub {
  url: string
  jwksPath: string
  profileTurtle: string
  close: () => Promise<void>
}

interface StubState {
  profileTurtle: string
  discovery: Record<string, unknown>
  jwks: { keys: unknown[] }
}

/**
 * Minimal in-process IDP stub that answers the three HTTP calls Solid
 * access-token verification makes:
 *  - GET <issuer>/.well-known/openid-configuration
 *  - GET <jwks_uri>
 *  - GET <webid> (Turtle)
 *
 * Bound to loopback with a kernel-assigned port; advertises the issuer as
 * http://localhost:<port> so the verifier's "secure URI" rule for *.localhost
 * is satisfied. The caller mutates the returned state to drive different
 * scenarios.
 */
export async function startMiniIdpStub(
  initial: Partial<{ profileTurtle: string; discovery: Record<string, unknown>; jwks: { keys: unknown[] } }> = {},
): Promise<MiniIdpStub & { state: StubState }> {
  const state: StubState = {
    profileTurtle: initial.profileTurtle ?? '',
    discovery: initial.discovery ?? {},
    jwks: initial.jwks ?? { keys: [] },
  }
  const server: Server = createServer((req, res) => {
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://placeholder.invalid')
    } catch {
      res.writeHead(400).end()
      return
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    if (url.pathname === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(state.discovery))
      return
    }
    if (url.pathname === '/jwks') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(state.jwks))
      return
    }
    if (url.pathname.startsWith('/profile/')) {
      res.writeHead(200, { 'Content-Type': 'text/turtle' })
      res.end(state.profileTurtle)
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end(`not found: ${url.pathname}`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as { port: number }).port
  const jwksPath = '/jwks'
  return {
    url: `http://localhost:${port}`,
    jwksPath,
    profileTurtle: '',
    state,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  }
}

export function profileTurtle(webidIri: string, oidcIssuer: string): string {
  return `@prefix solid: <http://www.w3.org/ns/solid/terms#>.\n<${webidIri}> solid:oidcIssuer <${oidcIssuer}>.\n`
}
