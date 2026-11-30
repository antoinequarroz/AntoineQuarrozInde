#!/usr/bin/env bash
set -Eeuo pipefail

readonly container_name="antoinequarroz-web"
readonly image_name="antoinequarroz-web"
readonly candidate_tag="candidate"
readonly previous_tag="previous"
readonly max_health_attempts=45

validate_caddy_config() {
  docker compose run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
}

reload_caddy_config() {
  local attempt

  # Git may replace the bind-mounted Caddyfile inode during checkout. Recreate
  # the container so it mounts the release file before asking Caddy to reload.
  docker compose up -d --no-deps --force-recreate caddy

  # Container startup and the admin API do not become ready atomically. Retry
  # the reload briefly instead of rolling back an otherwise healthy release.
  for ((attempt = 1; attempt <= 15; attempt += 1)); do
    if docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile; then
      return 0
    fi
    sleep 1
  done

  echo "Caddy did not accept its configuration after recreation." >&2
  return 1
}

wait_for_health() {
  local attempt status

  for ((attempt = 1; attempt <= max_health_attempts; attempt += 1)); do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$container_name" 2>/dev/null || true)"

    case "$status" in
      healthy)
        return 0
        ;;
      unhealthy)
        echo "The web container became unhealthy." >&2
        return 1
        ;;
    esac

    sleep 2
  done

  echo "The web container did not become healthy in time." >&2
  return 1
}

install_next_ci_deploy_command() {
  local source target target_dir temporary
  source="$PWD/scripts/ops/deploy-from-ci.sh"
  target="${AQ_CI_DEPLOY_COMMAND:-$HOME/.local/bin/antoinequarroz-ci-deploy}"
  target_dir="$(dirname "$target")"

  install -d -m 700 "$target_dir"
  temporary="$(mktemp "$target_dir/.antoinequarroz-ci-deploy.XXXXXX")"
  if ! install -m 700 "$source" "$temporary" || ! mv -f "$temporary" "$target"; then
    rm -f "$temporary"
    echo "The next CI deployment command could not be installed atomically." >&2
    return 1
  fi
}

install_hermes_tokens_from_stdin() {
  local read_token publish_token

  # The forced SSH command deliberately permits only the existing deployment
  # command. CI therefore supplies the runtime-only secret on stdin, never in
  # the command line, Git checkout, image, or logs. Manual deployments with no
  # stdin keep the existing value unchanged.
  if [[ -t 0 ]]; then
    return 0
  fi
  IFS= read -r read_token || true
  IFS= read -r publish_token || true
  if [[ -z "$read_token" && -z "$publish_token" ]]; then
    return 0
  fi

  (
    local read_token_file publish_token_file
    read_token_file="$(mktemp)"
    publish_token_file="$(mktemp)"
    trap 'rm -f -- "$read_token_file" "$publish_token_file"' EXIT
    chmod 600 "$read_token_file" "$publish_token_file"
    printf '%s' "$read_token" > "$read_token_file"
    printf '%s' "$publish_token" > "$publish_token_file"
    bash scripts/ops/install-hermes-read-token.sh "$PWD/.env" "$read_token_file"
    bash scripts/ops/install-hermes-publish-token.sh "$PWD/.env" "$publish_token_file"
  )
  read_token=''
  publish_token=''
}

install_hermes_tokens_from_stdin

# Fail before building or recreating any container when the private runtime
# configuration is incomplete. This keeps the currently healthy release live
# and makes the missing variable explicit in the CI log.
bash scripts/ops/validate-production-env.sh "$PWD/.env"

# Source maps need a narrowly scoped PostHog key while the image is built.
# BuildKit mounts it for this one RUN instruction, so it is never copied into
# the image, committed tree, Docker history, or application runtime.
posthog_source_map_secret="$(mktemp)"
trap 'rm -f "$posthog_source_map_secret"' EXIT
chmod 600 "$posthog_source_map_secret"
sed -n 's/^POSTHOG_SOURCE_MAP_API_KEY=//p' "$PWD/.env" | head -n 1 > "$posthog_source_map_secret"
if ! grep -q '^phx_' "$posthog_source_map_secret"; then
  echo "POSTHOG_SOURCE_MAP_API_KEY is missing or invalid." >&2
  exit 1
fi

# Clé secrète du projet Orbi pour ses source maps : facultative. Absente, le
# build continue sans envoyer les source maps à Orbi.
orbi_source_map_secret="$(mktemp)"
trap 'rm -f "$posthog_source_map_secret" "$orbi_source_map_secret"' EXIT
chmod 600 "$orbi_source_map_secret"
sed -n 's/^ORBI_SOURCE_MAP_SECRET=//p' "$PWD/.env" | head -n 1 > "$orbi_source_map_secret"

previous_image="$(docker inspect --format '{{.Image}}' "$container_name" 2>/dev/null || true)"
if [[ -n "$previous_image" ]]; then
  docker image tag "$previous_image" "$image_name:$previous_tag"
fi

rollback() {
  local exit_code=$?
  trap - ERR

  echo "Deployment failed; starting automatic rollback." >&2
  if [[ -z "$previous_image" ]]; then
    echo "No previous image is available for rollback." >&2
    exit "$exit_code"
  fi

  export APP_IMAGE_TAG="$previous_tag"
  if docker compose up -d --no-build web && wait_for_health; then
    echo "Rollback completed: the previous image is healthy." >&2
  else
    echo "Rollback failed: manual intervention is required." >&2
  fi

  exit "$exit_code"
}

export APP_VERSION="$(git rev-parse HEAD)"
export APP_BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export APP_IMAGE_TAG="$candidate_tag"

validate_caddy_config

trap rollback ERR
# Feed Docker the committed tree itself. This makes the image independent from
# ignored files (including .env) and any other filesystem state on the VPS.
# Docker still invalidates source-dependent layers from the exact archive while
# reusing the pinned dependency layer; this keeps deploys bounded on the VPS.
git archive --format=tar HEAD \
  | docker build \
      --pull \
      --build-arg "APP_VERSION=$APP_VERSION" \
      --build-arg "APP_BUILD_TIME=$APP_BUILD_TIME" \
      --build-arg "POSTHOG_PROJECT_ID=281423" \
      --build-arg "POSTHOG_HOST=https://eu.posthog.com" \
      --secret "id=posthog_source_map_api_key,src=$posthog_source_map_secret" \
      --secret "id=orbi_source_map_secret,src=$orbi_source_map_secret" \
      --tag "$image_name:$candidate_tag" \
      -
docker compose up -d --no-build --remove-orphans
wait_for_health
reload_caddy_config

# The VPS deliberately keeps the application runtime inside Docker. Make the
# candidate image's Node binary available to the post-deploy proof scripts
# without installing a second runtime on the host.
if ! command -v node >/dev/null 2>&1; then
  export PATH="$PWD/scripts/ops/node-proof-bin:$PATH"
fi

bash scripts/ops/verify-seo-release.sh "$APP_VERSION" https://www.antoinequarroz.ch https://antoinequarroz.ch
docker compose ps
install_next_ci_deploy_command
trap - ERR

echo "DEPLOYED_VERSION=$APP_VERSION"
echo "DEPLOYED_AT=$APP_BUILD_TIME"
