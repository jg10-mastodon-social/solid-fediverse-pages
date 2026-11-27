# solid-fediverse-pages

A page that is a pod resource, published from a Git repository, with an
ActivityPub actor behind its discussion — deployed as four Netlify projects from
one repository, applied and destroyed by script.

There is no static site project. The Solid LDP serves the HTML, the Turtle and
the container listings from the content repository, so a page and its data share
one origin. `https://flowcoop.eu` behaves exactly this way: ask it for `/` with
`Accept: text/html` and you get HTML, ask for `text/turtle` and you get the
container listing, and the ETag is the Git blob SHA of the file in its repo.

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
   pod webhook ────▶│ hooks WebhookChannel2023 │  receiver only (see below)
                    └──────────────────────────┘
```

## What is automated, and what is not

`infra/apply.mjs` creates or reconciles the four projects, derives every
environment variable from the origins it resolves, and links the content repo.
`infra/destroy.mjs` deletes exactly the projects it recorded. `infra/doctor.mjs`
checks the result — both what the projects are and what they answer.

Three things cannot be automated, and the tool says so rather than pretending:

- **Linking a repository is opt-in.** The default is a local build and a manual
  deploy through the CLI (`netlify deploy --prod`), addressed by project id — no
  Git link, no GitHub app installation, no Netlify-side build. `--link-repo`
  switches to push-to-deploy, which does need the team's installation id; apply
  reads it from any project that already links a repo. The content repository is
  never linked either way: the LDP reads GitHub at runtime, which is why
  `flowcoop.eu` works with no repo-linked project.
- **The ORCID OAuth client.** Register it at <https://orcid.org/developer-tools>
  with the redirect URI in `setup --status` output, then put the pair in the
  environment or in `infra/local.env` (`setup --form` writes the file,
  `setup --check-orcid` verifies it). The instructions are printed by setup and
  by `apply --dry-run` whenever the pair is missing.
- **A GitHub token for the LDP.** It reads the content repo and commits drafts
  through the API, so `GITHUB_TOKEN` is required even for a public repo — and
  drafts are branches, so a public repo publishes drafts before you merge. Fine-grained,
  `Contents: read and write` on that one repo (`setup` prints a prefilled link),
then confirm it with
  `node infra/setup.mjs --check-github`.
- **The first push of the content repo.** `apply --scaffold <dir>` writes the
  pages and makes the initial local commit; creating the GitHub repo and pushing
  it is `gh repo create … --public --push`, which is visible to other people and
  so is not automatic.

## Quick start

```bash
npm install                     # pins netlify-cli
netlify login                   # or export NETLIFY_AUTH_TOKEN
npm run setup                   # three prompts; the rest is derived
npm run setup -- --status       # what is left, and the next command

node infra/apply.mjs --dry-run --topology infra/topology.local.toml
node infra/apply.mjs --topology infra/topology.local.toml \
                     --scaffold ../water-futures-content

# creates the four projects, writes env, then builds and deploys each one
# locally with the CLI. --no-deploy stops after configuration.
cd ../water-futures-content && git init -b main && git add -A \
  && git commit -m "instance content" \
  && gh repo create <owner>/<repo> --public --source=. --push
cd - && node infra/apply.mjs --topology infra/topology.local.toml

node infra/doctor.mjs --topology infra/topology.local.toml
node infra/destroy.mjs --topology infra/topology.local.toml   # then --yes
```

Two steps are deliberately not automated because they need a human:

- **Create the site's actor** on the ActivityPub project, through its admin API,
  with `ADMIN_WEBID` set to your WebID. `starter/` points its pages at
  `<ap>/<instance.name>` and `<ap>/<instance.name>/outbox/`; create the actor
  with that name, or edit the two placeholders to whatever you create.
- **Create a topic's actor** the same way, then point that page's
  `sfp-discussion` at it.

## Layout

```
starter/      pages, Turtle, components, styles — copied per instance
infra/        topology.toml, apply/destroy/doctor, lib/
sites/        four vendored service repos (see sites/README.md)
docs/         architecture and operations
```

The content repository is separate and has **no Netlify footprint**: no
`netlify.toml`, no build, no project. It is pages, Turtle, components and
styles, and the LDP serves them.

## Facts that are load-bearing

- **Origins are identities.** A WebID, an OIDC `iss` and an actor URI are bound
  to their hostname. The `subdomain` values in the topology are the permanent
  names of an instance; renaming one later invalidates logins, ACL entries and
  followers. `*.netlify.app` works, and the deployment stays disposable until a
  custom domain is registered — that step is planned, not built.
- **`OWNER_WEBIDS` is the whole write model.** The LDP verifies any Solid-OIDC
  issuer and gates writes only on that list, with `writeWebIds.length > 0 && …`.
  Empty means anyone with a Solid login can `PUT`. `apply` refuses to run with
  an empty list and `doctor` fails on it.
- **Secrets are generated once and reused.** `JWKS` (idp and ap) and
  `ACTOR_KEY_ENCRYPTION_KEY` (ap) live in `infra/state/<instance>.json`, 0600 and
  git-ignored. Destroying keeps them by default, so a re-apply keeps the same
  keys; `--purge-secrets` when an instance is finished for good.
- **The webhook project is a receiver only.** The Netlify build verifies the
  DPoP token, fetches the config document and returns. It does not dispatch
  handlers, index pages, or renew subscriptions.
- **`ap` cannot be built on this phone.** Edge functions need Deno, which has no
  Android build, so `ap` carries `deploy_via = "proot"` and is built inside the
  Ubuntu container with its own dependency tree. The other three build natively.
- **Base directory, not package directory.** Each project deploys with base set
  to `sites/<key>`, so every vendored `netlify.toml` keeps its relative paths
  untouched. Package directory would require rewriting all of them.

## Tests

```bash
npm test        # TOML reader and plan derivation; never touches the network
```

## Not built yet

- Custom-domain registration as code (`POST /dns_zones` plus records).
- Handler dispatch and subscription renewal for `hooks`.
- A `sync-starter` that copies `starter/` changes into existing content repos
  for review.
