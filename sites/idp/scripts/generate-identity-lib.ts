import { generateKeyPair, exportJWK, importJWK, type JWK } from 'jose'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

export interface GenerateArgs {
  baseUrl: string
  issuer: string
  publicDir?: string
  existingJwks?: string
}

export interface GenerateResult {
  privateJwk: JWK
  publicJwk: JWK
}

export async function generateIdentityArtifacts(args: GenerateArgs): Promise<GenerateResult> {
  const publicDir = args.publicDir ?? 'public'

  let privateJwk: JWK
  let publicJwk: JWK

  if (args.existingJwks) {
    const parsed = JSON.parse(args.existingJwks) as JWK
    if (!parsed.kid) throw new Error('JWKS missing required kid field')
    const imported = await importJWK(parsed, 'ES256')
    const exported = await exportJWK(imported)
    privateJwk = { ...exported, kid: parsed.kid, alg: 'ES256', use: 'sig' }
    publicJwk = {
      kty: exported.kty,
      crv: exported.crv,
      x: exported.x,
      y: exported.y,
      use: 'sig',
      alg: 'ES256',
      kid: parsed.kid,
    }
  } else {
    const { privateKey, publicKey } = await generateKeyPair('ES256', { crv: 'P-256', extractable: true })
    const exportedPublic = await exportJWK(publicKey)
    const kid = createHash('sha256')
      .update(JSON.stringify(exportedPublic))
      .digest('base64url')
    publicJwk = { ...exportedPublic, kid, alg: 'ES256', use: 'sig' }
    const exportedPrivate = await exportJWK(privateKey)
    privateJwk = { ...exportedPrivate, kid, alg: 'ES256', use: 'sig' }
  }

  await fs.mkdir(publicDir, { recursive: true })
  const jwksPath = path.join(publicDir, 'jwks.json')
  await fs.writeFile(jwksPath, JSON.stringify({ keys: [publicJwk] }, null, 2))

  return { privateJwk, publicJwk }
}
