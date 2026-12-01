// Turns a topology into the desired state of four Netlify projects.
//
// Pure: no network, no filesystem. Given the topology, the origins and the
// secrets, it says exactly what each project should look like — repo link,
// build settings, environment variables. apply.mjs reconciles the world against
// this; doctor.mjs compares the world back to it.

export const PROJECT_KEYS = ['idp', 'ldp', 'ap', 'hooks'];

const BUILD_COMMANDS = {
  idp: 'npx tsx scripts/generate-identity.ts',
  ldp: 'node scripts/derive-repo-start-year.mjs',
  ap: 'node scripts/generate-identity.ts',
  hooks: 'node scripts/generate-identity.ts',
};

export function predictedUrls(topology) {
  const urls = {};
  for (const key of PROJECT_KEYS) {
    urls[key] = `https://${topology[key].subdomain}.netlify.app`;
  }
  return urls;
}

export function buildPlan({ topology, urls, secrets, environment = {} }) {
  const { instance } = topology;
  const contentRepo = instance.content_repo;
  const branch = instance.content_branch || 'main';
  const ownerWebids = instance.owner_webids ?? [];

  const ctx = {
    instance: instance.name,
    content_repo: contentRepo,
    ...urls,
  };

  // `{{idp}}` and friends resolve against origins; `env:NAME` reads the
  // environment, so a secret can stay out of the topology file entirely.
  const resolve = (value) => {
    const text = String(value);
    if (text.startsWith('env:')) return environment[text.slice(4)] ?? '';
    return text.replace(/\{\{([a-z_]+)\}\}/g, (_, name) => {
      if (!(name in ctx)) throw new Error(`topology: unknown reference {{${name}}}`);
      return ctx[name];
    });
  };

  const idp = urls.idp;
  // The IdP defaults to the ORCID sandbox when this is unset, which pairs
  // production credentials with sandbox logins — so it is always written.
  const orcidIssuer = (topology.idp?.orcid_issuer ?? '').trim() || 'https://orcid.org';
  const ldp = urls.ldp;
  const ap = urls.ap;
  const hooks = urls.hooks;

  // The pod itself verifies any issuer and gates writes on OWNER_WEBIDS, but AP
  // and hooks check the issuer against this list, so an owner WebID issued by a
  // different IdP needs that IdP named in the topology.
  const extraIssuers = (topology.instance.whitelisted_issuers ?? [])
    .map((item) => String(item).trim())
    .filter(Boolean);
  const trustedIssuers = [idp, ...extraIssuers].join(',');

  const env = {
    idp: [
      { key: 'ISSUER', value: idp },
      { key: 'WEBID', value: `${idp}/webid` },
      { key: 'WHITELISTED_ISSUERS', value: trustedIssuers },
      { key: 'ORCID_ISSUER', value: orcidIssuer },
      // The IdP's own default is 60 s; anything slower than a fast desktop
      // exchange then fails. The topology may override it.
      { key: 'CODE_TTL_SECONDS', value: String(topology.idp?.code_ttl_seconds ?? 300) },
      { key: 'ORCID_CLIENT_ID', value: resolve(topology.idp.orcid_client_id ?? '') },
      { key: 'ORCID_CLIENT_SECRET', value: resolve(topology.idp.orcid_client_secret ?? ''), secret: true },
      { key: 'JWKS', value: secrets.idp.JWKS, secret: true },
    ],
    ldp: [
      { key: 'GITHUB_REPO', value: contentRepo },
      { key: 'GITHUB_REF', value: branch },
      // The LDP reads and commits through the GitHub API, so it always needs a
      // token: reads are authenticated, and drafts are branches — a public repo
      // would expose unpublished pages.
      { key: 'GITHUB_TOKEN', value: resolve(topology.instance.github_token ?? ''), secret: true },
      { key: 'OWNER_WEBIDS', value: ownerWebids.join(',') },
    ],
    ap: [
      { key: 'ISSUER', value: ap },
      { key: 'WEBID', value: `${ap}/webid` },
      { key: 'WHITELISTED_ISSUERS', value: trustedIssuers },
      { key: 'SOLID_STORAGE_BASE_URL', value: `${ldp}/` },
      { key: 'SEND_TO_URL', value: `${ap}/outbox` },
      { key: 'ADMIN_WEBID', value: ownerWebids[0] ?? '' },
      { key: 'ACTOR_KEY_ENCRYPTION_KEY', value: secrets.ap.ACTOR_KEY_ENCRYPTION_KEY, secret: true },
      { key: 'JWKS', value: secrets.ap.JWKS, secret: true },
    ],
    hooks: [
      { key: 'ISSUER', value: hooks },
      { key: 'WEBID', value: `${hooks}/webid` },
      { key: 'WHITELISTED_ISSUERS', value: trustedIssuers },
      { key: 'WEBHOOK_CONFIG_URL', value: `${ldp}/settings/webhooks.ttl` },
      { key: 'HANDLER_BASE_URL', value: `${hooks}/#handlers` },
      { key: 'SEND_TO_URL', value: `${hooks}/webhook` },
    ],
  };

  const repo = {
    provider: 'github',
    repo_path: contentRepo,
    repo_branch: branch,
    allowed_branches: [branch],
    ...(instance.installation_id ? { installation_id: instance.installation_id } : {}),
  };

  const projects = PROJECT_KEYS.map((key) => ({
    key,
    name: topology[key].subdomain,
    url: urls[key],
    base: topology[key].base,
    publish: 'public',
    functions: 'netlify/functions',
    command: BUILD_COMMANDS[key],
    repo: {
      ...repo,
      base: topology[key].base,
      dir: 'public',
      functions_dir: 'netlify/functions',
      cmd: BUILD_COMMANDS[key],
    },
    env: env[key],
    deployVia: topology[key].deploy_via ?? 'native',
  }));

  return { instance: instance.name, urls, projects };
}

