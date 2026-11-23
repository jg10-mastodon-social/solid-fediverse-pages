import type { Config } from '@netlify/functions'
// @ts-ignore
import { issuer as idpIssuer } from '../../src/config.js'
import {baseUrl} from '../../src/base-url.js'
import { corsHeaders } from '../../src/cors.js'

export const config: Config = {
  path: '/.well-known/openid-configuration',
  method: ['GET'],
}

export default async (req: Request) => {
  const body = {
    issuer: idpIssuer,
    authorization_endpoint: `${baseUrl}/authorize`,
    token_endpoint: `${baseUrl}/token`,
    jwks_uri: `${baseUrl}/jwks.json`,
    registration_endpoint: `${baseUrl}/register`,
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
    authorization_response_iss_parameter_supported: true,
  }
  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cache-Control': 'private, max-age=300',
    'Netlify-CDN-Cache-Control': 'no-store',
  })
  for (const [k, v] of corsHeaders(req).entries()) headers.set(k, v)
  return new Response(JSON.stringify(body, null, 2), { status: 200, headers })
}
