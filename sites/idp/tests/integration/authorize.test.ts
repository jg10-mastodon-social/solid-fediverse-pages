import { describe, it, expect } from 'vitest'
import { InMemoryStore } from '../../src/store.js'
import {
  createAuthorizeHandler,
  type AuthorizeHandlerDeps,
} from '../../src/handlers/authorize.js'

function makeDeps(overrides: Partial<AuthorizeHandlerDeps> = {}): AuthorizeHandlerDeps {
  return {
    store: new InMemoryStore(),
    issuer: 'https://idp.example',
    orcidIssuer: 'https://sandbox.orcid.org',
    orcidClientId: 'APP-XYZ',
    orcidRedirectUri: 'https://idp.example/orcid/cb',
    registeredClients: new Map([
      ['https://app.example/id', {
        clientId: 'https://app.example/id',
        clientName: 'Test',
        redirectUris: ['https://app.example/cb'],
        grantTypes: ['authorization_code', 'refresh_token'],
        responseTypes: ['code'],
        scope: 'openid webid offline_access',
        tokenEndpointAuthMethod: 'none',
        createdAt: 1700000000000,
      }],
    ]),
    buildOrcidAuthorizeUrl: (cfg, args) =>
      `https://sandbox.orcid.org/oauth/authorize?client_id=${encodeURIComponent(cfg.clientId)}&response_type=code&scope=openid&redirect_uri=${encodeURIComponent(cfg.redirectUri)}&state=${encodeURIComponent(args.state)}&code_challenge=${encodeURIComponent(args.codeChallenge)}&code_challenge_method=${encodeURIComponent(args.codeChallengeMethod)}`,
    stateTtlSeconds: 300,
    ...overrides,
  }
}

function req(url: string): Request {
  return new Request(url, { method: 'GET' })
}

describe('/authorize handler', () => {
  it('302 redirects to ORCID with required params and persists state', async () => {
    const store = new InMemoryStore()
    const deps = makeDeps({ store })
    const handler = createAuthorizeHandler(deps)
    const url = 'https://idp.example/authorize?response_type=code&client_id=https%3A%2F%2Fapp.example%2Fid&redirect_uri=https%3A%2F%2Fapp.example%2Fcb&scope=openid+webid&state=client-state&code_challenge=ch&code_challenge_method=S256'
    const res = await handler(req(url))
    expect(res.status).toBe(302)
    const loc = res.headers.get('Location')!
    expect(loc).toMatch(/^https:\/\/sandbox\.orcid\.org\/oauth\/authorize/)
    const u = new URL(loc)
    expect(u.searchParams.get('client_id')).toBe('APP-XYZ')
    expect(u.searchParams.get('response_type')).toBe('code')
    expect(u.searchParams.get('scope')).toBe('openid')
    expect(u.searchParams.get('redirect_uri')).toBe('https://idp.example/orcid/cb')

    const keys = await store.list('auth-requests')
    expect(keys.length).toBe(1)
    const saved = await store.get<any>('auth-requests', keys[0]!)
    expect(saved.clientId).toBe('https://app.example/id')
    expect(saved.redirectUri).toBe('https://app.example/cb')
    expect(saved.codeChallenge).toBe('ch')
    expect(saved.codeChallengeMethod).toBe('S256')
    expect(saved.clientState).toBe('client-state')
  })

  it('rejects unknown client_id with 400', async () => {
    const deps = makeDeps()
    const handler = createAuthorizeHandler(deps)
    const res = await handler(
      req('https://idp.example/authorize?response_type=code&client_id=https://unknown/id&redirect_uri=https://app.example/cb&scope=openid&state=s&code_challenge=c&code_challenge_method=S256')
    )
    expect(res.status).toBe(400)
  })

  it('rejects unregistered redirect_uri with 400', async () => {
    const deps = makeDeps()
    const handler = createAuthorizeHandler(deps)
    const res = await handler(
      req('https://idp.example/authorize?response_type=code&client_id=https%3A%2F%2Fapp.example%2Fid&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&scope=openid&state=s&code_challenge=c&code_challenge_method=S256')
    )
    expect(res.status).toBe(400)
  })

  it('rejects unsupported response_type', async () => {
    const deps = makeDeps()
    const handler = createAuthorizeHandler(deps)
    const res = await handler(
      req('https://idp.example/authorize?response_type=token&client_id=https%3A%2F%2Fapp.example%2Fid&redirect_uri=https%3A%2F%2Fapp.example%2Fcb&scope=openid&state=s&code_challenge=c&code_challenge_method=S256')
    )
    expect(res.status).toBe(400)
  })

  it('rejects missing PKCE code_challenge', async () => {
    const deps = makeDeps()
    const handler = createAuthorizeHandler(deps)
    const res = await handler(
      req('https://idp.example/authorize?response_type=code&client_id=https%3A%2F%2Fapp.example%2Fid&redirect_uri=https%3A%2F%2Fapp.example%2Fcb&scope=openid&state=s&code_challenge_method=S256')
    )
    expect(res.status).toBe(400)
  })

  it('rejects unsupported code_challenge_method', async () => {
    const deps = makeDeps()
    const handler = createAuthorizeHandler(deps)
    const res = await handler(
      req('https://idp.example/authorize?response_type=code&client_id=https%3A%2F%2Fapp.example%2Fid&redirect_uri=https%3A%2F%2Fapp.example%2Fcb&scope=openid&state=s&code_challenge=c&code_challenge_method=plain')
    )
    expect(res.status).toBe(400)
  })

  it('rejects scope missing openid', async () => {
    const deps = makeDeps()
    const handler = createAuthorizeHandler(deps)
    const res = await handler(
      req('https://idp.example/authorize?response_type=code&client_id=https%3A%2F%2Fapp.example%2Fid&redirect_uri=https%3A%2F%2Fapp.example%2Fcb&scope=profile&state=s&code_challenge=c&code_challenge_method=S256')
    )
    expect(res.status).toBe(400)
  })
})
