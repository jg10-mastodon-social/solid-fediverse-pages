import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { SignJWT, generateKeyPair, exportJWK, jwtVerify } from 'jose'
import { randomBytes, createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startMockOrcid, stopMockOrcid, type MockOrcidHandle } from '../helpers/mock-orcid-server.js'
import { createAuthorizeHandler } from '../../src/handlers/authorize.js'
import { createCallbackHandler } from '../../src/handlers/callback.js'
import { createTokenHandler } from '../../src/handlers/token.js'
import { createWebfingerHandler } from '../../src/handlers/webfinger.js'
import { createWebidHandler } from '../../src/handlers/webid.js'
import { InMemoryStore, type Store } from '../../src/store.js'
import { buildOrcidClient } from '../../src/orcidOIDC.js'
import { createClientIdDocFetcher } from '../../src/handlers/clientIdDoc.js'
import { CLIENT_ID_DOC_NS } from '../../src/handlers/clientIdDoc.js'

const IDP_BASE = 'https://idp.example'
const STATIC_CLIENT_ID = 'https://static-app.example/id'
const STATIC_REDIRECT = 'https://app.example/cb'

describe('full Solid-OIDC flow against a static (dereferenceable) client', () => {
  let orcid: MockOrcidHandle
  let server: Server | undefined
  let store: Store
  let idpKeys: { publicJwk: any; privateKey: any }
  let orcidClient: any
  let appServer: { stop(): Promise<void> } | undefined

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
  })

  afterAll(async () => {
    const srv = server
    if (srv) await new Promise<void>(r => srv.close(() => r()))
    if (appServer) await appServer.stop()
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

  it('walks the full code+PKCE+DPoP flow with an external static client_id', async () => {
    const localApp = await new Promise<{ port: number; stop(): Promise<void> }>(resolve => {
      const s = createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*')
        if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
        if (req.url === '/id') {
          res.writeHead(200, { 'Content-Type': 'application/ld+json' })
          res.end(JSON.stringify({
            '@context': 'https://www.w3.org/ns/solid/oidc-context.jsonld',
            client_id: STATIC_CLIENT_ID,
            client_name: 'Static App',
            redirect_uris: [STATIC_REDIRECT],
            scope: 'openid webid offline_access',
            grant_types: ['authorization_code'],
            response_types: ['code'],
          }))
          return
        }
        res.writeHead(404); res.end()
      })
      s.listen(0, '127.0.0.1', () => {
        resolve({ port: (s.address() as AddressInfo).port, stop: () => new Promise<void>((res, rej) => s.close(e => e ? rej(e) : res())) })
      })
    })

    appServer = localApp

    const fakeFetch: typeof fetch = async (input: any) => {
      const url = typeof input === 'string' ? input : input.url
      if (url !== STATIC_CLIENT_ID) throw new Error(`unexpected URL: ${url}`)
      const r = await fetch(`http://127.0.0.1:${localApp.port}/id`)
      return new Response(await r.text(), { status: r.status, headers: r.headers })
    }

    const fetcher = createClientIdDocFetcher({ store, fetchImpl: fakeFetch, ttlSeconds: 60 })

    const idpServer = http.createServer(async (req, res) => {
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
    })
    server = idpServer
    await new Promise<void>(resolve => idpServer.listen(0, '127.0.0.1', () => resolve()))
    const idpUrl = `http://127.0.0.1:${(idpServer.address() as AddressInfo).port}`

    const orcidCb = `${idpUrl}/orcid/cb`
    const authorize = createAuthorizeHandler({
      store, issuer: IDP_BASE, orcidIssuer: orcid.url, orcidClientId: 'APP-XYZ',
      orcidRedirectUri: orcidCb, clientIdDocFetcher: fetcher,
    })
    const callback = createCallbackHandler({
      store, issuer: IDP_BASE, orcidRedirectUri: orcidCb, orcidClient,
      exchangeOrcidCode: (await import('../../src/orcidOIDC.js')).exchangeOrcidCode,
    })
    const token = createTokenHandler({
      store, issuer: IDP_BASE, privateKey: idpKeys.privateKey, publicJwk: idpKeys.publicJwk, keyId: 'idp-key', ttlSeconds: 60,
    })
    const webfinger = createWebfingerHandler({ issuer: IDP_BASE })
    const webid = createWebidHandler({ issuer: IDP_BASE })

    async function callIdp(req: Request) {
      const u = new URL(req.url)
      const p = u.pathname
      if (p === '/authorize') return authorize(req)
      if (p === '/orcid/cb') return callback(req)
      if (p === '/token') return token(req)
      if (p === '/.well-known/webfinger') return webfinger(req)
      if (p.startsWith('/profile/')) return webid(req)
      if (p === '/jwks.json') return new Response(JSON.stringify({ keys: [{ ...idpKeys.publicJwk, use: 'sig', alg: 'ES256' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return new Response('Not found', { status: 404 })
    }

    const { code_verifier, code_challenge } = generatePkce()
    const dpopKeys = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const dpopPublicJwk = await exportJWK(dpopKeys.publicKey)
    dpopPublicJwk.alg = 'ES256'

    const authUrl = new URL(`${idpUrl}/authorize`)
    authUrl.searchParams.set('response_type', 'code')
    authUrl.searchParams.set('client_id', STATIC_CLIENT_ID)
    authUrl.searchParams.set('redirect_uri', STATIC_REDIRECT)
    authUrl.searchParams.set('scope', 'openid webid offline_access')
    authUrl.searchParams.set('state', 'static-state-token')
    authUrl.searchParams.set('code_challenge', code_challenge)
    authUrl.searchParams.set('code_challenge_method', 'S256')

    const authRes = await fetch(authUrl.toString(), { redirect: 'manual' })
    expect(authRes.status).toBe(302)
    expect(authRes.headers.get('Location')).toMatch(/^https?:\/\/127\.0\.0\.1:\d+\/oauth\/authorize/)

    const orcidUrl = new URL(authRes.headers.get('Location')!)
    expect(orcidUrl.origin).toBe(orcid.url)

    const cacheKeys = await store.list(CLIENT_ID_DOC_NS)
    expect(cacheKeys.length).toBe(1)

    const orcidRes = await fetch(orcidUrl.toString(), { redirect: 'manual' })
    expect(orcidRes.status).toBe(302)
    const cbUrl = new URL(orcidRes.headers.get('Location')!)
    expect(cbUrl.origin + cbUrl.pathname).toBe(`${idpUrl}/orcid/cb`)

    const idpCbRes = await fetch(cbUrl.toString(), { redirect: 'manual' })
    expect(idpCbRes.status).toBe(302)
    const finalCb = new URL(idpCbRes.headers.get('Location')!)
    expect(finalCb.origin + finalCb.pathname).toBe(STATIC_REDIRECT)
    expect(finalCb.searchParams.get('state')).toBe('static-state-token')
    const idpFinalCode = finalCb.searchParams.get('code')!

    const dpopProof = await new SignJWT({ htu: `http://localhost/token`, htm: 'POST' })
      .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: dpopPublicJwk })
      .setIssuedAt()
      .setJti('static-proof')
      .sign(dpopKeys.privateKey)

    const tokenRes = await fetch(`${idpUrl}/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        DPoP: dpopProof,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: idpFinalCode,
        client_id: STATIC_CLIENT_ID,
        code_verifier,
      }).toString(),
    })
    expect(tokenRes.status).toBe(200)
    const tokens = await tokenRes.json()
    expect(tokens.token_type).toBe('DPoP')
    expect(typeof tokens.id_token).toBe('string')

    const { importJWK } = await import('jose')
    const idpKey = await importJWK(idpKeys.publicJwk, 'ES256')
    const { payload, protectedHeader } = await jwtVerify(tokens.id_token, idpKey)
    expect(protectedHeader.kid).toBe('idp-key')
    expect(payload.webid).toBe('https://idp.example/profile/0000-0001-2345-6789#me')
    expect(payload.iss).toBe('https://idp.example')
    expect(payload.sub).toBe('0000-0001-2345-6789')
    expect(payload.azp).toBe(STATIC_CLIENT_ID)
    expect(payload.client_id).toBe(STATIC_CLIENT_ID)
    expect(payload.aud).toEqual(expect.arrayContaining([STATIC_CLIENT_ID, 'solid']))
  })
})

import * as http from 'node:http'
