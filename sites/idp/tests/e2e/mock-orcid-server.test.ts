import { describe, it, expect, afterEach } from 'vitest'
import { startMockOrcid, stopMockOrcid, type MockOrcidHandle } from '../helpers/mock-orcid-server.js'
import { SignJWT, generateKeyPair, exportJWK, calculateJwkThumbprint } from 'jose'
import { createHash } from 'node:crypto'

let h: MockOrcidHandle | undefined
afterEach(async () => {
  if (h) { await stopMockOrcid(h); h = undefined }
})

async function makePkce() {
  const verifier = 'verifier-' + Math.random().toString(36).slice(2)
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

describe('mock ORCID server', () => {
  it('serves OIDC discovery at /.well-known/openid-configuration', async () => {
    h = await startMockOrcid({ port: 0 })
    const res = await fetch(`${h.url}/.well-known/openid-configuration`)
    expect(res.status).toBe(200)
    const cfg = await res.json()
    expect(cfg.authorization_endpoint).toBe(`${h.url}/oauth/authorize`)
    expect(cfg.token_endpoint).toBe(`${h.url}/oauth/token`)
    expect(cfg.jwks_uri).toBe(`${h.url}/oauth/jwks`)
  })

  it('redirects authorize to the idp callback with code+state', async () => {
    h = await startMockOrcid({ port: 0, defaultOrcid: '0000-0001-2345-6789' })
    const u = new URL(`${h.url}/oauth/authorize`)
    u.searchParams.set('client_id', 'APP-XYZ')
    u.searchParams.set('redirect_uri', 'https://idp.example/orcid/cb')
    u.searchParams.set('response_type', 'code')
    u.searchParams.set('scope', 'openid')
    u.searchParams.set('state', 'abc')
    u.searchParams.set('code_challenge', 'ch')
    u.searchParams.set('code_challenge_method', 'S256')
    const res = await fetch(u.toString(), { redirect: 'manual' })
    expect(res.status).toBe(302)
    const loc = new URL(res.headers.get('Location')!)
    expect(loc.origin + loc.pathname).toBe('https://idp.example/orcid/cb')
    expect(loc.searchParams.get('state')).toBe('abc')
    expect(loc.searchParams.get('code')).toBeTruthy()
    expect(h.lastAuthRequest?.codeChallenge).toBe('ch')
    expect(h.lastAuthRequest?.codeChallengeMethod).toBe('S256')
  })

  it('exchanges the code at /oauth/token for a JWT id_token whose sub equals the configured ORCID', async () => {
    h = await startMockOrcid({ port: 0, defaultOrcid: '0000-0002-3456-7890' })
    const { verifier, challenge } = await makePkce()
    const u = new URL(`${h.url}/oauth/authorize`)
    u.searchParams.set('client_id', 'APP-XYZ')
    u.searchParams.set('redirect_uri', 'https://idp.example/orcid/cb')
    u.searchParams.set('response_type', 'code')
    u.searchParams.set('scope', 'openid')
    u.searchParams.set('state', 'abc')
    u.searchParams.set('code_challenge', challenge)
    u.searchParams.set('code_challenge_method', 'S256')
    const r = await fetch(u.toString(), { redirect: 'manual' })
    const loc = new URL(r.headers.get('Location')!)
    const code = loc.searchParams.get('code')!

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'https://idp.example/orcid/cb',
      client_id: 'APP-XYZ',
      client_secret: 'secret',
      code_verifier: verifier,
    })
    const t = await fetch(`${h.url}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    expect(t.status).toBe(200)
    const tok = await t.json()
    expect(tok.token_type).toBe('Bearer')
    expect(typeof tok.access_token).toBe('string')
    expect(typeof tok.id_token).toBe('string')
    const { jwtVerify, importJWK } = await import('jose')
    const key = await importJWK(h.publicJwk, 'RS256')
    const { payload } = await jwtVerify(tok.id_token, key)
    expect(payload.sub).toBe('0000-0002-3456-7890')
    expect(payload.iss).toBe(h.url)
  })

  it('rejects token requests with the wrong code_verifier', async () => {
    h = await startMockOrcid({ port: 0 })
    const { challenge } = await makePkce()
    const u = new URL(`${h.url}/oauth/authorize`)
    u.searchParams.set('client_id', 'APP-XYZ')
    u.searchParams.set('redirect_uri', 'https://idp.example/orcid/cb')
    u.searchParams.set('response_type', 'code')
    u.searchParams.set('scope', 'openid')
    u.searchParams.set('state', 's')
    u.searchParams.set('code_challenge', challenge)
    u.searchParams.set('code_challenge_method', 'S256')
    const r = await fetch(u.toString(), { redirect: 'manual' })
    const code = new URL(r.headers.get('Location')!).searchParams.get('code')!

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'https://idp.example/orcid/cb',
      client_id: 'APP-XYZ',
      client_secret: 'secret',
      code_verifier: 'wrong',
    })
    const t = await fetch(`${h.url}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    expect(t.status).toBe(400)
  })
})
