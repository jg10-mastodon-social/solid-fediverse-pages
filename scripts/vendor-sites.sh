#!/usr/bin/env bash
# Re-vendor the four service repositories from their upstream HEADs.
#
# Copies over sites/<key>, strips .git, records the commit in sites/SOURCES.json,
# and re-applies the dev-port changes documented in sites/README.md. Run from the
# repo root. Review `git diff sites/` afterwards — this is a deliberate, readable
# snapshot, not a silent update.
set -euo pipefail

cd "$(dirname "$0")/.."

declare -A REPOS=(
  [ldp]=solid-github-netlify
  [idp]=orcid-idp-netlify
  [ap]=solid-activitypub-netlify
  [hooks]=solid-webhook-netlify
)

declare -A PORTS=([ldp]=9990 [idp]=3011 [ap]=9991 [hooks]=9992)

for key in ldp idp ap hooks; do
  repo="jg10-mastodon-social/${REPOS[$key]}"
  work="$(mktemp -d)"
  echo "== $key  $repo"
  git clone -q --depth 1 "https://github.com/${repo}.git" "$work/checkout"
  sha="$(git -C "$work/checkout" rev-parse HEAD)"
  rm -rf "sites/$key"
  cp -a "$work/checkout" "sites/$key"
  rm -rf "sites/$key/.git"
  rm -rf "$work"
  echo "   $sha"

  # dev ports so all four can run together
  case $key in
    ldp) sed -i "s/^  port = 9999$/  port = ${PORTS[$key]}/" "sites/$key/netlify.toml" ;;
    ap)
      sed -i -e 's/localhost:9999/localhost:9991/g' \
             -e 's|WHITELISTED_ISSUERS = "http://localhost:9991"|WHITELISTED_ISSUERS = "http://localhost:3011"|' \
             -e 's|localhost:9998/|localhost:9990/|' \
             -e 's/^  port = 9999$/  port = 9991/' "sites/$key/netlify.toml" ;;
    hooks)
      sed -i -e 's/localhost:9999/localhost:9992/g' \
             -e 's|WHITELISTED_ISSUERS = "http://localhost:9992"|WHITELISTED_ISSUERS = "http://localhost:3011"|' \
             -e 's|WEBHOOK_CONFIG_URL = "http://localhost:9992/webhooks.ttl"|WEBHOOK_CONFIG_URL = "http://localhost:9990/settings/webhooks.ttl"|' \
             -e 's/^  port = 9999$/  port = 9992/' "sites/$key/netlify.toml" ;;
  esac
done

echo
echo "Now update sites/SOURCES.json with the commits printed above, then:"
echo "  git diff --stat sites/ && npm test && node infra/doctor.mjs"
