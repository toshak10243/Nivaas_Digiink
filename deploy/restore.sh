#!/usr/bin/env bash
set -euo pipefail
umask 077

source "$(dirname "$0")/backup-common.sh"
if [[ $# == 2 && "$1" == --check ]]; then
  check_only=true
  shift
else
  check_only=false
fi
if [[ $# != 1 || ! "$1" =~ ^(nivaas-)?[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{15}Z)?$ ]]; then
  echo 'Usage: bash deploy/restore.sh [--check] YYYY-MM-DD or nivaas-<backup timestamp>' >&2
  exit 2
fi

BACKUP_DIR=${BACKUP_DIR:-/opt/backups}
BACKUP_DIR=$(cd "$BACKUP_DIR" && pwd)
exec 9>"$BACKUP_DIR/.nivaas-backup.lock"
flock -n 9 || { echo 'A Nivaas backup or restore is already running.' >&2; exit 1; }
name=${1#nivaas-}
if [[ "$name" == *T* ]]; then
  bundle="$BACKUP_DIR/nivaas-$name"
else
  shopt -s nullglob
  bundles=("$BACKUP_DIR"/nivaas-"$name"T*Z)
  [[ ${#bundles[@]} != 0 ]] || { echo "No backup bundle found for $name." >&2; exit 1; }
  bundle=${bundles[-1]}
fi
[[ -d "$bundle" && -s "$bundle/SHA256SUMS" ]] || { echo 'The backup bundle or checksum manifest is missing.' >&2; exit 1; }
(cd "$bundle" && sha256sum inventory.tsv uploads.tar.gz ./*.dump | cmp - SHA256SUMS)
check_upload_archive "$bundle/uploads.tar.gz"

databases=()
markers=()
default_db=''
master_db=''
read_inventory "$bundle/inventory.tsv" || { echo 'Invalid backup inventory.' >&2; exit 1; }
settings=$(database_settings)
mapfile -t config <<< "$settings"
expected_master=${config[1]}
[[ "$default_db" == "${config[0]}" && ( "$master_db" == "$expected_master" || ( -z "$master_db" && "${config[2]}" == standalone ) ) ]] ||
  { echo 'The backup and target Compose database settings differ.' >&2; exit 1; }
for db in "${databases[@]}"; do
  db_tool pg_restore --list < "$bundle/$db.dump" > /dev/null
done

if ! "$check_only"; then
  echo "Restore $bundle to this Compose deployment. Existing databases and uploads will be retained under recovery names."
  read -r -p 'Type RESTORE to continue: ' confirm
  [[ "$confirm" == RESTORE ]] || { echo 'Restore cancelled.'; exit 1; }
fi

run_id="$(date -u +%Y%m%d%H%M%S)_$$_$RANDOM"
staging=()
work=$(mktemp -d "$BACKUP_DIR/.nivaas-restore.XXXXXXXX")
swapped=false
upload_stage=''
cleanup() {
  if ! "$swapped"; then
    for stage in "${staging[@]}"; do db_tool dropdb -U nivaas --if-exists "$stage" || true; done
  fi
  if "$check_only" && [[ -n "$upload_stage" ]]; then
    upload_tool rm -rf -- "/data/uploads/$upload_stage" || true
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT

declare -A staged_db saved_marker
for i in "${!databases[@]}"; do
  db=${databases[i]}
  stage="nivaas_restore_${run_id}_$i"
  db_tool createdb -U nivaas -T template0 "$stage"
  staging+=("$stage")
  staged_db["$db"]=$stage
  saved_marker["$db"]=${markers[i]}
  db_tool pg_restore -U nivaas --single-transaction -d "$stage" < "$bundle/$db.dump"
  if [[ ${markers[i]} != - ]]; then
    sql -d postgres -c "COMMENT ON DATABASE \"$stage\" IS '${markers[i]}'"
  fi
done

if [[ -n "$master_db" ]]; then
  catalog=$(tenant_inventory "${staged_db[$master_db]}")
  declare -A catalog_marker
  while IFS=$'\t' read -r db marker _found _state provisioning deletion; do
    [[ -n "$db" ]] || continue
    valid_database "$db" || { echo 'Invalid database name in the restored catalog.' >&2; exit 1; }
    catalog_marker["$db"]=$marker
    if [[ "$provisioning" == ready && "$deletion" != deleted && -z "${staged_db[$db]:-}" ]]; then
      echo "The restored catalog requires a missing archive for $db." >&2
      exit 1
    fi
  done <<< "$catalog"
  for db in "${databases[@]}"; do
    [[ "$db" == "$default_db" || "$db" == "$master_db" ]] && continue
    [[ "${saved_marker[$db]}" == "${catalog_marker[$db]:-}" ]] ||
      { echo "The archive for $db does not match the restored tenant catalog." >&2; exit 1; }
  done
fi
upload_stage=".nivaas-restore-$run_id"
upload_old=".nivaas-previous-$run_id"
upload_tool mkdir "/data/uploads/$upload_stage"
upload_tool tar -xzf - -C "/data/uploads/$upload_stage" < "$bundle/uploads.tar.gz"
if "$check_only"; then
  echo "Restore drill passed for ${#databases[@]} databases and the uploads archive. Current data was untouched."
  exit 0
fi

compose stop app

for i in "${!databases[@]}"; do
  db=${databases[i]}
  stage=${staging[i]}
  old="nivaas_previous_${run_id}_$i"
  present=$(sql -d postgres -c "SELECT count(*) FROM pg_database WHERE datname='$db'")
  if [[ "$present" == 1 ]]; then
    printf 'ALTER DATABASE "%s" RENAME TO "%s";\n' "$db" "$old" >> "$work/cutover.sql"
    printf 'ALTER DATABASE "%s" RENAME TO "%s";\n' "$db" "$stage" >> "$work/undo.sql"
    printf 'ALTER DATABASE "%s" RENAME TO "%s";\n' "$old" "$db" >> "$work/undo.sql"
    printf 'Previous database %s will be retained as %s\n' "$db" "$old"
  else
    printf 'ALTER DATABASE "%s" RENAME TO "%s";\n' "$db" "$stage" >> "$work/undo.sql"
  fi
  printf 'ALTER DATABASE "%s" RENAME TO "%s";\n' "$stage" "$db" >> "$work/cutover.sql"
done
sql -d postgres --single-transaction -f - < "$work/cutover.sql"
swapped=true
if ! upload_tool node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const root = "/data/uploads";
  const [stageName, oldName] = process.argv.slice(1);
  const stage = path.join(root, stageName), old = path.join(root, oldName);
  const movedOld = [], movedNew = [];
  const incoming = fs.readdirSync(stage);
  if (incoming.some(name => name.startsWith(".nivaas-"))) throw new Error("Reserved directory in uploads archive");
  fs.mkdirSync(old, { mode: 0o700 });
  try {
    for (const name of fs.readdirSync(root)) {
      if (name.startsWith(".nivaas-")) continue;
      fs.renameSync(path.join(root, name), path.join(old, name));
      movedOld.push(name);
    }
    for (const name of incoming) {
      fs.renameSync(path.join(stage, name), path.join(root, name));
      movedNew.push(name);
    }
    fs.rmdirSync(stage);
  } catch (error) {
    for (const name of movedNew.reverse()) fs.renameSync(path.join(root, name), path.join(stage, name));
    for (const name of movedOld.reverse()) fs.renameSync(path.join(old, name), path.join(root, name));
    throw error;
  }
' "$upload_stage" "$upload_old"; then
  if sql -d postgres --single-transaction -f - < "$work/undo.sql"; then swapped=false; fi
  echo 'Uploads could not be activated. The app remains stopped. Review the restore logs and recovery paths before restarting.' >&2
  exit 1
fi

echo "Previous uploads are retained in /data/uploads/$upload_old."
compose up -d --no-deps --wait app
echo "Restore complete for $(basename "$bundle")."
