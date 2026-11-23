import * as oidc from 'openid-client'

export interface OrcidClientConfig {
  issuer: string
  clientId: string
  redirectUri: string
}

export interface OrcidClientInit {
  issuerUrl: string
  clientId: string
  clientSecret: string
  redirectUri: string
}

export type OrcidTokenExchangeResult = {
  orcidSub: string
  accessToken: string
  idToken?: string
}

export interface ExchangeArgs {
  code: string
  codeVerifier: string
  redirectUri: string
}

export type OrcidClientLike = {
  callback: (
    redirectUri: string,
    params: URLSearchParams | Record<string, string>,
    checks: { code_verifier: string }
  ) => Promise<any>
}

export function buildAuthorizationUrl(
  cfg: OrcidClientConfig,
  args: { state: string; codeChallenge: string; codeChallengeMethod: 'S256' }
): string {
  const url = new URL(`${cfg.issuer.replace(/\/+$/, '')}/oauth/authorize`)
  url.searchParams.set('client_id', cfg.clientId)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', 'openid')
  url.searchParams.set('redirect_uri', cfg.redirectUri)
  url.searchParams.set('state', args.state)
  url.searchParams.set('code_challenge', args.codeChallenge)
  url.searchParams.set('code_challenge_method', args.codeChallengeMethod)
  return url.toString()
}

export type DiscoverFn = (url: string) => Promise<{
  Client: new (cfg: any) => OrcidClientLike
  metadata: { authorization_endpoint: string; token_endpoint: string }
}>

export function buildOrcidClient(
  init: OrcidClientInit,
  deps: { discover?: DiscoverFn } = {}
): () => Promise<OrcidClientLike> {
  const discover = deps.discover ?? ((url: string) => oidc.Issuer.discover(url) as any)
  let cached: OrcidClientLike | undefined
  return async (): Promise<OrcidClientLike> => {
    if (cached) return cached
    const issuer = await discover(init.issuerUrl)
    cached = new issuer.Client({
      client_id: init.clientId,
      client_secret: init.clientSecret,
      redirect_uris: [init.redirectUri],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post',
    })
    return cached!
  }
}

export async function exchangeOrcidCode(
  client: OrcidClientLike,
  args: ExchangeArgs
): Promise<OrcidTokenExchangeResult> {
  const params: Record<string, string> = { code: args.code }
  const tokenSet = await client.callback(
    args.redirectUri,
    params,
    { code_verifier: args.codeVerifier }
  )
  const claims = tokenSet.claims?.() ?? tokenSet
  if (!claims?.sub) {
    throw new Error('ORCID token set missing sub claim')
  }
  return {
    orcidSub: claims.sub,
    accessToken: tokenSet.access_token,
    idToken: tokenSet.id_token,
  }
}
