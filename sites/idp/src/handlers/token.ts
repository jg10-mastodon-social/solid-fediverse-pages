import { webidFor } from '../webid.js'
import { buildSolidIdToken } from '../idToken.js'
import { verifyDpopProof } from '../dpop.js'
import { verifyCodeChallenge } from '../pkce.js'
import { corsHeaders, preflight } from '../cors.js'
import type { Store } from '../store.js'
import type { JWK, KeyLike } from 'jose'

export const CODE_NS = 'codes'
export const REFRESH_NS = 'refresh-tokens'

export interface TokenHandlerDeps {
  store: Store
  issuer: string
  privateKey: KeyLike | Uint8Array
  publicJwk: JWK
  keyId?: string
  ttlSeconds?: number
  refreshTokenTtlSeconds?: number
}

export interface TokenResponseBody {
  access_token: string
  token_type: 'DPoP'
  expires_in: number
  id_token: string
  refresh_token?: string
  scope: string
}

function jsonError(req: Request, error: string, description: string, status = 400): Response {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  for (const [k, v] of corsHeaders(req).entries()) headers.set(k, v)
  return new Response(JSON.stringify({ error, error_description: description }), {
    status,
    headers,
  })
}

function randomString(len: number): string {
  const bytes = new Uint8Array(len)
  crypto.getRandomValues(bytes)
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}

export function createTokenHandler(deps: TokenHandlerDeps) {
  const ttl = deps.ttlSeconds ?? 3600
  const refreshTtl = deps.refreshTokenTtlSeconds ?? 60 * 60 * 24 * 7
  return async function handle(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return preflight(req, {
        methods: 'POST, OPTIONS',
        headers: 'Content-Type, DPoP, Authorization',
      })
    }
    if (req.method !== 'POST') {
      const headers = corsHeaders(req)
      return new Response('Method not allowed', { status: 405, headers })
    }
    const url = new URL(req.url)
    const tokenUrl = `${url.origin}/token`

    let params: URLSearchParams
    try {
      const text = await req.text()
      params = new URLSearchParams(text)
    } catch {
      return jsonError(req, 'invalid_request', 'could not parse body')
    }
    const grantType = params.get('grant_type')
    const clientId = params.get('client_id')
    if (!clientId) {
      return jsonError(req, 'invalid_request', 'client_id required')
    }

    const dpopHeader = req.headers.get('dpop')
    if (!dpopHeader) {
      return jsonError(req, 'invalid_request', 'DPoP header required')
    }
    const dpop = await verifyDpopProof(dpopHeader, { htu: tokenUrl, htm: 'POST' })
    if (!dpop.ok) {
      return jsonError(req, 'invalid_dpop_proof', dpop.error, dpop.status)
    }

    if (grantType === 'authorization_code') {
      return handleCodeGrant(req, params, clientId, dpop, deps, ttl)
    }
    if (grantType === 'refresh_token') {
      return handleRefreshGrant(req, params, clientId, dpop, deps, ttl, refreshTtl)
    }
    return jsonError(req, 'unsupported_grant_type', `grant_type=${grantType}`)
  }
}

async function handleCodeGrant(
  req: Request,
  params: URLSearchParams,
  clientId: string,
  dpop: { jkt: string },
  deps: TokenHandlerDeps,
  ttl: number
): Promise<Response> {
  const code = params.get('code')
  const codeVerifier = params.get('code_verifier')
  if (!code || !codeVerifier) {
    return jsonError(req, 'invalid_request', 'code, code_verifier required')
  }
  const stored = await deps.store.consume<any>(CODE_NS, code)
  if (!stored) return jsonError(req, 'invalid_grant', 'unknown or expired code')
  if (stored.clientId !== clientId) return jsonError(req, 'invalid_grant', 'client_id mismatch')
  const challengeOk = verifyCodeChallenge(codeVerifier, stored.codeChallenge, stored.codeChallengeMethod)
  if (!challengeOk) return jsonError(req, 'invalid_grant', 'PKCE verification failed')

  const orcidSub: string = stored.orcidSub
  const scope: string = stored.scope
  const webid = webidFor(deps.issuer, orcidSub)

  return mintAndRespond({
    req, issuer: deps.issuer, webid, orcidSub, clientId, dpop, scope, ttl, deps,
    issueRefreshToken: scope.includes('offline_access'),
    store: deps.store, refreshTtl: deps.refreshTokenTtlSeconds ?? 60 * 60 * 24 * 7,
    orcidRefreshToken: undefined,
  })
}

async function handleRefreshGrant(
  req: Request,
  params: URLSearchParams,
  clientId: string,
  dpop: { jkt: string },
  deps: TokenHandlerDeps,
  ttl: number,
  refreshTtl: number
): Promise<Response> {
  const token = params.get('refresh_token')
  if (!token) return jsonError(req, 'invalid_request', 'refresh_token required')
  const stored = await deps.store.consume<any>(REFRESH_NS, token)
  if (!stored) return jsonError(req, 'invalid_grant', 'unknown or expired refresh token')
  if (stored.clientId !== clientId) return jsonError(req, 'invalid_grant', 'refresh token / client mismatch')

  const requestedScope = params.get('scope')
  const scope = intersectScopes(requestedScope, stored.scope)

  const orcidSub: string = stored.orcidSub
  const webid = webidFor(deps.issuer, orcidSub)

  return mintAndRespond({
    req, issuer: deps.issuer, webid, orcidSub, clientId, dpop, scope, ttl, deps,
    issueRefreshToken: true,
    store: deps.store, refreshTtl,
    orcidRefreshToken: stored.orcidRefreshToken,
  })
}

interface MintArgs {
  req: Request
  issuer: string
  webid: string
  orcidSub: string
  clientId: string
  dpop: { jkt: string }
  scope: string
  ttl: number
  deps: TokenHandlerDeps
  issueRefreshToken: boolean
  store: Store
  refreshTtl: number
  orcidRefreshToken?: string
}

async function mintAndRespond(args: MintArgs): Promise<Response> {
  const id_token = await buildSolidIdToken({
    issuer: args.issuer,
    webid: args.webid,
    orcidSub: args.orcidSub,
    clientId: args.clientId,
    dpopJkt: args.dpop.jkt,
    ttlSeconds: args.ttl,
    privateKey: args.deps.privateKey,
    keyId: args.deps.keyId,
  })
  const access_token = id_token

  const body: TokenResponseBody = {
    access_token,
    token_type: 'DPoP',
    expires_in: args.ttl,
    id_token,
    scope: args.scope,
  }
  if (args.issueRefreshToken) {
    const refreshToken = randomString(48)
    await args.store.set(REFRESH_NS, refreshToken, {
      clientId: args.clientId,
      orcidSub: args.orcidSub,
      scope: args.scope,
      orcidRefreshToken: args.orcidRefreshToken,
      createdAt: Date.now(),
    }, args.refreshTtl)
    body.refresh_token = refreshToken
  }
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  for (const [k, v] of corsHeaders(args.req).entries()) headers.set(k, v)
  return new Response(JSON.stringify(body), { status: 200, headers })
}

function intersectScopes(requested: string | null, granted: string): string {
  if (!requested) return granted
  const grantedSet = new Set(granted.split(/\s+/).filter(Boolean))
  return requested.split(/\s+/).filter(s => grantedSet.has(s)).join(' ')
}
