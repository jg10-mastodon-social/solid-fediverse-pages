import { describe, it, expect } from 'vitest'
import { InMemoryStore } from '../../src/store.js'
import { createClientIdDocFetcher, CLIENT_ID_DOC_NS } from '../../src/handlers/clientIdDoc.js'
import type { RegisteredClientMetadata } from '../../src/handlers/register.js'

function makeFetcher(opts: {
  store?: InMemoryStore
  fetchImpl?: typeof fetch
  ttlSeconds?: number
} = {}) {
  const store = opts.store ?? new InMemoryStore()
  const fetcher = createClientIdDocFetcher({
    store,
    fetchImpl: opts.fetchImpl,
    ttlSeconds: opts.ttlSeconds ?? 60,
    requestTimeoutMs: 1000,
    maxBodyBytes: 4096,
  })
  return { store, fetcher }
}

function jsonResponse(body: unknown, status = 200, contentType = 'application/ld+json'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': contentType },
  })
}

const VALID_DOC = (clientId: string) => ({
  '@context': 'https://www.w3.org/ns/solid/oidc-context.jsonld',
  client_id: clientId,
  client_name: 'Example',
  redirect_uris: ['https://app.example/cb'],
  scope: 'openid webid',
  grant_types: ['authorization_code'],
  response_types: ['code'],
})

