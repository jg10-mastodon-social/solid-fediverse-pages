import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { createSolidTokenVerifier } from '@solid/access-token-verifier'
import { InMemoryStore } from '../../src/store.js'
import { generatePkce } from '../../src/pkce.js'
import { createTokenHandler, type TokenHandlerDeps } from '../../src/handlers/token.js'
import { startMiniIdpStub, profileTurtle } from '../helpers/mini-idp.js'

const ORCID_SUB = '0000-0001-2345-6789'

async function makeIdpSigning() {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
  const publicJwk = await exportJWK(publicKey)
  publicJwk.kid = 'idp-kid'
  publicJwk.alg = 'ES256'
  publicJwk.use = 'sig'
  return { publicJwk, privateKey }
}

async function makeDpopKey() {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
  const publicJwk = await exportJWK(publicKey)
  publicJwk.alg = 'ES256'
  return { privateKey, publicJwk }
}

describe('tokens produced by createTokenHandler pass @solid/access-token-verifier', () => {
  let stub: Awaited<ReturnType<typeof startMiniIdpStub>>
  let idpKeys: Awaited<ReturnType<typeof makeIdpSigning>>
  let dpopKeys: Awaited<ReturnType<typeof makeDpopKey>>

  beforeAll(async () => {
    stub = await startMiniIdpStub()
  })
  afterAll(async () => {
    await stub.close()
  })

  beforeAll(async () => {
    idpKeys = await makeIdpSigning()
    dpopKeys = await makeDpopKey()
    stub.state.profileTurtle = profileTurtle(`${stub.url}/profile/${ORCID_SUB}#me`, stub.url)
    stub.state.discovery = {
      issuer: stub.url,
      jwks_uri: `${stub.url}${stub.jwksPath}`,
    }
    stub.state.jwks = { keys: [idpKeys.publicJwk] }
  })

  async function runTokenExchange(clientId: string) {
    const store = new InMemoryStore()
    const pkce = generatePkce()
    await store.set(
      'codes',
      'auth-code-1',
      {
        clientId,
        redirectUri: 'https://app.example/cb',
        scope: 'openid webid',
        orcidSub: ORCID_SUB,
        codeChallenge: pkce.code_challenge,
        codeChallengeMethod: 'S256',
      },
      60,
    )

    const deps: TokenHandlerDeps = {
      store,
      issuer: stub.url,
      privateKey: idpKeys.privateKey,
      publicJwk: idpKeys.publicJwk,
      keyId: idpKeys.publicJwk.kid,
      ttlSeconds: 60,
    }
    const handler = createTokenHandler(deps)
    const proof = await new SignJWT({ htu: `${stub.url}/token`, htm: 'POST' })
      .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: dpopKeys.publicJwk })
      .setIssuedAt()
      .setJti('proof-' + Math.random().toString(36).slice(2))
      .sign(dpopKeys.privateKey)

    const res = await handler(
      new Request(`${stub.url}/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          DPoP: proof,
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: 'auth-code-1',
          client_id: clientId,
          code_verifier: pkce.code_verifier,
        }).toString(),
      }),
    )
    if (res.status !== 200) {
      throw new Error(`token exchange failed: ${res.status} ${await res.text()}`)
    }
    return (await res.json()) as {
      access_token: string
      id_token: string
      token_type: string
    }
  }

  function dpopForResource(htm: 'GET' | 'POST' = 'GET') {
    return new SignJWT({ htu: `${stub.url}/some-resource`, htm })
      .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: dpopKeys.publicJwk })
      .setIssuedAt()
      .setJti('proof-' + Math.random().toString(36).slice(2))
      .sign(dpopKeys.privateKey)
  }

  it('verifies an access_token issued for a dereferenceable client_id', async () => {
    const clientId = 'https://app.example/id'
    const tokens = await runTokenExchange(clientId)

    const verifier = createSolidTokenVerifier()
    const payload = await verifier(`DPoP ${tokens.access_token}`, {
      header: await dpopForResource(),
      method: 'GET',
      url: `${stub.url}/some-resource`,
    })

    expect(payload.webid).toBe(`${stub.url}/profile/${ORCID_SUB}#me`)
    expect(payload.iss).toBe(stub.url)
    expect(payload.client_id).toBe(clientId)
    expect(tokens.id_token).toBe(tokens.access_token)
  })

  it('verifies an access_token issued for an opaque dyn_* client_id', async () => {
    const clientId = 'dyn_c7dcac0475e810f6dce373a5654b8364'
    const tokens = await runTokenExchange(clientId)

    const verifier = createSolidTokenVerifier()
    const payload = await verifier(`DPoP ${tokens.access_token}`, {
      header: await dpopForResource(),
      method: 'GET',
      url: `${stub.url}/some-resource`,
    })

    expect(payload.client_id).toBe(clientId)
    expect(payload.iss).toBe(stub.url)
  })
})
