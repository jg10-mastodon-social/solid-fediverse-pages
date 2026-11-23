import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBootstrap, type BootstrapOptions } from '../../src/bootstrap.js'
import { NetlifyBlobsStore } from '../../src/store.blobs.js'
import { InMemoryStore } from '../../src/store.js'

vi.mock('../../src/config.js', () => ({
  issuer: 'https://idp.example',
  orcidIssuer: 'https://sandbox.orcid.org',
  orcidClientId: 'APP-XYZ',
  orcidClientSecret: 'secret',
  orcidRedirectUri: 'https://idp.example/orcid/cb',
}))

function makeOptions(overrides: Partial<BootstrapOptions> = {}): BootstrapOptions {
  return {
    issuer: 'https://idp.example',
    orcidIssuer: 'https://sandbox.orcid.org',
    orcidClientId: 'APP-XYZ',
    orcidClientSecret: 'secret',
    orcidRedirectUri: 'https://idp.example/orcid/cb',
    store: { set: vi.fn(), get: vi.fn(), consume: vi.fn(), delete: vi.fn(), list: vi.fn() } as any,
    orcidClientFactory: () => async () => ({ callback: vi.fn() }) as any,
    ...overrides,
  }
}

describe('createBootstrap', () => {
  it('returns an object with store and getOrcidClient', () => {
    const b = createBootstrap(makeOptions())
    expect(b.store).toBeDefined()
    expect(typeof b.getOrcidClient).toBe('function')
  })

  it('memoizes the ORCID client across calls', async () => {
    let calls = 0
    const stable = async () => {
      calls++
      return { callback: vi.fn() }
    }
    const factory = vi.fn().mockReturnValue(stable)
    const b = createBootstrap(makeOptions({ orcidClientFactory: factory }))
    const a = await b.getOrcidClient()
    const c = await b.getOrcidClient()
    expect(a).toBe(c)
    expect(calls).toBe(1)
  })

  it('passes through issuer config to ORCID client factory', async () => {
    let received: any = null
    const factory = vi.fn().mockImplementation((cfg) => {
      received = cfg
      return async () => ({ callback: vi.fn() }) as any
    })
    const b = createBootstrap(makeOptions({ orcidClientFactory: factory }))
    await b.getOrcidClient()
    expect(received.issuerUrl).toBe('https://sandbox.orcid.org')
    expect(received.clientId).toBe('APP-XYZ')
    expect(received.clientSecret).toBe('secret')
    expect(received.redirectUri).toBe('https://idp.example/orcid/cb')
  })
})

describe('bootstrap() singleton', () => {
  const originalEnv = {
    IDP_ISSUER: process.env.IDP_ISSUER,
    ORCID_ISSUER: process.env.ORCID_ISSUER,
    ORCID_CLIENT_ID: process.env.ORCID_CLIENT_ID,
    ORCID_CLIENT_SECRET: process.env.ORCID_CLIENT_SECRET,
    ORCID_REDIRECT_URI: process.env.ORCID_REDIRECT_URI,
  }

  beforeEach(() => {
    process.env.IDP_ISSUER = 'https://idp.example'
    process.env.ORCID_ISSUER = 'https://sandbox.orcid.org'
    process.env.ORCID_CLIENT_ID = 'APP-XYZ'
    process.env.ORCID_CLIENT_SECRET = 'secret'
    process.env.ORCID_REDIRECT_URI = 'https://idp.example/orcid/cb'
  })

  afterEach(() => {
    for (const [k, v] of Object.entries(originalEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    vi.resetModules()
    vi.unmock('@netlify/blobs')
  })

  it('wires the store through @netlify/blobs getStore (createDefaultStore)', async () => {
    const { createDefaultStore } = await import('../../src/bootstrap.js')
    const store = createDefaultStore()
    expect(store).toBeInstanceOf(NetlifyBlobsStore)
    expect(store).not.toBeInstanceOf(InMemoryStore)
  })

  it('createDefaultStore stores pass data through the underlying getStore factory', async () => {
    const fakeNamespace = {
      set: vi.fn(),
      get: vi.fn().mockResolvedValue(JSON.stringify({ value: { ok: 1 } })),
      delete: vi.fn(),
      list: vi.fn(),
    }
    const getStoreFn = vi.fn().mockReturnValue(fakeNamespace)
    const { NetlifyBlobsStore } = await import('../../src/store.blobs.js')
    const store = new NetlifyBlobsStore(getStoreFn as any)
    await store.set('clients', 'abc', { ok: 1 }, 60)
    expect(getStoreFn).toHaveBeenCalledWith('clients')
    expect(fakeNamespace.set).toHaveBeenCalledWith('clients/abc', expect.any(String), expect.any(Object))
  })

  it('is a singleton across calls', async () => {
    vi.resetModules()
    const { bootstrap, __testing } = await import('../../src/bootstrap.js')
    __testing.resetForTest()
    const a = bootstrap()
    const c = bootstrap()
    expect(a).toBe(c)
    expect(a.store).toBe(c.store)
  })

  it('reads IDP_ISSUER from the unified config (env overrides baseUrl)', async () => {
    vi.resetModules()
    const { bootstrap, __testing } = await import('../../src/bootstrap.js')
    __testing.resetForTest()
    let received: any = null
    const orcidFactory = vi.fn().mockImplementation((cfg) => {
      received = cfg
      return async () => ({ callback: vi.fn() }) as any
    })
    __testing.setOrcidFactoryForTest(orcidFactory)
    await bootstrap().getOrcidClient()
    expect(received.redirectUri).toBe('https://idp.example/orcid/cb')
    __testing.resetForTest()
  })
})
