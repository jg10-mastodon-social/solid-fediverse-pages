import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __test_filename = fileURLToPath(import.meta.url)
const __test_rootDir = path.resolve(path.dirname(__test_filename), '..', '..')

describe('netlify.toml + function wiring', () => {
  it('points the build command at scripts/generate-identity.ts and uses netlify/functions dir', async () => {
    const raw = await fs.readFile(path.join(__test_rootDir, 'netlify.toml'), 'utf8')
    expect(raw).toMatch(/\[build\]/)
    expect(raw).toMatch(/command\s*=\s*"(?:node|npx tsx) scripts\/generate-identity\.ts"/)
    expect(raw).toMatch(/publish\s*=\s*"public"/)
    expect(raw).toMatch(/\[functions\]/)
    expect(raw).toMatch(/directory\s*=\s*"netlify\/functions"/)
  })

  it('every netlify/functions/*.mts file declares a config.path or config.path[]', async () => {
    const functionsDir = path.join(__test_rootDir, 'netlify', 'functions')
    const files = (await fs.readdir(functionsDir)).filter(f => f.endsWith('.mts'))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) {
      const raw = await fs.readFile(path.join(functionsDir, f), 'utf8')
      expect(raw, `${f} must export config`).toMatch(/export const config: Config/)
      expect(raw, `${f} must declare config.path or config.path[]`).toMatch(/path:/)
    }
  })

  it('declares a config.path entry for every required OIDC endpoint', async () => {
    const functionsDir = path.join(__test_rootDir, 'netlify', 'functions')
    const files = (await fs.readdir(functionsDir)).filter(f => f.endsWith('.mts'))
    const contents = await Promise.all(
      files.map(async f => ({ f, raw: await fs.readFile(path.join(functionsDir, f), 'utf8') }))
    )
    function hasPath(p: string): boolean {
      return contents.some(({ raw }) => raw.includes(`'${p}'`) || raw.includes(`"${p}"`))
    }
    for (const required of [
      '/authorize',
      '/orcid/cb',
      '/token',
      '/.well-known/webfinger',
      '/register',
    ]) {
      expect(hasPath(required), `no function wired to ${required}`).toBe(true)
    }
  })
})
