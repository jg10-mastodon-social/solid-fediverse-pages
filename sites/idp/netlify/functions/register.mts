import type { Config } from '@netlify/functions'
// @ts-ignore
import { issuer as idpIssuer } from '../../src/config.js'
import { createRegisterHandler } from '../../src/handlers/register.js'
import { bootstrap } from '../../src/bootstrap.js'

export const config: Config = {
  path: '/register',
  method: ['POST', 'OPTIONS'],
}

export default async (req: Request) => {
  const { store } = bootstrap()
  const handler = createRegisterHandler({ store, issuer: idpIssuer })
  return handler(req)
}
