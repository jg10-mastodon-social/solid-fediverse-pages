export function corsHeaders(req: Request): Headers {
  const h = new Headers()
  h.set('Vary', 'Origin')
  const origin = req.headers.get('Origin')
  if (!origin) return h
  h.set('Access-Control-Allow-Origin', origin)
  h.set('Access-Control-Allow-Credentials', 'true')
  return h
}

export interface PreflightOptions {
  methods: string
  headers: string
  maxAgeSeconds?: number
}

export function preflight(req: Request, opts: PreflightOptions): Response {
  const h = corsHeaders(req)
  h.set('Access-Control-Allow-Methods', opts.methods)
  h.set('Access-Control-Allow-Headers', opts.headers)
  h.set('Access-Control-Max-Age', String(opts.maxAgeSeconds ?? 86400))
  return new Response(null, { status: 204, headers: h })
}

export function withCors(req: Request, headers: HeadersInit = {}): Headers {
  const h = new Headers(headers)
  for (const [k, v] of corsHeaders(req).entries()) h.set(k, v)
  return h
}
