import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { SignJWT, generateKeyPair, exportJWK, importJWK, jwtVerify } from 'jose'
import { randomBytes, createHash } from 'node:crypto'
import { startMockOrcid, stopMockOrcid, type MockOrcidHandle } from '../helpers/mock-orcid-server.js'
import { createAuthorizeHandler } from '../../src/handlers/authorize.js'
import { createCallbackHandler } from '../../src/handlers/callback.js'
import { createTokenHandler } from '../../src/handlers/token.js'
import { createRegisterHandler } from '../../src/handlers/register.js'
import { createWebfingerHandler } from '../../src/handlers/webfinger.js'
import { createWebidHandler } from '../../src/handlers/webid.js'
import { InMemoryStore, type Store } from '../../src/store.js'
import { buildOrcidClient } from '../../src/orcidOIDC.js'

const IDP_BASE = 'https://idp.example'
const IDP_LOCAL_ISSUER = process.env.TEST_IDP_ISSUER || IDP_BASE

let orcid: MockOrcidHandle
let idpServer: { port: number; url: string }
let store: Store
let registeredClients: Map<string, any>
let orcidClient: any
let idpKeys: { publicJwk: any; privateKey: any }

beforeAll(async () => {
  orcid = await startMockOrcid({ port: 0, defaultOrcid: '0000-0001-2345-6789' })

  store = new InMemoryStore()
  const { publicKey, privateKey } = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
  const publicJwk = await exportJWK(publicKey)
  publicJwk.kid = 'idp-key'
  publicJwk.alg = 'ES256'
  publicJwk.use = 'sig'
  idpKeys = { publicJwk, privateKey }

  orcidClient = await buildOrcidClient({
    issuerUrl: orcid.url,
    clientId: 'APP-XYZ',
    clientSecret: 'secret',
    redirectUri: `${IDP_BASE}/orcid/cb`,
  }, {
    discover: (async (url: string) => {
      const r = await fetch(`${url}/.well-known/openid-configuration`)
      const discovery: any = await r.json()
      return {
        Client: class {
          callback: any
          constructor(clientCfg: any) {
            this.callback = async (redirectUri: string, p: any, checks: any) => {
              const response = await fetch(discovery.token_endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                  grant_type: 'authorization_code',
                  code: String(p.code),
                  redirect_uri: redirectUri,
                  client_id: clientCfg.client_id,
                  client_secret: clientCfg.client_secret,
                  code_verifier: checks.code_verifier,
                }).toString(),
              })
              if (!response.ok) throw new Error('token endpoint failed')
              const tok = await response.json()
              return {
                claims: () => ({ sub: tok.orcid ?? '0000-0001-2345-6789' }),
                access_token: tok.access_token,
                id_token: tok.id_token,
              }
            }
          }
        },
        metadata: { authorization_endpoint: discovery.authorization_endpoint, token_endpoint: discovery.token_endpoint },
      }
    }) as any,
  })()

  registeredClients = new Map()
})

afterAll(async () => {
  if (orcid) await stopMockOrcid(orcid)
})

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function generatePkce() {
  const code_verifier = base64url(randomBytes(32))
  const code_challenge = base64url(createHash('sha256').update(code_verifier).digest())
  return { code_verifier, code_challenge }
}

async function discoverIdp(idpUrl: string) {
  const r = await fetch(`${idpUrl}/.well-known/openid-configuration`)
  if (!r.ok) {
    console.log('discover failed:', r.status, await r.text())
    return false
  }
  return r.json()
}

