import { describe, it, expect } from 'vitest'
import { corsHeaders, preflight, withCors } from '../../src/cors.js'

describe('corsHeaders', () => {
  it('always emits Vary: Origin, even when the request has no Origin header', () => {
    const req = new Request('https://idp.example/profile/0000-0001-2345-6789')
    const h = corsHeaders(req)
    expect(h.get('Vary')).toBe('Origin')
  })

  it('does not emit Allow-Origin or Allow-Credentials when the request has no Origin', () => {
    const req = new Request('https://idp.example/profile/0000-0001-2345-6789')
    const h = corsHeaders(req)
    expect(h.get('Access-Control-Allow-Origin')).toBeNull()
    expect(h.get('Access-Control-Allow-Credentials')).toBeNull()
  })

  it('echoes Origin and sets Allow-Credentials when the request has an Origin', () => {
    const req = new Request('https://idp.example/profile/0000-0001-2345-6789', {
      headers: { Origin: 'https://app.example' },
    })
    const h = corsHeaders(req)
    expect(h.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(h.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(h.get('Vary')).toBe('Origin')
  })
})

describe('preflight', () => {
  it('returns 204 with Vary: Origin even when the request has no Origin', () => {
    const req = new Request('https://idp.example/profile/0000-0001-2345-6789', { method: 'OPTIONS' })
    const res = preflight(req, { methods: 'GET, OPTIONS', headers: 'Accept' })
    expect(res.status).toBe(204)
    expect(res.headers.get('Vary')).toBe('Origin')
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS')
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Accept')
  })

  it('echoes Origin on preflight', () => {
    const req = new Request('https://idp.example/profile/0000-0001-2345-6789', {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.example' },
    })
    const res = preflight(req, { methods: 'GET, OPTIONS', headers: 'Accept' })
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
  })
})

describe('withCors', () => {
  it('preserves caller-provided headers and adds CORS metadata', () => {
    const req = new Request('https://idp.example/profile/0000-0001-2345-6789', {
      headers: { Origin: 'https://app.example' },
    })
    const h = withCors(req, { 'Content-Type': 'text/turtle' })
    expect(h.get('Content-Type')).toBe('text/turtle')
    expect(h.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(h.get('Vary')).toBe('Origin')
  })

  it('still adds Vary: Origin even when there is no Origin request header', () => {
    const req = new Request('https://idp.example/profile/0000-0001-2345-6789')
    const h = withCors(req, { 'Content-Type': 'text/turtle' })
    expect(h.get('Vary')).toBe('Origin')
    expect(h.get('Access-Control-Allow-Origin')).toBeNull()
  })
})
