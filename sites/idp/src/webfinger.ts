import { webidFor } from './webid.js'

export type WebfingerResource =
  | { kind: 'acct'; user: string; host: string }
  | { kind: 'webid'; webid: string }
  | null

const ORCID_PATTERN = /^[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{3}[0-9X]$/

export function parseWebfingerResource(resource: string): WebfingerResource {
  if (!resource || typeof resource !== 'string') return null
  if (resource.startsWith('acct:')) {
    const rest = resource.slice('acct:'.length)
    const at = rest.lastIndexOf('@')
    if (at < 0) return null
    const user = decodeURIComponent(rest.slice(0, at))
    const host = rest.slice(at + 1)
    return { kind: 'acct', user, host }
  }
  try {
    const u = new URL(resource)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (!u.hash && !u.pathname.endsWith('#me')) return null
    return { kind: 'webid', webid: u.toString() }
  } catch {
    return null
  }
}

export interface JrdLink {
  rel: string
  type: string
  href: string
}

export interface Jrd {
  subject: string
  aliases: string[]
  links: JrdLink[]
}

export interface BuildJrdArgs {
  resource: string
  baseUrl: string
  orcid: string
}

export function buildWebfingerResponse(args: BuildJrdArgs): Jrd {
  const webid = webidFor(args.baseUrl, args.orcid)
  return {
    subject: args.resource,
    aliases: [webid],
    links: [{ rel: 'self', type: 'application/ld+json', href: webid }],
  }
}

export function extractOrcidFromWebid(webid: string, baseUrl: string): string | null {
  const base = baseUrl.replace(/\/+$/, '')
  const prefix = `${base}/profile/`
  if (!webid.startsWith(prefix)) return null
  const tail = webid.slice(prefix.length)
  const orcid = tail.split('#')[0] ?? ''
  if (!ORCID_PATTERN.test(orcid)) return null
  return orcid
}
