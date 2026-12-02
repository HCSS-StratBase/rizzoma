#!/usr/bin/env node
// Measures what one press of "Next" (follow the green) costs, phase by phase, on real imported topics, as a non-owner
// editor (Fractal Tester 2) in a private browser context. Never touches SDS's own read records.
// Per press it records: click -> target active, click -> target settled on screen, click -> Next enabled again, every
// network request fired between click and "enabled" (url shape, ms, bytes), and every long task (> 50 ms).
// Run:  GDRIVE_ROOT=... xvfb-run -a env -u DISPLAY -u WAYLAND_DISPLAY node scripts/perf/next-latency.mjs
// Env:  LIVE_BASE, TOPICS="id:label:presses,id:label:presses", WIDTH (default 1366), HEIGHT, OUT, BUDGET_MS (assert).
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const WIDTH = Number(process.env.WIDTH || 1366);
const HEIGHT = Number(process.env.HEIGHT || 900);
const OUT = process.env.OUT || `/home/stephan/ledger-evidence/next-latency-${Date.now().toString(36)}`;
const BUDGET_MS = Number(process.env.BUDGET_MS || 0);
const TOPICS = (process.env.TOPICS || '').split(',').filter(Boolean).map((s) => { const [id, label, n] = s.split(':'); return { id, label: label || id.slice(0, 8), presses: Number(n || 10) }; });
if (!TOPICS.length) { console.log('TOPICS is not set'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
if (!process.env.GDRIVE_ROOT) { console.log('GDRIVE_ROOT is not set'); process.exit(2); }
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = /^(RIZZOMA_MODERN_FRACTAL2_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
if (!env.RIZZOMA_MODERN_FRACTAL2_USER) { console.log('credentials missing'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null; };

const INIT = () => {
  window.__p = { f: [], lt: [] };
  const of = window.fetch;
  window.fetch = async (...a) => {
    const t0 = performance.now();
    const u = String((a[0] && a[0].url) || a[0]);
    const m = (a[1] && a[1].method) || 'GET';
    try {
      const r = await of(...a);
      window.__p.f.push({ u: u.replace(/[0-9a-f]{32}(:b[0-9a-z]+)?/g, 'ID').replace(/\?.*/, '').slice(0, 80), m, t0, t1: performance.now(), s: r.status });
      return r;
    } catch (e) {
      window.__p.f.push({ u: u.slice(0, 80), m, t0, t1: performance.now(), s: 0 });
      throw e;
    }
  };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__p.lt.push({ t: e.startTime, d: e.duration }); }).observe({ entryTypes: ['longtask'] }); } catch { /* not supported */ }
};

async function login(page) {
  const k = page.keyboard;
  await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
  await page.getByPlaceholder('Email address').click(); await k.press('Control+a'); await k.type(env.RIZZOMA_MODERN_FRACTAL2_USER, { delay: 12 });
  await page.getByPlaceholder('Password', { exact: true }).click(); await k.press('Control+a'); await k.type(env.RIZZOMA_MODERN_FRACTAL2_PASSWORD, { delay: 12 });
  await page.locator('.submit-btn').click();
  await page.locator('.shell-auth-logout').waitFor({ timeout: 30000 });
  await sleep(2000);
}

// One press, measured inside the page so the timings are not polluted by Playwright round trips.
const PRESS = async () => {
  const p = window.__p; p.f.length = 0; p.lt.length = 0;
  const btn = document.querySelector('button.next-button');
  if (!btn || btn.disabled) return { skipped: true, why: btn ? 'disabled' : 'no button', cls: btn ? btn.className : '' };
  const activeId = () => document.querySelector('.blip-container.active[data-blip-id]')?.getAttribute('data-blip-id') || null;
  const before = activeId();
  const t0 = performance.now();
  btn.click();
  let tActive = null; let tSettled = null; let tEnabled = null; let sawDisabled = false;
  let lastTop = null; let stable = 0; let activeNow = before;
  const done = await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      const b = document.querySelector('button.next-button');
      if (b && b.disabled) sawDisabled = true;
      const a = activeId();
      if (a && a !== before && tActive === null) { tActive = now - t0; activeNow = a; }
      if (activeNow && activeNow !== before && tSettled === null) {
        const el = document.querySelector(`.blip-container.active[data-blip-id="${activeNow}"]`);
        if (el) {
          const r = el.getBoundingClientRect();
          const inView = r.bottom > 0 && r.top < window.innerHeight;
          if (lastTop !== null && Math.abs(r.top - lastTop) < 1 && inView) stable += 1; else stable = 0;
          lastTop = r.top;
          if (stable >= 3) tSettled = now - t0;
        }
      }
      if (tEnabled === null && b && !b.disabled && (sawDisabled || now - t0 > 1500)) tEnabled = now - t0;
      if ((tEnabled !== null && tSettled !== null) || now - t0 > 12000) resolve(true); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const res = performance.getEntriesByType('resource').filter((e) => /\/unread|\/read|\/next|\/topics/.test(e.name) && e.startTime >= t0 - 5);
  const sizes = {};
  for (const e of res) sizes[e.name.replace(/[0-9a-f]{32}(:b[0-9a-z]+)?/g, 'ID').replace(/\?.*/, '').slice(-50)] = Math.max(sizes[e.name] || 0, e.transferSize || e.encodedBodySize || 0);
  return {
    skipped: false, done, before, target: activeNow, tActive, tSettled, tEnabled, sawDisabled,
    fetches: p.f.map((f) => ({ u: f.u, m: f.m, at: Math.round(f.t0 - t0), ms: Math.round(f.t1 - f.t0), s: f.s })),
    longTasks: p.lt.filter((l) => l.t >= t0 - 5).map((l) => ({ at: Math.round(l.t - t0), d: Math.round(l.d) })), sizes,
  };
};

const browser = await chromium.launch({ headless: false, slowMo: 0 });
const ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
await ctx.addInitScript(INIT);
const page = await ctx.newPage(); page.setDefaultTimeout(30000);
const report = { base: BASE, width: WIDTH, at: new Date().toISOString(), topics: [] };
try {
  await login(page);
  for (const T of TOPICS) {
    await page.goto('about:blank');
    await page.goto(`${BASE}/?layout=rizzoma#/topic/${T.id}`, { waitUntil: 'domcontentloaded' });
    await page.locator('button.next-button').first().waitFor({ timeout: 40000 });
    await sleep(6000);
    const rows = [];
    for (let i = 0; i < T.presses; i += 1) {
      await sleep(900); // a person does not press faster than this; also lets background requests finish
      const r = await page.evaluate(PRESS);
      rows.push(r);
      if (r.skipped) { console.log(`${T.label} press ${i + 1}: skipped (${r.why})`); if (r.why !== 'disabled') break; }
      else console.log(`${T.label} press ${String(i + 1).padStart(2)}: active ${Math.round(r.tActive ?? -1)} ms, settled ${Math.round(r.tSettled ?? -1)} ms, Next usable again ${Math.round(r.tEnabled ?? -1)} ms, requests ${r.fetches.map((f) => `${f.m} ${f.u.split('/').slice(-1)[0]} ${f.ms}ms`).join(' | ')}, long tasks ${r.longTasks.map((l) => l.d).join(',') || '-'}`);
    }
    const ok = rows.filter((r) => !r.skipped);
    const summary = {
      label: T.label, presses: ok.length,
      active: { median: median(ok.map((r) => r.tActive ?? 0)), p95: pct(ok.map((r) => r.tActive ?? 0), 0.95) },
      settled: { median: median(ok.map((r) => r.tSettled ?? 0)), p95: pct(ok.map((r) => r.tSettled ?? 0), 0.95) },
      usable: { median: median(ok.map((r) => r.tEnabled ?? 0)), p95: pct(ok.map((r) => r.tEnabled ?? 0), 0.95) },
      longTaskMs: median(ok.map((r) => r.longTasks.reduce((s, l) => s + l.d, 0))),
    };
    report.topics.push({ ...summary, rows });
    console.log('SUMMARY', JSON.stringify(summary));
    await page.screenshot({ path: path.join(OUT, `${T.label}-${WIDTH}.png`) });
  }
} catch (e) { console.log('SCRIPT ERROR', String(e).slice(0, 400)); report.error = String(e).slice(0, 400); }
await browser.close();
fs.writeFileSync(path.join(OUT, `report-${WIDTH}.json`), JSON.stringify(report, null, 1));
if (BUDGET_MS) {
  const bad = report.topics.filter((t) => (t.settled.median ?? 1e9) > BUDGET_MS || (t.usable.median ?? 1e9) > BUDGET_MS);
  if (bad.length) { console.log(`BUDGET FAIL (${BUDGET_MS} ms median):`, bad.map((t) => t.label).join(', ')); process.exit(1); }
  console.log('BUDGET OK');
}
process.exit(report.error ? 1 : 0);
