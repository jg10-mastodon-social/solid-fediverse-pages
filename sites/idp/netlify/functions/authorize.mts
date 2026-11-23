import type { Config } from '@netlify/functions'
// @ts-ignore
import { orcidIssuer, orcidClientId, orcidRedirectUri, issuer as idpIssuer } from '../../src/config.js'
import { createAuthorizeHandler } from '../../src/handlers/authorize.js'
import { bootstrap } from '../../src/bootstrap.js'

export const config: Config = {
  path: '/authorize',
  method: ['GET'],
}

export default async (req: Request) => {
  const { store, clientIdDocFetcher } = bootstrap()
  const handler = createAuthorizeHandler({
    store,
    issuer: idpIssuer,
    orcidIssuer,
    orcidClientId,
    orcidRedirectUri,
    clientIdDocFetcher,
  })
  return handler(req)
}
