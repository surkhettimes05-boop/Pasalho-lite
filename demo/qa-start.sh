#!/usr/bin/env bash
set -euo pipefail
umask 077
export DEMO_LOGIN_CHECK=$(node -e 'console.log(require("crypto").randomBytes(36).toString("hex"))')
: "${PASALHO_DEMO:?demo flag required}" "${DEMO_LOGIN_CHECK:?demo login required}"
[[ "$PASALHO_DEMO" = "sandbox-only" && "$APP_ENV" = "staging" ]] || exit 1
export DEMO_OWNER_HASH=$(node -e 'console.log(require("bcryptjs").hashSync(process.env.DEMO_LOGIN_CHECK,12))')
export DEMO_CASHIER_HASH=$(node -e 'console.log(require("bcryptjs").hashSync(require("crypto").randomBytes(32).toString("hex"),12))')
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
export FOUNDER_PASS_SECRET=$(node -e 'console.log(require("crypto").randomBytes(48).toString("hex"))')
export NODE_PATH="$PWD/demo/runtime/node_modules"
node --conditions=react-server --import tsx demo/web/qa-run.cjs initialize
node --conditions=react-server --import tsx demo/web/qa-run.cjs direct
"$bin/pg_ctl" -D "$data/db" -l "$data/log" -m fast -w restart
node <<'JS'
const assert=require('node:assert/strict');
const p=new(require('pg').Client)(process.env.DATABASE_URL);
(async()=>{
 await p.connect();
 const members=(await p.query('select founder_number, referral_code from founding_members order by founder_number')).rows;
 assert.equal(members.length,2);
 assert.equal(members[0].referral_code,'PAS-HARI');
 assert.equal(members[1].referral_code,null);
 assert.equal(new Set(members.map(m=>m.founder_number)).size,2);
 const ledger=await p.query('select amount from "CreatorCommissionEntry"');
 assert.equal(ledger.rows.length,1);
 assert.equal(Number(ledger.rows[0].amount),2.90);
 console.log('PASS PostgreSQL restart: two members, one referral, one commission of 2.90');
 await p.end();
})().catch(e=>{console.error(e.name,e.code);process.exit(1)});
JS
node --conditions=react-server --import tsx demo/web/qa-server.cjs
