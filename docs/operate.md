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

## Start here: status

```bash
node infra/setup.mjs --status
```

One line per step, from the topology file to a live pod, and the command that
unblocks the first unfinished one:

```
water-futures

  ✓ topology      …/infra/topology.local.toml parses (water-futures)
  ✓ content repo  jg10-mastodon-social/water-futures-content
  ✓ owner webid   https://…/profile/card#me — issuer https://…
  ✓ orcid client  APP-…
  · github token  GITHUB_TOKEN is empty
  ✓ netlify       jg10
  · projects      not created

next: node infra/setup.mjs --check-github
```

It exits 1 while anything is unfinished, so it doubles as a preflight in a
script. Everything below is the detail behind those lines.

The wizard (`node infra/setup.mjs`) asks only what it cannot derive: the instance
name, the content repo, and the owner WebIDs. Subdomains default to
`<name>-id`, `<name>-pod`, `<name>-social`, `<name>-hooks` and are checked
against your Netlify account and the public URL before being accepted; the repo
defaults to `<gh login>/<name>-content`. Secrets are never typed at a prompt —
the wizard ends by ensuring `infra/local.env` exists with blank keys, prints the
two browser errands that are left as a short list, and points at `--status`.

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
between production and sandbox — is automated. If you are driving this from an
agent, `setup.mjs --form` writes the file to fill in and
`setup.mjs --check-orcid` verifies it afterwards.

If you would rather edit by hand, copy `infra/topology.toml` and keep the
comments; `--no-validate` writes values without fetching anything.

### Without prompts

The wizard needs a terminal, but nothing it does is terminal-bound. Three
non-interactive modes, all writing the same file and running the same checks:

```bash
# values on the command line (not for secrets — argv is visible in ps)
node infra/setup.mjs --set 'instance.owner_webids=["https://id.example/profile/0000#me"]'

# values on stdin, one section.key=value per line — keeps a secret out of ps
printf 'idp.orcid_client_secret=%s\n' "$ORCID_CLIENT_SECRET" | node infra/setup.mjs --set-stdin

# write a credentials file for a human to fill in, and check it
node infra/setup.mjs --form
node infra/setup.mjs --check-orcid     # exit 1 if missing or rejected
```

`--form` writes `infra/local.env` (0600, git-ignored) with the redirect URI in a
comment and the values empty — the ORCID pair and `GITHUB_TOKEN`. That is the
convenient handover: nobody types a secret into a command line or a chat, and
`apply` reads the file automatically — an export still wins if both are present.

`GITHUB_TOKEN` is not optional. The LDP reads the content repo and commits drafts
through the GitHub API, so it needs a token even when the repo is public; and
because drafts live on `<page>-draft` branches, a public repo would make
unpublished pages readable. Give it a fine-grained token with `Contents: read and
write` on the content repo.

Create the content repo before the token, not after. A fine-grained token is
scoped to repositories that already exist, so the picker is empty for a repo that
has not been created yet — and `--status` now refuses to point at the token check
until `gh repo view <repo>` succeeds.

Nothing here creates that token: GitHub only mints user tokens from a browser
consent form, so it arrives out of band like the ORCID pair. What the tooling can
do is prove the one you have is usable, in a single request:

```bash
node infra/setup.mjs --check-github
```

The link it prints is prefilled — name, expiry and the `Contents: read and write`
permission come from the topology, so the only manual choice left is "Only select
repositories", which GitHub does not accept as a query parameter.

It reports one of four outcomes — alive and writable (with the expiry date GitHub
sent back), rejected (401), not visible to this token (404, i.e. the wrong repo
or the wrong scope), or readable but not writable. The last one matters: the LDP
commits drafts, so a read-only token breaks on the first publish rather than at
deploy time. `--check-github` with no token printed the instructions instead of
failing obscurely.

### Which ORCID, and the sandbox default

`sites/idp/src/config.ts` falls back to `https://sandbox.orcid.org` when
`ORCID_ISSUER` is unset. The first deployment here did exactly that and paired
production credentials with sandbox logins, which looks like a broken client.
`[idp].orcid_issuer` in the topology is therefore always written into the
environment by the plan; `setup --sandbox` sets it to the sandbox when you mean
to test against one, and leaves it alone otherwise.

### Why the callback cannot be checked from a script

ORCID compares the redirect URI only for a signed-in session, and nothing on the
request path reveals the answer beforehand:

- the authorize page is a single-page shell — 67,349 bytes, byte-identical for
  the real client, a made-up client id, and a deliberately wrong redirect URI
- the SPA's own `validateRedirectUri` endpoint answers 403 to anonymous POSTs on
  orcid.org, and redirects to sign-in on the auth host
- the token endpoint rejects a bogus code before it looks at `redirect_uri`, so
  even a wrong pair of code and URI fails as `invalid_grant`

Observed in practice, this is what the mismatch looks like after signing in:

```
invalid_request: - Missing parameter: redirect_uri
'https://<idp>.netlify.app/orcid/cb' does not match for registered client 'APP-…'
```

