#!/usr/bin/env node
// Measures what one press of "Next" (follow the green) costs AS A PERSON SEES IT, on real imported topics, as a non-owner
// editor (Fractal Tester 2) in a private browser context. Never touches SDS's own read records.
//
// Per press, measured inside the page from the click:
//   frame      click -> the next frame after the click was painted (event timing, "interaction to next paint")
//   active     click -> the target blip is the active blip
//   painted    click -> the target blip is inside the viewport and has kept its place for two frames (painted and scrolled)
//   usable     click -> Next can be pressed again
//   commits    React commits during the press, requests, long tasks (> 50 ms) and their total
// Cold = a fresh browser context (empty HTTP cache, first visit). Warm = the same context visiting the topic again.
// The read marks of the test account are reset (its own rows only) before each run, so every run starts from the same state.
//
// Run:  GDRIVE_ROOT=... xvfb-run -a env -u WAYLAND_DISPLAY node scripts/perf/next-latency.mjs
// Env:  LIVE_BASE, TOPICS="id:label:presses,..."  (presses default 30), WIDTH (1366), HEIGHT (900),
//       MODES="cold,warm" (default both), OUT, RESET=1 (default; needs ssh to RIZZOMA_VPS and /tmp/ns_access.py there),
//       TRACE=1 (Chrome trace of the run; the worst press is analysed), BUDGET_MS / BUDGET_P95_MS / BUDGET_FIRST_MS (fail the run).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const WIDTH = Number(process.env.WIDTH || 1366);
const HEIGHT = Number(process.env.HEIGHT || 900);
const OUT = process.env.OUT || `/home/stephan/ledger-evidence/next-latency-${Date.now().toString(36)}`;
const MODES = (process.env.MODES || 'cold,warm').split(',').filter(Boolean);
const RESET = process.env.RESET !== '0';
const TRACE = process.env.TRACE === '1';
const VPS = process.env.RIZZOMA_VPS || 'root@138.201.62.161';
const BUDGET_MS = Number(process.env.BUDGET_MS || 0);
const BUDGET_P95_MS = Number(process.env.BUDGET_P95_MS || 0);
const BUDGET_FIRST_MS = Number(process.env.BUDGET_FIRST_MS || 0);
const TOPICS = (process.env.TOPICS || '').split(',').filter(Boolean).map((s) => { const [id, label, n] = s.split(':'); return { id, label: label || id.slice(0, 8), presses: Number(n || 30) }; });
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
const r0 = (x) => (x === null || x === undefined ? null : Math.round(x));

function resetReads(topicId) {
  if (!RESET) return;
  const u = env.RIZZOMA_MODERN_FRACTAL2_USER;
  try {
    execFileSync('ssh', ['-o', 'BatchMode=yes', VPS, `python3 /tmp/ns_access.py remove '${u}' ${topicId} >/dev/null; python3 /tmp/ns_access.py add '${u}' ${topicId} >/dev/null`], { stdio: 'ignore', timeout: 120000 });
  } catch (e) { console.log('reset failed (is /tmp/ns_access.py on the VPS?)', String(e).slice(0, 80)); }
}

