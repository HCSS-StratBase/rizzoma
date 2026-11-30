# Nightly refresh of imported topics

Keeps the 100 RuBase topics imported from the original rizzoma.com backups (30 Nov 2026) current while the original
stays the master. Logic: `src/server/lib/backupRefresh.ts`; orchestrator: `scripts/refresh-rizzoma-imports.mjs`;
watchdog: `scripts/refresh-rizzoma-imports-check.mjs`.

- Topic set: `/var/lib/rizzoma-refresh/topics.json` (`[{id, html}]`, copied from the import's list); never widened.
- 01:40 Europe/Amsterdam, after the 23:20 backup. State: `state.json` (heartbeat), `topics/<id>.json` (id map and
  fingerprints per topic), `runs/*.json`, `watchdog.json`.
- First run per topic: baseline (records the original-id to app-id map, writes nothing; refuses when the app does not
  hold exactly what the backup gives).
- Later runs: new replies become new blips (`<topic>:ob:<original id>`), unread; replies whose text changed upstream
  lose their read markers; a topic edited in this app is skipped and listed, never overwritten; a reply that vanished
  upstream or a misaligned backup refuses the topic.

Install on the VPS (root): copy the four units to `/etc/systemd/system/`, `systemctl daemon-reload`,
`systemctl enable --now rizzoma-import-refresh.timer rizzoma-import-refresh-check.timer`.
