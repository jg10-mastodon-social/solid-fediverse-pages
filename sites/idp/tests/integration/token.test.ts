import { describe, it, expect, vi } from 'vitest'
import { generateKeyPair, exportJWK, SignJWT, importJWK } from 'jose'
import { createHash } from 'node:crypto'
import { InMemoryStore } from '../../src/store.js'
import { generatePkce } from '../../src/pkce.js'
import {
  createTokenHandler,
  type TokenHandlerDeps,
} from '../../src/handlers/token.js'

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
  const builder = new SignJWT({ htu: opts.htu, htm: opts.htm })
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: opts.publicJwk })
    .setIssuedAt()
    .setJti('proof-' + Math.random())
  return builder.sign(opts.privateKey)
}

async function seedCode(store: InMemoryStore, code: string, extra: any = {}) {
  const pkce = generatePkce()
  await store.set('codes', code, {
    clientId: 'https://app.example/id',
    redirectUri: 'https://app.example/cb',
    scope: 'openid webid',
    orcidSub: '0000-0001-2345-6789',
    codeChallenge: pkce.code_challenge,
    codeChallengeMethod: 'S256',
    codeVerifier: pkce.code_verifier,
    ...extra,
  }, 60)
  return pkce
}

function makeDeps(overrides: Partial<TokenHandlerDeps> = {}): TokenHandlerDeps {
  return {
    store: new InMemoryStore(),
    issuer: 'https://idp.example',
    privateKey: undefined as any,
    publicJwk: undefined as any,
    keyId: 'k1',
    ttlSeconds: 60,
    ...overrides,
  }
}

