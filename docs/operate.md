# Operating an instance

## Prerequisites

- Node 22.13 or newer (the pinned Netlify CLI requires it).
- `npm install` — installs `netlify-cli` at the version in `package.json`.
- A Netlify login: `netlify login`, or `NETLIFY_AUTH_TOKEN` for unattended runs.
  `apply` also reads the token `netlify login` leaves in
  `~/.config/netlify/token` (older CLIs nested it in `config.json`), so a login
  is enough. That token is also used for environment variables, which go over
  HTTPS from this process rather than as a command-line argument — arguments
  are visible in `ps` to every other session on the device.

  Note that `netlify status` says "not logged in" when only that token file
  exists; `apply` asks the API instead of reading that sentence.

## The topology

`infra/topology.toml` names an instance. Configure an instance interactively —
the wizard checks what can be checked before anything is deployed:

```bash
npm run setup                 # writes infra/topology.local.toml, 0600
npm run setup -- --sandbox    # point the IdP at sandbox.orcid.org
```

It prompts for the instance name, content repo, the four subdomains, the owner
WebIDs and the ORCID client. Then:

- **each owner WebID is fetched** and must resolve, serve RDF, and advertise a
  `solid:oidcIssuer` whose discovery document answers. A failure is reported per
  WebID and nothing is written unless you insist.
- **the ORCID client pair is tested** by attempting a token exchange with a
  deliberately invalid code: `invalid_client` means the id or secret is wrong,
  `invalid_grant` means the client authenticated and only the code was refused.
  That distinguishes good credentials from bad without a browser.
- **the callback URL is printed** — `https://<idp>.netlify.app/orcid/cb` — since
  it must match what was registered at ORCID.

What it cannot do: **create the ORCID client**. Registration is a human consent
step at <https://orcid.org/developer-tools> with no API behind it, so the id and
secret are the one thing you must fetch yourself. Everything around them —
computing the redirect URI, checking the pair, storing them 0600, and switching
between production and sandbox — is automated.

If you would rather edit by hand, copy `infra/topology.toml` and keep the
comments; `--no-validate` writes values without fetching anything.

### Without prompts

The wizard needs a terminal, but nothing it does is terminal-bound. Scripts and
agents configure the same file with `--set`, which applies the value (JSON when
it parses, so arrays work), runs the same checks, and refuses to write on a
failure with exit 1:

```bash
node infra/setup.mjs --topology infra/topology.local.toml \
  --set 'instance.name=water-futures' \
  --set 'instance.owner_webids=["https://id.example/profile/0000#me"]' \
  --set idp.orcid_client_id=APP-1234567890
```

Leave the secret as `env:ORCID_CLIENT_SECRET` rather than passing it to `--set`:
command-line arguments are visible in `ps` on this device, the validation report
will say it was taken from the environment and not checked, and `apply` resolves
it at build time.

| Field | Meaning |
|---|---|
| `instance.name` | State file name and the actor path segment |
| `instance.content_repo` | `owner/name` of the pages repo — the pod's storage |
| `instance.team` | Netlify team slug; empty uses the first team the CLI sees |
| `instance.owner_webids` | **The write allowlist.** Empty means any Solid user may write |
| `instance.installation_id` | Netlify's GitHub app installation id, for linking. Leave empty and apply reads it from any repo-linked project in the team |
| `*.subdomain` | The permanent hostname of each origin |
| `idp.orcid_client_id/secret` | Literal, or `env:NAME` to read from the environment |

Add `.local.toml` to your `.gitignore` if you keep secrets in it.

## Apply

```bash
node infra/apply.mjs --dry-run --topology infra/topology.local.toml   # what it would do
node infra/apply.mjs --topology infra/topology.local.toml             # do it
```

Three passes, in this order and for this reason:

1. **create** each project, unlinked — nothing builds against a half-written
   environment.
2. **resolve** the real origins from Netlify, rebuild the plan, write all
   environment variables. Origins are read back rather than assumed, so a
   name that had to change cannot leave stale references.
3. **deploy** each project: build it locally with the CLI, using the plan's
   environment (`URL`, `DEPLOY_URL`, `JWKS`, the issuer URLs), then
   `netlify deploy --prod`. No Git link, no GitHub app, no Netlify-side build.

Re-running is idempotent: projects are found by id in the state file and updated
in place; secrets are reused. A re-deploy reuses whatever is already built and
only runs `npm install` where `node_modules` is missing.

Flags: `--no-deploy` to stop after configuration, `--link-repo` to switch to
push-to-deploy instead of manual deploys, `--include-proot` to include the
project that cannot build here (below), `--no-install` to forbid dependency
installs, `--scaffold <dir>` to write a content repo, plus `--owner-webid`
(repeatable) and `--content-repo` to override the topology for one run.

Deploy one project by hand when only that site changed:

```bash
node infra/deploy-one.mjs ldp
node infra/deploy-one.mjs ap --build-only
```

## The project that cannot build here

`ap` bundles edge functions, and Netlify's bundler needs Deno. Deno has no
Android build: on this phone the CLI downloads an `x86_64` binary for
`android/arm64` and fails. The Ubuntu container has Deno, but its glibc `esbuild`
cannot run the Android binaries in this checkout's `node_modules`.

