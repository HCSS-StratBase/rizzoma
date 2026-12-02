#!/usr/bin/env bash
# Run the release suites for one exact commit on the isolated test server and write the suite
# receipt that scripts/deploy-vps.sh requires before it switches a lane (1 Dec 2026).
#
# ONE-SHOT: run by a person or agent before a deploy. It is not a loop, daemon or timer; it
# runs each suite once and publishes nothing unless the receipt validates.
#  - alive: $OUT/state.json is rewritten after every step (updated_at, step, completed_tasks,
#    consecutive_ineffective);
#  - progress: completed_tasks only grows;
#  - effect checked: every suite's exit status is inspected, the receipt is validated before
#    upload, and the upload is read back on the VPS;
#  - ineffective actions: consecutive failed steps are counted, printed after each step and
#    stored in the receipt; at 3 in a row the run stops early and no passing receipt results;
#  - recovery: the health wait retries 60 times (2 s); the upload retries 3 times with backoff.
#
# Test server (VPS, wiki log para 196): own CouchDB rizzoma-sweep-couch (127.0.0.1:5994, DB
# rizzoma_sweep) and Redis rizzoma-sweep-redis (6394), env /etc/rizzoma/sweeptest.env (root only,
# PORT 8199), seeded users sweep-a/-b/-obs@example.test (password in /root/sweeptest/user.pw).
# Nothing is shared with production. Production-mode Secure cookies need X-Forwarded-Proto:
# https, so a local proxy on 8198 adds it in front of an SSH tunnel to 8199.
#
# The sweep and hand-build output go to screenshots/<stamp>-feature-sweep and
# screenshots/<stamp>-handbuild-acceptance-react, where parity:gate looks for them.
# Usage: scripts/suites-testserver.sh --sha <full-sha> [--parity-audit <PARITY_AUDIT.md>]
# parity:gate needs a written audit (a person or model who looked at the comparison sheets).
# It is required only when src/client changed since the live green release; otherwise the
# receipt records it as not-required. Comparison sheets are always built (at least 16).

set -euo pipefail
VPS="${RIZZOMA_VPS:-root@138.201.62.161}"
SHA=""
AUDIT=""
while (($#)); do
  case "$1" in
    --sha) SHA="${2:-}"; shift 2 ;;
    --parity-audit) AUDIT="${2:-}"; shift 2 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
done
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "need --sha <40-hex>" >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# One run at a time (1 Dec 2026): two runs at once shared the one test server and its local ports; each run's cleanup
# stopped the server under the other, and every smoke failed for both. A local lock and a lock on the VPS are held for
# the whole run; a second run waits up to 30 minutes and then refuses.
exec 9>"${TMPDIR:-/tmp}/rizzoma-suites-testserver.lock"
if ! flock -w 1800 9; then echo "[suites] REFUSED: another suite run holds the local lock; no receipt" >&2; exit 5; fi
if ! ssh -o BatchMode=yes "$VPS" 'mkdir /run/rizzoma-suites.lock 2>/dev/null'; then
  for i in $(seq 1 180); do sleep 10; ssh -o BatchMode=yes "$VPS" 'mkdir /run/rizzoma-suites.lock 2>/dev/null' && break; done
  ssh -o BatchMode=yes "$VPS" 'test -d /run/rizzoma-suites.lock' || { echo "[suites] REFUSED: VPS suite lock busy; no receipt" >&2; exit 5; }
fi
release_vps_lock() { ssh -o BatchMode=yes "$VPS" 'rmdir /run/rizzoma-suites.lock 2>/dev/null' || true; }
trap release_vps_lock EXIT
STAMP="$(date +%y%m%d%H%M)-suites-${SHA:0:8}"
OUT="$ROOT/screenshots/$STAMP"
mkdir -p "$OUT"
LOG="$OUT/runner.log"
exec > >(tee -a "$LOG") 2>&1

consecutive_ineffective=0
completed_tasks=0
MAX_INEFFECTIVE=3
state() {
  printf '{"sha":"%s","step":"%s","completed_tasks":%s,"consecutive_ineffective":%s,"updated_at":"%s"}\n' \
    "$SHA" "$1" "$completed_tasks" "$consecutive_ineffective" "$(date -u +%FT%TZ)" > "$OUT/state.json"
}

state build
echo "[suites] building release $SHA (no lane change)"
if ! "$ROOT/scripts/deploy-vps.sh" --sha "$SHA" --build-only; then
  echo "[suites] REFUSED: release build failed; no receipt" >&2; exit 3
fi
completed_tasks=$((completed_tasks + 1))

state start-test-server
echo "[suites] starting the isolated test server on that release"
if ! ssh -o BatchMode=yes "$VPS" bash -s -- "$SHA" <<'REMOTE'
set -euo pipefail
SHA="$1"
docker start rizzoma-sweep-couch rizzoma-sweep-redis >/dev/null
systemctl stop rizzoma-sweep.service 2>/dev/null || true
systemctl reset-failed rizzoma-sweep.service 2>/dev/null || true
systemd-run --unit rizzoma-sweep -p User=rizzoma -p WorkingDirectory=/srv/rizzoma/releases/$SHA \
  -p EnvironmentFile=/etc/rizzoma/sweeptest.env /usr/bin/node dist/server/server/app.js >/dev/null
