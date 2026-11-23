import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __rootDir = path.resolve(path.dirname(__filename), '..', '..')
const baseUrlPath = path.join(__rootDir, 'src', 'base-url.ts')

describe('src/config.ts issuer derivation', () => {
  let originalEnv: string | undefined
  let originalBaseUrl: string | null

  beforeAll(async () => {
    originalEnv = process.env.IDP_ISSUER
    try {
      const raw = await fs.readFile(baseUrlPath, 'utf8')
      const m = raw.match(/baseUrl\s*=\s*['"]([^'"]+)['"]/)
      originalBaseUrl = m ? m[1] : null
    } catch {
      originalBaseUrl = null
    }
  })

  afterAll(async () => {
    if (originalBaseUrl !== null) {
      await fs.writeFile(baseUrlPath, `export const baseUrl = '${originalBaseUrl}'\n`)
    } else {
      await fs.rm(baseUrlPath, { force: true })
    }
  })

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.IDP_ISSUER
    else process.env.IDP_ISSUER = originalEnv
    vi.resetModules()
  })

  async function setBaseUrl(value: string | null): Promise<void> {
    if (value === null) {
      await fs.rm(baseUrlPath, { force: true })
    } else {
      await fs.writeFile(baseUrlPath, `export const baseUrl = '${value}'\n`)
    }
  }

  async function loadIssuer(): Promise<string> {
    vi.resetModules()
    const mod = await import('../../src/config.js')
    return mod.issuer as string
  }

  it('defaults issuer to baseUrl when IDP_ISSUER is unset', async () => {
    delete process.env.IDP_ISSUER
    await setBaseUrl('https://deploy.example')
    expect(await loadIssuer()).toBe('https://deploy.example')
  })

  it('uses IDP_ISSUER when set, overriding baseUrl', async () => {
    process.env.IDP_ISSUER = 'https://override.example'
    await setBaseUrl('https://deploy.example')
    expect(await loadIssuer()).toBe('https://override.example')
  })

  it('strips a trailing slash from IDP_ISSUER', async () => {
    process.env.IDP_ISSUER = 'https://override.example/'
    await setBaseUrl('https://deploy.example')
    expect(await loadIssuer()).toBe('https://override.example')
  })

  it('strips a trailing slash from baseUrl when IDP_ISSUER is unset', async () => {
    delete process.env.IDP_ISSUER
    await setBaseUrl('https://deploy.example/')
    expect(await loadIssuer()).toBe('https://deploy.example')
  })
})
