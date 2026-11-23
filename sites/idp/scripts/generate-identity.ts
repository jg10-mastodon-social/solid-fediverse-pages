import { promises as fs } from 'node:fs'
import path from 'node:path'
import { generateIdentityArtifacts, type GenerateResult } from './generate-identity-lib.js'
import { generateOpenidConfiguration } from './generate-openid-config.js'

const projectRoot = path.resolve(import.meta.dirname, '..')

const CONTEXT = process.env.CONTEXT
let baseUrl: string | undefined
if (CONTEXT === 'production') {
  baseUrl = process.env.URL
} else {
  baseUrl = process.env.DEPLOY_URL || process.env.URL
}
if (!baseUrl) {
  console.error('URL (production) or DEPLOY_URL (dev) is required')
  process.exit(1)
}

const publicDir = path.join(projectRoot, 'public')
const privateKeyPath = path.join(projectRoot, 'src', 'private-key.ts')
const baseUrlPath = path.join(projectRoot, 'src', 'base-url.ts')

await fs.mkdir(publicDir, { recursive: true })

await fs.writeFile(baseUrlPath, `export const baseUrl = '${baseUrl}'\n`)
console.log(`Written: ${baseUrlPath}`)

const issuer = process.env.ISSUER || baseUrl

const result: GenerateResult = await generateIdentityArtifacts({
  baseUrl,
  issuer,
  publicDir,
  existingJwks: process.env.JWKS,
})

await fs.writeFile(
  privateKeyPath,
  `export const privateJwk = ${JSON.stringify(result.privateJwk)}\n`
)
console.log(`Written: ${privateKeyPath}`)

await generateOpenidConfiguration({ baseUrl, issuer, publicDir })
console.log('Identity files generated successfully')
