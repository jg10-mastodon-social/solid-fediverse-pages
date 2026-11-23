import type { Config } from '@netlify/functions'
// @ts-ignore
import { issuer as idpIssuer } from '../../src/config.js'
import { createWebfingerHandler } from '../../src/handlers/webfinger.js'

export const config: Config = {
  path: '/.well-known/webfinger',
  method: ['GET', 'OPTIONS'],
}

export default async (req: Request) => {
  const handler = createWebfingerHandler({ issuer: idpIssuer })
  return handler(req)
}
