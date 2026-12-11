#!/bin/sh
# Session A (about 10 minutes): the D1 probe on a throwaway worker and
# database, measured, then deleted. Touches only resources named
# doklin-measure-d1. Needs CLOUDFLARE_ACCOUNT_ID and a signed-in wrangler.
#
#   sh measure/session-d1.sh [sizes, default 1000,3000]
#
# Leaves d1.jsonl, tail-d1.json and report-d1.txt in the current directory.
set -eu
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
SIZES="${1:-1000,3000}"
W="npx -y wrangler@4"
HERE=$(pwd)
KIT=$(cd "$(dirname "$0")" && pwd)
NAME=doklin-measure-d1
WORK="$HERE/d1-worker"
mkdir -p "$WORK"
cp "$KIT/d1-probe/worker.js" "$WORK/worker.js"

cleanup() {
  [ -n "${TAIL_PID:-}" ] && kill "$TAIL_PID" 2>/dev/null || true
  echo "Deleting $NAME (worker and database)…"
  (cd "$WORK" && $W delete --name "$NAME" --force >/dev/null 2>&1) || echo "  worker delete failed: delete $NAME in the dashboard"
  $W d1 delete "$NAME" -y >/dev/null 2>&1 || echo "  database delete failed: delete $NAME in the dashboard"
}
trap cleanup EXIT

$W d1 create "$NAME" > "$WORK/create.txt" 2>&1 || { cat "$WORK/create.txt"; exit 1; }
DB_ID=$(grep -Eo '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' "$WORK/create.txt" | head -1)
[ -n "$DB_ID" ] || { echo "no database id in wrangler's answer"; cat "$WORK/create.txt"; exit 1; }
cat > "$WORK/wrangler.toml" <<TOML
name = "$NAME"
main = "worker.js"
compatibility_date = "2025-05-05"
account_id = "$CLOUDFLARE_ACCOUNT_ID"
workers_dev = true
[[d1_databases]]
binding = "DB"
database_name = "$NAME"
database_id = "$DB_ID"
TOML
(cd "$WORK" && $W deploy > deploy.txt 2>&1) || { cat "$WORK/deploy.txt"; exit 1; }
URL=$(grep -Eo 'https://[a-z0-9.-]+\.workers\.dev' "$WORK/deploy.txt" | head -1)
[ -n "$URL" ] || { echo "no workers.dev address in wrangler's answer"; cat "$WORK/deploy.txt"; exit 1; }
PROBE_KEY=$(node -e 'console.log(require("crypto").randomBytes(16).toString("hex"))')
printf '%s' "$PROBE_KEY" | (cd "$WORK" && $W secret put PROBE_KEY >/dev/null 2>&1)
echo "probe at $URL; waiting for it to answer…"
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "x-probe-key: $PROBE_KEY" "$URL/poll" || true)
  [ "$code" = "200" ] || [ "$code" = "500" ] && break
  sleep 5
done

(cd "$WORK" && $W tail "$NAME" --format json > "$HERE/tail-d1.json" 2>/dev/null) &
TAIL_PID=$!
sleep 8
PROBE_URL="$URL" PROBE_KEY="$PROBE_KEY" node "$KIT/run-d1.mjs" --sizes "$SIZES" --rounds 8 --gap 1500 --out "$HERE/d1.jsonl"
sleep 8
kill "$TAIL_PID" 2>/dev/null || true
TAIL_PID=
node "$KIT/report.mjs" "$HERE/tail-d1.json" "$HERE/d1.jsonl" | tee "$HERE/report-d1.txt"
