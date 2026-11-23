import { describe, it, expect } from 'vitest'
import { generatePkce, verifyCodeChallenge } from '../../src/pkce.js'

describe('generatePkce', () => {
  it('returns a verifier and a challenge', () => {
    const { code_verifier, code_challenge } = generatePkce()
    expect(typeof code_verifier).toBe('string')
    expect(typeof code_challenge).toBe('string')
  })

  it('verifier is 43-128 URL-safe characters', () => {
    const { code_verifier } = generatePkce()
    expect(code_verifier.length).toBeGreaterThanOrEqual(43)
    expect(code_verifier.length).toBeLessThanOrEqual(128)
    expect(code_verifier).toMatch(/^[A-Za-z0-9\-._~]+$/)
  })

  it('challenge is base64url-encoded SHA-256 (43 chars, no padding)', () => {
    const { code_challenge } = generatePkce()
    expect(code_challenge).toMatch(/^[A-Za-z0-9\-_]+$/)
    expect(code_challenge.length).toBe(43)
    expect(code_challenge).not.toContain('=')
  })

  it('produces different verifiers each call', () => {
    const a = generatePkce()
    const b = generatePkce()
    expect(a.code_verifier).not.toBe(b.code_verifier)
    expect(a.code_challenge).not.toBe(b.code_challenge)
  })
})

describe('verifyCodeChallenge', () => {
  it('returns true when S256 challenge matches verifier', () => {
    const { code_verifier, code_challenge } = generatePkce()
    expect(verifyCodeChallenge(code_verifier, code_challenge, 'S256')).toBe(true)
  })

  it('returns false when challenge does not match', () => {
    const { code_verifier } = generatePkce()
    expect(verifyCodeChallenge(code_verifier, 'wrong-challenge', 'S256')).toBe(false)
  })

  it('returns false for unknown method', () => {
    const { code_verifier, code_challenge } = generatePkce()
    expect(verifyCodeChallenge(code_verifier, code_challenge, 'plain')).toBe(false)
  })
})
