import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { generateOpenidConfiguration } from '../../scripts/generate-openid-config.js'

function tmp(): string {
  return `public-${Math.random().toString(36).slice(2)}`
}

async function cleanup(dir: string) {
  await fs.rm(dir, { recursive: true, force: true })
}

describe('generateOpenidConfiguration', () => {
  it('writes /.well-known/openid-configuration with all Solid-OIDC fields', async () => {
    const dir = tmp()
    try {
      await generateOpenidConfiguration({
        baseUrl: 'https://idp.example',
        issuer: 'https://idp.example',
        publicDir: dir,
      })
      const raw = await fs.readFile(path.join(dir, '.well-known', 'openid-configuration'), 'utf8')
      const cfg = JSON.parse(raw)
      expect(cfg.issuer).toBe('https://idp.example')
      expect(cfg.authorization_endpoint).toBe('https://idp.example/authorize')
      expect(cfg.token_endpoint).toBe('https://idp.example/token')
      expect(cfg.jwks_uri).toBe('https://idp.example/jwks.json')
      expect(cfg.registration_endpoint).toBe('https://idp.example/register')
      expect(cfg.response_types_supported).toContain('code')
      expect(cfg.code_challenge_methods_supported).toContain('S256')
      expect(cfg.scopes_supported).toContain('openid')
      expect(cfg.scopes_supported).toContain('webid')
      expect(cfg.id_token_signing_alg_values_supported).toContain('ES256')
      expect(cfg.dpop_signing_alg_values_supported).toContain('ES256')
      expect(cfg.token_endpoint_auth_methods_supported).toEqual(['none'])
      expect(cfg.solid_oidc_supported).toBe(true)
      expect(cfg.authorization_response_iss_parameter_supported).toBe(true)
    } finally {
      await cleanup(dir)
    }
  })

  it('honours a separate issuer URL', async () => {
    const dir = tmp()
    try {
      await generateOpenidConfiguration({
        baseUrl: 'https://idp.example',
        issuer: 'https://accounts.idp.example',
        publicDir: dir,
      })
      const raw = await fs.readFile(path.join(dir, '.well-known', 'openid-configuration'), 'utf8')
      const cfg = JSON.parse(raw)
      expect(cfg.issuer).toBe('https://accounts.idp.example')
      expect(cfg.authorization_endpoint).toBe('https://idp.example/authorize')
    } finally {
      await cleanup(dir)
    }
  })
})
