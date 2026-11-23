import type { Store } from '../store.js'
import type { RegisteredClientMetadata } from './register.js'

export const CLIENT_ID_DOC_NS = 'client-id-docs'

export interface ClientIdDocFetcherDeps {
  store: Store
  fetchImpl?: typeof fetch
  ttlSeconds?: number
  requestTimeoutMs?: number
  maxBodyBytes?: number
}

export interface ClientIdDocFetcher {
  resolve(clientId: string): Promise<RegisteredClientMetadata | undefined>
  invalidate(clientId: string): Promise<void>
}

const SOLID_OIDC_CONTEXT = 'https://www.w3.org/ns/solid/oidc-context.jsonld'

function toBase64Url(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function isPrivateOrLoopbackAddress(hostname: string): boolean {
  const lc = hostname.toLowerCase()
  if (lc === 'localhost') return true
  if (lc === 'metadata.google.internal' || lc.endsWith('.metadata.google.internal')) return true
  if (lc === '169.254.169.254') return true
  const v4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname)
  if (v4Match) {
    const [, a, b, c, d] = v4Match
    const octet = (n: string) => Number(n)
    const A = octet(a), B = octet(b), C = octet(c), D = octet(d)
    if ([A, B, C, D].some(n => n > 255)) return true
    if (A === 127) return true
    if (A === 10) return true
    if (A === 172 && B >= 16 && B <= 31) return true
    if (A === 192 && B === 168) return true
    if (A === 169 && B === 254) return true
    if (A === 0) return true
    if (A >= 224) return true
    return false
  }
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    const inner = hostname.slice(1, -1).toLowerCase().split('%')[0]!
    if (inner === '::1') return true
    if (inner.startsWith('fc') || inner.startsWith('fd')) return true
    if (inner.startsWith('fe80:')) return true
    if (inner === '::') return true
    return false
  }
  return false
}

function validClientIdOrThrow(clientId: string): URL {
  let url: URL
  try {
    url = new URL(clientId)
  } catch {
    throw new Error('not a URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('scheme must be http or https')
  }
  if (!url.hostname) {
    throw new Error('missing hostname')
  }
  if (isPrivateOrLoopbackAddress(url.hostname)) {
    throw new Error('host not allowed')
  }
  return url
}

interface ParsedDoc {
  metadata: RegisteredClientMetadata
}

function parseDoc(raw: unknown, clientId: string): ParsedDoc {
  if (!raw || typeof raw !== 'object') throw new Error('not an object')
  const obj = raw as Record<string, unknown>
  const ctx = obj['@context']
  const ctxs = Array.isArray(ctx) ? ctx : ctx !== undefined ? [ctx] : []
  const hasContext = ctxs.some(c => c === SOLID_OIDC_CONTEXT)
  if (!hasContext) throw new Error('missing solid oidc @context')

  const docClientId = obj['client_id']
  if (typeof docClientId !== 'string' || docClientId !== clientId) {
    throw new Error('client_id mismatch or missing')
  }

  const redirectUris = obj['redirect_uris']
  if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
    throw new Error('redirect_uris must be a non-empty array')
  }
  for (const u of redirectUris) {
    if (typeof u !== 'string') throw new Error('redirect_uris entries must be strings')
  }

  const grantTypesRaw = obj['grant_types']
  const grantTypes = Array.isArray(grantTypesRaw)
    ? (grantTypesRaw as unknown[]).filter((g): g is string => typeof g === 'string')
    : ['authorization_code', 'refresh_token']

  const responseTypesRaw = obj['response_types']
  const responseTypes = Array.isArray(responseTypesRaw)
    ? (responseTypesRaw as unknown[]).filter((g): g is string => typeof g === 'string')
    : ['code']

  const scope = typeof obj['scope'] === 'string' ? (obj['scope'] as string) : 'openid'

  const metadata: RegisteredClientMetadata = {
    clientId,
    clientName: typeof obj['client_name'] === 'string' ? (obj['client_name'] as string) : undefined,
    clientUri: typeof obj['client_uri'] === 'string' ? (obj['client_uri'] as string) : undefined,
    logoUri: typeof obj['logo_uri'] === 'string' ? (obj['logo_uri'] as string) : undefined,
    policyUri: typeof obj['policy_uri'] === 'string' ? (obj['policy_uri'] as string) : undefined,
    tosUri: typeof obj['tos_uri'] === 'string' ? (obj['tos_uri'] as string) : undefined,
    redirectUris: redirectUris as string[],
    grantTypes: Array.from(new Set(grantTypes.length ? [...grantTypes, 'refresh_token'] : ['authorization_code', 'refresh_token'])),
    responseTypes: responseTypes.length ? responseTypes : ['code'],
    scope: scope.split(/\s+/).includes('openid') ? scope : `openid ${scope}`,
    tokenEndpointAuthMethod: 'none',
    defaultMaxAge: typeof obj['default_max_age'] === 'number' ? (obj['default_max_age'] as number) : undefined,
    requireAuthTime: typeof obj['require_auth_time'] === 'boolean' ? (obj['require_auth_time'] as boolean) : undefined,
    createdAt: Date.now(),
  }
  return { metadata }
}

export function createClientIdDocFetcher(deps: ClientIdDocFetcherDeps): ClientIdDocFetcher {
  const fetcher = deps.fetchImpl ?? fetch
  const ttl = deps.ttlSeconds ?? 3600
  const timeoutMs = deps.requestTimeoutMs ?? 3000
  const maxBody = deps.maxBodyBytes ?? 16384

  async function fromCache(clientId: string): Promise<RegisteredClientMetadata | undefined> {
    try {
      validClientIdOrThrow(clientId)
    } catch {
      return undefined
    }
    const key = toBase64Url(clientId)
    return deps.store.get<RegisteredClientMetadata>(CLIENT_ID_DOC_NS, key)
  }

  async function fetchAndCache(clientId: string): Promise<RegisteredClientMetadata | undefined> {
    const url = validClientIdOrThrow(clientId)
    const init: RequestInit = {
      method: 'GET',
      redirect: 'manual',
      headers: { Accept: 'application/ld+json, application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    }
    const res = await fetcher(url.toString(), init)
    if (res.status < 200 || res.status >= 300) return undefined
    const ct = res.headers?.get?.('content-type') ?? ''
    if (!ct.includes('application/ld+json') && !ct.includes('application/json')) {
      return undefined
    }
    const text = (await res.text()).slice(0, maxBody)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return undefined
    }
    const { metadata } = parseDoc(parsed, clientId)
    const key = toBase64Url(clientId)
    await deps.store.set(CLIENT_ID_DOC_NS, key, metadata, ttl)
    return metadata
  }

  return {
    async resolve(clientId: string): Promise<RegisteredClientMetadata | undefined> {
      const cached = await fromCache(clientId)
      if (cached) return cached
      try {
        return await fetchAndCache(clientId)
      } catch {
        return undefined
      }
    },
    async invalidate(clientId: string): Promise<void> {
      try {
        validClientIdOrThrow(clientId)
      } catch {
        return
      }
      const key = toBase64Url(clientId)
      await deps.store.delete(CLIENT_ID_DOC_NS, key)
    },
  }
}