That message means ORCID compared the URI and said no. Add the URI (Developer
Tools → edit the client → "Add another redirect URI") and the next sign-in
returns to the callback instead.

The registration can be probed before anything is deployed — the redirect itself
is the answer, and a 404 at the other end is expected. But that is a probe of
ORCID's form, not a login test for this code: it exercises none of the callback.
So `--check-login` is **deferred until the IdP exists**, and says so:

```
deferred: the IdP is not deployed yet (no state for water-futures).
what can be checked now is ORCID's half: node infra/setup.mjs --check-orcid
```

Once deployed, it verifies our half — discovery, the issuer matching the origin, a
JWKS with a signing key, a live `/orcid/cb` route — and offers to open the
authorize URL (`--open` skips the question, for agents). Signing in is then a real
test: ORCID returns to the callback, the IdP exchanges the code, and the page shows
the WebID it minted.

The fix is additive. ORCID clients accept **more than one redirect URI** ("Add
another redirect URI" in Developer Tools), and matching is by host and path, so
adding `https://<idp>.netlify.app/orcid/cb` leaves an existing registration
working. There is no need to replace one with the other.

### ORCID instructions, in both flows

Every path that can notice the credentials are missing prints the same block,
computed for the instance: the developer-tools URL, the exact redirect URI to
register, the scope, and where the values go. Interactive setup prints it before
prompting; `--set`, `--check-orcid` and `apply --dry-run` print it when the two
variables are absent. There is one copy of that text, in
`infra/lib/orcid.mjs`.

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

### Owner WebIDs from another IdP

`solid-github-netlify` verifies any Solid-OIDC issuer and grants writes by WebID
equality, so an owner WebID from a different IdP works for the pod. The AP and
hooks are stricter: they reject a token whose `iss` is not the instance IdP or
one of `instance.whitelisted_issuers`, which is how `--status` reports

```
✗ owner issuer  https://pod.example is not trusted: only https://wf-id.netlify.app …
```

Adding the issuer is one line, and it is also the one place where an external
identity broadens who can authenticate to the AP. Prefer an owner WebID minted by
this instance's own IdP once one exists, and drop the extra issuer then.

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

## Building on Android

Android is the one platform where this stack does not build as-is, and it fails in a
way that reads like a broken tool rather than a missing platform.

`ap` bundles edge functions, and Netlify's bundler needs Deno — which publishes no
Android build, so on Termux the CLI downloads an `x86_64` binary for `android/arm64`
and fails. The mismatch also runs the other way for the rest of the build: the
Netlify CLI carries a glibc `esbuild`, and a checkout on Android holds Android
binaries, so even with Deno present the CLI cannot use this project's dependencies.

The other three services are unaffected. `ldp`, `idp` and `hooks` build natively on
Android; `ldp` was measured at 7.3 seconds including function bundling.

`ap` therefore carries `deploy_via = "proot"`. `apply` skips it unless
`--include-proot`, and `deploy-one.mjs ap` stages a copy under `.deploy/ap` and
builds it inside a Linux container, where a glibc toolchain and Deno both exist.

### One-time setup in the container

Three things belong to the container rather than to the instance, and are done once:

- **Install the CLI**, so the build does not pay for a cold `npx` every time:

  ```bash
  proot-distro login ubuntu -- bash -lc 'npm i -g netlify-cli@27.20.1'
  ```

  Without it the deploy falls back to `npx netlify-cli@27.20.1`, which works but
  installs the whole CLI again on a cold cache.
- **Deno must be global in the container.** The edge bundler's own cache is
  `~/.config/netlify/deno-cli`; when it populates that itself on arm64 it has
  fetched an `x86_64` binary. Ubuntu's `/usr/local/bin/deno` (2.9.8 satisfies the
  required `^2.4.2`) is used instead once the bad cache directory is gone:
  `rm -rf ~/.config/netlify/deno-cli`. Alternatively seed the cache with an
  aarch64 `deno` plus a `version.txt` of `2.4.2`.
- **The CLI must also be installed inside the container**, because its esbuild is a
  native binary and an Android checkout carries Android ones. The container's global
  prefix is not on PATH, so the deploy resolves the CLI from
  `npm config get prefix` and runs it with the container's node. If it is missing,
  the fallback is `npx netlify-cli@27.20.1`.

Cost, measured on an arm64 Android device through Termux: first build 873 s
(dependencies, and the CLI is cold), warm build 118 s, and `.deploy/ap` settles at
about 405 MB. It is a cache — `rm -rf .deploy` reclaims it and costs one cold run to
rebuild. The output includes `.netlify/edge-functions-dist`, which is what proves
Deno bundling actually happened.

`--link-repo` is the only path that needs a GitHub app installation. It is
opt-in because, for this architecture, Netlify never has to build anything: the
LDP reads the content repo at request time.

## Scaffold a content repo

```bash
node infra/apply.mjs --topology infra/topology.local.toml --scaffold ../wf-content
```

