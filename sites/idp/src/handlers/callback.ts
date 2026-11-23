import type { Store } from '../store.js'
import type { OrcidClientLike, OrcidTokenExchangeResult } from '../orcidOIDC.js'
import { corsHeaders } from '../cors.js'

export const AUTH_REQUEST_NS = 'auth-requests'
export const CODE_NS = 'codes'

export interface CallbackHandlerDeps {
  store: Store
  issuer: string
  orcidRedirectUri: string
  exchangeOrcidCode: (client: OrcidClientLike, args: {
    code: string
    codeVerifier: string
    redirectUri: string
  }) => Promise<OrcidTokenExchangeResult>
  orcidClient: OrcidClientLike
  codeTtlSeconds?: number
}

export function createCallbackHandler(deps: CallbackHandlerDeps) {
  const ttl = deps.codeTtlSeconds ?? 60
  return async function handle(req: Request): Promise<Response> {
    if (req.method !== 'GET') {
      const headers = corsHeaders(req)
      return new Response('Method not allowed', { status: 405, headers })
    }
    const cors = corsHeaders(req)
    const url = new URL(req.url)
    const error = url.searchParams.get('error')
    if (error) {
      const desc = url.searchParams.get('error_description') ?? ''
      return new Response(`ORCID error: ${error} ${desc}`, { status: 400, headers: cors })
    }

    const orcidCode = url.searchParams.get('code')
    const orcidState = url.searchParams.get('state')
    if (!orcidCode || !orcidState) {
      return new Response('Missing code or state', { status: 400, headers: cors })
    }

    const authReq = await deps.store.consume<any>(AUTH_REQUEST_NS, orcidState)
    if (!authReq) {
      return new Response('Unknown or expired state', { status: 400, headers: cors })
    }

    let tokenSet: OrcidTokenExchangeResult
    try {
      tokenSet = await deps.exchangeOrcidCode(deps.orcidClient, {
        code: orcidCode,
        codeVerifier: authReq.idpCodeVerifier,
        redirectUri: deps.orcidRedirectUri,
      })
    } catch (err) {
      return new Response(`ORCID exchange failed: ${(err as Error).message}`, { status: 500, headers: cors })
    }

    const idpCode = randomString(48)
    await deps.store.set(CODE_NS, idpCode, {
      clientId: authReq.clientId,
      redirectUri: authReq.redirectUri,
      scope: authReq.scope,
      orcidSub: tokenSet.orcidSub,
      codeChallenge: authReq.codeChallenge,
      codeChallengeMethod: authReq.codeChallengeMethod,
      orcidAccessToken: tokenSet.accessToken,
      orcidIdToken: tokenSet.idToken,
      createdAt: Date.now(),
    }, ttl)

    const clientUrl = new URL(authReq.redirectUri)
    clientUrl.searchParams.set('code', idpCode)
    if (authReq.clientState) clientUrl.searchParams.set('state', authReq.clientState)
    clientUrl.searchParams.set('iss', deps.issuer)
    return Response.redirect(clientUrl.toString(), 302)
  }
}

function randomString(len: number): string {
  const bytes = new Uint8Array(len)
  crypto.getRandomValues(bytes)
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}
