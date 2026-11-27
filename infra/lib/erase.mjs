// Erasing a test instance, and being honest about the parts that cannot be erased.
//
// The teardown itself is a handful of deletes; the value here is the guards and
// the summary. A delete tool that guesses is worse than one that refuses, so the
// repository name has to match what the remote says, and the list of what remains
// afterwards is printed whether or not anyone asked.

// https://github.com/owner/name(.git), git@github.com:owner/name(.git), owner/name
// A component must contain something that is not a dot, so `..` is a path and
// not an owner.
function part(value) {
  if (!value || !/^[A-Za-z0-9_.-]+$/.test(value)) return null;
  return /[A-Za-z0-9_-]/.test(value) ? value : null;
}

export function parseRepo(input) {
  const text = String(input ?? '').trim();
  const match = text.match(
    /^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:)?([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
  );
  if (!match) return null;
  const owner = part(match[1]);
  const name = part(match[2]);
  return owner && name ? `${owner}/${name}` : null;
}

export function sameRepo(a, b) {
  const left = parseRepo(a);
  const right = parseRepo(b);
  return Boolean(left && right && left.toLowerCase() === right.toLowerCase());
}

// A directory is only a scaffold of this instance if its origin says so. Without
// a remote there is nothing to compare, and deleting an unrelated checkout is the
// kind of mistake that cannot be undone.
export function scaffoldBelongs({ origin, repo }) {
  return Boolean(origin) && sameRepo(origin, repo);
}

export function erasePlan({ sites = {}, repo, purgeRepo, purgeDir, purgeState, purgeSecrets }) {
  const lines = [];
  for (const [key, site] of Object.entries(sites)) lines.push(`netlify  ${key.padEnd(6)} ${site.name} (${site.id})`);
  if (purgeRepo) lines.push(`github   ${repo ?? '(unknown)'} — the repo and every branch in it, drafts included`);
  if (purgeDir) lines.push(`local    ${purgeDir}`);
  lines.push(`state    ${purgeState ? 'deleted' : purgeSecrets ? 'secrets purged, records kept' : 'kept'}`);
  return lines;
}

// What "completely" cannot mean. Printed after a real erase, not before, so it
// reads as a report rather than a disclaimer.
export function eraseCaveats({ repo, isPrivate = true }) {
  const lines = ['what remains anyway:'];
  lines.push('  GitHub keeps a deleted repository restorable for about 90 days');
  lines.push('  forks live in other accounts and are not touched');
  if (!isPrivate) lines.push('  a repo that was ever public is in GH Archive and in every clone of it');
  lines.push(`  any local clone of ${repo ?? 'the repo'} other than the one removed here`);
  return lines;
}
