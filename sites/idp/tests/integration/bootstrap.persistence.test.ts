import { describe, it, expect } from 'vitest'
import { NetlifyBlobsStore, type BlobsFactory } from '../../src/store.blobs.js'
import type { Store } from '../../src/store.js'
import {
  createRegisterHandler,
  type RegisterHandlerDeps,
} from '../../src/handlers/register.js'
import {
  createAuthorizeHandler,
  type AuthorizeHandlerDeps,
} from '../../src/handlers/authorize.js'

class FakeBlobsStore {
  private data = new Map<string, { value: string; expiresAt?: number }>()
  async set(key: string, value: string, opts?: { metadata?: { ttl?: number } }): Promise<void> {
    const ttl = opts?.metadata?.ttl
    this.data.set(key, { value, expiresAt: ttl ? Date.now() + ttl * 1000 : undefined })
  }
  async get(key: string, opts?: { type: 'json' | 'text' }): Promise<any> {
    const e = this.data.get(key)
    if (!e) return null
    if (e.expiresAt && e.expiresAt <= Date.now()) {
      this.data.delete(key)
      return null
    }
    if (opts?.type === 'text' || opts?.type === 'json') return e.value
    return e.value
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key)
  }
  async list(): Promise<{ keys: { name: string }[] }> {
    const out: { name: string }[] = []
    for (const [k, e] of this.data.entries()) {
      if (!e.expiresAt || e.expiresAt > Date.now()) out.push({ name: k })
    }
    return { keys: out }
  }
}

function makeStore(blobs: FakeBlobsStore): { store: Store; blobs: FakeBlobsStore } {
  const factory: BlobsFactory = ((name: string) => blobs as any)
  return { store: new NetlifyBlobsStore(factory), blobs }
}

function buildAuthorizeUrl(clientId: string, redirectUri: string, state = 'cs'): string {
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

function buildOrcidAuthorizeUrl(): string {
  return 'https://sandbox.orcid.org/oauth/authorize?client_id=APP-XYZ&response_type=code'
}

describe('NetlifyBlobsStore-backed handler persistence across instances', () => {
  it('a client registered via one handler is accepted by another handler backed by the same store', async () => {
    const blobs = new FakeBlobsStore()
    const registerStore = makeStore(blobs).store
    const authorizeStore = makeStore(blobs).store
    expect(registerStore).not.toBe(authorizeStore)

    const register: RegisterHandlerDeps = { store: registerStore, issuer: 'https://idp.example' }
    const registerHandler = createRegisterHandler(register)

    const regRes = await registerHandler(new Request('https://idp.example/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'persistence app',
        redirect_uris: ['https://app.example/cb'],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: 'openid webid offline_access',
        token_endpoint_auth_method: 'none',
      }),
    }))
    expect(regRes.status).toBe(201)
    const reg = await regRes.json() as { client_id: string }
    expect(reg.client_id).toMatch(/^dyn_[a-f0-9]{32}$/)

    const authorize: AuthorizeHandlerDeps = {
      store: authorizeStore,
      issuer: 'https://idp.example',
      orcidIssuer: 'https://sandbox.orcid.org',
      orcidClientId: 'APP-XYZ',
      orcidRedirectUri: 'https://idp.example/orcid/cb',
      buildOrcidAuthorizeUrl: () => buildOrcidAuthorizeUrl(),
      stateTtlSeconds: 300,
    }
    const authorizeHandler = createAuthorizeHandler(authorize)

    const authRes = await authorizeHandler(new Request(buildAuthorizeUrl(reg.client_id, 'https://app.example/cb')))
    if (authRes.status !== 302) {
      throw new Error(`expected 302, got ${authRes.status}: ${await authRes.text()}`)
    }
    expect(authRes.status).toBe(302)
    expect(authRes.headers.get('Location')).toMatch(/^https:\/\/sandbox\.orcid\.org\/oauth\/authorize/)
  })

  it('authorize against the same backing store as register survives a cold restart of the in-process store adapter', async () => {
    const blobs = new FakeBlobsStore()
    const registerStore = makeStore(blobs).store
    const registerHandler = createRegisterHandler({ store: registerStore, issuer: 'https://idp.example' })
    const regRes = await registerHandler(new Request('https://idp.example/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: ['https://app.example/cb'],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: 'openid webid',
        token_endpoint_auth_method: 'none',
      }),
    }))
    const reg = await regRes.json() as { client_id: string }

    const freshStore = makeStore(blobs).store
    const freshAuthorize = createAuthorizeHandler({
      store: freshStore,
      issuer: 'https://idp.example',
      orcidIssuer: 'https://sandbox.orcid.org',
      orcidClientId: 'APP-XYZ',
      orcidRedirectUri: 'https://idp.example/orcid/cb',
      buildOrcidAuthorizeUrl: () => buildOrcidAuthorizeUrl(),
    })
    const res = await freshAuthorize(new Request(buildAuthorizeUrl(reg.client_id, 'https://app.example/cb')))
    expect(res.status).not.toBe(400)
    expect(res.status).toBe(302)
  })
})