async function startIdpServer() {
  const http = await import('node:http')
  const server = http.createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = Buffer.concat(chunks).toString('utf8')
      const handlerReq = new Request(`http://localhost${req.url}`, {
        method: req.method,
        headers: req.headers as any,
        body: req.method && req.method !== 'GET' && req.method !== 'HEAD' ? body : undefined,
      } as any)
      const r = await callIdp(handlerReq)
      res.writeHead(r.status, Object.fromEntries(r.headers.entries()))
      const t = await r.text()
      res.end(t)
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'idp_error', message: (err as Error).message }))
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as any).port
  idpServer = { port, url: `http://127.0.0.1:${port}` }

  const orcidCb = `${idpServer.url}/orcid/cb`
  const authorize = createAuthorizeHandler({
    store, issuer: IDP_BASE, orcidIssuer: orcid.url, orcidClientId: 'APP-XYZ',
    orcidRedirectUri: orcidCb, registeredClients,
  })
  const callback = createCallbackHandler({
    store, issuer: IDP_BASE, orcidRedirectUri: orcidCb, orcidClient,
    exchangeOrcidCode: (await import('../../src/orcidOIDC.js')).exchangeOrcidCode,
  })
  const token = createTokenHandler({
    store, issuer: IDP_BASE, privateKey: idpKeys.privateKey, publicJwk: idpKeys.publicJwk, keyId: 'idp-key', ttlSeconds: 60,
  })
  const register = createRegisterHandler({ store, issuer: idpServer.url })
  const webfinger = createWebfingerHandler({ issuer: IDP_BASE })
  const webid = createWebidHandler({ issuer: IDP_BASE })

  ;(globalThis as any).__idp_handlers__ = { authorize, callback, token, register, webfinger, webid, openidConfiguration: makeOpenidConfig(), jwks: makeJwks() }
}