for retry in $(seq 1 60); do
  if curl -fsS --max-time 3 http://127.0.0.1:8199/api/health >/dev/null 2>&1; then echo "[suites] test server up"; exit 0; fi
  sleep 2
done
journalctl -u rizzoma-sweep -n 60 --no-pager
exit 4
REMOTE
then
  echo "[suites] REFUSED: test server did not become healthy; no receipt" >&2; exit 4
fi
completed_tasks=$((completed_tasks + 1))

for port in 8198 8199 5994; do
  if ss -ltn 2>/dev/null | grep -q "[:.]$port "; then
    echo "[suites] REFUSED: local port $port is already taken (a leftover tunnel?): $(ss -ltnp 2>/dev/null | grep "[:.]$port " | head -1)" >&2; exit 4
  fi
done
PW="$(ssh -o BatchMode=yes "$VPS" cat /root/sweeptest/user.pw)"
ssh -o BatchMode=yes -o ControlMaster=no -o ControlPath=none -o ExitOnForwardFailure=yes -N -L 8199:127.0.0.1:8199 -L 5994:127.0.0.1:5994 "$VPS" &
TUNNEL=$!
node "$ROOT/scripts/forwarded-proto-proxy.mjs" 8198 8199 >"$OUT/proxy.log" 2>&1 &
PROXY=$!
cleanup() {
  kill "$TUNNEL" "$PROXY" 2>/dev/null || true
  ssh -o BatchMode=yes "$VPS" 'systemctl stop rizzoma-sweep.service 2>/dev/null; docker stop rizzoma-sweep-couch rizzoma-sweep-redis >/dev/null 2>&1' || true
  release_vps_lock
}
trap cleanup EXIT
# Wait up to 30 s for tunnel and proxy (ssh under ControlMaster auto would exit 0 at once).
for _ in $(seq 1 30); do curl -fsS --max-time 3 http://127.0.0.1:8198/api/health >/dev/null 2>&1 && break; sleep 1; done
if ! curl -fsS --max-time 5 http://127.0.0.1:8198/api/health >/dev/null; then
  kill -0 "$TUNNEL" 2>/dev/null || echo "[suites] tunnel process exited" >&2
  cat "$OUT/proxy.log" >&2 || true
  echo "[suites] REFUSED: proxy/tunnel to the test server is not answering; no receipt" >&2; exit 4
fi

# The smokes seed their accounts directly in CouchDB: point them at the test database (tunnelled 5994).
COUCHDB_URL="$(ssh -o BatchMode=yes "$VPS" "sed -n 's/^COUCHDB_URL=//p' /etc/rizzoma/sweeptest.env")"
export COUCHDB_URL COUCHDB_DB=rizzoma_sweep
export RIZZOMA_BASE_URL=http://127.0.0.1:8198
export RIZZOMA_E2E_USER=sweep-a@example.test RIZZOMA_E2E_USER_A=sweep-a@example.test RIZZOMA_E2E_USER_B=sweep-b@example.test
export RIZZOMA_E2E_PASSWORD="$PW" RIZZOMA_E2E_BROWSERS=chromium
export RIZZOMA_SWEEP_DIR="$ROOT/screenshots/$STAMP-feature-sweep" RIZZOMA_SWEEP_STAMP="$STAMP"
export HB_BASE=http://127.0.0.1:8198 HB_EMAIL=sweep-a@example.test HB_PASS="$PW" HB_OUT="$ROOT/screenshots/$STAMP-handbuild-acceptance-react" HB_RENDER=react

declare -A result
run() {
  local name="$1"; shift
  if ((consecutive_ineffective >= MAX_INEFFECTIVE)); then
    result[$name]=skipped
    echo "[suites] WARN $name: skipped after $consecutive_ineffective consecutive failed steps"
    return
  fi
  state "$name"
  echo "[suites] === $name"
  if "$@" > "$OUT/${name//[:\/]/_}.log" 2>&1; then
    result[$name]=pass; consecutive_ineffective=0
  else
    result[$name]=fail; consecutive_ineffective=$((consecutive_ineffective + 1))
    echo "[suites] WARN $name failed (consecutive_ineffective=$consecutive_ineffective)"
  fi
  completed_tasks=$((completed_tasks + 1))
  state "$name-done"
  echo "[suites] $name: ${result[$name]} (completed_tasks=$completed_tasks)"
}
run test:collab npm run test:collab
run test:follow-green npm run test:follow-green
run test:toolbar-inline npm run test:toolbar-inline
# Next (follow the green) speed budgets: a press must not wait out timeouts, reload the topic or ask for a preference per blip.
# Count budgets (API requests and React commits per press) do not depend on how busy the machine is; the wall-clock budgets
# are generous on purpose (shared VPS) and catch the 2 s-timeout class of regression (a first press on a deep topic took 6 s).
run test:next-speed env GREEN_WALK_SUITE=1 LIVE_OUT="$OUT/next-speed" NEXT_BUDGET_MS="${NEXT_BUDGET_MS:-2500}" NEXT_DEEP_FIRST_BUDGET_MS="${NEXT_DEEP_FIRST_BUDGET_MS:-4000}" node scripts/tester-scenarios/live-green-walk.mjs
run visual:sweep npm run visual:sweep
run visual:coverage npm run visual:coverage
run handbuild_acceptance node scripts/handbuild_acceptance.mjs

