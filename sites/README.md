# sites/

Four vendored snapshots, each a deployable Netlify project. They are upstream
repositories copied at the commits in `SOURCES.json`, with their `.git`
directories removed — this repo is one checkout, not four submodules, so a
change spanning a service and the infrastructure that configures it is one
commit.

## What was changed after copying

Only the `[dev]` port numbers, so the four can run at once:

| site | dev port | note |
|---|---|---|
| `ldp` | 9990 | was 9999 |
| `ap` | 9991 | was 9999; `SOLID_STORAGE_BASE_URL` now points at 9990 |
| `hooks` | 9992 | was 9999; config URL now ``http://localhost:9990/settings/webhooks.ttl`` |
| `idp` | 3011 | unchanged |

In `ap` and `hooks`, `WHITELISTED_ISSUERS` in `[context.dev.environment]` points
at the IdP's dev port (3011) rather than at itself, which is what the deployed
instances do.

Two small changes, both in `idp`. The authorization code's lifetime is read from
`CODE_TTL_SECONDS` (default 300 s) instead of the hardcoded 60 s in
`src/handlers/callback.ts`: a minute is shorter than a slow client exchange, and
shorter than someone copying the redirect URL to finish a test by hand.

One addition, in `idp`: `public/index.html` is a landing page for the issuer's
origin. Without it `/` is a Netlify 404, which is where a login test lands (its
redirect URI is the IdP's root, since nothing else is deployed to receive a code),
and a 404 there reads as a broken callback rather than a finished login. It is a
local addition, not upstream. A test fixture in `ldp` also named the upstream
author's pod (`pod.<name>.id.au`); it is `pod.example` here, because a repository
that is published should not carry someone's name as a test constant. That is the
one edit to a vendored test file. Its `.gitignore` changed from `public/` to
`public/*` with `!public/index.html`, because the vendored rule excluded the whole
directory and a landing page that is not tracked would vanish on a fresh clone.

Nothing else is modified. Resist editing these directories: a change here is
either an upstream contribution or a fork, and either way it should be visible
as a diff against the recorded commit.

## How the base directory is used

Each project is deployed with Netlify's **base directory** set to its folder
(`sites/ldp`, `sites/idp`, …) and the base left as the repo root. That is why
every `netlify.toml` in here still says `publish = "public"` and
`directory = "netlify/functions"` — those paths resolve against the base
directory. The alternative (package directory) needs every path rewritten to be
repo-root relative for no gain here.

## Re-vendoring

```bash
scripts/vendor-sites.sh            # clone each at HEAD, strip .git, record SHAs
```

Then re-apply the port changes above, and run `node infra/doctor.mjs`.
