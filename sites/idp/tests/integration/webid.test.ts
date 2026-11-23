import { describe, it, expect, vi } from 'vitest'
import {
  createWebidHandler,
  type WebidHandlerDeps,
} from '../../src/handlers/webid.js'
import type { OrcidPublicApi } from '../../src/orcidPublicApi.js'

function makeDeps(overrides: Partial<WebidHandlerDeps> = {}): WebidHandlerDeps {
  return { issuer: 'https://idp.example', ...overrides }
}

describe('WebID profile handler', () => {
  it('returns Turtle profile declaring solid:oidcIssuer', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toMatch(/text\/turtle/)
    const body = await res.text()
    expect(body).toMatch(/@prefix solid: <http:\/\/www\.w3\.org\/ns\/solid\/terms#>\./)
    expect(body).toMatch(/<https:\/\/idp\.example\/profile\/0000-0001-2345-6789#me>/)
    expect(body).toMatch(/solid:oidcIssuer <https:\/\/idp\.example>/)
  })

  it('returns the same shape as before when orcidPublicApi is not injected', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789'))
    const body = await res.text()
    expect(body).not.toMatch(/foaf:/)
    expect(body).not.toMatch(/foaf:account/)
  })

  it('emits foaf:name and foaf:account when orcidPublicApi returns a profile', async () => {
    const orcidPublicApi: OrcidPublicApi = {
      fetchPersonalDetails: vi.fn(async (orcid: string) => ({
        givenName: 'Sofia',
        familyName: 'Garcia',
        creditName: 'Sofia Garcia',
      })),
    }
    const handler = createWebidHandler(makeDeps({ orcidPublicApi }))
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789'))
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toMatch(/foaf:name "Sofia Garcia"/)
    expect(body).toMatch(/foaf:givenName "Sofia"/)
    expect(body).toMatch(/foaf:familyName "Garcia"/)
    expect(body).toMatch(/foaf:account <https:\/\/orcid\.org\/0000-0001-2345-6789>/)
  })

  it('still returns 200 (without name) when orcidPublicApi returns null', async () => {
    const orcidPublicApi: OrcidPublicApi = {
      fetchPersonalDetails: vi.fn(async () => null),
    }
    const handler = createWebidHandler(makeDeps({ orcidPublicApi }))
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789'))
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).not.toMatch(/foaf:/)
  })

  it('still returns 200 (without name) when orcidPublicApi throws', async () => {
    const orcidPublicApi: OrcidPublicApi = {
      fetchPersonalDetails: vi.fn(async () => {
        throw new Error('boom')
      }),
    }
    const handler = createWebidHandler(makeDeps({ orcidPublicApi }))
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789'))
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).not.toMatch(/foaf:/)
  })

  it('returns 404 for a path that does not match /profile/:orcid', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/'))
    expect(res.status).toBe(404)
    const res2 = await handler(new Request('https://idp.example/profile/'))
    expect(res2.status).toBe(404)
  })

  it('returns 400 for an invalid ORCID iD in the path', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/not-an-orcid'))
    expect(res.status).toBe(400)
  })

  it('rejects non-GET', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789', { method: 'POST' }))
    expect(res.status).toBe(405)
  })

  it('echoes Origin and credentials on 200 responses', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789', {
      headers: { Origin: 'https://app.example' },
    }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(res.headers.get('Vary')).toBe('Origin')
  })

  it('echoes Origin and credentials on 400 responses', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/not-an-orcid', {
      headers: { Origin: 'https://app.example' },
    }))
    expect(res.status).toBe(400)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
  })

  it('handles CORS preflight with 204', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example',
        'Access-Control-Request-Method': 'GET',
      },
    }))
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    const allowHeaders = res.headers.get('Access-Control-Allow-Headers') ?? ''
    expect(allowHeaders).toContain('Authorization')
    expect(allowHeaders).toContain('DPoP')
  })

  it('emits Vary: Origin even when the request has no Origin header', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Vary')).toBe('Origin')
  })

  it('emits Vary: Origin on the 204 preflight', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789', {
      method: 'OPTIONS',
    }))
    expect(res.status).toBe(204)
    expect(res.headers.get('Vary')).toBe('Origin')
  })

  it('marks the WebID profile as private-cacheable so shared CDNs do not store the credentialed CORS response', async () => {
    const handler = createWebidHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/profile/0000-0001-2345-6789', {
      headers: { Origin: 'https://app.example' },
    }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=300')
    expect(res.headers.get('Netlify-CDN-Cache-Control')).toBe('no-store')
  })
})
