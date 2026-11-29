"""Watchdog for the Rizzoma search services (run every 2 minutes by rizzoma-search-watchdog.timer).

Checks four things and writes the verdict to watchdog.json next to the indexer state:
  1. indexer heartbeat fresh (state.json updated_at younger than STALE_AFTER seconds);
  2. the last validation is recent and passed (index count equals live CouchDB count);
  3. OpenSearch answers and the index alias exists;
  4. the embedding service answers /health.
Intervention is bounded: a stale indexer is restarted at most MAX_RESTARTS_PER_HOUR times an hour; after that
the verdict stays 'attention' until a human looks. The Rizzoma server reads watchdog.json for /api/search/health.
"""
import json
import os
import subprocess
import time
import urllib.request

STATE_DIR = os.environ.get("SEARCH_STATE_DIR", "/var/lib/rizzoma-search")
OS_URL = os.environ.get("SEARCH_OS_URL", "http://127.0.0.1:9201").rstrip("/")
ML_URL = os.environ.get("SEARCH_ML_URL", "http://127.0.0.1:8791").rstrip("/")
ALIAS = os.environ.get("SEARCH_ALIAS", "rizzoma_blips")
STALE_AFTER = 180
STALL_AFTER = 600  # changes waiting in CouchDB while the indexer reports no progress for this long
VALIDATION_MAX_AGE = 1800
MAX_RESTARTS_PER_HOUR = 3
OUT = os.path.join(STATE_DIR, "watchdog.json")


def get(url, timeout=5):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.loads(r.read() or b"{}")


def unit_age_s(unit):
    """Seconds since the unit's main process started, or None."""
    try:
        out = subprocess.run(["systemctl", "show", unit, "-p", "ExecMainStartTimestampMonotonic", "--value"],
                             capture_output=True, text=True, check=False).stdout.strip()
        started_us = int(out or 0)
        if not started_us:
            return None
        return time.monotonic() - started_us / 1e6
    except (ValueError, OSError):
        return None


def main():
    now = time.time()
    try:
        prev = json.load(open(OUT, encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}
    restarts = [t for t in prev.get("restarts", []) if now - t < 3600]
    v = {"checked_at": now, "checked_at_iso": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)), "problems": []}
    try:
        st = json.load(open(os.path.join(STATE_DIR, "state.json"), encoding="utf-8"))
    except (OSError, ValueError):
        st = {}
    age = now - float(st.get("updated_at") or 0)
    v["indexer_heartbeat_age_s"] = round(age)
    v["indexer_status"] = st.get("status")
    v["indexer_consecutive_errors"] = st.get("consecutive_errors", 0)
    if age > STALE_AFTER:
        v["problems"].append("indexer_stale")
    pending = st.get("pending_changes")
    v["indexer_pending_changes"] = pending
    v["indexer_records_processed"] = st.get("records_processed")
    if pending and now - float(st.get("progress_at") or st.get("updated_at") or 0) > STALL_AFTER:
        v["problems"].append("indexer_stalled")
    val = st.get("validation") or {}
    v["validation"] = {k: val.get(k) for k in ("at", "couch_live", "index_docs_after", "embed_pending", "ok")}
    if not val or now - float(val.get("at") or 0) > VALIDATION_MAX_AGE:
        v["problems"].append("validation_old")
    elif not val.get("ok"):
        v["problems"].append("validation_failed")
    try:
        v["opensearch_status"] = get(OS_URL + "/_cluster/health").get("status")
        get(OS_URL + "/_alias/" + ALIAS)
    except Exception as e:  # noqa: BLE001
        v["opensearch_status"] = "down:" + type(e).__name__
        v["problems"].append("opensearch_down")
    try:
        h = get(ML_URL + "/health")
        v["ml"] = {k: h.get(k) for k in ("embed_model", "rerank_model", "errors", "rejected")}
    except Exception as e:  # noqa: BLE001
        v["ml"] = {"down": type(e).__name__}
        v["problems"].append("ml_down")
    action = None
    # a restart that did not cure the problem is an ineffective action; count them across runs
    consecutive_ineffective = int(prev.get("consecutive_ineffective") or 0)
    if prev.get("action") and v["problems"]:
        consecutive_ineffective += 1
    elif not v["problems"]:
        consecutive_ineffective = 0
    if "indexer_stale" in v["problems"] or "indexer_stalled" in v["problems"]:
        if len(restarts) < MAX_RESTARTS_PER_HOUR:
            result = subprocess.run(["systemctl", "restart", "rizzoma-search-indexer.service"], check=False)
            restarts.append(now)
            action = "restarted_indexer" if result.returncode == 0 else "restart_failed_rc%d" % result.returncode
        else:
            action = "restart_budget_exhausted"
    ml_age = unit_age_s("rizzoma-search-ml.service")
    # the models take about a minute to load: never restart an embedding service that is still starting
    if "ml_down" in v["problems"] and (ml_age is None or ml_age > 300) and len(restarts) < MAX_RESTARTS_PER_HOUR:
        result = subprocess.run(["systemctl", "restart", "rizzoma-search-ml.service"], check=False)
        restarts.append(now)
        ml_action = "restarted_ml" if result.returncode == 0 else "ml_restart_failed_rc%d" % result.returncode
        action = (action + "+" if action else "") + ml_action
    v["action"] = action
    v["restarts"] = restarts
    v["consecutive_ineffective"] = consecutive_ineffective
    if consecutive_ineffective >= 2:
        # surfaced in watchdog.json and therefore in /api/search/health; also in the journal
        v["warning"] = "%d restarts in a row did not cure: %s" % (consecutive_ineffective, ",".join(v["problems"]))
        print("WARN " + v["warning"], flush=True)
    v["status"] = "ok" if not v["problems"] else (
        "attention" if action == "restart_budget_exhausted" or consecutive_ineffective >= 3 else "degraded")
    tmp = OUT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(v, f, indent=1)
    os.chmod(tmp, 0o644)
    os.replace(tmp, OUT)
    print(json.dumps({"status": v["status"], "problems": v["problems"], "action": action}))


if __name__ == "__main__":
    main()
