import { describe, it, expect } from 'vitest'
import { SignJWT, generateKeyPair, exportJWK, importJWK, calculateJwkThumbprint } from 'jose'
import { verifyDpopProof, computeJkt } from '../../src/dpop.js'

async function makeDpopProof(opts: {
  htu: string
  htm: string
  iat?: number
  jti?: string
  nonce?: string
}) {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
  const publicJwk = await exportJWK(publicKey)
  publicJwk.alg = 'ES256'
  const builder = new SignJWT({
    htu: opts.htu,
    htm: opts.htm,
  })
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk })
    .setIssuedAt(opts.iat ?? Math.floor(Date.now() / 1000))
    .setJti(opts.jti ?? 'test-jti')
    if (opts.nonce) builder.setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: publicJwk, nonce: opts.nonce })
  const token = await builder.sign(privateKey)
  return { token, publicJwk }
}

describe('computeJkt', () => {
  it('matches calculateJwkThumbprint for the same public JWK', async () => {
    const { publicKey } = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const publicJwk = await exportJWK(publicKey)
    publicJwk.alg = 'ES256'
    const key = await importJWK(publicJwk, 'ES256')
    const expected = await calculateJwkThumbprint(publicJwk, 'sha256')
    const actual = await computeJkt(publicJwk)
    expect(actual).toBe(expected)
    await key
  })
})

describe('verifyDpopProof', () => {
  it('accepts a valid proof and returns the JWK and jkt', async () => {
    const { token, publicJwk } = await makeDpopProof({
      htu: 'https://idp.example/token',
      htm: 'POST',
    })
    const result = await verifyDpopProof(token, {
      htu: 'https://idp.example/token',
      htm: 'POST',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.jwk.kty).toBe(publicJwk.kty)
      expect(result.jkt).toMatch(/^[A-Za-z0-9\-_]+$/)
    }
  })

  it('rejects when htu mismatches', async () => {
    const { token } = await makeDpopProof({ htu: 'https://idp.example/token', htm: 'POST' })
    const result = await verifyDpopProof(token, { htu: 'https://other.example/token', htm: 'POST' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/htu/)
  })

  it('rejects when htm mismatches', async () => {
    const { token } = await makeDpopProof({ htu: 'https://idp.example/token', htm: 'POST' })
    const result = await verifyDpopProof(token, { htu: 'https://idp.example/token', htm: 'GET' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/htm/)
  })

  it('rejects when proof is too old', async () => {
    const oldIat = Math.floor(Date.now() / 1000) - 120
    const { token } = await makeDpopProof({ htu: 'https://idp.example/token', htm: 'POST', iat: oldIat })
    const result = await verifyDpopProof(token, { htu: 'https://idp.example/token', htm: 'POST' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/iat/)
  })

  it('rejects a malformed token', async () => {
    const result = await verifyDpopProof('not.a.jwt', { htu: 'x', htm: 'POST' })
    expect(result.ok).toBe(false)
  })

  it('rejects a token without typ=dpop+jwt', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const publicJwk = await exportJWK(publicKey)
    publicJwk.alg = 'ES256'
    const token = await new SignJWT({ htu: 'https://idp.example/token', htm: 'POST' })
      .setProtectedHeader({ alg: 'ES256', jwk: publicJwk })
      .setIssuedAt()
      .setJti('jti')
      .sign(privateKey)
    const result = await verifyDpopProof(token, { htu: 'https://idp.example/token', htm: 'POST' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/typ/)
  })
})