describe('/token handler', () => {
  it('issues a DPoP-bound Solid-OIDC ID Token on a valid code exchange', async () => {
    const { publicJwk, privateKey } = await makeSigning()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopJwk = await exportJWK(dpopKeys.publicKey)
    dpopJwk.alg = 'ES256'
    const store = new InMemoryStore()
    const pkce = await seedCode(store, 'good-code')
    const deps = makeDeps({ store, privateKey, publicJwk })
    const handler = createTokenHandler(deps)
    const proof = await makeDpopProof({
      htu: 'https://idp.example/token',
      htm: 'POST',
      privateKey: dpopKeys.privateKey,
      publicJwk: dpopJwk,
    })
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'good-code',
      client_id: 'https://app.example/id',
      code_verifier: pkce.code_verifier,
    })
    const req = new Request('https://idp.example/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        DPoP: proof,
      },
      body: body.toString(),
    })
    const res = await handler(req)
    if (res.status !== 200) {
      throw new Error('token failed: ' + res.status + ' ' + (await res.text()))
    }
    expect(res.status).toBe(200)
    const json = await res.json() as any
    expect(json.token_type).toBe('DPoP')
    expect(typeof json.id_token).toBe('string')
    expect(typeof json.access_token).toBe('string')

    const jwt = json.id_token
    const key = await importJWK(publicJwk, 'ES256')
    const { payload } = await (await import('jose')).jwtVerify(jwt, key)
    expect(payload.webid).toBe('https://idp.example/profile/0000-0001-2345-6789#me')
    expect(payload.azp).toBe('https://app.example/id')
    expect(payload.client_id).toBe('https://app.example/id')
    expect(payload.aud).toContain('solid')
    expect((payload.cnf as any).jkt).toBeTruthy()
    expect((await store.list('codes')).length).toBe(0)
  })

  it('rejects when code is unknown (already consumed or never existed)', async () => {
    const { privateKey, publicJwk } = await makeSigning()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopJwk = await exportJWK(dpopKeys.publicKey)
    dpopJwk.alg = 'ES256'
    const deps = makeDeps({ privateKey, publicJwk })
    const proof = await makeDpopProof({
      htu: 'https://idp.example/token', htm: 'POST',
      privateKey: dpopKeys.privateKey, publicJwk: dpopJwk,
    })
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'unknown',
      client_id: 'https://app.example/id',
      code_verifier: 'ch',
    })
    const res = await deps as any
    const handler = createTokenHandler(deps)
    const r = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', DPoP: proof },
      body: body.toString(),
    }))
    expect(r.status).toBe(400)
    expect(await r.text()).toMatch(/invalid_grant/)
    expect(res).toBeDefined()
  })

  it('rejects when code_verifier does not match code_challenge', async () => {
    const { privateKey, publicJwk } = await makeSigning()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopJwk = await exportJWK(dpopKeys.publicKey)
    dpopJwk.alg = 'ES256'
    const store = new InMemoryStore()
    await seedCode(store, 'code-x')
    const handler = createTokenHandler(makeDeps({ store, privateKey, publicJwk }))
    const proof = await makeDpopProof({
      htu: 'https://idp.example/token', htm: 'POST',
      privateKey: dpopKeys.privateKey, publicJwk: dpopJwk,
    })
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'code-x',
      client_id: 'https://app.example/id',
      code_verifier: 'wrong-verifier',
    })
    const r = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', DPoP: proof },
      body: body.toString(),
    }))
    expect(r.status).toBe(400)
    expect(await r.text()).toMatch(/invalid_grant/)
  })

  it('rejects when client_id does not match', async () => {
    const { privateKey, publicJwk } = await makeSigning()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopJwk = await exportJWK(dpopKeys.publicKey)
    dpopJwk.alg = 'ES256'
    const store = new InMemoryStore()
    await seedCode(store, 'code-y')
    const handler = createTokenHandler(makeDeps({ store, privateKey, publicJwk }))
    const proof = await makeDpopProof({
      htu: 'https://idp.example/token', htm: 'POST',
      privateKey: dpopKeys.privateKey, publicJwk: dpopJwk,
    })
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'code-y',
      client_id: 'https://other.example/id',
      code_verifier: 'ch',
    })
    const r = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', DPoP: proof },
      body: body.toString(),
    }))
    expect(r.status).toBe(400)
  })

  it('rejects when DPoP header missing', async () => {
    const { privateKey, publicJwk } = await makeSigning()
    const store = new InMemoryStore()
    await seedCode(store, 'code-z')
    const handler = createTokenHandler(makeDeps({ store, privateKey, publicJwk }))
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'code-z',
      client_id: 'https://app.example/id',
      code_verifier: 'ch',
    })
    const r = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }))
    expect(r.status).toBe(400)
    expect(await r.text()).toMatch(/DPoP/)
  })

  it('rejects when grant_type is unsupported', async () => {
    const { privateKey, publicJwk } = await makeSigning()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopJwk = await exportJWK(dpopKeys.publicKey)
    dpopJwk.alg = 'ES256'
    const handler = createTokenHandler(makeDeps({ privateKey, publicJwk }))
    const proof = await makeDpopProof({
      htu: 'https://idp.example/token', htm: 'POST',
      privateKey: dpopKeys.privateKey, publicJwk: dpopJwk,
    })
    const body = new URLSearchParams({ grant_type: 'client_credentials' })
    const r = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', DPoP: proof },
      body: body.toString(),
    }))
    expect(r.status).toBe(400)
  })

  it('handles CORS preflight with 204 and correct Allow headers', async () => {
    const handler = createTokenHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/token', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type, dpop',
      },
    }))
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST')
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('DPoP')
    expect(res.headers.get('Vary')).toBe('Origin')
  })

  it('echoes Origin and credentials on error responses', async () => {
    const handler = createTokenHandler(makeDeps())
    const res = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://app.example' },
      body: new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
    }))
    expect(res.status).toBe(400)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
  })

  it('echoes Origin and credentials on successful token response', async () => {
    const { publicJwk, privateKey } = await makeSigning()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopJwk = await exportJWK(dpopKeys.publicKey)
    dpopJwk.alg = 'ES256'
    const store = new InMemoryStore()
    const pkce = await seedCode(store, 'good-code-cors')
    const handler = createTokenHandler(makeDeps({ store, privateKey, publicJwk }))
    const proof = await makeDpopProof({
      htu: 'https://idp.example/token', htm: 'POST',
      privateKey: dpopKeys.privateKey, publicJwk: dpopJwk,
    })
    const res = await handler(new Request('https://idp.example/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        DPoP: proof,
        Origin: 'https://app.example',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'good-code-cors',
        client_id: 'https://app.example/id',
        code_verifier: pkce.code_verifier,
      }).toString(),
    }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(res.headers.get('Vary')).toBe('Origin')
  })
})
