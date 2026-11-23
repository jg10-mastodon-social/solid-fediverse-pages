import { describe, it, expect } from 'vitest'
import { generateKeyPair, exportJWK, SignJWT, importJWK } from 'jose'
import { InMemoryStore } from '../../src/store.js'
import { createTokenHandler } from '../../src/handlers/token.js'

async function makeSigning() {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
  const publicJwk = await exportJWK(publicKey)
  publicJwk.kid = 'k1'
  publicJwk.alg = 'ES256'
  publicJwk.use = 'sig'
  return { publicJwk, privateKey }
}

async function makeDpopProof(opts: {
  htu: string
  htm: string
  privateKey: any
  publicJwk: any
}) {
  return new SignJWT({ htu: opts.htu, htm: opts.htm })
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: opts.publicJwk })
    .setIssuedAt()
    .setJti('proof-' + Math.random())
    .sign(opts.privateKey)
}

describe('/token refresh_token grant', () => {
  it('mints a new ID Token using a valid refresh token, rotates the refresh token', async () => {
    const { publicJwk, privateKey } = await makeSigning()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopJwk = await exportJWK(dpopKeys.publicKey)
    dpopJwk.alg = 'ES256'

    const store = new InMemoryStore()
    await store.set('refresh-tokens', 'rt-1', {
      clientId: 'https://app.example/id',
      orcidSub: '0000-0001-2345-6789',
      scope: 'openid webid offline_access',
      orcidRefreshToken: 'upstream-orcid-rt',
    }, 60 * 60 * 24 * 7)

    const handler = createTokenHandler({
      store, issuer: 'https://idp.example', privateKey, publicJwk, keyId: 'k1', ttlSeconds: 60,
    })
    const proof = await makeDpopProof({
      htu: 'https://idp.example/token', htm: 'POST',
      privateKey: dpopKeys.privateKey, publicJwk: dpopJwk,
    })
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: 'rt-1',
      client_id: 'https://app.example/id',
      scope: 'openid webid',
    })
    const r = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', DPoP: proof },
      body: body.toString(),
    }))
    expect(r.status).toBe(200)
    const json = await r.json() as any
    expect(json.token_type).toBe('DPoP')
    expect(typeof json.id_token).toBe('string')
    expect(typeof json.refresh_token).toBe('string')
    expect(json.refresh_token).not.toBe('rt-1')
    const key = await importJWK(publicJwk, 'ES256')
    const { payload } = await (await import('jose')).jwtVerify(json.id_token, key)
    expect(payload.webid).toBe('https://idp.example/profile/0000-0001-2345-6789#me')
    expect(await store.get('refresh-tokens', 'rt-1')).toBeUndefined()
  })

  it('rejects an unknown refresh token', async () => {
    const { publicJwk, privateKey } = await makeSigning()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopJwk = await exportJWK(dpopKeys.publicKey)
    dpopJwk.alg = 'ES256'
    const store = new InMemoryStore()
    const handler = createTokenHandler({
      store, issuer: 'https://idp.example', privateKey, publicJwk, keyId: 'k1',
    })
    const proof = await makeDpopProof({
      htu: 'https://idp.example/token', htm: 'POST',
      privateKey: dpopKeys.privateKey, publicJwk: dpopJwk,
    })
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: 'unknown',
      client_id: 'https://app.example/id',
    })
    const r = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', DPoP: proof },
      body: body.toString(),
    }))
    expect(r.status).toBe(400)
    expect(await r.text()).toMatch(/invalid_grant/)
  })

  it('rejects refresh token bound to a different client', async () => {
    const { publicJwk, privateKey } = await makeSigning()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopJwk = await exportJWK(dpopKeys.publicKey)
    dpopJwk.alg = 'ES256'
    const store = new InMemoryStore()
    await store.set('refresh-tokens', 'rt-2', {
      clientId: 'https://app.example/id',
      orcidSub: '0000-0001-2345-6789',
      scope: 'openid webid',
    }, 60 * 60)
    const handler = createTokenHandler({
      store, issuer: 'https://idp.example', privateKey, publicJwk, keyId: 'k1',
    })
    const proof = await makeDpopProof({
      htu: 'https://idp.example/token', htm: 'POST',
      privateKey: dpopKeys.privateKey, publicJwk: dpopJwk,
    })
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: 'rt-2',
      client_id: 'https://other.example/id',
    })
    const r = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', DPoP: proof },
      body: body.toString(),
    }))
    expect(r.status).toBe(400)
  })
})