const INIT = () => {
  window.__p = { f: [], lt: [], ev: [] };
  window.__commits = 0;
  // A minimal devtools hook so React reports every commit (works in production builds).
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject() { return 1; }, checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {},
    onCommitFiberRoot() { window.__commits += 1; }, onPostCommitFiberRoot() {},
  };
  const of = window.fetch;
  window.fetch = async (...a) => {
    const t0 = performance.now();
    const u = String((a[0] && a[0].url) || a[0]);
    const m = (a[1] && a[1].method) || 'GET';
    try {
      const r = await of(...a);
      window.__p.f.push({ u: u.replace(/[0-9a-f]{32}(:b[0-9a-z]+)?/g, 'ID').replace(/\?.*/, '').slice(0, 80), m, t0, t1: performance.now(), s: r.status });
      return r;
    } catch (e) { window.__p.f.push({ u: u.slice(0, 80), m, t0, t1: performance.now(), s: 0 }); throw e; }
  };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__p.lt.push({ t: e.startTime, d: e.duration }); }).observe({ entryTypes: ['longtask'] }); } catch { /* not supported */ }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__p.ev.push({ n: e.name, t: e.startTime, d: e.duration, pe: e.processingEnd }); }).observe({ type: 'event', durationThreshold: 16, buffered: true }); } catch { /* not supported */ }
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
const PRESS = async (n) => {
  const p = window.__p; p.f.length = 0; p.lt.length = 0; p.ev.length = 0;
  const btn = document.querySelector('button.next-button');
  if (!btn || btn.disabled) return { skipped: true, why: btn ? 'disabled' : 'no button' };
  const activeId = () => document.querySelector('.blip-container.active[data-blip-id]')?.getAttribute('data-blip-id') || null;
  const before = activeId();
  const c0 = window.__commits;
  const t0 = performance.now();
  performance.mark(`press-${n}-start`);
  btn.click();
  let tFrame = null; let tActive = null; let tPainted = null; let tUsable = null; let sawDisabled = false;
  let lastTop = null; let stable = 0; let target = before;
  await new Promise((resolve) => {
    let frames = 0;
    const tick = () => {
      frames += 1;
      const now = performance.now();
      if (frames === 2 && tFrame === null) tFrame = now - t0; // the frame after the click was produced
      const b = document.querySelector('button.next-button');
      if (b && b.disabled) sawDisabled = true;
      const a = activeId();
      if (a && a !== before && tActive === null) { tActive = now - t0; target = a; }
      if (target && target !== before && tPainted === null) {
        const el = document.querySelector(`.blip-container.active[data-blip-id="${target}"]`);
        if (el) {
          const r = el.getBoundingClientRect();
          const inView = r.bottom > 0 && r.top < window.innerHeight && r.height > 0;
          if (lastTop !== null && Math.abs(r.top - lastTop) < 1 && inView) stable += 1; else stable = 0;
          lastTop = r.top;
          if (stable >= 2) tPainted = now - t0;
        }
      }
      if (tUsable === null && b && !b.disabled && (sawDisabled || now - t0 > 1500)) tUsable = now - t0;
      if ((tUsable !== null && tPainted !== null) || now - t0 > 12000) resolve(true); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  performance.mark(`press-${n}-end`);
  const ev = p.ev.filter((e) => e.n === 'click' && e.t >= t0 - 5).sort((x, y) => y.d - x.d)[0];
  return {
    skipped: false, before, target, tFrame, tEvent: ev ? ev.d : null, tActive, tPainted, tUsable,
    commits: window.__commits - c0,
    fetches: p.f.map((f) => ({ u: f.u, m: f.m, at: Math.round(f.t0 - t0), ms: Math.round(f.t1 - f.t0) })),
    longTasks: p.lt.filter((l) => l.t >= t0 - 5).map((l) => ({ at: Math.round(l.t - t0), d: Math.round(l.d) })),
  };
};

function summarise(label, mode, rows) {
  const ok = rows.filter((r) => !r.skipped && r.tPainted !== null);
  const col = (k) => ok.map((r) => r[k]);
  const worst = ok.length ? ok.reduce((a, b) => (b.tPainted > a.tPainted ? b : a)) : null;
  const first = rows.find((r) => !r.skipped);
  return {
    label, mode, presses: ok.length, blocked: rows.filter((r) => r.skipped).length, unfinished: rows.filter((r) => !r.skipped && r.tPainted === null).length,
    painted: { median: r0(median(col('tPainted'))), p95: r0(pct(col('tPainted'), 0.95)), max: r0(Math.max(...col('tPainted'), 0)) },
    active: { median: r0(median(col('tActive'))), p95: r0(pct(col('tActive'), 0.95)) },
    frame: { median: r0(median(col('tFrame'))), p95: r0(pct(col('tFrame'), 0.95)) },
    event: { median: r0(median(ok.map((r) => r.tEvent ?? 0))), p95: r0(pct(ok.map((r) => r.tEvent ?? 0), 0.95)) },
    usable: { median: r0(median(col('tUsable'))), p95: r0(pct(col('tUsable'), 0.95)) },
    commitsMedian: median(ok.map((r) => r.commits)), requestsMedian: median(ok.map((r) => r.fetches.length)),
    longTaskMsMedian: r0(median(ok.map((r) => r.longTasks.reduce((s, l) => s + l.d, 0)))),
    firstPress: first && !first.skipped ? { painted: r0(first.tPainted), active: r0(first.tActive), usable: r0(first.tUsable) } : null,
    worst: worst ? { n: rows.indexOf(worst) + 1, painted: r0(worst.tPainted), fetches: worst.fetches, longTasks: worst.longTasks, commits: worst.commits } : null,
  };
}

// Reads a Chrome trace and sums the main-thread work between the press-N-start and press-N-end user timing marks.
function analyseTrace(file, n) {
  let events;
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); events = Array.isArray(j) ? j : j.traceEvents; } catch { return null; }
  const mark = (name) => events.find((e) => e.name === name && (e.cat || '').includes('user_timing'));
  const a = mark(`press-${n}-start`); const b = mark(`press-${n}-end`);
  if (!a || !b) return null;
  const inWin = events.filter((e) => e.ph === 'X' && e.pid === a.pid && e.tid === a.tid && e.ts >= a.ts && e.ts <= b.ts && e.dur > 0);
  const groups = new Map();
  for (const e of inWin) {
    let key = e.name;
    if (e.name === 'FunctionCall' || e.name === 'EvaluateScript') {
      const d = e.args?.data || {}; key = `${e.name} ${d.functionName || ''} ${(d.url || '').split('/').pop()}:${d.lineNumber ?? ''}`.trim();
    }
    const g = groups.get(key) || { key, ms: 0, n: 0 }; g.ms += e.dur / 1000; g.n += 1; groups.set(key, g);
  }
  return { windowMs: Math.round((b.ts - a.ts) / 1000), top: [...groups.values()].sort((x, y) => y.ms - x.ms).slice(0, 14).map((g) => ({ key: g.key, ms: Math.round(g.ms), n: g.n })) };
}

const browser = await chromium.launch({ headless: false, slowMo: 0 });
const report = { base: BASE, width: WIDTH, at: new Date().toISOString(), runs: [] };
let failed = false;
try {
  for (const T of TOPICS) {
    let ctx = null; let page = null;
    for (const mode of MODES) {
      resetReads(T.id);
      if (mode === 'cold' || !ctx) {
        if (ctx) await ctx.close();
        ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
        await ctx.addInitScript(INIT);
        page = await ctx.newPage(); page.setDefaultTimeout(40000);
        await login(page);
      }
      await page.goto('about:blank');
      const traceFile = path.join(OUT, `trace-${T.label}-${mode}-${WIDTH}.json`);
      if (TRACE) await browser.startTracing(page, { path: traceFile, categories: ['devtools.timeline', 'blink.user_timing', 'v8.execute', 'disabled-by-default-devtools.timeline', 'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.cpu_profiler.hires'] });
      await page.goto(`${BASE}/?layout=rizzoma#/topic/${T.id}`, { waitUntil: 'domcontentloaded' });
      await page.locator('button.next-button').first().waitFor({ timeout: 40000 });
      await sleep(mode === 'cold' ? 2500 : 2500);
      const rows = [];
      for (let i = 0; i < T.presses; i += 1) {
        await sleep(800);
        const r = await page.evaluate(PRESS, i + 1);
        rows.push(r);
        if (r.skipped) { console.log(`${T.label} ${mode} press ${i + 1}: skipped (${r.why})`); if (r.why !== 'disabled') break; }
      }
      if (TRACE) await browser.stopTracing();
      const s = summarise(T.label, mode, rows);
      if (TRACE && s.worst) s.worstTrace = analyseTrace(traceFile, s.worst.n);
      report.runs.push({ ...s, rows });
      console.log(`${T.label} ${mode} ${WIDTH}px: ${s.presses} presses | painted med ${s.painted.median} p95 ${s.painted.p95} max ${s.painted.max} | active med ${s.active.median} | frame med ${s.frame.median} | usable med ${s.usable.median} | commits/press ${s.commitsMedian} requests/press ${s.requestsMedian} | long tasks med ${s.longTaskMsMedian} ms | first press painted ${s.firstPress?.painted} | worst press #${s.worst?.n} ${s.worst?.painted} ms`);
      if (s.worstTrace) console.log('  worst press trace:', JSON.stringify(s.worstTrace));
      if (BUDGET_MS && (s.painted.median ?? 1e9) > BUDGET_MS) { failed = true; console.log(`  BUDGET FAIL: median ${s.painted.median} > ${BUDGET_MS}`); }
      if (BUDGET_P95_MS && (s.painted.p95 ?? 1e9) > BUDGET_P95_MS) { failed = true; console.log(`  BUDGET FAIL: p95 ${s.painted.p95} > ${BUDGET_P95_MS}`); }
      if (BUDGET_FIRST_MS && mode === 'cold' && (s.firstPress?.painted ?? 1e9) > BUDGET_FIRST_MS) { failed = true; console.log(`  BUDGET FAIL: first press ${s.firstPress?.painted} > ${BUDGET_FIRST_MS}`); }
      await page.screenshot({ path: path.join(OUT, `${T.label}-${mode}-${WIDTH}.png`) });
    }
    if (ctx) await ctx.close();
  }
} catch (e) { console.log('SCRIPT ERROR', String(e).slice(0, 400)); report.error = String(e).slice(0, 400); failed = true; }
await browser.close();
fs.writeFileSync(path.join(OUT, `report-${WIDTH}.json`), JSON.stringify(report, null, 1));
console.log(failed ? 'RESULT: FAIL' : 'RESULT: OK');
process.exit(failed ? 1 : 0);
