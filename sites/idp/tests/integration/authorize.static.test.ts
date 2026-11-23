import { describe, it, expect } from 'vitest'
import { InMemoryStore } from '../../src/store.js'
import {
  createAuthorizeHandler,
  type AuthorizeHandlerDeps,
} from '../../src/handlers/authorize.js'
import { createClientIdDocFetcher } from '../../src/handlers/clientIdDoc.js'
import { CLIENT_ID_DOC_NS } from '../../src/handlers/clientIdDoc.js'

const EXTERNAL_CLIENT_ID = 'https://app.example/id'
const DOCUMENT = {
  '@context': 'https://www.w3.org/ns/solid/oidc-context.jsonld',
  client_id: EXTERNAL_CLIENT_ID,
  client_name: 'Static App',
  redirect_uris: ['https://app.example/cb'],
  scope: 'openid webid offline_access',
  grant_types: ['authorization_code'],
  response_types: ['code'],
}

interface DepsOverrides extends Partial<AuthorizeHandlerDeps> {
  fetchImpl?: typeof fetch
  store?: InMemoryStore
}

function makeDeps(overrides: DepsOverrides = {}): AuthorizeHandlerDeps {
  const store = overrides.store ?? new InMemoryStore()
  const { fetchImpl, store: _ignored, ...rest } = overrides
  const fetcher = createClientIdDocFetcher({
    store,
    fetchImpl: fetchImpl as typeof fetch | undefined,
    ttlSeconds: 60,
  })
  const base: AuthorizeHandlerDeps = {
    store,
    issuer: 'https://idp.example',
    orcidIssuer: 'https://sandbox.orcid.org',
    orcidClientId: 'APP-XYZ',
    orcidRedirectUri: 'https://idp.example/orcid/cb',
    clientIdDocFetcher: fetcher,
    buildOrcidAuthorizeUrl: (cfg, args) =>
      `https://sandbox.orcid.org/oauth/authorize?client_id=${encodeURIComponent(cfg.clientId)}&response_type=code&scope=openid&redirect_uri=${encodeURIComponent(cfg.redirectUri)}&state=${encodeURIComponent(args.state)}&code_challenge=${encodeURIComponent(args.codeChallenge)}&code_challenge_method=S256`,
    stateTtlSeconds: 300,
  }
  return { ...base, ...rest }
}

function authorizeUrl(clientId: string, redirectUri: string, state = 'cs'): string {
  const u = new URL('https://idp.example/authorize')
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', clientId)
  u.searchParams.set('redirect_uri', redirectUri)
  u.searchParams.set('scope', 'openid webid offline_access')
  u.searchParams.set('state', state)
  u.searchParams.set('code_challenge', 'ch')
  u.searchParams.set('code_challenge_method', 'S256')
  return u.toString()
}

describe('authorize handler with dereferenceable external client_id', () => {
  it('fetches the Client ID Document and accepts a matching redirect_uri', async () => {
    const store = new InMemoryStore()
    let calls = 0
    const fetchImpl: typeof fetch = async (url) => {
      calls++
      expect(typeof url === 'string' ? url : url.toString()).toBe(EXTERNAL_CLIENT_ID)
      return new Response(JSON.stringify(DOCUMENT), {
        status: 200,
        headers: { 'Content-Type': 'application/ld+json' },
      })
    }
    const deps = makeDeps({ store, fetchImpl })
    const handler = createAuthorizeHandler(deps)
    const res = await handler(new Request(authorizeUrl(EXTERNAL_CLIENT_ID, 'https://app.example/cb')))
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toMatch(/^https:\/\/sandbox\.orcid\.org\/oauth\/authorize/)
    expect(calls).toBe(1)

    const keys = await store.list('auth-requests')
    expect(keys.length).toBe(1)
    const stored = await store.get<any>('auth-requests', keys[0]!)
    expect(stored.clientId).toBe(EXTERNAL_CLIENT_ID)
    expect(stored.redirectUri).toBe('https://app.example/cb')
  })

  it('rejects a redirect_uri not registered in the external document', async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify(DOCUMENT), {
        status: 200,
        headers: { 'Content-Type': 'application/ld+json' },
      })
    const deps = makeDeps({ fetchImpl })
    const handler = createAuthorizeHandler(deps)
    const res = await handler(new Request(authorizeUrl(EXTERNAL_CLIENT_ID, 'https://evil.example/cb')))
    expect(res.status).toBe(400)
    const text = await res.text()
    expect(text).toMatch(/redirect_uri/)
  })

  it('caches the fetched document so the URL is fetched only once', async () => {
    const store = new InMemoryStore()
    let calls = 0
    const fetchImpl: typeof fetch = async () => { calls++; return new Response(JSON.stringify(DOCUMENT), {
      status: 200, headers: { 'Content-Type': 'application/ld+json' },
    }) }
    const deps = makeDeps({ store, fetchImpl })
    const handler = createAuthorizeHandler(deps)
    await handler(new Request(authorizeUrl(EXTERNAL_CLIENT_ID, 'https://app.example/cb', 'a')))
    await handler(new Request(authorizeUrl(EXTERNAL_CLIENT_ID, 'https://app.example/cb', 'b')))
    expect(calls).toBe(1)
    const cacheKeys = await store.list(CLIENT_ID_DOC_NS)
    expect(cacheKeys.length).toBe(1)
  })

  it('returns 400 (not 5xx) when the external URL is unreachable', async () => {
    const fetchImpl = async () => { throw new Error('ECONNREFUSED') }
    const deps = makeDeps({ fetchImpl })
    const handler = createAuthorizeHandler(deps)
    const res = await handler(new Request(authorizeUrl(EXTERNAL_CLIENT_ID, 'https://app.example/cb')))
    expect(res.status).toBe(400)
  })

  it('does not dereference the issuer URL itself (only foreign URLs)', async () => {
    const store = new InMemoryStore()
    let calls = 0
    const fetchImpl: typeof fetch = async (url) => {
      calls++
      return new Response(JSON.stringify({ ...DOCUMENT, client_id: typeof url === 'string' ? url : url.toString() }), {
        status: 200, headers: { 'Content-Type': 'application/ld+json' },
      })
    }
    const deps = makeDeps({ store, fetchImpl, issuer: 'https://self.example' })
    const handler = createAuthorizeHandler(deps)
    const res = await handler(new Request(authorizeUrl('https://self.example', 'https://app.example/cb')))
    expect(res.status).toBe(400)
    expect(calls).toBe(0)
  })

  it('rejects the request when the document is missing the solid oidc @context', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({
      client_id: EXTERNAL_CLIENT_ID,
      redirect_uris: ['https://app.example/cb'],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const deps = makeDeps({ fetchImpl })
    const handler = createAuthorizeHandler(deps)
    const res = await handler(new Request(authorizeUrl(EXTERNAL_CLIENT_ID, 'https://app.example/cb')))
    expect(res.status).toBe(400)
  })
})
