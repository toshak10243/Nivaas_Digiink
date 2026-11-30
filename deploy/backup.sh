#!/usr/bin/env bash
set -euo pipefail
umask 077

source "$(dirname "$0")/backup-common.sh"
BACKUP_DIR=${BACKUP_DIR:-/opt/backups}
RETENTION_DAYS=${BACKUP_RETENTION_DAYS:-14}
[[ "$RETENTION_DAYS" =~ ^[1-9][0-9]*$ ]] || { echo 'BACKUP_RETENTION_DAYS must be a positive integer.' >&2; exit 2; }
mkdir -p "$BACKUP_DIR"
BACKUP_DIR=$(cd "$BACKUP_DIR" && pwd)
exec 9>"$BACKUP_DIR/.nivaas-backup.lock"
flock -n 9 || { echo 'A Nivaas backup or restore is already running.' >&2; exit 1; }

settings=$(database_settings)
mapfile -t config <<< "$settings"
default_db=${config[0]}
master_db=${config[1]}
valid_database "$default_db" && valid_database "$master_db" && [[ "$default_db" != "$master_db" ]] ||
  { echo 'Expected distinct, valid application and master database names.' >&2; exit 2; }

stage=$(mktemp -d "$BACKUP_DIR/.nivaas-backup.XXXXXXXX")
paused=false
cleanup() {
  rm -rf -- "$stage"
  if "$paused"; then compose start app; fi
}
trap cleanup EXIT
app_running=$(compose ps --status running -q app)
if [[ ${BACKUP_QUIESCE:-0} == 1 && -n "$app_running" ]]; then
  compose stop app
  paused=true
fi

printf 'default\t%s\t-\n' "$default_db" > "$stage/inventory.tsv"
catalog=''
has_master=$(sql -d postgres -c "SELECT count(*) FROM pg_database WHERE datname='$master_db'")
if [[ "$has_master" == 1 ]]; then
  printf 'master\t%s\t-\n' "$master_db" >> "$stage/inventory.tsv"
  catalog=$(tenant_inventory "$master_db")
  while IFS=$'\t' read -r name expected found state provisioning deletion; do
    [[ -n "$name" ]] || continue
    valid_database "$name" || { echo 'Invalid tenant database name in the catalog.' >&2; exit 1; }
    if [[ "$state" != present || ( "$expected" != - && "$expected" != "$found" ) ]]; then
      [[ "$provisioning" != ready || "$deletion" == deleted ]] || { echo "Missing or unverified workspace database $name." >&2; exit 1; }
      continue
    fi
    [[ "$name" != "$default_db" ]] || continue
    printf 'tenant\t%s\t%s\n' "$name" "$expected" >> "$stage/inventory.tsv"
  done <<< "$catalog"
elif [[ ${config[2]} == saas ]]; then
  echo "The configured master database $master_db is missing." >&2
  exit 1
fi

databases=()
markers=()
read_inventory "$stage/inventory.tsv"
for db in "${databases[@]}"; do
  options=()
  if [[ "$db" == "$master_db" ]]; then options+=(--exclude-table-data=public.super_admin_sessions); fi
  db_tool pg_dump -U nivaas --format=custom "${options[@]}" -d "$db" > "$stage/$db.dump"
  db_tool pg_restore --list < "$stage/$db.dump" > /dev/null
done
if "$paused" || [[ -z "$app_running" ]]; then
  upload_tool tar -czf - --exclude='./.nivaas-*' --exclude=./.restore-staging -C /data/uploads . > "$stage/uploads.tar.gz"
else
  compose exec -T app tar -czf - --exclude='./.nivaas-*' --exclude=./.restore-staging -C /data/uploads . > "$stage/uploads.tar.gz"
fi
check_upload_archive "$stage/uploads.tar.gz"
if [[ "$has_master" == 1 && "$catalog" != "$(tenant_inventory "$master_db")" ]]; then
  echo 'The tenant catalog changed during the backup. Retry during a quiet period.' >&2
  exit 1
fi
(cd "$stage" && sha256sum inventory.tsv uploads.tar.gz ./*.dump > SHA256SUMS)
backup="$BACKUP_DIR/nivaas-$(date -u +%Y-%m-%dT%H%M%S%NZ)"
mv -T -- "$stage" "$backup"
echo "Verified backup saved to $backup"
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d \
  -name 'nivaas-????-??-??T???????????????Z' -mtime "+$RETENTION_DAYS" -exec rm -rf -- {} +
