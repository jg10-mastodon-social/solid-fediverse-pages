import { describe, it, expect } from 'vitest'
import { renderWebidProfile, webidFor } from '../../src/webid.js'

describe('webidFor', () => {
  it('joins base URL and orcid into webid URI with #me fragment', () => {
    expect(webidFor('https://idp.example', '0000-0001-2345-6789'))
      .toBe('https://idp.example/profile/0000-0001-2345-6789#me')
  })

  it('strips trailing slash from base URL', () => {
    expect(webidFor('https://idp.example/', '0000-0001-2345-6789'))
      .toBe('https://idp.example/profile/0000-0001-2345-6789#me')
  })

  it('returns the profile URL without fragment', () => {
    expect(renderWebidProfile('https://idp.example', '0000-0001-2345-6789').profileUrl)
      .toBe('https://idp.example/profile/0000-0001-2345-6789')
  })
})

describe('renderWebidProfile', () => {
  it('emits a Turtle document declaring solid:oidcIssuer for the #me subject', () => {
    const { turtle, webid } = renderWebidProfile('https://idp.example', '0000-0001-2345-6789')
    expect(webid).toBe('https://idp.example/profile/0000-0001-2345-6789#me')
    expect(turtle).toMatch(/@prefix solid: <http:\/\/www\.w3\.org\/ns\/solid\/terms#>\./)
    expect(turtle).toMatch(/<https:\/\/idp\.example\/profile\/0000-0001-2345-6789#me>/)
    expect(turtle).toMatch(/solid:oidcIssuer <https:\/\/idp\.example>/)
  })

  it('omits foaf: declarations when no profile is provided', () => {
    const { turtle } = renderWebidProfile('https://idp.example', '0000-0001-2345-6789')
    expect(turtle).not.toMatch(/foaf:/)
  })

  it('emits foaf:name, foaf:givenName, foaf:familyName, foaf:account when profile is provided', () => {
    const { turtle } = renderWebidProfile('https://idp.example', '0000-0001-2345-6789', {
      givenName: 'Sofia',
      familyName: 'Garcia',
      creditName: 'Sofia Garcia',
    })
    expect(turtle).toContain('@prefix foaf: <http://xmlns.com/foaf/0.1/>.')
    expect(turtle).toMatch(/foaf:name "Sofia Garcia"/)
    expect(turtle).toMatch(/foaf:givenName "Sofia"/)
    expect(turtle).toMatch(/foaf:familyName "Garcia"/)
    expect(turtle).toMatch(/foaf:account <https:\/\/orcid\.org\/0000-0001-2345-6789>/)
  })

  it('falls back to "given family" when credit-name is missing', () => {
    const { turtle } = renderWebidProfile('https://idp.example', '0000-0001-2345-6789', {
      givenName: 'Sofia',
      familyName: 'Garcia',
    })
    expect(turtle).toMatch(/foaf:name "Sofia Garcia"/)
  })

  it('omits given/family triples when only credit-name is provided', () => {
    const { turtle } = renderWebidProfile('https://idp.example', '0000-0001-2345-6789', {
      creditName: 'Sofia Garcia',
    })
    expect(turtle).toMatch(/foaf:name "Sofia Garcia"/)
    expect(turtle).not.toMatch(/foaf:givenName/)
    expect(turtle).not.toMatch(/foaf:familyName/)
    expect(turtle).toMatch(/foaf:account/)
  })

  it('escapes quotes and backslashes in name literals', () => {
    const { turtle } = renderWebidProfile('https://idp.example', '0000-0001-2345-6789', {
      creditName: 'A "B" \\ C',
    })
    expect(turtle).toMatch(/foaf:name "A \\"B\\" \\\\ C"/)
  })

  it('emits foaf:account when profile has a single name field', () => {
    const { turtle } = renderWebidProfile('https://idp.example', '0000-0001-2345-6789', {
      familyName: 'Garcia',
    })
    expect(turtle).not.toMatch(/foaf:givenName/)
    expect(turtle).toMatch(/foaf:familyName "Garcia"/)
    expect(turtle).toMatch(/foaf:name "Garcia"/)
    expect(turtle).toMatch(/foaf:account/)
  })
})
