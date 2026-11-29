#!/usr/bin/env bash
# Install or update the Rizzoma search services on the VPS. One-shot, run by a person.
# The unattended parts it installs carry their own orchestration: the indexer writes a heartbeat (updated_at),
# records_processed and progress_at to /var/lib/rizzoma-search/state.json and validates the index every 10 minutes;
# the watchdog timer restarts a stale or stalled indexer at most 3 times an hour and then reports 'attention'.
# This script verifies its own effect before it reports success: it inspects the return code of every restart,
# polls the embedding service and the indexer heartbeat while counting consecutive failed checks, prints a WARN
# line with that count, and exits non-zero when any check fails.
#
#   scripts/search/install-vps-search.sh            # from a clean, pushed checkout
#
# It never reads, prints or copies production secrets; the indexer gets COUCHDB_URL from /etc/rizzoma/production.env.
set -euo pipefail

VPS="${RIZZOMA_VPS:-root@138.201.62.161}"
cd "$(git rev-parse --show-toplevel)"
if [[ -n "$(git status --porcelain -- services/search deploy/search)" ]]; then
  echo "refusing: services/search or deploy/search has uncommitted changes" >&2
  exit 2
fi
SHA="$(git rev-parse HEAD)"
STAGE="$(ssh -o BatchMode=yes "$VPS" 'mktemp -d /tmp/rizzoma-search-install.XXXXXXXX')"
scp -q services/search/*.py services/search/secret_patterns.json services/search/opensearch/Dockerfile \
  deploy/search/rizzoma-search-*.service deploy/search/rizzoma-search-*.timer "$VPS:$STAGE/"
ssh -o BatchMode=yes "$VPS" bash -s -- "$STAGE" "$SHA" <<'REMOTE'
set -euo pipefail
STAGE="$1"; SHA="$2"
case "$STAGE" in /tmp/rizzoma-search-install.*) ;; *) echo "unsafe stage" >&2; exit 2 ;; esac
install -d -o rizzoma -g rizzoma /srv/rizzoma-search/app /srv/rizzoma-search/hf /var/lib/rizzoma-search
install -o rizzoma -g rizzoma -m 0644 "$STAGE"/*.py "$STAGE"/secret_patterns.json /srv/rizzoma-search/app/
echo "$SHA" > /srv/rizzoma-search/app/RELEASE
chown -R rizzoma:rizzoma /srv/rizzoma-search/hf
if ! docker image inspect rizzoma-opensearch:2.18.0-uk >/dev/null 2>&1; then
  install -d /srv/rizzoma-search/opensearch-image
  cp "$STAGE/Dockerfile" /srv/rizzoma-search/opensearch-image/Dockerfile
  docker build -q -t rizzoma-opensearch:2.18.0-uk /srv/rizzoma-search/opensearch-image
fi
if ! docker inspect rizzoma-opensearch >/dev/null 2>&1; then
  install -d -o 1000 -g 1000 /srv/rizzoma-search/opensearch-data
  docker run -d --name rizzoma-opensearch --restart unless-stopped -p 127.0.0.1:9201:9200 \
    -e discovery.type=single-node -e DISABLE_SECURITY_PLUGIN=true -e DISABLE_INSTALL_DEMO_CONFIG=true \
    -e "OPENSEARCH_JAVA_OPTS=-Xms1g -Xmx1g" --memory=3g --memory-swap=3g \
    -v /srv/rizzoma-search/opensearch-data:/usr/share/opensearch/data rizzoma-opensearch:2.18.0-uk >/dev/null
fi
docker start rizzoma-opensearch >/dev/null
if [[ ! -x /srv/rizzoma-search/venv/bin/python ]]; then
  python3 -m venv /srv/rizzoma-search/venv
  /srv/rizzoma-search/venv/bin/pip install -q --upgrade pip
  /srv/rizzoma-search/venv/bin/pip install -q torch --index-url https://download.pytorch.org/whl/cpu
  /srv/rizzoma-search/venv/bin/pip install -q "sentence-transformers>=3.0"
fi
install -m 0644 "$STAGE"/rizzoma-search-*.service "$STAGE"/rizzoma-search-*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable -q rizzoma-search-ml.service rizzoma-search-indexer.service rizzoma-search-watchdog.timer
rm -rf "$STAGE"

failures=0
for unit in rizzoma-search-ml.service rizzoma-search-indexer.service rizzoma-search-watchdog.timer; do
  set +e; systemctl restart "$unit"; returncode=$?; set -e
  if [[ "$returncode" != 0 ]]; then echo "FAIL: restart $unit returned $returncode" >&2; failures=$((failures+1)); fi
done

# verify the effect: the embedding service loads its models in about a minute
attempts=0; consecutive_failed_checks=0
until curl -sf -m 3 http://127.0.0.1:8791/health >/dev/null; do
  attempts=$((attempts+1)); consecutive_failed_checks=$((consecutive_failed_checks+1))
  if [[ "$attempts" -ge 60 ]]; then echo "FAIL: embedding service not healthy after $attempts checks" >&2; failures=$((failures+1)); break; fi
  sleep 5
done
[[ "$consecutive_failed_checks" -gt 30 ]] && echo "WARN: embedding service needed $consecutive_failed_checks checks to come up"
curl -sf -m 3 http://127.0.0.1:9201/_cluster/health >/dev/null || { echo "FAIL: OpenSearch not answering" >&2; failures=$((failures+1)); }
for unit in rizzoma-search-ml.service rizzoma-search-indexer.service; do
  pid="$(systemctl show "$unit" -p MainPID --value)"
  [[ "$(systemctl is-active "$unit")" = active && "$pid" != 0 ]] || { echo "FAIL: $unit not running (MainPID=$pid)" >&2; failures=$((failures+1)); }
done
attempts=0
until python3 -c 'import json,sys,time;s=json.load(open("/var/lib/rizzoma-search/state.json"));sys.exit(0 if time.time()-s.get("updated_at",0)<120 and "records_processed" in s else 1)' 2>/dev/null; do
  attempts=$((attempts+1))
  if [[ "$attempts" -ge 24 ]]; then echo "FAIL: indexer heartbeat (updated_at) not fresh" >&2; failures=$((failures+1)); break; fi
  sleep 5
done
if [[ "$failures" != 0 ]]; then echo "install of $SHA: $failures failed checks" >&2; exit 1; fi
echo "installed and verified search services at $SHA"
REMOTE
