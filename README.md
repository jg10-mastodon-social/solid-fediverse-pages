# solid-fediverse-pages

![No maintenance intended](https://img.shields.io/badge/no_maintenance_intended-orange) ![Code quality: TDD vibe coded](https://img.shields.io/badge/code_quality-TDD_vibe_coded-orange)

Pages are published from a GitHub repository and editable by authorized users logged
in using Solid, with an ActivityPub actor behind its discussion. Four Netlify
projects vendored here, applied and destroyed by script.

- https://github.com/jg10-mastodon-social/solid-github-netlify Netlify-based Solid server with GitHub as storage
- https://github.com/jg10-mastodon-social/solid-activitypub-netlify ActivityPub server with Solid server as storage
- https://github.com/jg10-mastodon-social/orcid-idp-netlify Solid IdP on Netlify using ORCID as identity source
- https://github.com/jg10-mastodon-social/solid-webhook-netlify Performs operations on the Solid server triggered by Solid webhook notifications
- [`starter/`](starter/) Starter pages using PodOS-compatible components

## Repository layout

| Path | What it is |
| --- | --- |
| `infra/` | topology, apply/destroy/doctor/setup/e2e, and `lib/` |
| `sites/` | four vendored service repos, pinned in `sites/SOURCES.json` |
| `starter/` | pages, Turtle, components, styles, and the per-actor collections — copied per instance |
| `docs/` | [architecture and operations](docs/operate.md) |

## How it works

```
                    ┌──────────────────────────┐
   browser ────────▶│ ldp   Solid LDP          │──▶ GitHub content repo
                    │       pages + Turtle     │    (the pod's storage)
                    │       one origin         │
                    └───────────┬──────────────┘
                                │ SOLID_STORAGE_BASE_URL
   Mastodon ◀──────────────────▶│ ap    ActivityPub actor per page
                                │
                    ┌───────────┴──────────────┐
   login ──────────▶│ idp   Solid-OIDC issuer  │  WebIDs: /profile/<orcid>#me
                    └──────────────────────────┘
                    ┌──────────────────────────┐
   pod webhook ────▶│ hooks WebhookChannel2023 │  receiver only
                    └──────────────────────────┘
```

The user interacts with the LDP and logging in uses the IdP. External users can also
comment by mentioning the ActivityPub page actor. Hooks receive notifications — all
services act on the pod rather than on each other.

## Setup

```bash
npm install                                   # dependencies, incl. the pinned CLI
netlify login                                 # or export NETLIFY_AUTH_TOKEN

# 1. instance
node infra/setup.mjs                          # write the local topology
node infra/setup.mjs --status                 # what is left to do

# 2. credentials (each command says what it needs)
node infra/setup.mjs --form                   # write infra/local.env to fill in
node infra/setup.mjs --check-orcid            # verify the ORCID pair
node infra/setup.mjs --check-github           # verify the token; prints a prefilled link

# 3. projects and content (apply asks before creating the page actor)
node infra/apply.mjs --dry-run --topology infra/topology.local.toml   # print the plan
node infra/apply.mjs --topology infra/topology.local.toml \
                     --scaffold ../<instance>-content                 # create, build, deploy

# 4. check
node infra/doctor.mjs --topology infra/topology.local.toml   # the live instance
node infra/e2e.mjs --as '<your webid>'                       # log in; an owner also writes
npm test                                                     # offline

# 5. remove
node infra/destroy.mjs --topology infra/topology.local.toml --yes   # projects only
node infra/destroy.mjs --topology infra/topology.local.toml \
                       --purge-repo --purge-dir ../<instance>-content --yes   # erase everything
```

Mechanics and troubleshooting: [`docs/operate.md`](docs/operate.md).

## Known limitations

- Custom domains are registered by hand: nothing creates zones or records.
- `starter/` changes are not propagated to existing content repos; there is no
  `sync-starter`.
- **Renaming a host logs everyone out.** A WebID, the OIDC `iss` and an actor URI
  are all hostnames, so `subdomain` is permanent for an instance.
- **Changing `OWNER_WEBIDS` does nothing on a running pod.** The ACL is written
  once, on the first request. Add other permissions with authenticated `PUT /.acl`.
- **A build that reads a secret gets `****`.** The CLI fetches the site
  environment over the API, where secrets are masked, and the mask replaces the
  value. Build locally with the plan's environment and `deploy --no-build`; edge
  functions need `build --offline` first, or a stale bundle is uploaded.
- **A `PUT` to a page is a 405.** Writes go to `<page>/history/draft/<doc>`, on the
  `<page>-draft` branch.
- **Using the package directory as the Netlify base breaks every vendored path.**
  Base must stay `sites/<key>`, so each `netlify.toml` keeps its relative paths.
- **Destroying keeps the keys.** `infra/state/<instance>.json` holds `JWKS` and
  `ACTOR_KEY_ENCRYPTION_KEY`, 0600; a re-apply keeps the same identities.
  `--purge-secrets` when an instance is finished.
- **`hooks` verifies and returns.** It fetches the config document and does nothing
  else: no dispatch, no indexing, no subscription renewal.

