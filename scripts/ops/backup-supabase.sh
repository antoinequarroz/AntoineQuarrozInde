#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="${1:-$(pwd)}"
ENV_FILE="$PROJECT_DIR/.env"
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/antoinequarroz}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

read_env() {
  local key="$1"
  local value
  value="$(sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1)"
  value="${value%\"}"
  value="${value#\"}"
  printf '%s' "$value"
}

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing environment file: $ENV_FILE" >&2
  exit 1
fi

SUPABASE_URL="$(read_env SUPABASE_URL)"
SERVICE_KEY="$(read_env SUPABASE_SERVICE_ROLE_KEY)"
if [[ -z "$SUPABASE_URL" || -z "$SERVICE_KEY" ]]; then
  echo "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing" >&2
  exit 1
fi

install -d -m 700 "$BACKUP_ROOT"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK_DIR="$(mktemp -d "$BACKUP_ROOT/.aq-backup-${STAMP}-XXXX")"
ARCHIVE="$BACKUP_ROOT/aq-supabase-${STAMP}.tar.gz"
trap 'rm -rf "$WORK_DIR"' EXIT

TABLES=(
  organizations organization_memberships clients projects tasks appointments
  quotes quote_items invoices invoice_items invoice_payments articles reviews contact_messages newsletter_subscriptions
  marketing_events audit_logs admin_saved_views application_errors payment_checkout_sessions
  project_milestones project_time_entries project_notes project_deliverables
  recurring_invoice_profiles recurring_invoice_runs
)
REST_PAGE_SIZE="${BACKUP_REST_PAGE_SIZE:-1000}"

if [[ ! "$REST_PAGE_SIZE" =~ ^[1-9][0-9]*$ ]]; then
  echo "BACKUP_REST_PAGE_SIZE must be a positive integer" >&2
  exit 1
fi

for table in "${TABLES[@]}"; do
  table_output="$WORK_DIR/$table.json"
  printf '[]' > "$table_output"
  expected_rows=''
  returned_rows=0

  while [[ -z "$expected_rows" || "$returned_rows" -lt "$expected_rows" ]]; do
    headers="$WORK_DIR/$table-$returned_rows.headers"
    page_output="$WORK_DIR/$table-$returned_rows.page.json"
    curl --fail --silent --show-error \
      "$SUPABASE_URL/rest/v1/$table?select=*&order=id.asc&limit=$REST_PAGE_SIZE&offset=$returned_rows" \
      -H "apikey: $SERVICE_KEY" \
      -H "Authorization: Bearer $SERVICE_KEY" \
      -H "Accept: application/json" \
      -H "Prefer: count=exact" \
      -D "$headers" \
      > "$page_output"

    page_rows="$(jq 'length' "$page_output")"
    page_total="$(awk 'tolower($0) ~ /^content-range:/ { sub(/\r$/, ""); sub(/^.*\//, ""); print; exit }' "$headers")"
    if [[ ! "$page_total" =~ ^[0-9]+$ ]]; then
      echo "Missing exact row count for $table" >&2
      exit 1
    fi
    if [[ -n "$expected_rows" && "$page_total" -ne "$expected_rows" ]]; then
      echo "Row count changed while backing up $table: expected $expected_rows, now $page_total" >&2
      exit 1
    fi
    expected_rows="$page_total"
    if [[ "$page_rows" -eq 0 && "$returned_rows" -lt "$expected_rows" ]]; then
      echo "Pagination stopped early for $table after $returned_rows of $expected_rows rows" >&2
      exit 1
    fi

    jq -s '.[0] + .[1]' "$table_output" "$page_output" > "$table_output.next"
    mv "$table_output.next" "$table_output"
    returned_rows=$((returned_rows + page_rows))
    rm -f "$headers" "$page_output"
  done

  if [[ ! "$expected_rows" =~ ^[0-9]+$ || "$returned_rows" -ne "$expected_rows" ]]; then
    echo "Incomplete backup for $table: received $returned_rows of ${expected_rows:-unknown} rows" >&2
    exit 1
  fi
done

