import { SignJWT, type KeyLike } from 'jose'

export interface BuildIdTokenInput {
  issuer: string
  webid: string
  orcidSub: string
  clientId: string
  dpopJkt: string
  ttlSeconds: number
  privateKey: KeyLike | Uint8Array
  keyId?: string
}

export async function buildSolidIdToken(input: BuildIdTokenInput): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const aud = [input.clientId, 'solid']

  return new SignJWT({
    webid: input.webid,
    cnf: { jkt: input.dpopJkt },
    azp: input.clientId,
    client_id: input.clientId,
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'JWT', ...(input.keyId ? { kid: input.keyId } : {}) })
    .setIssuer(input.issuer)
    .setSubject(input.orcidSub)
    .setAudience(aud)
    .setIssuedAt(now)
    .setExpirationTime(now + input.ttlSeconds)
    .setJti(cryptoRandomJti())
    .sign(input.privateKey)
}

function cryptoRandomJti(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}
