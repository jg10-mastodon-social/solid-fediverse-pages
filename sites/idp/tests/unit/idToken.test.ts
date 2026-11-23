import { describe, it, expect } from 'vitest'
import { generateKeyPair, exportJWK, importJWK, jwtVerify } from 'jose'
import { buildSolidIdToken, type BuildIdTokenInput } from '../../src/idToken.js'

async function makeSigningKey() {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
  const publicJwk = await exportJWK(publicKey)
  publicJwk.kid = 'test-kid'
  publicJwk.alg = 'ES256'
  publicJwk.use = 'sig'
  return { publicJwk, privateKey }
}

function makeInput(overrides: Partial<BuildIdTokenInput> = {}): BuildIdTokenInput {
  return {
    issuer: 'https://idp.example',
    webid: 'https://idp.example/profile/0000-0001-2345-6789#me',
    orcidSub: '0000-0001-2345-6789',
    clientId: 'https://app.example/id',
    dpopJkt: 'abc123jkt',
    ttlSeconds: 60,
    privateKey: undefined as any,
    keyId: 'test-kid',
    ...overrides,
  }
}

async function verifyWith(token: string, publicJwk: any) {
  const key = await importJWK(publicJwk, 'ES256')
  return jwtVerify(token, key)
}

describe('buildSolidIdToken', () => {
  it('issues a JWT signed with the provided key', async () => {
    const { publicJwk, privateKey } = await makeSigningKey()
    const token = await buildSolidIdToken(makeInput({ privateKey }))
    const { payload, protectedHeader } = await verifyWith(token, publicJwk)
    expect(protectedHeader.alg).toBe('ES256')
    expect(payload.iss).toBe('https://idp.example')
  })

  it('sets webid, iss, aud, azp, client_id, cnf.jkt, sub, iat, exp per Solid-OIDC § 8.1', async () => {
    const { publicJwk, privateKey } = await makeSigningKey()
    const before = Math.floor(Date.now() / 1000)
    const token = await buildSolidIdToken(makeInput({ privateKey }))
    const { payload } = await verifyWith(token, publicJwk)
    expect(payload.webid).toBe('https://idp.example/profile/0000-0001-2345-6789#me')
    expect(payload.iss).toBe('https://idp.example')
    expect(payload.azp).toBe('https://app.example/id')
    expect(payload.client_id).toBe('https://app.example/id')
    expect(Array.isArray(payload.aud)).toBe(true)
    expect(payload.aud).toContain('https://app.example/id')
    expect(payload.aud).toContain('solid')
    expect(payload.cnf).toEqual({ jkt: 'abc123jkt' })
    expect(payload.sub).toBe('0000-0001-2345-6789')
    expect(typeof payload.iat).toBe('number')
    expect(typeof payload.exp).toBe('number')
    expect((payload.exp as number) - (payload.iat as number)).toBe(60)
    expect(payload.iat).toBeGreaterThanOrEqual(before)
  })

  it('includes kid in header when provided', async () => {
    const { privateKey } = await makeSigningKey()
    const token = await buildSolidIdToken(makeInput({ privateKey, keyId: 'the-kid' }))
    const parts = token.split('.')
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    expect(header.kid).toBe('the-kid')
  })

  it('always includes "solid" in aud', async () => {
    const { publicJwk, privateKey } = await makeSigningKey()
    const token = await buildSolidIdToken(makeInput({ privateKey }))
    const { payload } = await verifyWith(token, publicJwk)
    expect(payload.aud).toEqual(['https://app.example/id', 'solid'])
  })
})
