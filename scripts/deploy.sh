#!/usr/bin/env bash
# Build the Recomp image on THIS machine, copy it to the server, and let Coolify roll it out.
#
#   scripts/deploy.sh            # deploys the current commit (working tree must be clean)
#
# Settings come from .deploy.env (gitignored), for example:
#   DEPLOY_SSH="root@100.x.y.z"                        # server over Tailscale or SSH
#   DEPLOY_SSH_KEY="$HOME/.ssh/deploy_ed25519"
#   COOLIFY_URL="http://100.x.y.z:8000"
#   COOLIFY_TOKEN_FILE="/path/to/coolify-api-token"    # API token with read/write/deploy
#   COOLIFY_APP_UUID="..."
#   SITE_URL="https://recomp.example.com"
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck disable=SC1091
[ -f .deploy.env ] && source .deploy.env
: "${DEPLOY_SSH:?}" "${DEPLOY_SSH_KEY:?}" "${COOLIFY_URL:?}" "${COOLIFY_TOKEN_FILE:?}" "${COOLIFY_APP_UUID:?}" "${SITE_URL:?}"

if [ -n "$(git status --porcelain)" ] && [ "${ALLOW_DIRTY:-0}" != 1 ]; then
  echo "Working tree has uncommitted changes; commit first (or ALLOW_DIRTY=1)." >&2
  exit 1
fi
TAG="$(git rev-parse --short=12 HEAD)"
# Coolify reads docker-compose.prebuilt.yml from GitHub, so the commit should be pushed.
if git fetch -q origin 2>/dev/null && ! git merge-base --is-ancestor HEAD "origin/$(git rev-parse --abbrev-ref HEAD)" 2>/dev/null; then
  echo "! $TAG is not pushed yet; Coolify will use the compose file from GitHub (push first if you changed it)." >&2
fi
SSH=(ssh -i "$DEPLOY_SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 "$DEPLOY_SSH")
TOKEN="$(cat "$COOLIFY_TOKEN_FILE")"
api() { curl -fsS -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' "$@"; }

echo "▶ Building recomp:$TAG locally (SITE_URL=$SITE_URL)"
docker build -q -t "recomp:$TAG" --build-arg RECOMP_BUILD="$TAG" . >/dev/null

if "${SSH[@]}" "docker image inspect recomp:$TAG >/dev/null 2>&1"; then
  echo "▶ Server already has recomp:$TAG"
else
  # Only send the layers the server doesn't have yet (both sides use Docker's containerd image store, which
  # keeps layers by digest). Usually that is just the app (tens of KB), not the 80 MB Node base.
  WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
  docker save "recomp:$TAG" | tar -x -C "$WORK"
  have="$("${SSH[@]}" 'ctr -n moby content ls -q 2>/dev/null' || true)"
  missing=()
  for f in "$WORK"/blobs/sha256/*; do grep -qx "sha256:${f##*/}" <<<"$have" || missing+=("blobs/sha256/${f##*/}"); done
  echo "▶ Copying recomp:$TAG to the server ($(cd "$WORK" && du -cb index.json "${missing[@]}" | tail -1 | awk '{if ($1 < 1e6) printf "%.0f KB", $1/1e3; else printf "%.1f MB", $1/1e6}') of new layers)"
  if ! (cd "$WORK" && tar -c index.json manifest.json oci-layout "${missing[@]}") | gzip -1 | "${SSH[@]}" 'gunzip | docker load' | tail -1; then
    echo "▶ That didn't load; sending the whole image instead ($(du -sb "$WORK" | awk '{printf "%.0f MB", $1/1e6}'))"
    (cd "$WORK" && tar -c .) | gzip -1 | "${SSH[@]}" 'gunzip | docker load' | tail -1
  fi
fi

echo "▶ Pointing Coolify at $TAG and deploying"
api -X PATCH "$COOLIFY_URL/api/v1/applications/$COOLIFY_APP_UUID/envs" -d "{\"key\":\"RECOMP_IMAGE_TAG\",\"value\":\"$TAG\"}" >/dev/null
DEPLOYMENT="$(api -X POST "$COOLIFY_URL/api/v1/deploy" -d "{\"uuid\":\"$COOLIFY_APP_UUID\"}" |
  node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{console.log(JSON.parse(s).deployments[0].deployment_uuid)}catch{console.log("")}})')"
[ -n "$DEPLOYMENT" ] || { echo "✗ Coolify did not start a deployment." >&2; exit 1; }

# Follow Coolify's deployment; stop at once when it fails. (Coolify's API has no logs: link to them.)
field() { node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{console.log(JSON.parse(s)[process.argv[1]]??"")}catch{console.log("")}})' "$1"; }
status=""
for _ in $(seq 1 90); do
  info="$(api "$COOLIFY_URL/api/v1/deployments/$DEPLOYMENT" || true)"
  status="$(field status <<<"$info")"
  case "$status" in
    finished) break ;;
    failed|cancelled*)
      echo "✗ Coolify deployment $status. Log: $COOLIFY_URL$(field deployment_url <<<"$info")" >&2
      exit 1 ;;
  esac
  sleep 5
done
[ "$status" = finished ] || { echo "✗ Coolify deployment still '$status' after 7.5 minutes: $COOLIFY_URL$(field deployment_url <<<"$info")" >&2; exit 1; }

HOST="${SITE_URL#https://}"; HOST="${HOST#http://}"; HOST="${HOST%%/*}"
echo "▶ Coolify finished; checking that the site answers as build $TAG"
for _ in $(seq 1 24); do
  # Ask the server's own proxy (Host header), so the check doesn't depend on DNS or Cloudflare's cache.
  # Spaces and newlines are removed first, so the JSON's formatting doesn't matter.
  if "${SSH[@]}" "curl -fsS -m 5 -H 'Host: $HOST' http://127.0.0.1/api/health" 2>/dev/null | tr -d ' \n' | grep -q "\"build\":\"$TAG\""; then
    echo "✓ Deployed build $TAG → $SITE_URL"
    # Keep the 3 newest recomp images on the server.
    "${SSH[@]}" "docker images recomp --format '{{.Tag}} {{.CreatedAt}}' | sort -k2 -r | tail -n +4 | awk '{print \"recomp:\"\$1}' | xargs -r docker rmi >/dev/null 2>&1 || true"
    exit 0
  fi
  sleep 5
done
echo "✗ Coolify finished, but $SITE_URL/api/health does not report build $TAG after 2 minutes." >&2
exit 1
