import type { Config } from '@netlify/functions'
// @ts-ignore
import { orcidRedirectUri, issuer as idpIssuer } from '../../src/config.js'
import { createCallbackHandler } from '../../src/handlers/callback.js'
import { bootstrap } from '../../src/bootstrap.js'

export const config: Config = {
  path: '/orcid/cb',
  method: ['GET'],
}

export default async (req: Request) => {
  const { store, getOrcidClient } = bootstrap()
  const handler = createCallbackHandler({
    store,
    issuer: idpIssuer,
    orcidRedirectUri,
    orcidClient: await getOrcidClient(),
    exchangeOrcidCode: (await import('../../src/orcidOIDC.js')).exchangeOrcidCode,
    // The code used to live for 60 s, which is shorter than a slow mobile
    // exchange and shorter than a person can copy a URL and act on it.
    codeTtlSeconds: Number(process.env.CODE_TTL_SECONDS ?? 300) || 300,
  })
  return handler(req)
}
