# specs — what each service implements

Intended conformance, service by service: the specification, the part of it this
code implements, and the part it does not.

Each exclusion is tagged, because the reasons differ:

- **(not required)** — the named specification does not ask for it;
- **(not implemented)** — the specification asks for it and this code does not do it;
- **(out of scope)** — the specification allows it, but it is not this service's job.

The four services are vendored at the commits in `sites/SOURCES.json`. This page
describes the code as shipped, not what upstream may add later.

## ldp — `solid-github-netlify`

| Spec | Implemented here | Not implemented |
| --- | --- | --- |
| [Solid Protocol](https://solidproject.org/TR/protocol) | resource and container reads; writes committed to a `<page>-draft` branch; N3 Patch; WAC checks before a write | • container `POST` (405) **(not implemented)**<br>• `where` clauses, blank nodes and variables in a patch (422) **(not implemented)**<br>• SPARQL Update **(not required)** — the only patch dialect is Solid's N3 `InsertDeletePatch` |
| [LDP](https://www.w3.org/TR/ldp/) | `ldp:BasicContainer`, `ldp:Resource` and `ldp:contains` in container listings | • `ldp:DirectContainer`, `ldp:IndirectContainer` **(not required)** — §5.2.1.4 has a server advertise the container types it supports; this one serves `BasicContainer` |
| [WAC](https://solidproject.org/TR/wac) | a policy store seeded once from `OWNER_WEBIDS`; `acl:accessTo` and `acl:default` inheritance per path; `WAC-Allow` on reads; ACL documents via `PUT /.acl`; owner override for ACL writes | — |
| [Solid-OIDC](https://solidproject.org/TR/oidc) + [DPoP](https://datatracker.ietf.org/doc/html/rfc9449) | verifies DPoP-bound tokens from any issuer; a proof on every write; `WAC-Allow` varies per agent, so responses are `private` | • token issuance **(out of scope)** — tokens come from an IdP |
| HTTP conditional requests | `ETag`, `If-None-Match` → 304, `If-Match` → 412, `If-None-Match: *` create-only | — |
| [PROV-O](https://www.w3.org/TR/prov-o/) + [Memento](https://datatracker.ietf.org/doc/html/rfc7089) | `prov:wasGeneratedBy` and a memento link on page roots; `/<page>/history/…` | • Memento TimeGate and TimeMap **(not required)** |

## idp — `orcid-idp-netlify`

| Spec | Implemented here | Not implemented |
| --- | --- | --- |
| [Solid-OIDC v0.1.0](https://solidproject.org/TR/oidc) + [DPoP](https://datatracker.ietf.org/doc/html/rfc9449) | discovery; a DPoP-bound ID Token with a `webid` claim; a proof required at `/token`, the token bound to the proof key; profiles at `/profile/<orcid>#me` naming this issuer; client identifier documents | • session management (`end_session_endpoint`) **(not required)** |
| OpenID Connect (subset) | discovery; authorization code with PKCE (S256); token endpoint; JWKS; `id_token` | • `userinfo` **(not required)**<br>• implicit and hybrid flows **(not required)** |
| OAuth 2.0 | authorization code; refresh token | • device and client-credentials grants **(not required)** |
| [Dynamic client registration](https://datatracker.ietf.org/doc/html/rfc7591) | `POST /register`; public clients only — the response carries a `client_id` and no secret | • secret-holding clients **(not required)**<br>• registration management (rotate, delete) **(not required)** |
| [WebFinger](https://datatracker.ietf.org/doc/html/rfc7033) | `/.well-known/webfinger` resolves `acct:<orcid>@<issuer host>` and `/profile/<orcid>` URLs to a JRD | — |
| ORCID OAuth 2.0 (upstream) | authorization-code exchange with the ORCID client; `ORCID_ISSUER` selects production or sandbox | — |

## ap — `solid-activitypub-netlify`

| Spec | Implemented here | Not implemented |
| --- | --- | --- |
| [ActivityPub](https://www.w3.org/TR/activitypub/) | actor, inbox, outbox, followers, following, shared inbox; `Follow` answered with a signed `Accept`; `Undo` `Follow` removes a follower | • client-to-server beyond `POST` to the outbox **(not required)** — no C2S discovery, inbox read API or following management for clients<br>• side effects for `Like`, `Announce`, `Delete` **(not required)** — stored as activities, not acted on<br>• `NodeInfo` **(not required)** — a separate FEP, not part of ActivityPub |
| [ActivityStreams 2.0](https://www.w3.org/TR/activitystreams-core/) | actor and collections served as AS2 JSON (`application/activity+json`) | — |
| [WebFinger](https://datatracker.ietf.org/doc/html/rfc7033) | `acct:` lookups from the actor registry | — |
| [HTTP Signatures](https://datatracker.ietf.org/doc/html/draft-cavage-http-signatures-12) | `Signature` header with `keyId`, `rsa-sha256` and `(request-target) host date digest content-type`; outgoing requests signed, incoming verified against the actor's published key | — |
| *(no spec)* — ActivityPub leaves authentication to the implementation | this service requires Solid-OIDC + DPoP for the outbox `POST` and the admin endpoint | — |
| [Solid Protocol](https://solidproject.org/TR/protocol) (storage) | collections are resources on the pod; actor keys and the registry are in Netlify Blobs, outside any spec | — |

## hooks — `solid-webhook-netlify`

| Spec | Implemented here | Not implemented |
| --- | --- | --- |
| [Solid Notifications](https://solidproject.org/TR/notifications-protocol) — `WebhookChannel2023` | the receiver: verifies the DPoP token, fetches the config document from the pod, answers `ok` | • creating the subscription **(out of scope)** — the pod does that<br>• dispatching handlers, indexing, renewing **(out of scope)**<br>• other channel types (`WebSocketChannel`, `StreamingHTTPChannel`) **(not required)** — webhook only |
| Solid-OIDC + DPoP | tokens from whitelisted issuers; its own WebID for authenticated fetches to the pod | — |
