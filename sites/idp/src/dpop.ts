import {
  jwtVerify,
  calculateJwkThumbprint,
  importJWK,
  errors as joseErrors,
  type JWK,
} from 'jose'

export type DpopSuccess = { ok: true; jwk: JWK; jkt: string }
export type DpopFailure = { ok: false; error: string; status: number }
export type DpopResult = DpopSuccess | DpopFailure

export interface VerifyDpopOptions {
  htu: string
  htm: string
  maxIatAgeSeconds?: number
}

export async function computeJkt(jwk: JWK): Promise<string> {
  return calculateJwkThumbprint(jwk, 'sha256')
}

function decodeHeader(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const json = Buffer.from(parts[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    return JSON.parse(json)
  } catch {
    return null
  }
}

export async function verifyDpopProof(
  token: string,
  opts: VerifyDpopOptions
): Promise<DpopResult> {
  const maxAge = opts.maxIatAgeSeconds ?? 60

  const header = decodeHeader(token)
  if (!header) {
    return { ok: false, error: 'malformed', status: 400 }
  }

  if (header.typ !== 'dpop+jwt') {
    return { ok: false, error: 'typ must be dpop+jwt', status: 400 }
  }
  if (header.alg !== 'ES256') {
    return { ok: false, error: 'unsupported alg', status: 400 }
  }
  if (!header.jwk || typeof header.jwk !== 'object') {
    return { ok: false, error: 'jwk missing', status: 400 }
  }

  let payload: any
  try {
    const key = await importJWK(header.jwk as JWK, 'ES256')
    const result = await jwtVerify(token, key, { clockTolerance: 5 })
    payload = result.payload
  } catch (err) {
    if (err instanceof joseErrors.JWTExpired) {
      return { ok: false, error: 'expired', status: 400 }
    }
    return { ok: false, error: 'invalid_token', status: 400 }
  }

  if (payload.htu !== opts.htu) {
    return { ok: false, error: `htu mismatch: expected ${opts.htu}, got ${payload.htu}`, status: 400 }
  }
  if (payload.htm !== opts.htm) {
    return { ok: false, error: `htm mismatch: expected ${opts.htm}, got ${payload.htm}`, status: 400 }
  }

  const now = Math.floor(Date.now() / 1000)
  if (typeof payload.iat !== 'number') {
    return { ok: false, error: 'iat missing', status: 400 }
  }
  if (now - payload.iat > maxAge) {
    return { ok: false, error: `iat too old: ${now - payload.iat}s`, status: 400 }
  }
  if (payload.iat > now + 30) {
    return { ok: false, error: 'iat in the future', status: 400 }
  }

  if (typeof payload.jti !== 'string' || payload.jti.length === 0) {
    return { ok: false, error: 'jti missing', status: 400 }
  }

  const jkt = await calculateJwkThumbprint(header.jwk as JWK, 'sha256')

  return { ok: true, jwk: header.jwk as JWK, jkt }
}