Copies `starter/`, replacing `{{instance}}`, `{{ldp}}`, `{{ap_actor}}` and
friends with this instance's real values, then runs `git init -b main`, stages
everything and commits it — local, reversible, and the same command every time.
(No git identity configured? It commits as the repository owner with GitHub's
noreply address and says so; `git commit --amend --reset-author` fixes the author
once you have one.)

Pushing is the part that stays manual, because a repository is visible to other
people:

```bash
cd ../wf-content
git init -b main && git add -A && git commit -m "instance content"
gh repo create <owner>/<name> --public --source=. --push
```

The content repository is public. The LDP's read path is still authenticated — it
calls the GitHub API with `GITHUB_TOKEN` for every read and every commit — so
public visibility is a choice about the repository, not something the pod needs.

The consequence is worth stating once: drafts are `<page>-draft` branches, so a
public repository shows unpublished pages to anyone who looks at the branches. If
that matters, keep the content repo private; nothing else changes, because the
token reads it either way. Readers of the published site come to the LDP's origin,
never to GitHub.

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

## A generated base URL must not be inherited

`sites/ap/src/base-url.ts` is generated from `URL` at build time and is
git-ignored upstream, so a vendored copy can carry the *previous* deployment's
origin. That is invisible until something compares domains: the edge functions
(`/actors`, webfinger) use the generated value, while the serverless actor route
uses the request origin, so one of them is wrong.

Deploying now deletes `src/base-url.ts` before running the build, so the build
has to write this instance's origin — and deletes `.netlify/edge-functions-dist`,
because `deploy --no-build` uploads a prebuilt bundle as-is and a stale one
silently wins over a fresh build.

The bundle itself is produced by `netlify build --offline` before the deploy. The
offline flag is not incidental: a normal build resolves the site's environment over
the API, where secrets are `****`, and ap's identity script parses `JWKS` from it. If a site was deployed before that change
and its `/actors` lists `<some-other-host>/…`, it needs one redeploy.

## The ACL is seeded once, by design

The pod writes its access policy from `OWNER_WEBIDS` on the first request that
needs it, and never reconciles it afterwards:

```
loadEffectivePolicy() → loadPolicy(store) → null on the first request
                      → bootstrapPolicy(store, ownerWebIds) → stored
```

That is deliberate. The ACL is the pod's data — rules an owner edits at runtime —
not a projection of an environment variable. Reconciling it on every load would
mean a deploy could silently rewrite who may write, which is precisely what an
access control list exists to prevent. So `OWNER_WEBIDS` is a *seed*, not a live
setting:

- changing it on a running pod changes nothing, and a redeploy does not help;
- to add an owner later, edit the ACL as an existing owner — `PUT /.acl`. The
  owner override in `authorize.ts` allows ACL writes by any WebID in
  `OWNER_WEBIDS`, including one added after the policy was seeded;
- to start over, use a fresh instance (or a fresh ACL store).

## End to end

```bash
node infra/e2e.mjs                                        # through this instance's IdP
node infra/e2e.mjs --as https://pod.example/profile/card#me   # through that WebID's own IdP
```

It starts a loopback listener, registers a client, opens the browser, exchanges
the code with a DPoP proof, and then exercises the pod as that identity: reads are
public, so the evidence is `/.acl` answering 401 anonymously and 200 to a verified
agent; an owner also gets a write, checked as a commit in `<page>-draft` on
GitHub, and the branch is deleted afterwards.

Nothing about this is specific to the ORCID issuer: `--as` resolves the WebID's
`solid:oidcIssuer` and uses that IdP's discovery and registration endpoints. The
first run used CommunitySolidServer with `token_endpoint_auth_method: none` and a
WebID in `sub`, which is a different token shape from this repo's own issuer —
both are handled.

## Erasing a test instance

A plain `destroy` removes the four Netlify projects and keeps everything else —
the content repo is the instance's data, and the generated secrets are its
identity. A test run wants the opposite, so erasing is a separate, explicit set
of flags:

```bash
node infra/destroy.mjs --topology infra/topology.local.toml \
  --purge-repo --purge-dir ~/water-futures-content \
  --purge-secrets --purge-state --yes
```

Order is sites → repo → local checkout → state: while the projects exist they are
reading the repo, so the data is not pulled out from under a running function.

Guards, all checked before the first delete, because a teardown that removes three
projects and then discovers it cannot delete the repo leaves half an instance
behind:

- the repo name comes from the state file, recorded by `apply`, not from the
  topology, which may have been edited since;
- `--purge-dir` refuses unless that directory's git origin *is* that repo — a
  checkout with no origin, or a different one, is not a scaffold of this instance
  (override with `--force-dir`, deliberately);
- `gh` must be logged in with the `delete_repo` scope. The LDP's own token cannot
  delete repositories, by design, so this is the human's credential:
  `gh auth refresh -s delete_repo`.

What stays afterwards, and is printed rather than buried: GitHub keeps a deleted
repository restorable for about 90 days, forks live in other accounts, a repo that
was ever public is in GH Archive and in every clone of it, and any other local
clone survives.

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
