# Architecture

## Four origins, one storage

| Origin | Project | What it is | Depends on |
|---|---|---|---|
| `…-id` | `sites/idp` | Solid-OIDC issuer backed by ORCID | ORCID credentials |
| `…-pod` | `sites/ldp` | Solid LDP over the content repository; serves pages and Turtle | content repo |
| `…-social` | `sites/ap` | ActivityPub actor, outbox, inbox; actor keys in Netlify Blobs | idp (issuers), ldp (storage) |
| `…-hooks` | `sites/hooks` | WebhookChannel2023 receiver | idp (issuers), ldp (config doc) |

The dependency order is a DAG, which is what makes `apply`'s three passes
possible: create all four unlinked, resolve origins, write environment, then
link the repo.

## Why there is no static site project

A page's Turtle must be readable relative to the page (`index.ttl`), and writes
must land where reads happen. One origin gives both for free. A separate static
project would introduce a second origin, and the page would then read a
published copy while editing a different host — the drift that makes "publish"
ambiguous.

The LDP already serves HTML: its router prefers `<page>/index.html` when the
request's `Accept` prefers HTML, serves the Turtle otherwise, and returns an
`ldp:BasicContainer` listing for containers. `flowcoop.eu` is the proof that
this shape is the intended one, not a workaround.

The cost is honest: every request is a function invocation behind a 60-second
CDN cache. A pushed change appears within a minute; page views cost more than
static hosting.

## Request flow

**A page.** `GET /topics/water/` → LDP router → GitHub contents API → HTML,
with `Link: <…/.acl>; rel="acl"`, `Vary: Accept`, and an ETag equal to the Git
blob SHA. `GET /topics/water/index.ttl` with `text/turtle` returns the metadata
document of the same URL space.

**Discussion.** The page renders `<sfp-discussion actor=… outbox=…>`, which
fetches the actor's outbox from the ActivityPub origin, walks `first`/`next` a
bounded number of pages, and renders Note content as text (never HTML — it comes
from other servers). Replies are stored by `ap` in the LDP, so the conversation
is pod data, not a table in the repo.

**Editing.** A Solid app writes to the LDP, which writes to a `<page>-draft`
branch in the content repository. Merging publishes. The editorial workflow is
the same for HTML and Turtle, because both are just files in the repo.

**Identity.** `idp` mints a DPoP-bound ID token whose `webid` claim resolves to
`<idp>/profile/<orcid>#me`. `ldp` accepts tokens from any issuer and authorises
on `OWNER_WEBIDS`. That is why the allowlist, not the issuer, is the security
boundary.

## Shell and content

`starter/` is a content repository, complete in itself: pages, Turtle, the
discussion component, styles, a webhook config document. Copying it and editing
it is the whole instantiation step. There is no build and no runtime dependency
on this repository — improving `starter/` does not change an existing instance
(deliberate; a `sync-starter` that produces a reviewable diff is future work).

Prose lives in the HTML; the Turtle carries identity, links and the fediverse
binding; listings and discussion are read from data. That split keeps a page
readable if a PodOS element fails to upgrade, which matters when the elements
are pinned third-party code.

## State

`infra/state/<instance>.json` holds project ids, resolved origins and generated
secrets. It is the only thing that makes teardown safe: `destroy` deletes
recorded ids and nothing else, so a project created by hand in the dashboard is
never touched. Deterministic subdomains mean destroy → apply reproduces the same
origins, and retained secrets mean it reproduces the same keys.
