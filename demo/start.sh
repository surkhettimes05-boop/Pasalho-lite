#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${PASALHO_DEMO:?demo flag required}" "${DEMO_OWNER_HASH:?owner hash required}" "${DEMO_CASHIER_HASH:?cashier hash required}"
[[ "$PASALHO_DEMO" = "sandbox-only" && "$APP_ENV" = "staging" ]] || exit 1
# Every boot gets a new, loopback-only temporary cluster. No external database is ever a seed target.
data=$(mktemp -d)
bin="${DEMO_PG_BIN:-$PWD/demo/runtime/node_modules/@embedded-postgres/linux-x64/native/bin}"
pw=$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')
export AUTH_SECRET=$(node -e 'console.log(require("crypto").randomBytes(48).toString("hex"))')
export DATABASE_URL="postgresql://postgres:$pw@127.0.0.1:55435/pasalho_sandbox"
export APP_URL="${RENDER_EXTERNAL_URL:-http://localhost:3020}"
unset MODERN_PRICING_API_URL MODERN_PRICING_SERVICE_TOKEN MODERN_PRICING_STORE_REFERENCE
echo "$pw" > "$data/key"
"$bin/initdb" -U postgres -D "$data/db" --pwfile="$data/key" --auth=scram-sha-256 --locale=C -E UTF8 >/dev/null
rm "$data/key"
"$bin/pg_ctl" -D "$data/db" -l "$data/log" -o "-p 55435 -h 127.0.0.1 -c unix_socket_directories= -c shared_buffers=16MB -c max_connections=30 -c jit=off" start
trap '"$bin/pg_ctl" -D "$data/db" -m fast stop >/dev/null || true' EXIT
node -e 'const p=new(require("pg").Client)(process.env.DATABASE_URL.replace("/pasalho_sandbox","/postgres"));p.connect().then(()=>p.query("CREATE DATABASE pasalho_sandbox")).then(()=>p.end())'
node node_modules/prisma/build/index.js migrate deploy --config prisma7.config.ts
node demo/seed.mjs
unset DEMO_OWNER_HASH DEMO_CASHIER_HASH
node --conditions=react-server --import tsx demo/check-dashboard.mjs
node node_modules/next/dist/bin/next start -H 0.0.0.0 -p "${PORT:-3020}"
