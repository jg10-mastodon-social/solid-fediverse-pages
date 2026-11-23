import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { SignJWT, generateKeyPair, exportJWK, importJWK, type JWK } from 'jose'
import { createHash } from 'node:crypto'

export interface MockOrcidHandle {
  url: string
  port: number
  publicJwk: JWK
  defaultOrcid: string
  lastAuthRequest?: {
    clientId: string
    redirectUri: string
    scope: string
    state: string
    codeChallenge: string
    codeChallengeMethod: string
  }
  issuedCodes: Map<string, { orcid: string; codeChallenge: string; codeChallengeMethod: string }>
  stop(): Promise<void>
}

export interface StartOpts {
  port?: number
  defaultOrcid?: string
  baseUrl?: string
}

interface PendingRequest {
  clientId: string
  redirectUri: string
  codeChallenge: string
  codeChallengeMethod: string
}

export async function startMockOrcid(opts: StartOpts = {}): Promise<MockOrcidHandle> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
  const publicJwk = await exportJWK(publicKey)
  publicJwk.kid = 'mock-orcid-kid'
  publicJwk.alg = 'RS256'
  publicJwk.use = 'sig'

  const defaultOrcid = opts.defaultOrcid ?? '0000-0001-2345-6789'
  const issuedCodes = new Map<string, { orcid: string; codeChallenge: string; codeChallengeMethod: string }>()
  const pending = new Map<string, PendingRequest>()
  let lastAuthRequest: MockOrcidHandle['lastAuthRequest']

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://localhost`)
      res.setHeader('Access-Control-Allow-Origin', '*')
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

      if (url.pathname === '/.well-known/openid-configuration' && req.method === 'GET') {
        const baseUrl = opts.baseUrl ?? `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const cfg = {
          issuer: baseUrl,
          authorization_endpoint: `${baseUrl}/oauth/authorize`,
          token_endpoint: `${baseUrl}/oauth/token`,
          jwks_uri: `${baseUrl}/oauth/jwks`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          token_endpoint_auth_methods_supported: ['client_secret_post'],
          code_challenge_methods_supported: ['S256'],
          scopes_supported: ['openid'],
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(cfg))
        return
      }

      if (url.pathname === '/oauth/jwks' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ keys: [publicJwk] }))
        return
      }

      if (url.pathname === '/oauth/authorize' && req.method === 'GET') {
        const clientId = url.searchParams.get('client_id') ?? ''
        const redirectUri = url.searchParams.get('redirect_uri') ?? ''
        const scope = url.searchParams.get('scope') ?? ''
        const state = url.searchParams.get('state') ?? ''
        const codeChallenge = url.searchParams.get('code_challenge') ?? ''
        const codeChallengeMethod = url.searchParams.get('code_challenge_method') ?? ''
        lastAuthRequest = { clientId, redirectUri, scope, state, codeChallenge, codeChallengeMethod }
        const code = 'mock-' + Math.random().toString(36).slice(2, 18)
        pending.set(code, { clientId, redirectUri, codeChallenge, codeChallengeMethod })
        issuedCodes.set(code, { orcid: defaultOrcid, codeChallenge, codeChallengeMethod })
        const target = new URL(redirectUri)
        target.searchParams.set('code', code)
        target.searchParams.set('state', state)
        res.writeHead(302, { Location: target.toString() })
        res.end()
        return
      }

      if (url.pathname === '/oauth/token' && req.method === 'POST') {
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(c as Buffer)
        const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
        const code = params.get('code') ?? ''
        const redirectUri = params.get('redirect_uri') ?? ''
        const codeVerifier = params.get('code_verifier') ?? ''
        const stored = issuedCodes.get(code)
        if (!stored) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'invalid_grant' }))
          return
        }
        const exp = createHash('sha256').update(codeVerifier).digest('base64url')
        if (stored.codeChallenge && stored.codeChallenge !== exp) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'PKCE failed' }))
          return
        }
        if (stored.codeChallenge && redirectUri !== pending.get(code)?.redirectUri) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }))
          return
        }
        issuedCodes.delete(code)
        pending.delete(code)
        const baseUrl = opts.baseUrl ?? `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const id_token = await new SignJWT({ sub: stored.orcid })
          .setProtectedHeader({ alg: 'RS256', kid: publicJwk.kid! })
          .setIssuer(baseUrl)
          .setAudience(params.get('client_id') ?? '')
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          access_token: 'mock-access-' + Math.random().toString(36).slice(2),
          token_type: 'Bearer',
          expires_in: 3600,
          id_token,
          scope: 'openid',
          orcid: stored.orcid,
        }))
        return
      }

      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'not_found' }))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'mock_orcid_error', message: (err as Error).message }))
    }
  })

  await new Promise<void>((resolve) => {
    server.listen(opts.port ?? 0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  const handle: MockOrcidHandle = {
    url: `http://127.0.0.1:${port}`,
    port,
    publicJwk,
    defaultOrcid,
    get lastAuthRequest() { return lastAuthRequest },
    issuedCodes,
    stop: () => new Promise<void>((resolve, reject) => {
      server.close((err) => err ? reject(err) : resolve())
    }),
  }
  return handle
}

export async function stopMockOrcid(h: MockOrcidHandle): Promise<void> {
  await h.stop()
}

export { importJWK }
