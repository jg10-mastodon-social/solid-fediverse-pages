import { generatePkce } from '../pkce.js'
import { buildAuthorizationUrl } from '../orcidOIDC.js'
import type { Store } from '../store.js'
import { webidFor } from '../webid.js'
import { corsHeaders } from '../cors.js'
import { CLIENT_NS, type RegisteredClientMetadata } from './register.js'
import type { ClientIdDocFetcher } from './clientIdDoc.js'

export interface AuthorizeHandlerDeps {
  store: Store
  issuer: string
  orcidIssuer: string
  orcidClientId: string
  orcidRedirectUri: string
  registeredClients?: Map<string, RegisteredClientMetadata>
  clientIdDocFetcher?: ClientIdDocFetcher
  buildOrcidAuthorizeUrl?: typeof buildAuthorizationUrl
  stateTtlSeconds?: number
}

export type { RegisteredClientMetadata } from './register.js'

export interface AuthorizeRequest {
  clientId: string
  redirectUri: string
  scope: string
  state: string
  codeChallenge: string
  codeChallengeMethod: 'S256'
  nonce?: string
}

export interface StoredAuthRequest {
  clientId: string
  redirectUri: string
  scope: string
  clientState: string
  codeChallenge: string
  codeChallengeMethod: string
  idpCodeVerifier: string
  orcidAuthorizeState: string
  createdAt: number
}

const AUTH_REQUEST_NS = 'auth-requests'

function errorRedirect(redirectUri: string, params: Record<string, string>): Response {
  const u = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  return Response.redirect(u.toString(), 302)
}

function badRequest(req: Request, reason: string): Response {
  const headers = corsHeaders(req)
  return new Response(`Bad Request: ${reason}`, { status: 400, headers })
}

function parseAuthorizeUrl(url: URL): AuthorizeRequest | string {
  const response_type = url.searchParams.get('response_type')
  const client_id = url.searchParams.get('client_id')
  const redirect_uri = url.searchParams.get('redirect_uri')
  const scope = url.searchParams.get('scope') ?? ''
  const state = url.searchParams.get('state') ?? ''
  const code_challenge = url.searchParams.get('code_challenge')
  const code_challenge_method = url.searchParams.get('code_challenge_method')
  const nonce = url.searchParams.get('nonce') ?? undefined

  if (response_type !== 'code') return 'response_type must be "code"'
  if (!client_id) return 'client_id required'
  if (!redirect_uri) return 'redirect_uri required'
  if (!scope.split(/\s+/).includes('openid')) return 'scope must include "openid"'
  if (!code_challenge) return 'code_challenge required'
  if (code_challenge_method !== 'S256') return 'code_challenge_method must be S256'
  if (!state) return 'state required'

  return {
    clientId: client_id,
    redirectUri: redirect_uri,
    scope,
    state,
    codeChallenge: code_challenge,
    codeChallengeMethod: 'S256',
    nonce,
  }
}

export function createAuthorizeHandler(deps: AuthorizeHandlerDeps) {
  const buildUrl = deps.buildOrcidAuthorizeUrl ?? buildAuthorizationUrl
  const ttl = deps.stateTtlSeconds ?? 300

  return async function handle(req: Request): Promise<Response> {
    if (req.method !== 'GET') {
      const headers = corsHeaders(req)
      return new Response('Method not allowed', { status: 405, headers })
    }
    const url = new URL(req.url)
    const parsed = parseAuthorizeUrl(url)
    if (typeof parsed === 'string') return badRequest(req, parsed)

    const client = await lookupClient(deps, parsed.clientId)
    if (!client) return badRequest(req, 'unknown client_id')
    if (!client.redirectUris.includes(parsed.redirectUri)) {
      return badRequest(req, 'redirect_uri not registered for this client')
    }
    if (!client.responseTypes.includes('code')) {
      return badRequest(req, 'client not allowed to use response_type=code')
    }

    const orcidPkce = generatePkce()
    const orcidAuthorizeState = randomString(32)

    const stored: StoredAuthRequest = {
      clientId: parsed.clientId,
      redirectUri: parsed.redirectUri,
      scope: parsed.scope,
      clientState: parsed.state,
      codeChallenge: parsed.codeChallenge,
      codeChallengeMethod: parsed.codeChallengeMethod,
      idpCodeVerifier: orcidPkce.code_verifier,
      orcidAuthorizeState,
      createdAt: Date.now(),
    }
    await deps.store.set(AUTH_REQUEST_NS, orcidAuthorizeState, stored, ttl)

    const orcidUrl = buildUrl(
      {
        issuer: deps.orcidIssuer,
        clientId: deps.orcidClientId,
        redirectUri: deps.orcidRedirectUri,
      },
      {
        state: orcidAuthorizeState,
        codeChallenge: orcidPkce.code_challenge,
        codeChallengeMethod: 'S256',
      }
    )

    return Response.redirect(orcidUrl, 302)
  }
}

function randomString(len: number): string {
  const bytes = new Uint8Array(len)
  crypto.getRandomValues(bytes)
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}

export { errorRedirect }
export { webidFor }

async function lookupClient(
  deps: AuthorizeHandlerDeps,
  clientId: string
): Promise<RegisteredClientMetadata | undefined> {
  if (deps.registeredClients && deps.registeredClients.has(clientId)) {
    return deps.registeredClients.get(clientId)
  }
  const stored = await deps.store.get<RegisteredClientMetadata>(CLIENT_NS, clientId)
  if (stored && stored.clientId === clientId) return stored
  if (deps.clientIdDocFetcher && looksLikeHttpUrl(clientId) && !isSelfIssuer(clientId, deps.issuer)) {
    return deps.clientIdDocFetcher.resolve(clientId)
  }
  return undefined
}

function looksLikeHttpUrl(s: string): boolean {
  try {
    const u = new URL(s)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

function isSelfIssuer(clientId: string, issuer: string): boolean {
  try {
    const a = new URL(clientId)
    const b = new URL(issuer)
    return a.origin === b.origin && a.pathname === b.pathname
  } catch {
    return false
  }
}
