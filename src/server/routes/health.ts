import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { couchDatabaseInfo } from '../lib/couch.js';
import { sessionStoreHealth } from '../middleware/session.js';
import { virusScannerHealth } from '../lib/virusScan.js';

const healthRouter = Router();

// The commit this server runs (the release directory carries it in RELEASE_SHA). Public: no account data.
let releaseSha: string | null = null;
function readReleaseSha(): string {
  if (releaseSha) return releaseSha;
  for (const base of [process.cwd(), path.resolve(process.cwd(), '..')]) {
    try {
      const v = fs.readFileSync(path.join(base, 'RELEASE_SHA'), 'utf8').trim();
      if (/^[0-9a-f]{7,40}$/.test(v)) { releaseSha = v; return v; }
    } catch { /* try the next place */ }
  }
  return 'unknown';
}
healthRouter.get('/version', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ sha: readReleaseSha() });
});

const startedAt = Date.now();

healthRouter.get('/health', async (_req, res) => {
  const checks: Record<string, {
    status: 'ok' | 'error';
    ms?: number;
    error?: string;
    version?: string;
    mode?: 'redis' | 'memory';
  }> = {};

  // CouchDB check
  const couchStart = Date.now();
  try {
    await couchDatabaseInfo(3_000);
    checks['couchdb'] = { status: 'ok', ms: Date.now() - couchStart };
  } catch (e: any) {
    checks['couchdb'] = { status: 'error', ms: Date.now() - couchStart, error: e?.message || 'unreachable' };
  }

  // Session persistence is part of readiness, not an optional diagnostic.
  // A production process backed by MemoryStore logs every user out on restart.
  checks['sessions'] = await sessionStoreHealth();

  // Production upload admission fails closed without ClamAV, so a candidate
  // is not release-ready when that dependency cannot answer PING.
  checks['clamav'] = await virusScannerHealth();

  const allOk = Object.values(checks).every(c => c.status === 'ok');
  const uptimeMs = Date.now() - startedAt;

  res.status(allOk ? 200 : 503).json({
    status: allOk ? 'ok' : 'degraded',
    uptime: uptimeMs,
    uptimeHuman: formatUptime(uptimeMs),
    checks,
  });
});

function formatUptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

export default healthRouter;
