import { renderWebidProfile } from '../webid.js'
import { corsHeaders, preflight } from '../cors.js'
import type { OrcidPublicApi } from '../orcidPublicApi.js'

export interface WebidHandlerDeps {
  issuer: string
  orcidPublicApi?: OrcidPublicApi
}

const ORCID_PATTERN = /^[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{3}[0-9X]$/

export function createWebidHandler(deps: WebidHandlerDeps) {
  return async function handle(req: Request): Promise<Response> {
    const cors = corsHeaders(req)
    if (req.method === 'OPTIONS') {
      return preflight(req, { methods: 'GET, OPTIONS', headers: 'Accept, Authorization, DPoP' })
    }
    if (req.method !== 'GET') {
      return new Response('Method not allowed', { status: 405, headers: cors })
    }
    const url = new URL(req.url)
    const segments = url.pathname.split('/').filter(Boolean)
    if (segments.length !== 2 || segments[0] !== 'profile') {
      return new Response('Not found', { status: 404, headers: cors })
    }
    const orcid = decodeURIComponent(segments[1] ?? '')
    if (!ORCID_PATTERN.test(orcid)) {
      return new Response('Invalid ORCID iD', { status: 400, headers: cors })
    }

    let profile = null
    if (deps.orcidPublicApi) {
      try {
        profile = await deps.orcidPublicApi.fetchPersonalDetails(orcid)
      } catch {
        profile = null
      }
    }

    const { turtle } = renderWebidProfile(deps.issuer, orcid, profile)
    const headers = new Headers({
      'Content-Type': 'text/turtle; charset=utf-8',
      'Cache-Control': 'private, max-age=300',
      'Netlify-CDN-Cache-Control': 'no-store',
    })
    for (const [k, v] of cors.entries()) headers.set(k, v)
    return new Response(turtle, { status: 200, headers })
  }
}
