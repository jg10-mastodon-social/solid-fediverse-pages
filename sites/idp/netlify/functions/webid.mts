import type { Config, Context } from '@netlify/functions'
// @ts-ignore
import { issuer as idpIssuer } from '../../src/config.js'
import { bootstrap } from '../../src/bootstrap.js'
import { createWebidHandler } from '../../src/handlers/webid.js'

export const config: Config = {
  path: ['/profile/:orcid'],
  method: ['GET', 'OPTIONS'],
}

export default async (req: Request, context: Context) => {
  const orcidPublicApi = bootstrap().orcidPublicApi
  const handler = createWebidHandler({ issuer: idpIssuer, orcidPublicApi })
  const orcid = context.params.orcid as string
  const url = new URL(req.url)
  const proxied = new URL(url.toString())
  proxied.pathname = `/profile/${orcid}`
  return handler(new Request(proxied.toString(), req))
}
