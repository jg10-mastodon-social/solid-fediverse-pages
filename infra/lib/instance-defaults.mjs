// Defaults that can be derived instead of asked for.
//
// The wizard's job is to ask only what it cannot know. Everything here is a
// guess the human can accept with Enter: the four subdomains follow the instance
// name, and the content repo follows the GitHub login that `gh` already knows.

export const PROJECT_KEYS = ['idp', 'ldp', 'ap', 'hooks'];

// The suffix is a convention, not a requirement: -id, -pod, -social are what the
// deployed instances use, and they read well in a WebID.
const SUBDOMAIN_SUFFIX = { idp: 'id', ldp: 'pod', ap: 'social', hooks: 'hooks' };

// `.netlify.app` names are lowercase alphanumerics and hyphens, so the instance
// name has to survive that: "Water Futures!" → "waterfutures".
export function slug(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 24);
}

export function defaultSubdomain(instanceName, key) {
  const base = slug(instanceName);
  if (!base) return '';
  return `${base}-${SUBDOMAIN_SUFFIX[key] ?? key}`;
}

export function defaultContentRepo(instanceName, login) {
  const base = slug(instanceName);
  // content_repo is owner/name, so without a login there is no sensible guess.
  if (!base || !login) return '';
  return `${login}/${base}-content`;
}
