import { describe, it, expect, vi } from 'vitest'
import {
  buildOrcidPublicApi,
  derivePublicApiBaseUrl,
  parsePersonalDetails,
} from '../../src/orcidPublicApi.js'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('derivePublicApiBaseUrl', () => {
  it('inserts pub. before the host for production', () => {
    expect(derivePublicApiBaseUrl('https://orcid.org')).toBe('https://pub.orcid.org')
  })
  it('inserts pub. before the host for sandbox', () => {
    expect(derivePublicApiBaseUrl('https://sandbox.orcid.org'))
      .toBe('https://pub.sandbox.orcid.org')
  })
  it('does not double-prefix when host already starts with pub.', () => {
    expect(derivePublicApiBaseUrl('https://pub.orcid.org')).toBe('https://pub.orcid.org')
  })
  it('strips trailing slashes via downstream normalization (returns host unchanged shape)', () => {
    expect(derivePublicApiBaseUrl('https://sandbox.orcid.org/'))
      .toBe('https://pub.sandbox.orcid.org')
  })
})

describe('parsePersonalDetails', () => {
  it('extracts given/family/credit names', () => {
    expect(parsePersonalDetails({
      name: {
        'given-names': { value: 'Sofia' },
        'family-name': { value: 'Garcia' },
        'credit-name': { value: 'Sofia Garcia' },
      },
    })).toEqual({
      givenName: 'Sofia',
      familyName: 'Garcia',
      creditName: 'Sofia Garcia',
    })
  })

  it('returns null when name block is missing', () => {
    expect(parsePersonalDetails({})).toBeNull()
  })

  it('returns null when all name fields are empty/missing', () => {
    expect(parsePersonalDetails({ name: { 'given-names': null, 'family-name': null } })).toBeNull()
  })

  it('keeps only present fields', () => {
    expect(parsePersonalDetails({ name: { 'family-name': { value: 'Garcia' } } }))
      .toEqual({ familyName: 'Garcia' })
  })

  it('ignores non-string value fields', () => {
    expect(parsePersonalDetails({ name: { 'given-names': { value: 42 } } })).toBeNull()
  })
})