So `ap` carries `deploy_via = "proot"`. `apply` skips it unless
`--include-proot`, and `deploy-one.mjs ap` stages a copy under `.deploy/ap` and
builds it inside the container with its own dependency tree.

Two things make this work, both learned the hard way in an earlier session:

- **One-time setup in the container**, so the build does not pay for it every
  time:

  ```bash
  proot-distro login ubuntu -- bash -lc 'npm i -g netlify-cli@27.20.1'
  ```

  Without it the deploy falls back to `npx netlify-cli@27.20.1`, which works
  but installs the whole CLI again on a cold cache.
- **Deno must be global in the container.** The edge bundler's own cache is
  `~/.config/netlify/deno-cli`; when it populates that itself on arm64 it has
  fetched an `x86_64` binary. Ubuntu's `/usr/local/bin/deno` (2.9.8 satisfies the
  required `^2.4.2`) is used instead once the bad cache directory is gone:
  `rm -rf ~/.config/netlify/deno-cli`. Alternatively seed the cache with an
  aarch64 `deno` plus a `version.txt` of `2.4.2`.
- **The CLI must also be installed inside the container**, because its esbuild
  is a native binary and this checkout carries Android ones. The container's
  global prefix is not on PATH, so the deploy resolves the CLI from
  `npm config get prefix` and runs it with the container's node. If it is
  missing, the fallback is `npx netlify-cli@27.20.1`.

Measured on this device: first build 873 s (installs the project's dependencies
and the CLI is cold), warm build 118 s, and `.deploy/ap` settles at about 405 MB
— it is a cache, so `rm -rf .deploy` reclaims it and costs one cold run to
rebuild. The output includes `.netlify/edge-functions-dist`, which is the proof
that Deno bundling actually happened.

The other three — `ldp`, `idp`, `hooks` — build natively; `ldp` was measured at
7.3 seconds including function bundling.

`--link-repo` is the only path that needs a GitHub app installation. It is
opt-in because, for this architecture, Netlify never has to build anything: the
LDP reads the content repo at request time.

## Scaffold a content repo

```bash
node infra/apply.mjs --topology infra/topology.local.toml --scaffold ../wf-content
```

Copies `starter/`, replacing `{{instance}}`, `{{ldp}}`, `{{ap_actor}}` and
friends with this instance's real values. Then:

```bash
cd ../wf-content
git init -b main && git add -A && git commit -m "instance content"
gh repo create <owner>/<name> --public --source=. --push
```

The content repository is public because the LDP's read path is unauthenticated
by design; a private repo would need a GitHub credential in the function and a
rethink of public reads.

## Doctor

```bash
node infra/doctor.mjs --topology infra/topology.local.toml
```

Checks what each project *is* (name, linked repo, base, publish, functions) and
what it *answers* (issuer discovery, JWKS, container listing, HTML negotiation,
webhook config document, webfinger, webhook preflight), plus the environment
that cannot be inferred from a probe: `OWNER_WEBIDS` non-empty,
`WHITELISTED_ISSUERS` exactly the instance IdP, storage base exactly the LDP.

Exits 1 if anything fails. Read-only.

## Destroy

```bash
node infra/destroy.mjs --topology infra/topology.local.toml        # list, change nothing
node infra/destroy.mjs --topology infra/topology.local.toml --yes  # delete
```

Deletes only the projects recorded in state. The content repository is never
touched. Secrets are kept so a later apply reproduces the same identity; add
`--purge-secrets` when the instance is finished for good.

## Local development

Each vendored site has its own `netlify dev` on its own port, so all four can run
at once:

| site | port | |
|---|---|---|
| `ldp` | 9990 | |
| `idp` | 3011 | |
| `ap` | 9991 | needs `ACTOR_KEY_ENCRYPTION_KEY` |
| `hooks` | 9992 | config URL points at `localhost:9990` |

```bash
cd sites/idp && npx netlify dev
```

The dev environment values in each `netlify.toml` already point at each other's
ports; `netlify.toml` cannot interpolate environment variables, so those literals
are kept in sync by hand.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `cannot apply … owner_webids is empty` | Set the allowlist. It is the write permission model, not a formality |
| `--link-repo` complains about an installation | That flag needs Netlify's GitHub app; leave it off and use the default manual deploys |
| A deploy fails on `npm install` | The site has no `node_modules` and `--no-install` was set, or the registry is unreachable |
| `the name … is taken` | Netlify subdomains are global. Pick another `subdomain`; do not suffix silently, the name is an identity |
| `not logged in to Netlify` | `netlify login`, or export `NETLIFY_AUTH_TOKEN` |
| `no state for …` | Apply has not run, or the instance name differs from the state file |
| Build fails on `generate-identity` | `URL`/`DEPLOY_URL` missing, or `JWKS` is not a single private JWK with a `kid` |

## Later: custom domains

Not built. The shape it will take: `PATCH` each project's `custom_domain`,
register the zone (`POST /dns_zones`), add records, then re-run apply so every
origin reference is rewritten and each project rebuilt. Because origins are
identities, do this before a content repo has followers or ACLs — after that a
move is a migration, not a change.
