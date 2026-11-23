import { describe, it, expect } from 'vitest'
import { parseWebfingerResource, buildWebfingerResponse } from '../../src/webfinger.js'

describe('parseWebfingerResource', () => {
  it('parses acct:user@host form, returning user and host', () => {
    const r = parseWebfingerResource('acct:0000-0001-2345-6789@idp.example')
    expect(r).toEqual({ kind: 'acct', user: '0000-0001-2345-6789', host: 'idp.example' })
  })

  it('parses acct with percent-encoded user', () => {
    const r = parseWebfingerResource('acct:foo%40bar@example.com')
    expect(r).toEqual({ kind: 'acct', user: 'foo@bar', host: 'example.com' })
  })

  it('parses a full WebID URL form', () => {
    const r = parseWebfingerResource('https://idp.example/profile/0000-0001-2345-6789#me')
    expect(r).toEqual({
      kind: 'webid',
      webid: 'https://idp.example/profile/0000-0001-2345-6789#me',
    })
  })

  it('returns null for unsupported schemes', () => {
    expect(parseWebfingerResource('mailto:foo@example.com')).toBeNull()
    expect(parseWebfingerResource('https://other.example/foo')).toBeNull()
  })

  it('returns null for malformed input', () => {
    expect(parseWebfingerResource('not a resource')).toBeNull()
    expect(parseWebfingerResource('')).toBeNull()
  })
})

describe('buildWebfingerResponse', () => {
  it('returns a JRD object pointing at the derived WebID', () => {
    const jrd = buildWebfingerResponse({
      resource: 'acct:0000-0001-2345-6789@idp.example',
      baseUrl: 'https://idp.example',
      orcid: '0000-0001-2345-6789',
    })
    expect(jrd.subject).toBe('acct:0000-0001-2345-6789@idp.example')
    expect(jrd.aliases).toEqual(['https://idp.example/profile/0000-0001-2345-6789#me'])
    expect(jrd.links).toEqual([
      {
        rel: 'self',
        type: 'application/ld+json',
        href: 'https://idp.example/profile/0000-0001-2345-6789#me',
      },
    ])
  })

  it('preserves the original resource as subject even for webid kind', () => {
    const jrd = buildWebfingerResponse({
      resource: 'https://idp.example/profile/X#me',
      baseUrl: 'https://idp.example',
      orcid: 'X',
    })
    expect(jrd.subject).toBe('https://idp.example/profile/X#me')
  })
})
