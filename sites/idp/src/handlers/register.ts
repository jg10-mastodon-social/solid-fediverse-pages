import type { Store } from '../store.js'
import { corsHeaders, preflight } from '../cors.js'

export const CLIENT_NS = 'clients'

export interface RegisterHandlerDeps {
  store: Store
  issuer: string
  idLength?: number
}

export interface RegistrationRequest {
  client_name?: string
  redirect_uris?: string[]
  grant_types?: string[]
  response_types?: string[]
  scope?: string
  token_endpoint_auth_method?: string
  client_uri?: string
  logo_uri?: string
  policy_uri?: string
  tos_uri?: string
  default_max_age?: number
  require_auth_time?: boolean
}

export interface RegisteredClientMetadata {
  clientId: string
  clientName?: string
  clientUri?: string
  logoUri?: string
  policyUri?: string
  tosUri?: string
  redirectUris: string[]
  grantTypes: string[]
  responseTypes: string[]
  scope: string
  tokenEndpointAuthMethod: string
  defaultMaxAge?: number
  requireAuthTime?: boolean
  createdAt: number
}

function bad(req: Request, reason: string): Response {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  for (const [k, v] of corsHeaders(req).entries()) headers.set(k, v)
  return new Response(JSON.stringify({ error: 'invalid_client_metadata', error_description: reason }), {
    status: 400,
    headers,
  })
}

function randomId(len: number): string {
  const bytes = new Uint8Array(len)
  crypto.getRandomValues(bytes)
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}

export function createRegisterHandler(deps: RegisterHandlerDeps) {
  const idLen = deps.idLength ?? 16
  return async function handle(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return preflight(req, { methods: 'POST, OPTIONS', headers: 'Content-Type, Authorization, DPoP' })
    }
    if (req.method !== 'POST') {
      const headers = corsHeaders(req)
      return new Response('Method not allowed', { status: 405, headers })
    }
    let body: RegistrationRequest
    try {
      body = await req.json() as RegistrationRequest
    } catch {
      return bad(req, 'invalid JSON body')
    }

    const redirectUris = body.redirect_uris ?? []
    if (redirectUris.length === 0) {
      return bad(req, 'redirect_uris is required and must be non-empty')
    }
    for (const uri of redirectUris) {
      let u: URL
      try { u = new URL(uri) } catch { return bad(req, `redirect_uris contains invalid URI: ${uri}`) }
      const isLocalhost = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
      if (u.protocol !== 'https:' && !isLocalhost) {
        return bad(req, `redirect_uris must use https (or http on localhost): ${uri}`)
      }
    }

    const scope = body.scope ?? 'openid'
    if (!scope.split(/\s+/).includes('openid')) {
      return bad(req, 'scope must include "openid"')
    }

    const authMethod = body.token_endpoint_auth_method === undefined ? 'none' : body.token_endpoint_auth_method
    if (typeof authMethod !== 'string' || !['none', 'client_secret_basic', 'client_secret_post'].includes(authMethod)) {
      return bad(req, 'Unsupported token_endpoint_auth_method')
    }

    const responseTypes = body.response_types ?? ['code']
    if (!responseTypes.includes('code')) {
      return bad(req, 'response_types must include "code"')
    }
    const requestedGrants = body.grant_types ?? ['authorization_code']
    if (!requestedGrants.includes('authorization_code')) {
      return bad(req, 'grant_types must include "authorization_code"')
    }
    const grantTypes = Array.from(new Set([...requestedGrants, 'refresh_token']))

    const id = randomId(idLen)
    const clientId = `dyn_${id}`

    const registered: RegisteredClientMetadata = {
      clientId,
      clientName: body.client_name,
      clientUri: body.client_uri,
      logoUri: body.logo_uri,
      policyUri: body.policy_uri,
      tosUri: body.tos_uri,
      redirectUris,
      grantTypes,
      responseTypes,
      scope,
      tokenEndpointAuthMethod: 'none',
      defaultMaxAge: body.default_max_age,
      requireAuthTime: body.require_auth_time,
      createdAt: Date.now(),
    }

    await deps.store.set(CLIENT_NS, clientId, registered, 60 * 60 * 24 * 365 * 10)

    const headers = new Headers({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    })
    for (const [k, v] of corsHeaders(req).entries()) headers.set(k, v)
    return new Response(JSON.stringify(serializeClient(registered)), {
      status: 201,
      headers,
    })
  }
}

export function serializeClient(c: RegisteredClientMetadata): Record<string, unknown> {
  const out: Record<string, unknown> = {
    '@context': 'https://www.w3.org/ns/solid/oidc-context.jsonld',
    client_id: c.clientId,
    client_id_issued_at: Math.floor(c.createdAt / 1000),
    redirect_uris: c.redirectUris,
    grant_types: c.grantTypes,
    response_types: c.responseTypes,
    scope: c.scope,
    token_endpoint_auth_method: c.tokenEndpointAuthMethod,
  }
  if (c.clientName) out.client_name = c.clientName
  if (c.clientUri) out.client_uri = c.clientUri
  if (c.logoUri) out.logo_uri = c.logoUri
  if (c.policyUri) out.policy_uri = c.policyUri
  if (c.tosUri) out.tos_uri = c.tosUri
  if (c.defaultMaxAge !== undefined) out.default_max_age = c.defaultMaxAge
  if (c.requireAuthTime !== undefined) out.require_auth_time = c.requireAuthTime
  return out
}