# Supabase Auth inventory for disaster recovery planning. Password hashes,
# sessions and tokens are intentionally never exported.
printf '[]' > "$WORK_DIR/auth-users.json"
page=1
while true; do
  auth_page="$WORK_DIR/auth-page-$page.json"
  curl --fail --silent --show-error "$SUPABASE_URL/auth/v1/admin/users?page=$page&per_page=1000" \
    -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" > "$auth_page"
  count="$(jq '.users | length' "$auth_page")"
  jq -s '.[0] + (.[1].users | map({id,email,created_at,updated_at,last_sign_in_at,app_metadata}))' "$WORK_DIR/auth-users.json" "$auth_page" > "$WORK_DIR/auth-users.next.json"
  mv "$WORK_DIR/auth-users.next.json" "$WORK_DIR/auth-users.json"
  rm -f "$auth_page"
  (( count == 1000 )) || break
  page=$((page + 1))
done

mkdir -p "$WORK_DIR/storage/media/uploads"
curl --fail --silent --show-error \
  "$SUPABASE_URL/storage/v1/object/list/media" \
  -X POST \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  --data '{"prefix":"uploads","limit":10000,"offset":0,"sortBy":{"column":"name","order":"asc"}}' \
  > "$WORK_DIR/storage/media-index.json"

jq -r '.[] | select(.metadata != null) | .name' "$WORK_DIR/storage/media-index.json" | while IFS= read -r name; do
  [[ -z "$name" ]] && continue
  curl --fail --silent --show-error \
    "$SUPABASE_URL/storage/v1/object/authenticated/media/uploads/$name" \
    -H "apikey: $SERVICE_KEY" \
    -H "Authorization: Bearer $SERVICE_KEY" \
    -o "$WORK_DIR/storage/media/uploads/$name"
done

GIT_REVISION="$(git -c safe.directory="$PROJECT_DIR" -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || printf 'unknown')"
TABLE_ROWS='{}'
for table in "${TABLES[@]}"; do
  row_count="$(jq 'length' "$WORK_DIR/$table.json")"
  TABLE_ROWS="$(jq -c --arg table "$table" --argjson count "$row_count" '. + {($table): $count}' <<<"$TABLE_ROWS")"
done
AUTH_USERS="$(jq 'length' "$WORK_DIR/auth-users.json")"
STORAGE_OBJECTS="$(jq '[.[] | select(.metadata != null)] | length' "$WORK_DIR/storage/media-index.json")"
jq -n \
  --arg created_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg git_revision "$GIT_REVISION" \
  --argjson table_rows "$TABLE_ROWS" \
  --argjson auth_users "$AUTH_USERS" \
  --argjson storage_objects "$STORAGE_OBJECTS" \
  '{created_at:$created_at,git_revision:$git_revision,format:3,tables:($table_rows|length),table_rows:$table_rows,auth_inventory:true,auth_users:$auth_users,storage_objects:$storage_objects}' \
  > "$WORK_DIR/manifest.json"

tar -C "$WORK_DIR" -czf "$ARCHIVE" .
chmod 600 "$ARCHIVE"
"$PROJECT_DIR/scripts/ops/verify-backup.sh" "$ARCHIVE"
(cd "$BACKUP_ROOT" && sha256sum "$(basename "$ARCHIVE")") > "$ARCHIVE.sha256"
chmod 600 "$ARCHIVE.sha256"

# Keep an off-VPS copy in a private Supabase Storage bucket.
curl --silent --show-error \
  "$SUPABASE_URL/storage/v1/bucket" \
  -X POST \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  --data '{"id":"backups","name":"backups","public":false}' \
  >/dev/null || true

curl --fail --silent --show-error \
  "$SUPABASE_URL/storage/v1/object/backups/database/$(basename "$ARCHIVE")" \
  -X POST \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/gzip" \
  -H "x-upsert: true" \
  --data-binary "@$ARCHIVE" \
  >/dev/null

curl --fail --silent --show-error \
  "$SUPABASE_URL/storage/v1/object/backups/database/$(basename "$ARCHIVE.sha256")" \
  -X POST \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: text/plain" \
  -H "x-upsert: true" \
  --data-binary "@$ARCHIVE.sha256" \
  >/dev/null

