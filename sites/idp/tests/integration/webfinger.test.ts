import { describe, it, expect } from 'vitest'
import {
  createWebfingerHandler,
  type WebfingerHandlerDeps,
} from '../../src/handlers/webfinger.js'

function makeDeps(overrides: Partial<WebfingerHandlerDeps> = {}): WebfingerHandlerDeps {
  return {
    issuer: 'https://idp.example',
    ...overrides,
  }
}

function get(url: string): Request {
  return new Request(url, { method: 'GET' })
}

describe('webfinger handler', () => {
  it('resolves acct:user@host into a JRD pointing at the WebID', async () => {
    const handler = createWebfingerHandler(makeDeps())
    const url = 'https://idp.example/.well-known/webfinger?resource=acct:0000-0001-2345-6789@idp.example'
    const res = await handler(get(url))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/jrd+json')
    const jrd = await res.json() as any
    expect(jrd.subject).toBe('acct:0000-0001-2345-6789@idp.example')
    expect(jrd.aliases).toContain('https://idp.example/profile/0000-0001-2345-6789#me')
    expect(jrd.links[0].href).toBe('https://idp.example/profile/0000-0001-2345-6789#me')
  })

  it('resolves a full WebID into a JRD', async () => {
    const handler = createWebfingerHandler(makeDeps())
    const url = 'https://idp.example/.well-known/webfinger?resource=https%3A%2F%2Fidp.example%2Fprofile%2F0000-0001-2345-6789%23me'
    const res = await handler(get(url))
    expect(res.status).toBe(200)
    const jrd = await res.json() as any
    expect(jrd.subject).toBe('https://idp.example/profile/0000-0001-2345-6789#me')
  })

  it('rejects missing resource with 400', async () => {
    const handler = createWebfingerHandler(makeDeps())
    const res = await handler(get('https://idp.example/.well-known/webfinger'))
    expect(res.status).toBe(400)
  })

  it('rejects non-matching host with 404', async () => {
    const handler = createWebfingerHandler(makeDeps())
    const res = await handler(get('https://idp.example/.well-known/webfinger?resource=acct:0000-0001-2345-6789@other.example'))
    expect(res.status).toBe(404)
  })

  it('rejects unsupported resource scheme with 400', async () => {
    const handler = createWebfingerHandler(makeDeps())
    const res = await handler(get('https://idp.example/.well-known/webfinger?resource=mailto:foo@example.com'))
    expect(res.status).toBe(400)
  })

  it('rejects WebID for an invalid ORCID with 404', async () => {
    const handler = createWebfingerHandler(makeDeps())
    const res = await handler(get('https://idp.example/.well-known/webfinger?resource=https%3A%2F%2Fidp.example%2Fprofile%2Fnot-an-orcid%23me'))
    expect(res.status).toBe(404)
  })

  it('handles CORS preflight with 204', async () => {
    const handler = createWebfingerHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/.well-known/webfinger', {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.example', 'Access-Control-Request-Method': 'GET' },
    }))
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(res.headers.get('Vary')).toBe('Origin')
  })

  it('echoes Origin and sets Access-Control-Allow-Credentials on responses', async () => {
    const handler = createWebfingerHandler(makeDeps())
    const url = 'https://idp.example/.well-known/webfinger?resource=acct:0000-0001-2345-6789@idp.example'
    const res = await handler(new Request(url, { headers: { Origin: 'https://app.example' } }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(res.headers.get('Vary')).toBe('Origin')
  })

  it('omits CORS headers when no Origin is present', async () => {
    const handler = createWebfingerHandler(makeDeps())
    const url = 'https://idp.example/.well-known/webfinger?resource=acct:0000-0001-2345-6789@idp.example'
    const res = await handler(new Request(url))
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull()
  })
})
