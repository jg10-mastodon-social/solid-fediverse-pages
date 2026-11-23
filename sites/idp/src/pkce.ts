import { randomBytes, createHash } from 'node:crypto'

export interface PkcePair {
  code_verifier: string
  code_challenge: string
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function generatePkce(): PkcePair {
  const code_verifier = base64url(randomBytes(32))
  const code_challenge = base64url(createHash('sha256').update(code_verifier).digest())
  return { code_verifier, code_challenge }
}

export function verifyCodeChallenge(
  code_verifier: string,
  code_challenge: string,
  method: string
): boolean {
  if (method !== 'S256') return false
  const expected = base64url(createHash('sha256').update(code_verifier).digest())
  return expected === code_challenge
}
