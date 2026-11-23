import type { Config } from '@netlify/functions'
// @ts-ignore
import { issuer as idpIssuer } from '../../src/config.js'
// @ts-ignore
import { privateJwk } from '../../src/private-key.js'
import { createTokenHandler } from '../../src/handlers/token.js'
import { bootstrap } from '../../src/bootstrap.js'
import { importJWK } from 'jose'

export const config: Config = {
  path: '/token',
  method: ['POST', 'OPTIONS'],
}

export default async (req: Request) => {
  const { store } = bootstrap()
  const privateKey = await importJWK(privateJwk, 'ES256')
  const handler = createTokenHandler({
    store,
    issuer: idpIssuer,
    privateKey: privateKey as any,
    publicJwk: { ...privateJwk } as any,
    keyId: (privateJwk as any).kid,
    ttlSeconds: Number(process.env.WEBID_TTL_SECONDS ?? '3600'),
  })
  return handler(req)
}
