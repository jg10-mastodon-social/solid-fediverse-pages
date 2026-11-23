import { describe, it, expect, vi } from 'vitest'
import {
  buildOrcidClient,
  buildAuthorizationUrl,
  exchangeOrcidCode,
  type OrcidClientConfig,
} from '../../src/orcidOIDC.js'

describe('buildAuthorizationUrl', () => {
  it('returns ORCID authorize URL with required params', () => {
    const cfg: OrcidClientConfig = {
      issuer: 'https://sandbox.orcid.org',
      clientId: 'APP-XYZ',
      redirectUri: 'https://idp.example/orcid/cb',
    }
    const url = buildAuthorizationUrl(cfg, {
      state: 'abc',
      codeChallenge: 'challenge',
      codeChallengeMethod: 'S256',
    })
    const u = new URL(url)
    expect(u.origin + u.pathname).toBe('https://sandbox.orcid.org/oauth/authorize')
    expect(u.searchParams.get('client_id')).toBe('APP-XYZ')
    expect(u.searchParams.get('response_type')).toBe('code')
    expect(u.searchParams.get('scope')).toBe('openid')
    expect(u.searchParams.get('redirect_uri')).toBe('https://idp.example/orcid/cb')
    expect(u.searchParams.get('state')).toBe('abc')
    expect(u.searchParams.get('code_challenge')).toBe('challenge')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
  })
})

describe('buildOrcidClient (lazy discover)', () => {
  it('calls Issuer.discover once and caches the client', async () => {
    const discover = vi.fn().mockResolvedValue({
      Client: class {
        client_id: string
        constructor(cfg: any) { this.client_id = cfg.client_id }
      },
      metadata: {
        authorization_endpoint: 'https://sandbox.orcid.org/oauth/authorize',
        token_endpoint: 'https://sandbox.orcid.org/oauth/token',
      },
    })
    const get = buildOrcidClient({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'APP-XYZ',
      clientSecret: 'secret',
      redirectUri: 'https://idp.example/orcid/cb',
    }, { discover })

    const a = await get()
    const b = await get()
    expect(discover).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
  })
})

describe('exchangeOrcidCode', () => {
  it('returns the ORCID sub claim from the token endpoint', async () => {
    const mockClient = {
      callback: vi.fn().mockResolvedValue({
        claims: () => ({ sub: '0000-0001-2345-6789' }),
        access_token: 'orcid-access-token',
        id_token: 'orcid-id-token',
      }),
    }
    const result = await exchangeOrcidCode(mockClient as any, {
      code: 'orcid-code',
      codeVerifier: 'verifier',
      redirectUri: 'https://idp.example/orcid/cb',
    })
    expect(result.orcidSub).toBe('0000-0001-2345-6789')
    expect(result.accessToken).toBe('orcid-access-token')
    expect(mockClient.callback).toHaveBeenCalledWith(
      'https://idp.example/orcid/cb',
      expect.objectContaining({ code: 'orcid-code' }),
      { code_verifier: 'verifier' }
    )
  })

  it('throws when sub is missing', async () => {
    const mockClient = {
      callback: vi.fn().mockResolvedValue({
        claims: () => ({}),
        access_token: 'orcid-access-token',
      }),
    }
    await expect(exchangeOrcidCode(mockClient as any, {
      code: 'orcid-code',
      codeVerifier: 'verifier',
      redirectUri: 'https://idp.example/orcid/cb',
    })).rejects.toThrow(/sub/)
  })
})