export function planProblems({ topology, plan, projectProblem = () => null }) {
  const problems = [];

  if (!topology.instance.content_repo) problems.push('instance.content_repo is required');

  // Not a warning. solid-github-netlify verifies any Solid-OIDC issuer and gates
  // writes on `writeWebIds.length > 0 && …`, so an empty list makes the pod
  // writable by anyone with a Solid login.
  if (!topology.instance.owner_webids?.length) {
    problems.push(
      'instance.owner_webids is empty: solid-github-netlify gates writes only on that list, so an empty list allows any Solid user to write',
    );
  }

  const idp = plan.projects.find((project) => project.key === 'idp');
  const orcidId = idp?.env.find((item) => item.key === 'ORCID_CLIENT_ID');
  if (orcidId && !orcidId.value) {
    problems.push(
      'idp: ORCID_CLIENT_ID is empty: register an OAuth client at orcid.org, or set ORCID_CLIENT_ID in the environment',
    );
  }
  const orcidSecret = idp?.env.find((item) => item.key === 'ORCID_CLIENT_SECRET');
  if (orcidSecret && !orcidSecret.value) {
    problems.push('idp: ORCID_CLIENT_SECRET is empty (set ORCID_CLIENT_SECRET in the environment)');
  }

  const ldp = plan.projects.find((project) => project.key === 'ldp');
  const githubToken = ldp?.env.find((item) => item.key === 'GITHUB_TOKEN');
  if (githubToken && !githubToken.value) {
    problems.push(
      'ldp: GITHUB_TOKEN is empty: the LDP reads the content repo and commits drafts through the GitHub API, so it needs a token even for a public repo',
    );
  }

  for (const project of plan.projects) {
    // Deploy-path problems are the caller's to name: whether a native deploy can
    // carry a site's edge functions depends on the platform, and this file stays
    // free of both the filesystem and `process.platform`.
    const extra = projectProblem(project);
    if (extra) problems.push(extra);

    const blank = project.env
      .filter((item) => !item.value
        && !(project.key === 'idp' && item.key.startsWith('ORCID_'))
        && !(project.key === 'ldp' && item.key === 'GITHUB_TOKEN'))
      .map((item) => item.key);
    if (blank.length > 0) {
      problems.push(`${project.key}: ${blank.join(', ')} resolved to an empty value`);
    }
  }

  return problems;
}
