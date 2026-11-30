#!/usr/bin/env node
/**
 * Watchdog for the nightly refresh of imported topics (rizzoma-import-refresh-check.timer, hourly).
 * Reads <state-dir>/state.json and answers, without a human:
 *   - is the run alive?   status running with a heartbeat older than 30 minutes = stale: the stuck process is
 *     stopped (at most twice a day, counted in watchdog.json) and the state marked "stale";
 *   - did the night work? last_success older than 30 hours, or status attention/failed = "attention";
 * Exit 0 when healthy, 1 when attention is needed (systemd marks the check failed, so it shows up).
 */
import fs from 'node:fs';
const i = process.argv.indexOf('--state-dir');
const STATE = i >= 0 ? process.argv[i + 1] : '/var/lib/rizzoma-refresh';
const read = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const write = (p, v) => { fs.writeFileSync(`${p}.tmp`, JSON.stringify(v, null, 1)); fs.renameSync(`${p}.tmp`, p); };

const now = Date.now();
const st = read(`${STATE}/state.json`);
const wd = read(`${STATE}/watchdog.json`) || { kills: [] };
wd.kills = (wd.kills || []).filter((t) => now - Date.parse(t) < 86_400_000);
const findings = [];
let action = null;

if (!st) findings.push('no state.json: the refresh has never run');
else {
  const beatAge = (now - Date.parse(st.updated_at || 0)) / 60_000;
  if (st.status === 'running' && beatAge > 30) {
    findings.push(`running with a heartbeat ${Math.round(beatAge)} min old`);
    let alive = false; try { process.kill(st.pid, 0); alive = true; } catch { /* dead */ }
    if (alive && wd.kills.length < 2) { try { process.kill(st.pid, 'SIGTERM'); action = `stopped pid ${st.pid}`; wd.kills.push(new Date().toISOString()); } catch (e) { action = `could not stop pid ${st.pid}: ${e.message}`; } }
    else if (alive) action = 'stuck process left running: two stops already today';
    write(`${STATE}/state.json`, { ...st, status: 'stale', stale_at: new Date().toISOString() });
  }
  if (['attention', 'failed', 'stale'].includes(st.status)) findings.push(`last run ended in status ${st.status}${st.error ? `: ${st.error}` : ''}`);
  const okAge = st.last_success ? (now - Date.parse(st.last_success)) / 3_600_000 : Infinity;
  if (okAge > 30) findings.push(st.last_success ? `last successful run ${Math.round(okAge)} h ago` : 'no successful run yet');
}
const result = { checked_at: new Date().toISOString(), status: findings.length ? 'attention' : 'ok', findings, action, kills: wd.kills };
write(`${STATE}/watchdog.json`, result);
console.log(JSON.stringify(result));
process.exit(findings.length ? 1 : 0);
