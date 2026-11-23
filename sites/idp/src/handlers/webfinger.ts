import {
  parseWebfingerResource,
  buildWebfingerResponse,
  extractOrcidFromWebid,
} from '../webfinger.js'
import { corsHeaders, preflight } from '../cors.js'

export interface WebfingerHandlerDeps {
  issuer: string
}

export function createWebfingerHandler(deps: WebfingerHandlerDeps) {
  return async function handle(req: Request): Promise<Response> {
    const cors = corsHeaders(req)
    if (req.method === 'OPTIONS') {
      return preflight(req, { methods: 'GET, OPTIONS', headers: 'Accept' })
    }
    if (req.method !== 'GET') {
      return new Response('Method not allowed', { status: 405, headers: cors })
    }
    const url = new URL(req.url)
    const resource = url.searchParams.get('resource')
    if (!resource) {
      return new Response('Missing resource', { status: 400, headers: cors })
    }
    const parsed = parseWebfingerResource(resource)
    if (!parsed) {
      return new Response('Invalid resource', { status: 400, headers: cors })
    }

    const issuerHost = new URL(deps.issuer).host
    let orcid: string | null = null

    if (parsed.kind === 'acct') {
      if (parsed.host !== issuerHost) {
        return new Response('Unknown host', { status: 404, headers: cors })
      }
      orcid = parsed.user
    } else {
      orcid = extractOrcidFromWebid(parsed.webid, deps.issuer)
    }

    if (!orcid) {
      return new Response('Not found', { status: 404, headers: cors })
    }

    const jrd = buildWebfingerResponse({
      resource,
      baseUrl: deps.issuer,
      orcid,
    })
    const headers = new Headers({ 'Content-Type': 'application/jrd+json' })
    for (const [k, v] of cors.entries()) headers.set(k, v)
    return new Response(JSON.stringify(jrd), { status: 200, headers })
  }
}
