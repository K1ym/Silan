#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "${script_dir}/../.." && pwd)"
dist_dir="${repo_root}/apps/web/dist"

stage_only=false
skip_build=false

for arg in "$@"; do
  case "$arg" in
    --stage-only)
      stage_only=true
      ;;
    --skip-build)
      skip_build=true
      ;;
    *)
      echo "Unknown option: $arg (expected --stage-only or --skip-build)" >&2
      exit 1
      ;;
  esac
done

cd "$repo_root"

# Load non-secret build defaults from repo-root .env / .env.local without
# overriding variables already exported by CI or the caller shell.
load_env_file() {
  local file="$1"
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    if [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      local key="${BASH_REMATCH[1]}"
      local val="${BASH_REMATCH[2]}"
      if [[ "$val" =~ ^\"(.*)\"$ || "$val" =~ ^\'(.*)\'$ ]]; then
        val="${BASH_REMATCH[1]}"
      fi
      if [[ -z "${!key:-}" ]]; then
        export "$key=$val"
      fi
    fi
  done < "$file"
}

load_env_file "${repo_root}/.env.local"
load_env_file "${repo_root}/.env"

export T3CODE_CLERK_PUBLISHABLE_KEY="${T3CODE_CLERK_PUBLISHABLE_KEY:-${VITE_CLERK_PUBLISHABLE_KEY:-}}"
export T3CODE_CLERK_JWT_TEMPLATE="${T3CODE_CLERK_JWT_TEMPLATE:-${VITE_CLERK_JWT_TEMPLATE:-silan-relay}}"
export T3CODE_CLERK_CLI_OAUTH_CLIENT_ID="${T3CODE_CLERK_CLI_OAUTH_CLIENT_ID:-${VITE_CLERK_CLI_OAUTH_CLIENT_ID:-}}"
export T3CODE_RELAY_URL="${T3CODE_RELAY_URL:-${VITE_T3CODE_RELAY_URL:-}}"
export VITE_HOSTED_APP_URL="${VITE_HOSTED_APP_URL:-${T3CODE_HOSTED_APP_URL:-https://app.silan.io}}"
export VITE_HOSTED_APP_CHANNEL="latest"
export T3CODE_WEB_SOURCEMAP="${T3CODE_WEB_SOURCEMAP:-false}"

missing=()
[[ -z "${T3CODE_CLERK_PUBLISHABLE_KEY}" ]] && missing+=("T3CODE_CLERK_PUBLISHABLE_KEY")
[[ -z "${T3CODE_CLERK_JWT_TEMPLATE}" ]] && missing+=("T3CODE_CLERK_JWT_TEMPLATE")
[[ -z "${T3CODE_RELAY_URL}" ]] && missing+=("T3CODE_RELAY_URL")
if (( ${#missing[@]} > 0 )); then
  echo "Missing required hosted web build variables: ${missing[*]}" >&2
  exit 1
fi

if [[ -z "${T3CODE_CLERK_CLI_OAUTH_CLIENT_ID}" ]]; then
  echo "Warning: T3CODE_CLERK_CLI_OAUTH_CLIENT_ID is unset; /connect CLI browser auth will be disabled." >&2
fi

if [[ "$skip_build" != "true" ]]; then
  # Clear single-origin dev overrides so the hosted bundle never bakes localhost.
  unset VITE_HTTP_URL VITE_WS_URL T3CODE_SINGLE_ORIGIN_DEV T3CODE_BUILT_DEV
  vp run --filter @t3tools/web build
fi

if [[ ! -f "${dist_dir}/index.html" ]]; then
  echo "Expected built web bundle at ${dist_dir}/index.html" >&2
  exit 1
fi

rm -rf "${dist_dir}/.vite"
cp "${script_dir}/_headers" "${dist_dir}/_headers"

if [[ "$stage_only" == "true" ]]; then
  echo "Staged hosted web assets at ${dist_dir}"
  exit 0
fi

if [[ -z "${CLOUDFLARE_ACCOUNT_ID:-}" || -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  echo "Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN for Cloudflare deploy." >&2
  exit 1
fi

npx --yes wrangler@4 deploy --config "${script_dir}/wrangler.jsonc"
