#!/bin/sh
set -eu

PROCESS_ROLE="${PROCESS_ROLE:-api}"
PROCESS_ROLE="$(printf '%s' "$PROCESS_ROLE" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
# A API é o único processo que pode aplicar migrations. Worker/scheduler
# defaultam para false (nunca migrate deploy em réplica).
if [ "$PROCESS_ROLE" = "api" ]; then
  RUN_MIGRATIONS="${RUN_MIGRATIONS:-true}"
else
  RUN_MIGRATIONS="${RUN_MIGRATIONS:-false}"
fi
export PROCESS_ROLE

case "$PROCESS_ROLE" in
  api|worker|scheduler|all)
    ;;
  *)
    echo "Invalid PROCESS_ROLE: expected api, worker, scheduler, or all." >&2
    exit 64
    ;;
esac

case "$RUN_MIGRATIONS" in
  true|false)
    ;;
  *)
    echo "Invalid RUN_MIGRATIONS: expected true or false." >&2
    exit 64
    ;;
esac

if [ "$PROCESS_ROLE" != "api" ] && [ "$PROCESS_ROLE" != "all" ] && [ "$RUN_MIGRATIONS" = "true" ]; then
  echo "Refusing to run migrations from PROCESS_ROLE=$PROCESS_ROLE." >&2
  exit 64
fi

if [ "$RUN_MIGRATIONS" = "true" ]; then
  echo "Applying Prisma migrations (strict mode)..."
  ./node_modules/.bin/prisma migrate deploy
  echo "Prisma migrations applied successfully."
else
  echo "Skipping Prisma migrations (PROCESS_ROLE=$PROCESS_ROLE, RUN_MIGRATIONS=$RUN_MIGRATIONS)."
fi

if [ "$#" -eq 0 ]; then
  set -- node dist/shared/infra/http/server.js
fi

echo "Starting Agenda Já process (PROCESS_ROLE=$PROCESS_ROLE)..."
exec "$@"
