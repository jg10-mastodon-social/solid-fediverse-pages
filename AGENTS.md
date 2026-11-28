# solid-fediverse-pages

Infrastructure and content starter for a Solid pod that publishes a website:
an LDP over a Git repository (pages and Turtle on one origin), an ORCID-backed
Solid-OIDC issuer, an ActivityPub actor per page, and a webhook receiver. Four
Netlify projects, applied and destroyed by script. Content lives in its own
repository.

## Hard rules

- **Deploy with the base directory, not the package directory.** Each project's
  base is `sites/<key>`, so every vendored `netlify.toml` keeps its relative
  paths (`publish = "public"`). Rewriting those paths to be repo-root relative
  is the classic mistake here; the Netlify API field for the base is `base`
  (`repo.base`), not `repo_path` — `repo_path` is the repository.
- **`sites/` is a pinned snapshot.** Commits are recorded in
  `sites/SOURCES.json`. The only local change is the dev-port set documented in
  `sites/README.md`. Anything else is either an upstream contribution or a fork,
  and should be visible as a diff against the recorded commit.
- **Names are identities.** A WebID, an OIDC `iss` and an actor URI are bound to
  their hostname. `subdomain` values in the topology are permanent for an
  instance; renaming invalidates logins, ACLs and followers. Never let the tool
  suffix a taken name — apply stops instead.
- **`OWNER_WEBIDS` is the entire write model.** `solid-github-netlify` verifies
  tokens from any issuer and gates writes on `writeWebIds.length > 0 && …`, so
  an empty list means anyone with a Solid login can PUT. `apply` refuses to run
  empty and `doctor` fails on it.
- **AP and hooks trust only the IdP plus `instance.whitelisted_issuers`.** The
  pod verifies any issuer and gates writes on `OWNER_WEBIDS`; the other two check
  `payload.iss`. An owner WebID minted by a different IdP can read and cannot
  act until that IdP is listed. `setup --status` reports the mismatch.
- **The LDP is authenticated, not anonymous.** It reads and commits through the
  GitHub API with `GITHUB_TOKEN` (contents: read and write), so a token is
  required even for a public repo. Drafts are branches, so a public content repo
  publishes `<page>-draft` branches; the LDP's reads still go through the token.
  `apply` refuses to run when it resolves empty.
- **Secrets live in `infra/state/<instance>.json`**, 0600 and git-ignored:
  `JWKS` for idp and ap, `ACTOR_KEY_ENCRYPTION_KEY` for ap. They are generated
  once and reused, so destroy → apply keeps identity. Never move them into the
  repo.
- **No direct pod writes.** Content changes go through the LDP (a `<page>-draft`
  branch; merge publishes). Nothing here should `PUT` to a pod.

## Commands

```bash
npm test                                            # TOML reader + plan derivation
node infra/apply.mjs --dry-run --topology infra/topology.local.toml
node infra/setup.mjs                                # interactive config + liveness
node infra/setup.mjs --set key=value [...]          # same, no prompts (agents/scripts)
node infra/setup.mjs --form                         # write infra/local.env to fill in
node infra/setup.mjs --check-orcid                  # verify the ORCID pair (exit 1 if bad)
node infra/setup.mjs --check-github                 # token alive, on the repo, writable, expiry
node infra/setup.mjs --status                       # every step + the next command (exit 1 if unfinished)
node infra/setup.mjs --check-login [--open]         # after the IdP deploys: chain + sign-in
node infra/e2e.mjs [--as WEBID]                     # in-process login, then read (or write, as an owner)
node infra/apply.mjs --topology infra/topology.local.toml [--no-deploy] [--link-repo] [--scaffold DIR] [--actor|--no-actor]
node infra/deploy-one.mjs <idp|ldp|ap|hooks> [--build-only]
node infra/doctor.mjs --topology infra/topology.local.toml
node infra/destroy.mjs --topology infra/topology.local.toml [--yes] [--purge-secrets] [--purge-repo] [--purge-dir DIR] [--purge-state]
```

`apply` is three passes — create, resolve origins and write env, then deploy
(or link) — because one project's environment names another's origin. Keep that
order. Deploys are manual by default: the CLI builds each site locally with the
environment from the plan and uploads it, so no Git link is involved.

## Layout

```
starter/   content repo template: pages, Turtle, components, styles, webhook doc
infra/     topology.toml, apply/destroy/doctor, lib/ (toml, plan, state, netlify)
sites/     vendored services: ldp, idp, ap, hooks
docs/      architecture.md, operate.md
```

## Deliberately absent

- **No static site project.** The LDP serves HTML, Turtle and container
  listings; one origin is what makes reads and writes agree. See
  `docs/architecture.md` for why (`flowcoop.eu` is the reference behaviour).
- **`hooks` is receiver-only.** It verifies DPoP, fetches the config document
  and returns. No handler dispatch, no indexer, no subscription renewal.
- **No custom-domain code.** Origins start on `*.netlify.app`; a later phase
  registers zones and records, and must rewrite origins before an instance has
  followers or ACLs.

## Style

Files authored here are MIT (`LICENSE`); vendored sites keep their own terms.
Node 22.13+; no runtime dependencies beyond the pinned `netlify-cli`
devDependency. Text output is lowercase, terse, and names the file it is about.
