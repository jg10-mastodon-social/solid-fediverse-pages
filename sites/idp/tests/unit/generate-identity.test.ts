import { describe, it, expect } from 'vitest'
import { exportJWK, importJWK } from 'jose'
import { generateIdentityArtifacts, type GenerateArgs } from '../../scripts/generate-identity-lib.js'

function tmp(): string {
  return `public-${Math.random().toString(36).slice(2)}`
}

async function writeTo(dir: string, files: Record<string, string>) {
  const fs = await import('node:fs/promises')
  await fs.mkdir(dir, { recursive: true })
  for (const [path, content] of Object.entries(files)) {
    const full = `${dir}/${path}`
    await fs.mkdir(full.substring(0, full.lastIndexOf('/')), { recursive: true })
    await fs.writeFile(full, content, 'utf8')
  }
}

async function cleanup(dir: string) {
  const fs = await import('node:fs/promises')
  await fs.rm(dir, { recursive: true, force: true })
}

const baseArgs: GenerateArgs = {
  baseUrl: 'https://idp.example',
  issuer: 'https://idp.example',
}

describe('generateIdentityArtifacts (jwks)', () => {
  it('writes public/jwks.json with a single ES256 public key', async () => {
    const fs = await import('node:fs/promises')
    const dir = tmp()
    try {
      const result = await generateIdentityArtifacts({ ...baseArgs, publicDir: dir })
      const jwksRaw = await fs.readFile(`${dir}/jwks.json`, 'utf8')
      const jwks = JSON.parse(jwksRaw)
      expect(jwks.keys).toHaveLength(1)
      const k = jwks.keys[0]
      expect(k.kty).toBe('EC')
      expect(k.crv).toBe('P-256')
      expect(k.alg).toBe('ES256')
      expect(k.use).toBe('sig')
      expect(typeof k.kid).toBe('string')

      const priv = await importJWK(result.privateJwk, 'ES256')
      const pub = await exportJWK(priv)
      expect(pub.kty).toBe('EC')
      expect(pub.crv).toBe('P-256')
    } finally {
      await cleanup(dir)
    }
  })

  it('reuses an existing keypair when JWKS env is supplied', async () => {
    const fs = await import('node:fs/promises')
    const dir1 = tmp()
    const dir2 = tmp()
    try {
      const a = await generateIdentityArtifacts({ ...baseArgs, publicDir: dir1 })
      const aKid = (a.publicJwk as any).kid
      const b = await generateIdentityArtifacts({
        ...baseArgs,
        publicDir: dir2,
        existingJwks: JSON.stringify({ ...a.publicJwk }),
      })
      const bKid = (b.publicJwk as any).kid
      expect(bKid).toBe(aKid)
    } finally {
      await cleanup(dir1)
      await cleanup(dir2)
    }
  })
})