function makeJwks() {
  return async (req: Request) => {
    const pub = { ...idpKeys.publicJwk, use: 'sig', alg: 'ES256' }
    return new Response(JSON.stringify({ keys: [pub] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

function makeOpenidConfig() {
  return async (req: Request) => {
    const body = {
      issuer: IDP_BASE,
      authorization_endpoint: `${IDP_BASE}/authorize`,
      token_endpoint: `${IDP_BASE}/token`,
      jwks_uri: `${IDP_BASE}/jwks.json`,
      registration_endpoint: `${IDP_BASE}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      scopes_supported: ['openid', 'offline_access', 'webid'],
      token_endpoint_auth_methods_supported: ['none'],
      id_token_signing_alg_values_supported: ['ES256'],
      dpop_signing_alg_values_supported: ['ES256'],
      code_challenge_methods_supported: ['S256'],
      subject_types_supported: ['public'],
      solid_oidc_supported: true,
      solid_oidc_version: '1.0.0',
    }
    return new Response(JSON.stringify(body, null, 2), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

async function callIdp(req: any) {
  const handlers = (globalThis as any).__idp_handlers__
  const url = new URL(req.url)
  const pathname = url.pathname
  if (pathname === '/authorize') return handlers.authorize(req)
  if (pathname === '/orcid/cb') return handlers.callback(req)
  if (pathname === '/token') return handlers.token(req)
  if (pathname === '/register') return handlers.register(req)
  if (pathname === '/.well-known/webfinger') return handlers.webfinger(req)
  if (pathname === '/.well-known/openid-configuration') return handlers.openidConfiguration(req)
  if (pathname.startsWith('/profile/')) return handlers.webid(req)
  if (pathname === '/jwks.json') return handlers.jwks(req)
  return new Response('Not found', { status: 404 })
}

describe('full Solid-OIDC code+PKCE+DPoP flow against mock ORCID', () => {
  beforeAll(async () => {
    await startIdpServer()
  })

  it('discovers the IDP and walks the entire flow', async () => {
    const cfg = await discoverIdp(idpServer.url)
    expect(cfg).toBeTruthy()
    expect(cfg.authorization_endpoint).toBe(`${IDP_BASE}/authorize`)
    expect(cfg.scopes_supported).toContain('webid')

    const jwksRes = await fetch(`${idpServer.url}/jwks.json`)
    expect(jwksRes.status).toBe(200)
    const jwks = await jwksRes.json()
    expect(jwks.keys[0].kid).toBe('idp-key')

    const wfRes = await fetch(`${idpServer.url}/.well-known/webfinger?resource=acct:0000-0001-2345-6789@idp.example`)
    expect(wfRes.status).toBe(200)
    const jrd = await wfRes.json()
    expect(jrd.links[0].href).toBe('https://idp.example/profile/0000-0001-2345-6789#me')

    const profRes = await fetch(`${idpServer.url}/profile/0000-0001-2345-6789`)
    expect(profRes.status).toBe(200)
    const profText = await profRes.text()
    expect(profText).toMatch(/solid:oidcIssuer <https:\/\/idp\.example>/)

    const regRes = await fetch(`${idpServer.url}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'e2e app',
        redirect_uris: [`${idpServer.url}/cb`],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: 'openid webid offline_access',
        token_endpoint_auth_method: 'none',
      }),
    })
    if (regRes.status !== 201) {
      throw new Error('register failed: ' + regRes.status + ' ' + (await regRes.text()))
    }
    expect(regRes.status).toBe(201)
    const reg = await regRes.json()
    expect(reg.client_id).toMatch(/^dyn_[a-f0-9]{32}$/)

    const { code_verifier, code_challenge } = generatePkce()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopPublicJwk = await exportJWK(dpopKeys.publicKey)
    dpopPublicJwk.alg = 'ES256'

    const authUrl = new URL(`${idpServer.url}/authorize`)
    authUrl.searchParams.set('response_type', 'code')
    authUrl.searchParams.set('client_id', reg.client_id)
    authUrl.searchParams.set('redirect_uri', `${idpServer.url}/cb`)
    authUrl.searchParams.set('scope', 'openid webid offline_access')
    authUrl.searchParams.set('state', 'client-csrf-token')
    authUrl.searchParams.set('code_challenge', code_challenge)
    authUrl.searchParams.set('code_challenge_method', 'S256')

    const authRes = await fetch(authUrl.toString(), { redirect: 'manual' })
    if (authRes.status !== 302) {
      throw new Error('authorize failed: ' + authRes.status + ' ' + (await authRes.text()))
    }
    expect(authRes.status).toBe(302)
    const orcidUrl = new URL(authRes.headers.get('Location')!)
    expect(orcidUrl.origin).toBe(orcid.url)

    const orcidRes = await fetch(orcidUrl.toString(), { redirect: 'manual' })
    if (orcidRes.status !== 302) {
      throw new Error('orcid authorize failed: ' + orcidRes.status + ' ' + (await orcidRes.text()))
    }
    const cbUrl = new URL(orcidRes.headers.get('Location')!)
    expect(cbUrl.origin + cbUrl.pathname).toBe(`${idpServer.url}/orcid/cb`)
    const idpCode = cbUrl.searchParams.get('code')!

    const idpCbRes = await fetch(cbUrl.toString(), { redirect: 'manual' })
    if (idpCbRes.status !== 302) {
      throw new Error('idp callback failed: ' + idpCbRes.status + ' ' + (await idpCbRes.text()))
    }
    const finalCb = new URL(idpCbRes.headers.get('Location')!)
    expect(finalCb.origin + finalCb.pathname).toBe(`${idpServer.url}/cb`)
    expect(finalCb.searchParams.get('state')).toBe('client-csrf-token')
    const idpFinalCode = finalCb.searchParams.get('code')!

    const tokenUrl = `http://localhost/token`
    const dpopProof = await new SignJWT({ htu: tokenUrl, htm: 'POST' })
      .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: dpopPublicJwk })
      .setIssuedAt()
      .setJti('e2e-proof')
      .sign(dpopKeys.privateKey)

    const tokenRes = await fetch(`${idpServer.url}/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        DPoP: dpopProof,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: idpFinalCode,
        client_id: reg.client_id,
        code_verifier,
      }).toString(),
    })
    if (tokenRes.status !== 200) {
      throw new Error('token failed: ' + tokenRes.status + ' ' + (await tokenRes.text()))
    }
    expect(tokenRes.status).toBe(200)
    const tokens = await tokenRes.json()
    expect(tokens.token_type).toBe('DPoP')
    expect(typeof tokens.id_token).toBe('string')

    const idpKey = await importJWK(idpKeys.publicJwk, 'ES256')
    const { payload, protectedHeader } = await jwtVerify(tokens.id_token, idpKey)
    expect(protectedHeader.kid).toBe('idp-key')
    expect(payload.webid).toBe('https://idp.example/profile/0000-0001-2345-6789#me')
    expect(payload.iss).toBe('https://idp.example')
    expect(payload.sub).toBe('0000-0001-2345-6789')
    expect(payload.azp).toBe(reg.client_id)
    expect(payload.client_id).toBe(reg.client_id)
    expect(payload.aud).toEqual(expect.arrayContaining([reg.client_id, 'solid']))
    expect((payload.cnf as any).jkt).toBeTruthy()
  })
})
