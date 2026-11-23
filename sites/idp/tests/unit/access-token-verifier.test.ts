import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SignJWT, generateKeyPair, exportJWK, calculateJwkThumbprint } from 'jose'
import { createSolidTokenVerifier } from '@solid/access-token-verifier'
import { buildSolidIdToken, type BuildIdTokenInput } from '../../src/idToken.js'
import { startMiniIdpStub, profileTurtle } from '../helpers/mini-idp.js'

const ORCID_SUB = '0000-0001-2345-6789'

async function makeSigningKeys() {
  const idp = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
  const idpPubJwk = await exportJWK(idp.publicKey)
  idpPubJwk.kid = 'idp-kid'
  idpPubJwk.alg = 'ES256'
  idpPubJwk.use = 'sig'

  const dpop = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
  const dpopPubJwk = await exportJWK(dpop.publicKey)
  dpopPubJwk.alg = 'ES256'
  return { idpPrivateKey: idp.privateKey, idpPubJwk, dpopPrivateKey: dpop.privateKey, dpopPubJwk }
}

async function mintDpopProof(fx: { dpopPrivateKey: any; dpopPubJwk: any }, opts: { htu: string; htm: string }) {
  return new SignJWT({ htu: opts.htu, htm: opts.htm })
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: fx.dpopPubJwk })
    .setIssuedAt()
    .setJti('dpop-' + Math.random().toString(36).slice(2))
    .sign(fx.dpopPrivateKey)
}

describe('tokens produced by buildSolidIdToken pass @solid/access-token-verifier', () => {
  let stub: Awaited<ReturnType<typeof startMiniIdpStub>>

  beforeAll(async () => {
    stub = await startMiniIdpStub()
  })
  afterAll(async () => {
    await stub.close()
  })

  function installStubState(fx: { idpPubJwk: any }, clientId: string) {
    stub.state.profileTurtle = profileTurtle(`${stub.url}/profile/${ORCID_SUB}#me`, stub.url)
    stub.state.discovery = {
      issuer: stub.url,
      jwks_uri: `${stub.url}${stub.jwksPath}`,
    }
    stub.state.jwks = { keys: [fx.idpPubJwk] }
    return {
      webid: `${stub.url}/profile/${ORCID_SUB}#me`,
      clientId,
    }
  }

  function buildIdTokenArgs(fx: { idpPrivateKey: any }, webid: string, clientId: string, dpopJkt: string): BuildIdTokenInput {
    return {
      issuer: stub.url,
      webid,
      orcidSub: ORCID_SUB,
      clientId,
      dpopJkt,
      ttlSeconds: 60,
      privateKey: fx.idpPrivateKey,
      keyId: 'idp-kid',
    }
  }

  it('verifies a token minted for an opaque dyn_* client_id', async () => {
    const fx = await makeSigningKeys()
    const clientId = 'dyn_c7dcac0475e810f6dce373a5654b8364'
    const ctx = installStubState(fx, clientId)
    const dpopJkt = await calculateJwkThumbprint(fx.dpopPubJwk)

    const token = await buildSolidIdToken(buildIdTokenArgs(fx, ctx.webid, clientId, dpopJkt))
    const dpop = await mintDpopProof(fx, { htu: `${stub.url}/resource`, htm: 'GET' })

    const verifier = createSolidTokenVerifier()
    const payload = await verifier(`DPoP ${token}`, {
      header: dpop,
      method: 'GET',
      url: `${stub.url}/resource`,
    })

    expect(payload.webid).toBe(ctx.webid)
    expect(payload.iss).toBe(stub.url)
    expect(payload.client_id).toBe(clientId)
  })

  it('verifies a token minted for a dereferenceable static client_id', async () => {
    const fx = await makeSigningKeys()
    const clientId = 'https://app.example/id'
    const ctx = installStubState(fx, clientId)
    const dpopJkt = await calculateJwkThumbprint(fx.dpopPubJwk)

    const token = await buildSolidIdToken(buildIdTokenArgs(fx, ctx.webid, clientId, dpopJkt))
    const dpop = await mintDpopProof(fx, { htu: `${stub.url}/resource`, htm: 'GET' })

    const verifier = createSolidTokenVerifier()
    const payload = await verifier(`DPoP ${token}`, {
      header: dpop,
      method: 'GET',
      url: `${stub.url}/resource`,
    })

    expect(payload.client_id).toBe(clientId)
    expect(payload.webid).toBe(ctx.webid)
  })

  it('binds the DPoP jkt to the verifier-resolvable JWK thumbprint', async () => {
    const fx = await makeSigningKeys()
    const clientId = 'https://app.example/id'
    const ctx = installStubState(fx, clientId)
    const dpopJkt = await calculateJwkThumbprint(fx.dpopPubJwk)

    const token = await buildSolidIdToken(buildIdTokenArgs(fx, ctx.webid, clientId, dpopJkt))
    const dpop = await mintDpopProof(fx, { htu: `${stub.url}/resource`, htm: 'GET' })

    const verifier = createSolidTokenVerifier()
    const payload = await verifier(`DPoP ${token}`, {
      header: dpop,
      method: 'GET',
      url: `${stub.url}/resource`,
    })

    expect(payload.cnf?.jkt).toBe(dpopJkt)
    expect(dpopJkt.length).toBeGreaterThan(0)
  })
})
