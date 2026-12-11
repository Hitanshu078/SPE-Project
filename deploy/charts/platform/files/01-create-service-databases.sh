#!/bin/sh
# Runs once, on the first start of an empty PostgreSQL volume (docker-entrypoint-initdb.d).
#
# Database per service (ADR 0003): every service gets its own login role that owns only its own
# development and test databases. No role can connect to another service's databases.
set -eu

create_service() {
  role="$1"
  password="$2"
  shift 2
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
    -v role="$role" -v password="$password" <<'SQL'
CREATE ROLE :"role" WITH LOGIN PASSWORD :'password';
SQL
  for db in "$@"; do
    psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
      -v db="$db" -v role="$role" <<'SQL'
CREATE DATABASE :"db" OWNER :"role";
REVOKE CONNECT ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"role";
SQL
  done
}

create_service yoursarthi_identity "$IDENTITY_DB_PASSWORD" identity_db identity_test_db
create_service yoursarthi_assessment "$ASSESSMENT_DB_PASSWORD" assessment_db assessment_test_db
create_service yoursarthi_evaluation "$EVALUATION_DB_PASSWORD" evaluation_db evaluation_test_db

echo "Created service roles and databases."