describe('ClientIdDocFetcher', () => {
  it('returns undefined for non-URL client ids', async () => {
    const { fetcher } = makeFetcher()
    const result = await fetcher.resolve('not-a-url')
    expect(result).toBeUndefined()
  })

  it('returns undefined for non-http(s) schemes', async () => {
    const { fetcher } = makeFetcher()
    expect(await fetcher.resolve('ftp://example.com/id')).toBeUndefined()
    expect(await fetcher.resolve('javascript:alert(1)')).toBeUndefined()
    expect(await fetcher.resolve('file:///etc/passwd')).toBeUndefined()
  })

  it('blocks loopback / private hostnames (SSRF)', async () => {
    const { fetcher } = makeFetcher()
    expect(await fetcher.resolve('http://127.0.0.1/id')).toBeUndefined()
    expect(await fetcher.resolve('http://localhost/id')).toBeUndefined()
    expect(await fetcher.resolve('http://10.0.0.1/id')).toBeUndefined()
    expect(await fetcher.resolve('http://172.16.0.1/id')).toBeUndefined()
    expect(await fetcher.resolve('http://192.168.1.1/id')).toBeUndefined()
    expect(await fetcher.resolve('http://169.254.169.254/latest/meta-data')).toBeUndefined()
    expect(await fetcher.resolve('http://[::1]/id')).toBeUndefined()
    expect(await fetcher.resolve('http://[fc00::1]/id')).toBeUndefined()
    expect(await fetcher.resolve('http://metadata.google.internal/id')).toBeUndefined()
  })

  it('fetches, validates and caches a valid Client ID Document', async () => {
    const { store, fetcher } = makeFetcher()
    let calls = 0
    const fetchImpl = async (url: string) => {
      calls++
      expect(url).toBe('https://app.example/id')
      return jsonResponse(VALID_DOC('https://app.example/id'))
    }
    const f = createClientIdDocFetcher({
      store,
      fetchImpl: fetchImpl as typeof fetch,
      ttlSeconds: 60,
      requestTimeoutMs: 1000,
    })
    const m1 = await f.resolve('https://app.example/id')
    expect(calls).toBe(1)
    expect(m1).toBeTruthy()
    expect((m1 as RegisteredClientMetadata).clientId).toBe('https://app.example/id')
    expect((m1 as RegisteredClientMetadata).redirectUris).toEqual(['https://app.example/cb'])
    expect((m1 as RegisteredClientMetadata).scope).toContain('openid')

    const m2 = await f.resolve('https://app.example/id')
    expect(calls).toBe(1)
    expect(m2).toEqual(m1)
  })

  it('rejects documents missing the solid oidc @context', async () => {
    const { store, fetcher } = makeFetcher()
    const fetchImpl = async () => jsonResponse({
      client_id: 'https://app.example/id',
      redirect_uris: ['https://app.example/cb'],
    })
    const f = createClientIdDocFetcher({ store, fetchImpl: fetchImpl as typeof fetch, ttlSeconds: 60 })
    expect(await f.resolve('https://app.example/id')).toBeUndefined()
  })

  it('rejects documents whose client_id does not match the request URL', async () => {
    const { store, fetcher } = makeFetcher()
    const fetchImpl = async () => jsonResponse({
      '@context': 'https://www.w3.org/ns/solid/oidc-context.jsonld',
      client_id: 'https://attacker.example/id',
      redirect_uris: ['https://attacker.example/cb'],
    })
    const f = createClientIdDocFetcher({ store, fetchImpl: fetchImpl as typeof fetch, ttlSeconds: 60 })
    expect(await f.resolve('https://app.example/id')).toBeUndefined()
  })

  it('rejects documents with empty redirect_uris', async () => {
    const { store, fetcher } = makeFetcher()
    const fetchImpl = async () => jsonResponse({
      '@context': 'https://www.w3.org/ns/solid/oidc-context.jsonld',
      client_id: 'https://app.example/id',
      redirect_uris: [],
    })
    const f = createClientIdDocFetcher({ store, fetchImpl: fetchImpl as typeof fetch, ttlSeconds: 60 })
    expect(await f.resolve('https://app.example/id')).toBeUndefined()
  })

  it('rejects non-2xx responses', async () => {
    const { store, fetcher } = makeFetcher()
    const fetchImpl = async () => jsonResponse({}, 404)
    const f = createClientIdDocFetcher({ store, fetchImpl: fetchImpl as typeof fetch, ttlSeconds: 60 })
    expect(await f.resolve('https://app.example/id')).toBeUndefined()
  })

  it('rejects non-JSON content types', async () => {
    const { store, fetcher } = makeFetcher()
    const fetchImpl = async () => new Response('<html></html>', {
      status: 200, headers: { 'Content-Type': 'text/html' },
    })
    const f = createClientIdDocFetcher({ store, fetchImpl: fetchImpl as typeof fetch, ttlSeconds: 60 })
    expect(await f.resolve('https://app.example/id')).toBeUndefined()
  })

  it('returns undefined on network error and does not cache', async () => {
    const store = new InMemoryStore()
    let calls = 0
    const fetchImpl = async () => { calls++; throw new Error('connect ECONNREFUSED') }
    const f = createClientIdDocFetcher({ store, fetchImpl: fetchImpl as typeof fetch, ttlSeconds: 60 })
    expect(await f.resolve('https://app.example/id')).toBeUndefined()
    expect(await f.resolve('https://app.example/id')).toBeUndefined()
    expect(calls).toBe(2)
    const cacheKey = Buffer.from('https://app.example/id').toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect(await store.get(CLIENT_ID_DOC_NS, cacheKey)).toBeUndefined()
  })

  it('caches different client_ids under different keys', async () => {
    const store = new InMemoryStore()
    const fetchImpl = async (url: string) => jsonResponse(VALID_DOC(url))
    const f = createClientIdDocFetcher({ store, fetchImpl: fetchImpl as typeof fetch, ttlSeconds: 60 })
    const m1 = await f.resolve('https://app1.example/id')
    const m2 = await f.resolve('https://app2.example/id')
    expect((m1 as RegisteredClientMetadata).clientId).toBe('https://app1.example/id')
    expect((m2 as RegisteredClientMetadata).clientId).toBe('https://app2.example/id')
  })

  it('invalidate() removes the cached entry', async () => {
    const store = new InMemoryStore()
    const fetchImpl = async (url: string) => jsonResponse(VALID_DOC(url))
    const f = createClientIdDocFetcher({ store, fetchImpl: fetchImpl as typeof fetch, ttlSeconds: 60 })
    await f.resolve('https://app.example/id')
    await f.invalidate('https://app.example/id')
    const cacheKey = Buffer.from('https://app.example/id').toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect(await store.get(CLIENT_ID_DOC_NS, cacheKey)).toBeUndefined()
  })

  it('falls through to fetch when cache entry has expired', async () => {
    const store = new InMemoryStore()
    let calls = 0
    const fetchImpl = async (url: string) => { calls++; return jsonResponse(VALID_DOC(url)) }
    const f = createClientIdDocFetcher({ store, fetchImpl: fetchImpl as typeof fetch, ttlSeconds: 1 })
    await f.resolve('https://app.example/id')
    expect(calls).toBe(1)
    const cacheKey = Buffer.from('https://app.example/id').toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    await store.set(CLIENT_ID_DOC_NS, cacheKey, {
      clientId: 'https://app.example/id',
      redirectUris: ['https://app.example/cb'],
      grantTypes: ['authorization_code'],
      responseTypes: ['code'],
      scope: 'openid',
      tokenEndpointAuthMethod: 'none',
      createdAt: Date.now(),
    } as any, -10)
    await f.resolve('https://app.example/id')
    expect(calls).toBe(2)
  })
})
