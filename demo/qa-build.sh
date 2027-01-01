#!/usr/bin/env bash
set -euo pipefail
[[ "$PASALHO_DEMO" = "sandbox-only" && "$APP_ENV" = "staging" ]] || exit 1
export DATABASE_URL=postgresql://localhost:55435/pasalho_sandbox
export AUTH_SECRET=$(node -e 'console.log(require("crypto").randomBytes(48).toString("hex"))')
audit_packages() {
  npm audit --json | node -e 'const a=JSON.parse(require("fs").readFileSync(0,"utf8")); if(!a.vulnerabilities)process.exit(2); for(const [n,v] of Object.entries(a.vulnerabilities))console.log("QA audit",n,v.severity,v.range,JSON.stringify(v.fixAvailable));console.log("QA audit total",a.metadata.vulnerabilities.total)'
}
npm pkg set 'overrides.mysql2=^3.24.7'
npm install --package-lock-only --legacy-peer-deps --ignore-scripts --no-audit
audit_packages || npm audit fix --package-lock-only --ignore-scripts --legacy-peer-deps || true
audit_packages
npm ci --include=dev --legacy-peer-deps
npm install --prefix demo/runtime --ignore-scripts --no-audit --no-fund @embedded-postgres/linux-x64@17.8.0-beta.16 fastify@5.12.10 @fastify/cookie@11.1.6
(cd demo/runtime && audit_packages)
(cd demo/runtime/node_modules/@embedded-postgres/linux-x64 && node scripts/hydrate-symlinks.js)
node --check demo/web/qa-server.cjs
node --check demo/web/qa-run.cjs
