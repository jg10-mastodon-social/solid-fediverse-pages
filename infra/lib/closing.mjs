// The last thing an instance says: where it is, and what is where.
//
// `apply` prints this instead of a bare URL list, and `--status` prints it once
// nothing is unfinished. It is the only part of the tool that talks to a person
// rather than reporting, so it leads with the site and keeps the rest to a line
// each, aligned so the URLs read as a list.

export function closing({ instance, urls, statePath, signInAs }) {
  const entries = [
    ['pages', `${urls.ldp}/`, 'HTML and Turtle on one origin'],
    ['identity', `${urls.idp}/`, 'Solid-OIDC issuer; WebIDs are /profile/<id>#me'],
    ['actors', `${urls.ap}/`, 'one ActivityPub actor per page'],
    ['webhooks', `${urls.hooks}/`, 'receiver: verifies, does not dispatch'],
  ];
  const width = Math.max(...entries.map(([, url]) => url.length));

  const lines = [];
  lines.push('');
  lines.push(`${instance} is live.`);
  lines.push('');
  lines.push(`  ${urls.ldp}/`);
  lines.push('');
  for (const [label, url, note] of entries) {
    lines.push(`    ${label.padEnd(9)} ${url.padEnd(width)}  ${note}`);
  }

  if (signInAs) {
    lines.push('');
    lines.push(`  your WebID is ${signInAs}`);
  }

  lines.push('');
  lines.push(`  state   ${statePath}`);
  lines.push('  check   node infra/doctor.mjs --topology infra/topology.local.toml');
  lines.push(`  login   node infra/e2e.mjs${signInAs ? ` --as '${signInAs}'` : ''}`);
  lines.push('');
  lines.push('  content lives in the pod: edit through the LDP, not on GitHub. A');
  lines.push('  <page>-draft branch holds each change until it is merged.');
  lines.push('');
  return lines;
}