state parity
SWEEP_DIR="$RIZZOMA_SWEEP_DIR"
[[ -d "$SWEEP_DIR" ]] || SWEEP_DIR="$(ls -td "$ROOT"/screenshots/*feature-sweep* 2>/dev/null | head -1)"
if [[ -n "$SWEEP_DIR" ]] && RIZZOMA_REPO="$ROOT" python3 scripts/build_parity_comparisons.py "$SWEEP_DIR" > "$OUT/parity_comparisons.log" 2>&1 \
   && [[ "$(find "$SWEEP_DIR/legacy-current-comparisons" -name '*.png' | wc -l)" -ge 16 ]]; then
  result[parity:comparisons]=pass
else
  result[parity:comparisons]=fail
fi
LIVE="$(ssh -o BatchMode=yes "$VPS" 'cat /srv/rizzoma/lanes/green/RELEASE_SHA' 2>/dev/null || true)"
CLIENT_CHANGED=1
if [[ -n "$LIVE" ]] && git cat-file -e "$LIVE^{commit}" 2>/dev/null; then
  if git diff --quiet "$LIVE" "$SHA" -- src/client; then CLIENT_CHANGED=0; fi
fi
if [[ -n "$AUDIT" && -n "$SWEEP_DIR" ]]; then cp "$AUDIT" "$SWEEP_DIR/legacy-current-comparisons/PARITY_AUDIT.md"; fi
if [[ "$CLIENT_CHANGED" = 1 || -n "$AUDIT" ]]; then
  run parity:gate npm run parity:gate
else
  result[parity:gate]=not-required
  echo "[suites] parity:gate not required: no src/client change since live $LIVE"
fi

state receipt
RES_JSON="{"
for k in "${!result[@]}"; do RES_JSON+="\"$k\": \"${result[$k]}\", "; done
RES_JSON="${RES_JSON%, }}"
if ! python3 - "$OUT/receipt.json" "$SHA" "$LIVE" "$CLIENT_CHANGED" "$OUT" "$RES_JSON" "$consecutive_ineffective" <<'PY'
import json, sys, datetime, os
path, sha, live, changed, out, res_json, fails = sys.argv[1:8]
res = json.loads(res_json)
required = ["test:collab", "test:follow-green", "test:toolbar-inline", "test:next-speed", "visual:sweep",
            "visual:coverage", "parity:comparisons", "parity:gate", "handbuild_acceptance"]
missing = [k for k in required if k not in res]
if missing:
    print("[suites] REFUSED: receipt incomplete, missing " + ", ".join(missing), file=sys.stderr); sys.exit(1)
receipt = {
  "sha": sha, "live_before": live, "client_changed": changed == "1",
  "finished": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
  "runner": "scripts/suites-testserver.sh", "out_dir": out, "consecutive_ineffective": int(fails),
  "suites": {k: {"status": v, "log": os.path.join(out, k.replace(":", "_").replace("/", "_") + ".log")} for k, v in res.items()},
}
receipt["verdict"] = "pass" if all(v in ("pass", "not-required") for v in res.values()) else "fail"
json.dump(receipt, open(path, "w"), indent=1)
print(json.dumps({"verdict": receipt["verdict"], **res}, indent=1))
PY
then
  echo "[suites] receipt not written" >&2; exit 5
fi
ssh -o BatchMode=yes "$VPS" 'install -d -m 0700 /var/lib/rizzoma-suites/receipts'
uploaded=0
for attempt in 1 2 3; do
  if scp -q "$OUT/receipt.json" "$VPS:/var/lib/rizzoma-suites/receipts/$SHA.json" \
     && ssh -o BatchMode=yes "$VPS" "test -s /var/lib/rizzoma-suites/receipts/$SHA.json"; then
    uploaded=1; break
  fi
  echo "[suites] WARN upload attempt $attempt failed, retry after backoff"
  sleep $((attempt * 5))
done
if [[ "$uploaded" = 1 ]]; then
  echo "[suites] receipt uploaded and checked: /var/lib/rizzoma-suites/receipts/$SHA.json (local copy $OUT/receipt.json)"
else
  echo "[suites] receipt upload FAILED after 3 attempts; local copy $OUT/receipt.json" >&2; exit 6
fi
if ! grep -q '"verdict": "pass"' "$OUT/receipt.json"; then
  echo "[suites] verdict FAIL: the receipt records the failure and deploy-vps.sh will refuse this SHA" >&2; exit 7
fi
