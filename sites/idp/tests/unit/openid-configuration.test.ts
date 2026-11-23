import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

describe('openid-configuration handler', () => {
  const originalIssuer = process.env.IDP_ISSUER

  beforeEach(() => {
    process.env.IDP_ISSUER = 'https://idp.example'
  })

  afterEach(() => {
    if (originalIssuer === undefined) delete process.env.IDP_ISSUER
    else process.env.IDP_ISSUER = originalIssuer
    vi.resetModules()
  })

  async function loadHandler() {
    vi.resetModules()
    const mod = await import('../../netlify/functions/openid-configuration.mts')
    return mod.default as (req: Request) => Promise<Response>
  }

  it('echoes Origin and credentials on the discovery document', async () => {
    const handler = await loadHandler()
    const res = await handler(new Request('https://idp.example/.well-known/openid-configuration', {
      headers: { Origin: 'https://app.example' },
    }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(res.headers.get('Vary')).toBe('Origin')
    expect(res.headers.get('Content-Type')).toMatch(/application\/json/)
  })

  it('advertises RFC 9207 authorization_response_iss_parameter_supported', async () => {
    const handler = await loadHandler()
    const res = await handler(new Request('https://idp.example/.well-known/openid-configuration'))
    const body = await res.json() as Record<string, unknown>
    expect(body.authorization_response_iss_parameter_supported).toBe(true)
    expect(body.issuer).toBe('https://idp.example')
  })

  it('omits CORS headers when no Origin is present', async () => {
    const handler = await loadHandler()
    const res = await handler(new Request('https://idp.example/.well-known/openid-configuration'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull()
  })

  it('opts out of Netlify Edge caching so shared CDNs do not store the credentialed CORS response', async () => {
    const handler = await loadHandler()
    const res = await handler(new Request('https://idp.example/.well-known/openid-configuration', {
      headers: { Origin: 'https://app.example' },
    }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=300')
    expect(res.headers.get('Netlify-CDN-Cache-Control')).toBe('no-store')
  })
})
