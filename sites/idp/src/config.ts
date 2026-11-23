import { baseUrl } from './base-url.js'

const normalize = (url: string) => url.replace(/\/+$/, '')

export const issuer = normalize(process.env.IDP_ISSUER || baseUrl)
export const orcidIssuer = process.env.ORCID_ISSUER || 'https://sandbox.orcid.org'
export const orcidClientId = process.env.ORCID_CLIENT_ID || ''
export const orcidClientSecret = process.env.ORCID_CLIENT_SECRET || ''
export const orcidRedirectUri = process.env.ORCID_REDIRECT_URI || `${issuer}/orcid/cb`

declare const process: { env: Record<string, string | undefined> }
