#!/usr/bin/env bash
# Shared checks for backup and recovery on the Docker Compose deployment.
export LC_ALL=C
cd "$(dirname "${BASH_SOURCE[0]}")/.."

compose() { docker compose "$@"; }
db_tool() { compose exec -T db "$@"; }
sql() { db_tool psql -X -v ON_ERROR_STOP=1 -U nivaas -At "$@"; }
upload_tool() { compose run --rm -T --no-deps app "$@"; }

valid_database() {
  [[ "$1" =~ ^[A-Za-z0-9_-]{1,63}$ && "$1" != postgres && "$1" != template0 && "$1" != template1 ]]
}

database_settings() {
  compose run --rm -T --no-deps --entrypoint node app -e '
    const live = new URL(process.env.DATABASE_URL);
    const master = process.env.MASTER_DATABASE_URL ? new URL(process.env.MASTER_DATABASE_URL) : new URL("/nivaas_master", live);
    for (const url of [live, master]) {
      if (url.hostname !== "db" || (url.port || "5432") !== "5432") {
        console.error("This recovery workflow targets the PostgreSQL cluster in Docker Compose.");
        process.exit(2);
      }
    }
    console.log(decodeURIComponent(live.pathname.slice(1)));
    console.log(decodeURIComponent(master.pathname.slice(1)));
    console.log(String(process.env.SAAS_MODE || "").toLowerCase() === "true" ? "saas" : "standalone");
  '
}

check_upload_archive() {
  gzip -t "$1"
  tar --quoting-style=literal -tzf "$1" |
    awk '/(^\/|(^|\/)\.\.(\/|$))/ { bad=1 } END { exit bad }'
  # Accept only directories and regular files. In particular, reject symlinks and hard links.
  tar --numeric-owner -tvzf "$1" | awk 'substr($0,1,1) !~ /^[-d]$/ { bad=1 } END { exit bad }'
}

read_inventory() {
  local kind name marker extra
  local seen=" " default_count=0 master_count=0
  while IFS=$'\t' read -r kind name marker extra; do
    valid_database "$name" && [[ -z "$extra" && "$seen" != *" $name "* ]] || return 1
    [[ "$marker" == - || "$marker" =~ ^nivaas:tenant:[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ ]] || return 1
    case "$kind" in
      default) [[ "$marker" == - ]] || return 1; default_count=$((default_count+1)); default_db=$name ;;
      master) [[ "$marker" == - ]] || return 1; master_count=$((master_count+1)); master_db=$name ;;
      tenant) ;;
      *) return 1 ;;
    esac
    seen+="$name "
    databases+=("$name")
    markers+=("$marker")
  done < "$1"
  [[ "$default_count" == 1 && "$master_count" -le 1 ]]
}

tenant_inventory() {
  sql -d "$1" -F $'\t' -c "
    SELECT t.db_name,
      CASE WHEN t.managed_database THEN 'nivaas:tenant:' || t.id ELSE '-' END,
      coalesce(shobj_description(d.oid,'pg_database'),'-'),
      CASE WHEN d.oid IS NULL THEN 'missing' ELSE 'present' END,
      t.provisioning_state,t.deletion_state
    FROM tenants t LEFT JOIN pg_database d ON d.datname=t.db_name
    WHERE t.deletion_state <> 'deleted' OR NOT t.managed_database
    ORDER BY t.db_name"
}
