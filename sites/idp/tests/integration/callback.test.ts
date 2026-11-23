import { describe, it, expect, vi } from 'vitest'
import { InMemoryStore } from '../../src/store.js'
import {
  createCallbackHandler,
  type CallbackHandlerDeps,
} from '../../src/handlers/callback.js'

function makeDeps(overrides: Partial<CallbackHandlerDeps> = {}): CallbackHandlerDeps {
  const store = new InMemoryStore()
  return {
    store,
    issuer: 'https://idp.example',
    orcidRedirectUri: 'https://idp.example/orcid/cb',
    orcidClient: { callback: vi.fn() } as any,
    exchangeOrcidCode: vi.fn().mockResolvedValue({
      orcidSub: '0000-0001-2345-6789',
      accessToken: 'orcid-access',
      idToken: 'orcid-id',
    }),
    codeTtlSeconds: 60,
    ...overrides,
  }
}

async function seedAuthRequest(store: InMemoryStore, key: string, value: any) {
  await store.set('auth-requests', key, value, 300)
}

describe('/orcid/cb handler', () => {
  it('exchanges ORCID code and redirects to client redirect_uri with new code', async () => {
    const store = new InMemoryStore()
    await seedAuthRequest(store, 'orcid-state-1', {
      clientId: 'https://app.example/id',
      redirectUri: 'https://app.example/cb',
      scope: 'openid webid',
      clientState: 'client-csrf',
      codeChallenge: 'ch',
      codeChallengeMethod: 'S256',
      idpCodeVerifier: 'unused-here',
      orcidAuthorizeState: 'orcid-state-1',
      createdAt: Date.now(),
    })
    const deps = makeDeps({ store })
    const handler = createCallbackHandler(deps)
    const url = 'https://idp.example/orcid/cb?code=orcid-auth-code&state=orcid-state-1'
    const res = await handler(new Request(url))
    expect(res.status).toBe(302)
    const loc = res.headers.get('Location')!
    const u = new URL(loc)
    expect(u.origin + u.pathname).toBe('https://app.example/cb')
    expect(u.searchParams.get('state')).toBe('client-csrf')
    expect(u.searchParams.get('code')).toBeTruthy()
    expect(u.searchParams.get('iss')).toBe('https://idp.example')
    expect(decodeURIComponent(loc)).toMatch(/[?&]iss=https:\/\/idp\.example(?:&|$)/)
    expect((deps.exchangeOrcidCode as any).mock.calls[0][1]).toEqual({
      code: 'orcid-auth-code',
      codeVerifier: 'unused-here',
      redirectUri: 'https://idp.example/orcid/cb',
    })

    const codes = await store.list('codes')
    expect(codes.length).toBe(1)
    const c = await store.get<any>('codes', codes[0]!)
    expect(c.clientId).toBe('https://app.example/id')
    expect(c.orcidSub).toBe('0000-0001-2345-6789')
    expect(c.codeChallenge).toBe('ch')

    expect(await store.get('auth-requests', 'orcid-state-1')).toBeUndefined()
  })

  it('returns 400 on ORCID error params (access_denied)', async () => {
    const deps = makeDeps()
    const handler = createCallbackHandler(deps)
    const res = await handler(new Request('https://idp.example/orcid/cb?error=access_denied&error_description=user+denied'))
    expect(res.status).toBe(400)
  })

  it('returns 400 when state does not match any pending request', async () => {
    const deps = makeDeps()
    const handler = createCallbackHandler(deps)
    const res = await handler(new Request('https://idp.example/orcid/cb?code=foo&state=unknown'))
    expect(res.status).toBe(400)
  })

  it('returns 500 when ORCID exchange throws', async () => {
    const store = new InMemoryStore()
    await seedAuthRequest(store, 's', {
      clientId: 'cid', redirectUri: 'https://r.example/cb', scope: 'openid',
      clientState: 'cs', codeChallenge: 'ch', codeChallengeMethod: 'S256',
      idpCodeVerifier: 'v', orcidAuthorizeState: 's', createdAt: Date.now(),
    })
    const deps = makeDeps({
      store,
      exchangeOrcidCode: vi.fn().mockRejectedValue(new Error('orcid down')),
    })
    const handler = createCallbackHandler(deps)
    const res = await handler(new Request('https://idp.example/orcid/cb?code=foo&state=s'))
    expect(res.status).toBe(500)
  })
})