# Optional independent copy: encrypted locally before it leaves the VPS, then
# sent to any rclone-compatible provider (Cloudflare R2, S3, Backblaze B2...).
OFFSITE_REMOTE="$(read_env OFFSITE_RCLONE_REMOTE)"
AGE_RECIPIENT="$(read_env OFFSITE_AGE_RECIPIENT)"
if [[ -n "$OFFSITE_REMOTE" || -n "$AGE_RECIPIENT" ]]; then
  if [[ -z "$OFFSITE_REMOTE" || -z "$AGE_RECIPIENT" ]]; then
    echo "Both OFFSITE_RCLONE_REMOTE and OFFSITE_AGE_RECIPIENT are required" >&2
    exit 1
  fi
  command -v age >/dev/null || { echo "age is required for offsite encryption" >&2; exit 1; }
  command -v rclone >/dev/null || { echo "rclone is required for offsite backups" >&2; exit 1; }

  ENCRYPTED="$WORK_DIR/$(basename "$ARCHIVE").age"
  # OFFSITE_AGE_RECIPIENT may list several public keys separated by spaces or commas.
  AGE_ARGS=()
  for recipient in ${AGE_RECIPIENT//,/ }; do AGE_ARGS+=(--recipient "$recipient"); done
  age "${AGE_ARGS[@]}" --output "$ENCRYPTED" "$ARCHIVE"
  (cd "$(dirname "$ENCRYPTED")" && sha256sum "$(basename "$ENCRYPTED")") > "$ENCRYPTED.sha256"
  rclone copyto "$ENCRYPTED" "${OFFSITE_REMOTE%/}/$(basename "$ENCRYPTED")" --immutable
  rclone copyto "$ENCRYPTED.sha256" "${OFFSITE_REMOTE%/}/$(basename "$ENCRYPTED.sha256")" --immutable
  OFFSITE_KEEP_DAYS="$(read_env OFFSITE_KEEP_DAYS)"
  OFFSITE_KEEP_DAYS="${OFFSITE_KEEP_DAYS:-30}"
  rclone delete "$OFFSITE_REMOTE" \
    --min-age "${OFFSITE_KEEP_DAYS}d" \
    --include 'aq-supabase-*.tar.gz.age' \
    --include 'aq-supabase-*.tar.gz.age.sha256'
  date -u +%s > "$BACKUP_ROOT/.last-offsite-backup"
  chmod 600 "$BACKUP_ROOT/.last-offsite-backup"
fi

find "$BACKUP_ROOT" -maxdepth 1 -type f -name 'aq-supabase-*.tar.gz' -mtime "+$KEEP_DAYS" -delete
find "$BACKUP_ROOT" -maxdepth 1 -type f -name 'aq-supabase-*.tar.gz.sha256' -mtime "+$KEEP_DAYS" -delete

REMOTE_CUTOFF="$(date -u -d "$KEEP_DAYS days ago" +%Y-%m-%dT%H:%M:%SZ)"
REMOTE_INDEX="$WORK_DIR/remote-backups.json"
curl --fail --silent --show-error \
  "$SUPABASE_URL/storage/v1/object/list/backups" \
  -X POST \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  --data '{"prefix":"database","limit":1000,"offset":0,"sortBy":{"column":"created_at","order":"asc"}}' \
  > "$REMOTE_INDEX"

jq -r --arg cutoff "$REMOTE_CUTOFF" '.[] | select(.created_at < $cutoff) | "database/" + .name' "$REMOTE_INDEX" | while IFS= read -r old_backup; do
  [[ -z "$old_backup" ]] && continue
  delete_payload="$(jq -n --arg path "$old_backup" '{prefixes:[$path]}')"
  curl --fail --silent --show-error \
    "$SUPABASE_URL/storage/v1/object/backups" \
    -X DELETE \
    -H "apikey: $SERVICE_KEY" \
    -H "Authorization: Bearer $SERVICE_KEY" \
    -H "Content-Type: application/json" \
    --data "$delete_payload" >/dev/null
done

echo "Backup created and copied off VPS: $ARCHIVE"
