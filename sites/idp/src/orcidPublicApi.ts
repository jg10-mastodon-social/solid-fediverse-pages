export interface OrcidPersonalDetails {
  givenName?: string
  familyName?: string
  creditName?: string
}

export interface OrcidPublicApi {
  fetchPersonalDetails(orcid: string): Promise<OrcidPersonalDetails | null>
}

export interface OrcidPublicApiInit {
  issuerUrl: string
  clientId: string
  clientSecret: string
  publicApiBaseUrl?: string
  fetchImpl?: typeof fetch
  now?: () => number
}

export interface OrcidPublicApiDeps extends OrcidPublicApiInit {
  fetchImpl: typeof fetch
  now: () => number
}

interface TokenResponse {
  access_token: string
  token_type: string
  expires_in: number
  scope?: string
}

const DEFAULT_SCOPE = '/read-public'

export function derivePublicApiBaseUrl(issuerUrl: string): string {
  try {
    const u = new URL(issuerUrl)
    if (u.host.startsWith('pub.')) return `${u.protocol}//${u.host}`
    return `${u.protocol}//pub.${u.host}`
  } catch {
    return issuerUrl
  }
}

export function buildOrcidPublicApi(init: OrcidPublicApiInit): OrcidPublicApi {
  const deps: OrcidPublicApiDeps = {
    ...init,
    fetchImpl: init.fetchImpl ?? fetch,
    now: init.now ?? (() => Date.now()),
  }
  if (!deps.publicApiBaseUrl) {
    deps.publicApiBaseUrl = derivePublicApiBaseUrl(init.issuerUrl)
  }
  let token: { value: string; expiresAt: number } | null = null
  let inflight: Promise<string> | null = null

  async function getToken(): Promise<string> {
    if (token && token.expiresAt > deps.now() + 30_000) return token.value
    if (inflight) return inflight
    inflight = (async () => {
      const body = new URLSearchParams({
        client_id: deps.clientId,
        client_secret: deps.clientSecret,
        grant_type: 'client_credentials',
        scope: DEFAULT_SCOPE,
      })
      const url = `${deps.issuerUrl.replace(/\/+$/, '')}/oauth/token`
      let res: Response
      try {
        res = await deps.fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        })
      } catch {
        inflight = null
        throw new Error('orcid_token_request_failed')
      }
      if (!res.ok) {
        inflight = null
        throw new Error(`orcid_token_request_failed: ${res.status}`)
      }
      let json: TokenResponse
      try {
        json = (await res.json()) as TokenResponse
      } catch {
        inflight = null
        throw new Error('orcid_token_response_invalid')
      }
      if (!json.access_token) {
        inflight = null
        throw new Error('orcid_token_missing')
      }
      const ttl = typeof json.expires_in === 'number' && json.expires_in > 0
        ? json.expires_in
        : 60 * 60 * 24 * 365 * 20
      token = { value: json.access_token, expiresAt: deps.now() + ttl * 1000 }
      inflight = null
      return json.access_token
    })()
    return inflight
  }

  async function fetchOnce(orcid: string): Promise<Response | null> {
    let tok: string
    try {
      tok = await getToken()
    } catch {
      return null
    }
    const base = (deps.publicApiBaseUrl ?? derivePublicApiBaseUrl(deps.issuerUrl))
      .replace(/\/+$/, '')
    const url = `${base}/v3.0/${encodeURIComponent(orcid)}/personal-details`
    try {
      return await deps.fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tok}`,
          Accept: 'application/json',
        },
      })
    } catch {
      return null
    }
  }

  return {
    async fetchPersonalDetails(orcid: string): Promise<OrcidPersonalDetails | null> {
      let res = await fetchOnce(orcid)
      if (res && res.status === 401) {
        token = null
        res = await fetchOnce(orcid)
      }
      if (!res || !res.ok) return null
      let body: any
      try {
        body = await res.json()
      } catch {
        return null
      }
      return parsePersonalDetails(body)
    },
  }
}

export function parsePersonalDetails(json: unknown): OrcidPersonalDetails | null {
  if (!json || typeof json !== 'object') return null
  const name = (json as any).name
  if (!name || typeof name !== 'object') return null
  const givenName = readString(name['given-names'])
  const familyName = readString(name['family-name'])
  const creditName = readString(name['credit-name'])
  if (!givenName && !familyName && !creditName) return null
  const out: OrcidPersonalDetails = {}
  if (givenName) out.givenName = givenName
  if (familyName) out.familyName = familyName
  if (creditName) out.creditName = creditName
  return out
}

function readString(field: unknown): string | undefined {
  if (!field || typeof field !== 'object') return undefined
  const v = (field as any).value
  return typeof v === 'string' && v.length > 0 ? v : undefined
}
