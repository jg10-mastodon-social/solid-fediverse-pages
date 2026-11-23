import type { OrcidPersonalDetails } from './orcidPublicApi.js'

export function webidFor(baseUrl: string, orcid: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  return `${base}/profile/${orcid}#me`
}

export interface WebidRender {
  turtle: string
  webid: string
  profileUrl: string
}

export function renderWebidProfile(
  baseUrl: string,
  orcid: string,
  profile?: OrcidPersonalDetails | null
): WebidRender {
  const base = baseUrl.replace(/\/+$/, '')
  const profileUrl = `${base}/profile/${orcid}`
  const webid = `${profileUrl}#me`
  const orcidAccount = `https://orcid.org/${orcid}`

  let turtle = `@prefix solid: <http://www.w3.org/ns/solid/terms#>.
`
  if (profile) {
    turtle += `@prefix foaf: <http://xmlns.com/foaf/0.1/>.
`
  }
  turtle += `
<${webid}> solid:oidcIssuer <${base}>.
`
  if (profile) {
    const display = profile.creditName
      ?? [profile.givenName, profile.familyName].filter(Boolean).join(' ').trim()
    if (display) {
      turtle += `<${webid}> foaf:name ${turtleLiteral(display)}.
`
    }
    if (profile.givenName) {
      turtle += `<${webid}> foaf:givenName ${turtleLiteral(profile.givenName)}.
`
    }
    if (profile.familyName) {
      turtle += `<${webid}> foaf:familyName ${turtleLiteral(profile.familyName)}.
`
    }
    turtle += `<${webid}> foaf:account <${orcidAccount}>.
`
  }
  return { turtle, webid, profileUrl }
}

function turtleLiteral(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}
