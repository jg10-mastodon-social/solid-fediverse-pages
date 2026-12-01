# specs — what each service implements

Intended conformance, service by service: the specification, the part of it this
code implements, and the part it does not.

Each exclusion is tagged, because the reasons differ:

- **(not required)** — the named specification does not ask for it;
- **(not implemented)** — the specification asks for it and this code does not do it;
- **(out of scope)** — the specification allows it, but it is not this service's job.

The four services are vendored at the commits in `sites/SOURCES.json`. This page
describes the code as shipped, not what upstream may add later.

## Which spec applies to which interaction

```mermaid
flowchart LR
  page(["page"]) -->|1| ldp["ldp"]
  page -->|2| idp["idp"]
  page -->|3| ap["ap"]
  ldp -->|4| repo[("content repo")]
  mastodon(["Mastodon"]) <-->|5| ap
  ap -->|6| ldp
  webhook(["pod webhook"]) -->|7| hooks["hooks"]
  hooks -->|8| ldp
```

1. **page → ldp** — reading and writing it: Solid Protocol, LDP, WAC, HTTP
   conditional requests (and PROV-O/Memento for the history views).
2. **page → idp** — signing in: Solid-OIDC, OpenID Connect, OAuth 2.0, DPoP, dynamic
   client registration, WebFinger.
3. **page → ap** — posting an activity to its actor's outbox: ActivityPub
   client-to-server, behind Solid-OIDC + DPoP.
4. **ldp → content repo** — the GitHub Contents API, which is the storage interface.
5. **ap ↔ Mastodon** — ActivityPub server-to-server, ActivityStreams 2.0, HTTP
   Signatures, WebFinger.
6. **ap → ldp** — Solid Protocol (collections are pod resources) and token
   verification through Solid-OIDC + DPoP.
7. **pod webhook → hooks** — Solid Notifications (`WebhookChannel2023`) for the
   notice; the resources it refers to are accessed with the Solid Protocol. The call
   carries the pod's Solid-OIDC + DPoP token.
8. **hooks → ldp** — Solid Protocol (fetches `settings/webhooks.ttl`) with its own
   WebID.
9. **ldp, ap and hooks → idp** — Solid-OIDC discovery and the JWKS, fetched to verify a
   *user's* token. Not a request path: it happens on first use and is then cached.
10. **ldp → ap, hooks** — the same verification against the services' **own** issuers.
    Each publishes a WebID at `/webid` plus its own discovery document and `jwks.json`,
    and self-issues an `at+jwt` for that WebID when it writes to the pod; the pod
    resolves whichever `iss` the token carries.

Who verifies whom:

```mermaid
flowchart LR
  ldp["ldp"] -->|9| idp["idp"]
  ap["ap"] -->|9| idp
  hooks["hooks"] -->|9| idp
  ldp -->|10| ap
  ldp -->|10| hooks
```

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
| [ActivityPub](https://www.w3.org/TR/activitypub/) — server-to-server | `inbox` `POST` with HTTP-signature verification; delivery to explicit recipients and to followers of public posts; shared inbox; `Follow` answered with a signed `Accept`; `Undo` `Follow` removes a follower | • side effects for `Like`, `Announce`, `Delete` **(not required)** — stored as activities, not acted on<br>• `NodeInfo` **(not required)** — a separate FEP, not part of ActivityPub |
| [ActivityPub](https://www.w3.org/TR/activitypub/) — client-to-server | `outbox` `POST` behind Solid-OIDC; collections read as AS2, the inbox behind a DPoP token | • `uploadMedia` **(not required)** — the specification makes media upload optional |
| [ActivityStreams 2.0](https://www.w3.org/TR/activitystreams-core/) | actor and collections served as AS2 JSON (`application/activity+json`) | — |
| [WebFinger](https://datatracker.ietf.org/doc/html/rfc7033) | `acct:` lookups from the actor registry | — |
| [HTTP Signatures](https://datatracker.ietf.org/doc/html/draft-cavage-http-signatures-12) | `Signature` header with `keyId`, `rsa-sha256` and `(request-target) host date digest content-type`; outgoing requests signed, incoming verified against the actor's published key | — |
| *(no spec)* — ActivityPub leaves authentication to the implementation | this service requires Solid-OIDC + DPoP for the outbox `POST` and the admin endpoint | — |
| [Solid-OIDC](https://solidproject.org/TR/oidc) — as an issuer | a WebID at `/webid`, a discovery document and `jwks.json`, generated at build; a self-issued `at+jwt` for that WebID when it writes to the pod | • signing a user in **(out of scope)** — that is the IdP's job |
| [Solid Protocol](https://solidproject.org/TR/protocol) (storage) | collections are resources on the pod; actor keys and the registry are in Netlify Blobs, outside any spec | — |

## hooks — `solid-webhook-netlify`

| Spec | Implemented here | Not implemented |
| --- | --- | --- |
| [Solid Notifications](https://solidproject.org/TR/notifications-protocol) — `WebhookChannel2023` | the receiver: verifies the DPoP token, fetches the config document from the pod, answers `ok` | • creating the subscription **(out of scope)** — the pod does that<br>• dispatching handlers, indexing, renewing **(out of scope)**<br>• other channel types (`WebSocketChannel`, `StreamingHTTPChannel`) **(not required)** — webhook only |
| Solid-OIDC + DPoP | verifies tokens from whitelisted issuers; publishes its own WebID, discovery and `jwks.json`, and self-issues a token for authenticated fetches to the pod | — |
