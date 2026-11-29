# Rizzoma search services on the VPS

Installed by `scripts/search/install-vps-search.sh` (one-shot). Code in `services/search/`.

| Part | Where | What |
|---|---|---|
| OpenSearch 2.18 + Ukrainian analyzer | container `rizzoma-opensearch`, `127.0.0.1:9201`, heap 1 GB, container memory 3 GB, data `/srv/rizzoma-search/opensearch-data` | keyword index and vectors, index `rizzoma_blips_v1`, alias `rizzoma_blips` |
| Embedding and re-ranking | `rizzoma-search-ml.service`, `127.0.0.1:8791`, user `rizzoma`, venv `/srv/rizzoma-search/venv`, models in `/srv/rizzoma-search/hf` | BAAI/bge-m3 (1024 dims) and cross-encoder/mmarco-mMiniLMv2-L12-H384-v1, 4 CPU threads |
| Indexer | `rizzoma-search-indexer.service`, state `/var/lib/rizzoma-search/state.json` | follows CouchDB `_changes`, masks secrets, embeds passages, validates every 10 minutes |
| Watchdog | `rizzoma-search-watchdog.timer` (every 2 min), verdict `/var/lib/rizzoma-search/watchdog.json` | heartbeat, validation, OpenSearch and embedding health; at most 3 restarts an hour, then `attention` |

The Rizzoma server reads both JSON files for `GET /api/search/health` and reports an index that is stale or invalid
instead of hiding it.

## Verify (after every install)

```bash
ssh root@138.201.62.161 '
  systemctl show rizzoma-search-ml rizzoma-search-indexer -p ActiveState -p MainPID -p NRestarts
  curl -s 127.0.0.1:8791/health; echo
  curl -s 127.0.0.1:9201/_cluster/health; echo
  cat /var/lib/rizzoma-search/state.json
  systemctl start rizzoma-search-watchdog.service; cat /var/lib/rizzoma-search/watchdog.json'
```

Healthy: both services `active` with a non-zero MainPID and an unchanged NRestarts, `/health` answers (the
models take about a minute to load), state `updated_at` younger than 2 minutes, `validation.ok` true, watchdog
`status` `ok`.

## Full rebuild

Stop the indexer, delete the index (`curl -XDELETE 127.0.0.1:9201/rizzoma_blips_v1`), set `last_seq` to `"0"` in
`state.json`, start the indexer. It recreates the index and re-reads every change.