describe('buildOrcidPublicApi.fetchPersonalDetails', () => {
  it('fetches /read-public token, then personal-details, and parses the JSON', async () => {
    let tokenCalls = 0
    let detailsCalls = 0
    const fetchImpl = vi.fn(async (url: string, init?: any) => {
      const u = new URL(url)
      if (u.pathname === '/oauth/token') {
        tokenCalls++
        expect(init?.method).toBe('POST')
        expect(String(init?.body)).toContain('grant_type=client_credentials')
        expect(String(init?.body)).toContain('scope=%2Fread-public')
        return jsonResponse(200, { access_token: 'tok-1', token_type: 'bearer', expires_in: 3600 })
      }
      if (u.pathname === '/v3.0/0000-0001-2345-6789/personal-details') {
        detailsCalls++
        expect(init?.headers?.Authorization).toBe('Bearer tok-1')
        return jsonResponse(200, {
          name: {
            'given-names': { value: 'Sofia' },
            'family-name': { value: 'Garcia' },
            'credit-name': { value: 'Sofia Garcia' },
          },
        })
      }
      return jsonResponse(404, { error: 'not_found' })
    }) as unknown as typeof fetch

    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      fetchImpl,
    })
    const result = await api.fetchPersonalDetails('0000-0001-2345-6789')
    expect(result).toEqual({ givenName: 'Sofia', familyName: 'Garcia', creditName: 'Sofia Garcia' })
    expect(tokenCalls).toBe(1)
    expect(detailsCalls).toBe(1)
  })

  it('caches the /read-public token across calls', async () => {
    let tokenCalls = 0
    let now = 1_000_000
    const fetchImpl = vi.fn(async (url: string) => {
      const u = new URL(url)
      if (u.pathname === '/oauth/token') {
        tokenCalls++
        return jsonResponse(200, { access_token: 'tok-cached', expires_in: 3600 })
      }
      return jsonResponse(200, { name: { 'given-names': { value: 'A' } } })
    }) as unknown as typeof fetch

    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      fetchImpl,
      now: () => now,
    })
    await api.fetchPersonalDetails('0000-0001-2345-6789')
    await api.fetchPersonalDetails('0000-0001-2345-6789')
    await api.fetchPersonalDetails('0000-0001-2345-6789')
    expect(tokenCalls).toBe(1)
  })

  it('refreshes the token when the cached one is within 30s of expiry', async () => {
    let tokenCalls = 0
    let now = 1_000_000
    const fetchImpl = vi.fn(async (url: string) => {
      const u = new URL(url)
      if (u.pathname === '/oauth/token') {
        tokenCalls++
        return jsonResponse(200, { access_token: `tok-${tokenCalls}`, expires_in: 60 })
      }
      return jsonResponse(200, { name: { 'given-names': { value: 'A' } } })
    }) as unknown as typeof fetch

    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      fetchImpl,
      now: () => now,
    })
    await api.fetchPersonalDetails('0000-0001-2345-6789')
    now += 31_000
    await api.fetchPersonalDetails('0000-0001-2345-6789')
    expect(tokenCalls).toBe(2)
  })

  it('retries once with a fresh token when ORCID returns 401', async () => {
    let tokenCalls = 0
    let detailsCalls = 0
    const fetchImpl = vi.fn(async (url: string) => {
      const u = new URL(url)
      if (u.pathname === '/oauth/token') {
        tokenCalls++
        return jsonResponse(200, { access_token: `tok-${tokenCalls}`, expires_in: 3600 })
      }
      detailsCalls++
      if (detailsCalls === 1) return new Response('unauthorized', { status: 401 })
      return jsonResponse(200, { name: { 'given-names': { value: 'B' } } })
    }) as unknown as typeof fetch

    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      fetchImpl,
    })
    const result = await api.fetchPersonalDetails('0000-0001-2345-6789')
    expect(result).toEqual({ givenName: 'B' })
    expect(tokenCalls).toBe(2)
    expect(detailsCalls).toBe(2)
  })

  it('returns null when the token endpoint returns 4xx', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(401, { error: 'invalid_client' })) as unknown as typeof fetch
    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      fetchImpl,
    })
    expect(await api.fetchPersonalDetails('0000-0001-2345-6789')).toBeNull()
  })

  it('returns null when personal-details returns 5xx', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const u = new URL(url)
      if (u.pathname === '/oauth/token') return jsonResponse(200, { access_token: 'tok', expires_in: 3600 })
      return new Response('boom', { status: 503 })
    }) as unknown as typeof fetch
    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      fetchImpl,
    })
    expect(await api.fetchPersonalDetails('0000-0001-2345-6789')).toBeNull()
  })

  it('returns null when the personal-details response has no name block', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const u = new URL(url)
      if (u.pathname === '/oauth/token') return jsonResponse(200, { access_token: 'tok', expires_in: 3600 })
      return jsonResponse(200, {})
    }) as unknown as typeof fetch
    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      fetchImpl,
    })
    expect(await api.fetchPersonalDetails('0000-0001-2345-6789')).toBeNull()
  })

  it('returns null on network errors', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      fetchImpl,
    })
    expect(await api.fetchPersonalDetails('0000-0001-2345-6789')).toBeNull()
  })

  it('honors an explicit publicApiBaseUrl override', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const u = new URL(url)
      if (u.pathname === '/oauth/token') return jsonResponse(200, { access_token: 'tok', expires_in: 3600 })
      expect(u.origin).toBe('https://custom.example')
      return jsonResponse(200, { name: { 'given-names': { value: 'C' } } })
    }) as unknown as typeof fetch
    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      publicApiBaseUrl: 'https://custom.example',
      fetchImpl,
    })
    expect(await api.fetchPersonalDetails('0000-0001-2345-6789')).toEqual({ givenName: 'C' })
  })

  it('URL-encodes the ORCID iD in the personal-details path', async () => {
    let lastDetailsUrl = ''
    const fetchImpl = vi.fn(async (url: string) => {
      const u = new URL(url)
      if (u.pathname === '/oauth/token') return jsonResponse(200, { access_token: 'tok', expires_in: 3600 })
      lastDetailsUrl = url
      return jsonResponse(200, { name: { 'given-names': { value: 'D' } } })
    }) as unknown as typeof fetch
    const api = buildOrcidPublicApi({
      issuerUrl: 'https://sandbox.orcid.org',
      clientId: 'cid',
      clientSecret: 'sec',
      fetchImpl,
    })
    await api.fetchPersonalDetails('0000-0001-2345-6789')
    expect(lastDetailsUrl).toBe('https://pub.sandbox.orcid.org/v3.0/0000-0001-2345-6789/personal-details')
  })
})
