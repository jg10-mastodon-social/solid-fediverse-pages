import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import { mustFindFreePort } from '../helpers/free-port.js'

const NETLIFY = process.env.NETLIFY_BIN || 'netlify'

function netlifyAvailable(): boolean {
  const r = spawnSync(NETLIFY, ['--version'], { stdio: 'ignore' })
  return r.status === 0
}

describe('netlify dev (full stack) with real Netlify Blobs', () => {
  let orcid: { url: string; stop: () => Promise<void> }
  let proc: ChildProcess | undefined
  let baseUrl: string
  let stderrTail = ''

  beforeAll(async () => {
    if (!netlifyAvailable()) {
      throw new Error(`netlify CLI not found on PATH (looked for '${NETLIFY}'); install it or set NETLIFY_BIN`)
    }
    const { startMockOrcid } = await import('../helpers/mock-orcid-server.js')
    orcid = await startMockOrcid({ port: 0, defaultOrcid: '0000-0001-2345-6789' })

    const port = await mustFindFreePort()
    baseUrl = `http://127.0.0.1:${port}`

    proc = spawn(NETLIFY, ['dev', '--offline', '--port', String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        IDP_ISSUER: baseUrl,
        DEPLOY_URL: baseUrl,
        ORCID_ISSUER: orcid.url,
        ORCID_CLIENT_ID: 'APP-XYZ',
        ORCID_CLIENT_SECRET: 'secret',
        ORCID_REDIRECT_URI: `${baseUrl}/orcid/cb`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000)
    })
    proc.stdout?.on('data', () => {})

    const start = Date.now()
    const timeoutMs = 60_000
    while (Date.now() - start < timeoutMs) {
      if (proc.exitCode != null) {
        throw new Error(`netlify dev exited early (code ${proc.exitCode}); stderr tail: ${stderrTail}`)
      }
      try {
        const r = await fetch(`${baseUrl}/.well-known/openid-configuration`)
        if (r.ok) return
      } catch {}
      await new Promise((r) => setTimeout(r, 250))
    }
    proc.kill('SIGTERM')
    throw new Error(`netlify dev did not become ready on ${baseUrl} within ${timeoutMs}ms; stderr tail: ${stderrTail}`)
  }, 90_000)

  afterAll(async () => {
    if (proc && proc.exitCode == null) {
      proc.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          if (proc && proc.exitCode == null) proc.kill('SIGKILL')
          resolve()
        }, 5_000)
        proc!.once('exit', () => { clearTimeout(t); resolve() })
      })
    }
    if (orcid) await orcid.stop()
  }, 15_000)

  it('register then authorize does NOT return 400 unknown client_id', async () => {
    const regRes = await fetch(`${baseUrl}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://app.example' },
      body: JSON.stringify({
        client_name: 'e2e persistence app',
        redirect_uris: ['https://app.example/cb'],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: 'openid webid offline_access',
        token_endpoint_auth_method: 'none',
      }),
    })
    if (regRes.status !== 201) {
      throw new Error(`register failed: ${regRes.status} ${await regRes.text()}`)
    }
    const reg = await regRes.json() as { client_id: string }
    expect(reg.client_id).toMatch(/^dyn_[a-f0-9]{32}$/)

    const authUrl = new URL(`${baseUrl}/authorize`)
    authUrl.searchParams.set('response_type', 'code')
    authUrl.searchParams.set('client_id', reg.client_id)
    authUrl.searchParams.set('redirect_uri', 'https://app.example/cb')
    authUrl.searchParams.set('scope', 'openid webid offline_access')
    authUrl.searchParams.set('state', 'e2e-state')
    authUrl.searchParams.set('code_challenge', '0HlTdIzNkGnV3qCSp69a8BGT9eVZN9yqJ-GBMs5ZMtg')
    authUrl.searchParams.set('code_challenge_method', 'S256')

    const authRes = await fetch(authUrl.toString(), { redirect: 'manual' })
    if (authRes.status === 400) {
      throw new Error(`regression: authorize returned 400 ${await authRes.text()}`)
    }
    expect(authRes.status).toBe(302)
    expect(authRes.headers.get('Location')).toMatch(/^https?:\/\/127\.0\.0\.1:\d+\/oauth\/authorize/)
  })

  it('serves CORS preflight for /profile/:orcid', async () => {
    const pre = await fetch(`${baseUrl}/profile/0000-0001-2345-6789`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example',
        'Access-Control-Request-Method': 'GET',
      },
    })
    expect(pre.status).toBe(204)
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example')
    expect(pre.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(pre.headers.get('Access-Control-Allow-Methods')).toMatch(/GET/)
    expect(pre.headers.get('Vary')).toBe('Origin')
  })
})
