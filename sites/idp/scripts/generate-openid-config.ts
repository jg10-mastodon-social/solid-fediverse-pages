export interface OpenidConfigArgs {
  baseUrl: string
  issuer: string
  publicDir?: string
  scopes?: string[]
}

export async function generateOpenidConfiguration(args: OpenidConfigArgs): Promise<void> {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const publicDir = args.publicDir ?? 'public'
  await fs.mkdir(path.join(publicDir, '.well-known'), { recursive: true })
  const cfg = {
    issuer: args.issuer,
    authorization_endpoint: `${args.baseUrl}/authorize`,
    token_endpoint: `${args.baseUrl}/token`,
    jwks_uri: `${args.baseUrl}/jwks.json`,
    registration_endpoint: `${args.baseUrl}/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    scopes_supported: args.scopes ?? ['openid', 'offline_access', 'webid'],
    token_endpoint_auth_methods_supported: ['none'],
    id_token_signing_alg_values_supported: ['ES256'],
    dpop_signing_alg_values_supported: ['ES256'],
    code_challenge_methods_supported: ['S256'],
    subject_types_supported: ['public'],
    solid_oidc_supported: true,
    solid_oidc_version: '1.0.0',
    authorization_response_iss_parameter_supported: true,
  }
  await fs.writeFile(
    path.join(publicDir, '.well-known', 'openid-configuration'),
    JSON.stringify(cfg, null, 2)
  )
}
