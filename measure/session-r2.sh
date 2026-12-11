#!/bin/sh
# Session B (about 25 minutes): today's worker (release v0.1.207, the one
# base.aeoxoxo.ai runs) on a throwaway worker, bucket and database, grown
# from 100 to 4,800 files and measured at each size, then wiped and deleted.
# Touches only resources named doklin-measure-r2. Needs
# CLOUDFLARE_ACCOUNT_ID, a signed-in wrangler and gh.
#
#   sh measure/session-r2.sh [sizes, default "100 500 1000 2000 3000 4800"]
#
# Leaves r2.jsonl, tail-r2.json and report-r2.txt in the current directory.
set -eu
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
SIZES="${1:-100 500 1000 2000 3000 4800}"
W="npx -y wrangler@4"
HERE=$(pwd)
KIT=$(cd "$(dirname "$0")" && pwd)
NAME=doklin-measure-r2
WORK="$HERE/r2-worker"
STATE="$WORK/state.json"
mkdir -p "$WORK"

cleanup() {
  [ -n "${TAIL_PID:-}" ] && kill "$TAIL_PID" 2>/dev/null || true
  if [ -n "${URL:-}" ] && [ -f "$STATE" ]; then
    echo "Emptying the bucket through the worker's own wipe…"
    node -e '
      const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      (async () => { for (let i = 0; i < 40; i++) {
        const r = await fetch(process.argv[2] + "/api/admin/wipe", { method: "POST", headers: { authorization: "Bearer " + s.device, "content-type": "application/json" }, body: JSON.stringify({ confirm: "wipe" }) });
        const j = await r.json().catch(() => null);
        if (j && j.remaining === false) return; if (r.status === 401) return;
        await new Promise((ok) => setTimeout(ok, 1500)); } })();' "$STATE" "$URL" || true
  fi
  echo "Deleting $NAME (worker, bucket, database)…"
  (cd "$WORK" && $W delete --name "$NAME" --force >/dev/null 2>&1) || echo "  worker delete failed: delete $NAME in the dashboard"
  $W r2 bucket delete "$NAME" >/dev/null 2>&1 || echo "  bucket delete failed (not empty?): delete $NAME in the dashboard"
  $W d1 delete "$NAME" -y >/dev/null 2>&1 || echo "  database delete failed: delete $NAME in the dashboard"
  rm -f "$STATE"
}
trap cleanup EXIT

(cd "$WORK" && gh release download v0.1.207 -R boat-builder/doklin -p doklin-cloud-worker.js -p doklin-cloud-web.tar.gz --clobber && tar -xzf doklin-cloud-web.tar.gz)
$W r2 bucket create "$NAME" >/dev/null
$W d1 create "$NAME" > "$WORK/create.txt" 2>&1 || { cat "$WORK/create.txt"; exit 1; }
DB_ID=$(grep -Eo '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' "$WORK/create.txt" | head -1)
[ -n "$DB_ID" ] || { echo "no database id in wrangler's answer"; cat "$WORK/create.txt"; exit 1; }
# As scripts/doklin-cloud-update.sh writes it, less the custom domain and the
# daily sweep, and with rate-limit namespaces of its own.
cat > "$WORK/wrangler.toml" <<TOML
name = "$NAME"
main = "doklin-cloud-worker.js"
compatibility_date = "2025-05-05"
account_id = "$CLOUDFLARE_ACCOUNT_ID"
workers_dev = true
[assets]
directory = "doklin-cloud-web"
[[r2_buckets]]
binding = "DATA"
bucket_name = "$NAME"
[[d1_databases]]
binding = "DB"
database_name = "$NAME"
database_id = "$DB_ID"
[[ratelimits]]
name = "DEVICE_LIMIT"
namespace_id = "9001"
simple = { limit = 600, period = 60 }
[[ratelimits]]
name = "AGENT_LIMIT"
namespace_id = "9002"
simple = { limit = 120, period = 60 }
TOML
(cd "$WORK" && $W deploy > deploy.txt 2>&1) || { cat "$WORK/deploy.txt"; exit 1; }
URL=$(grep -Eo 'https://[a-z0-9.-]+\.workers\.dev' "$WORK/deploy.txt" | head -1)
[ -n "$URL" ] || { echo "no workers.dev address in wrangler's answer"; cat "$WORK/deploy.txt"; exit 1; }
OWNER_KEY=$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')
printf '%s' "$OWNER_KEY" | (cd "$WORK" && $W secret put OWNER_TOKEN >/dev/null 2>&1)
echo "worker at $URL; waiting for it to answer…"
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/meta" || true)
  [ "$code" = "401" ] && break
  sleep 5
done

export WORKER_URL="$URL" STATE OWNER_KEY
node "$KIT/run-r2.mjs" setup
unset OWNER_KEY
(cd "$WORK" && $W tail "$NAME" --format json > "$HERE/tail-r2.json" 2>/dev/null) &
TAIL_PID=$!
sleep 8
for N in $SIZES; do
  [ "$N" -gt 52 ] && node "$KIT/run-r2.mjs" size "$N" --db "$NAME"
  node "$KIT/run-r2.mjs" rounds "$N" --rounds 6 --gap 2000 --out "$HERE/r2.jsonl"
done
sleep 8
kill "$TAIL_PID" 2>/dev/null || true
TAIL_PID=
node "$KIT/report.mjs" "$HERE/tail-r2.json" "$HERE/r2.jsonl" | tee "$HERE/report-r2.txt"
