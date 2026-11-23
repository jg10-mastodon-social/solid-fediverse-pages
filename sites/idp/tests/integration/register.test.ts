import { describe, it, expect } from 'vitest'
import { InMemoryStore } from '../../src/store.js'
import {
  CLIENT_NS,
  createRegisterHandler,
  type RegisteredClientMetadata,
  type RegisterHandlerDeps,
} from '../../src/handlers/register.js'

function makeDeps(overrides: Partial<RegisterHandlerDeps> = {}): RegisterHandlerDeps {
  return {
    store: new InMemoryStore(),
    issuer: 'https://idp.example',
    ...overrides,
  }
}

function post(url: string, body: unknown): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('/register handler (dynamic client registration)', () => {
  it('issues a client_id URI and persists the registration metadata', async () => {
    const store = new InMemoryStore()
    const deps = makeDeps({ store })
    const handler = createRegisterHandler(deps)
    const res = await handler(post('https://idp.example/register', {
      client_name: 'Example App',
      redirect_uris: ['https://app.example/cb'],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope: 'openid webid',
      token_endpoint_auth_method: 'none',
    }))
    expect(res.status).toBe(201)
    const json = await res.json() as any
    expect(json.client_id).toMatch(/^dyn_[a-f0-9]{32}$/)
    expect(json.client_id).toBe(json.client_id)
    expect(json.client_name).toBe('Example App')
    expect(json.redirect_uris).toEqual(['https://app.example/cb'])
    expect(json.grant_types).toEqual(['authorization_code', 'refresh_token'])
    expect(json.response_types).toEqual(['code'])
    expect(json.token_endpoint_auth_method).toBe('none')
    expect(json.scope).toBe('openid webid')

    const stored = await store.get<any>('clients', json.client_id)
    expect(stored).toBeTruthy()
    expect(stored.clientId).toBe(json.client_id)
    expect(stored.redirectUris).toEqual(['https://app.example/cb'])
  })

  it('rejects missing redirect_uris', async () => {
    const deps = makeDeps()
    const handler = createRegisterHandler(deps)
    const res = await handler(post('https://idp.example/register', {
      client_name: 'X',
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope: 'openid',
    }))
    expect(res.status).toBe(400)
    expect(await res.text()).toMatch(/redirect_uris/)
  })

  it('rejects empty redirect_uris', async () => {
    const deps = makeDeps()
    const handler = createRegisterHandler(deps)
    const res = await handler(post('https://idp.example/register', {
      client_name: 'X',
      redirect_uris: [],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope: 'openid',
    }))
    expect(res.status).toBe(400)
  })

  it('rejects non-https redirect_uris', async () => {
    const deps = makeDeps()
    const handler = createRegisterHandler(deps)
    const res = await handler(post('https://idp.example/register', {
      redirect_uris: ['http://insecure.example/cb'],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope: 'openid',
    }))
    expect(res.status).toBe(400)
  })

  it('rejects scope missing openid', async () => {
    const deps = makeDeps()
    const handler = createRegisterHandler(deps)
    const res = await handler(post('https://idp.example/register', {
      redirect_uris: ['https://app.example/cb'],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope: 'profile',
    }))
    expect(res.status).toBe(400)
  })

  it.each(['none', 'client_secret_basic', 'client_secret_post'])(
    'negotiates requested token_endpoint_auth_method %s to public auth',
    async tokenEndpointAuthMethod => {
      const store = new InMemoryStore()
      const handler = createRegisterHandler(makeDeps({ store }))
      const res = await handler(post('https://idp.example/register', {
        redirect_uris: ['https://app.example/cb'],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: 'openid webid',
        token_endpoint_auth_method: tokenEndpointAuthMethod,
      }))
      expect(res.status).toBe(201)
      const json = await res.json() as Record<string, unknown>
      expect(json.token_endpoint_auth_method).toBe('none')
      expect((json as { client_secret?: unknown }).client_secret).toBeUndefined()
      const stored = await store.get<RegisteredClientMetadata>(CLIENT_NS, json.client_id as string)
      expect(stored).toBeTruthy()
      expect(stored?.tokenEndpointAuthMethod).toBe('none')
    },
  )

  it('registers the reported Solid File Manager payload as a public client', async () => {
    const store = new InMemoryStore()
    const handler = createRegisterHandler(makeDeps({ store }))
    const body = {
      client_name: 'Solid File Manager',
      application_type: 'web',
      redirect_uris: ['https://bourgeoa.github.io/solid-filemanager/'],
      subject_type: 'public',
      token_endpoint_auth_method: 'client_secret_basic',
      id_token_signed_response_alg: 'ES256',
      grant_types: ['authorization_code', 'refresh_token'],
    }
    const res = await handler(post('https://idp.example/register', body))
    expect(res.status).toBe(201)
    const json = await res.json() as Record<string, unknown>
    expect(json).toMatchObject({
      client_name: body.client_name,
      redirect_uris: body.redirect_uris,
      token_endpoint_auth_method: 'none',
      grant_types: body.grant_types,
    })
    expect((json as { client_secret?: unknown }).client_secret).toBeUndefined()
    const stored = await store.get<RegisteredClientMetadata>(CLIENT_NS, json.client_id as string)
    expect(stored).toMatchObject({
      tokenEndpointAuthMethod: 'none',
      redirectUris: body.redirect_uris,
    })
  })

  it.each(['private_key_jwt', 'client_secret_jwt', 'made-up', '', null, 42, false, {}])(
    'rejects unsupported or malformed token_endpoint_auth_method %j',
    async tokenEndpointAuthMethod => {
      const handler = createRegisterHandler(makeDeps())
      const res = await handler(post('https://idp.example/register', {
        redirect_uris: ['https://app.example/cb'],
        scope: 'openid',
        token_endpoint_auth_method: tokenEndpointAuthMethod,
      }))
      expect(res.status).toBe(400)
      const json = await res.json() as { error: string }
      expect(json.error).toBe('invalid_client_metadata')
    },
  )

  it('supports JSON-LD @context header (Solid-OIDC)', async () => {
    const store = new InMemoryStore()
    const deps = makeDeps({ store })
    const handler = createRegisterHandler(deps)
    const res = await handler(new Request('https://idp.example/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/ld+json',
      },
      body: JSON.stringify({
        '@context': ['https://www.w3.org/ns/solid/oidc-context.jsonld'],
        client_name: 'LD App',
        redirect_uris: ['https://app.example/cb'],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: 'openid webid',
        token_endpoint_auth_method: 'none',
      }),
    }))
    expect(res.status).toBe(201)
  })

  it('handles CORS preflight with 204', async () => {
    const handler = createRegisterHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/register', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    }))
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST')
    const allowHeaders = res.headers.get('Access-Control-Allow-Headers') ?? ''
    expect(allowHeaders).toContain('Content-Type')
    expect(allowHeaders).toContain('Authorization')
    expect(allowHeaders).toContain('DPoP')
  })

  it('echoes Origin and credentials on success responses', async () => {
    const handler = createRegisterHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://app.example',
      },
      body: JSON.stringify({
        client_name: 'CORS App',
        redirect_uris: ['https://app.example/cb'],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: 'openid webid',
        token_endpoint_auth_method: 'none',
      }),
    }))
    expect(res.status).toBe(201)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
  })

  it('echoes Origin and credentials on error responses', async () => {
    const handler = createRegisterHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://app.example',
      },
      body: JSON.stringify({}),
    }))
    expect(res.status).toBe(400)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
  })
})
