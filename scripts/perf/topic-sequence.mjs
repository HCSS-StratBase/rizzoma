#!/usr/bin/env node
// Does one long browser session get slower? (3 Dec 2026, Liliia: after the last unread blip, "it tries to load the topic
// for like 5 minutes ... all other topics are also lagging now, so I need to reload the page".) Opens topics one after
// another inside ONE page (no reload, as a person clicks through the topic list), each time measuring how long the topic
// takes to become ready, the JS heap, the number of DOM nodes, live Y.js/socket objects and pending timers, and,
// every few topics, a run of Next presses. A reload at the end shows what a fresh page costs for comparison.
// Run:  GDRIVE_ROOT=... node scripts/perf/topic-sequence.mjs   Env: TOPICS="id:label,...", ROUNDS=4, RATE=4, PRESSES=6
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const VPS = process.env.RIZZOMA_VPS || 'root@138.201.62.161';
const ROUNDS = Number(process.env.ROUNDS || 4);
const RATE = Number(process.env.RATE || 4);
const PRESSES = Number(process.env.PRESSES || 6);
const TOPICS = (process.env.TOPICS || '').split(',').filter(Boolean).map((s) => { const [id, label] = s.split(':'); return { id, label: label || id.slice(0, 8) }; });
if (!TOPICS.length || !process.env.GDRIVE_ROOT) { console.log('TOPICS and GDRIVE_ROOT are required'); process.exit(2); }
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = /^(RIZZOMA_MODERN_FRACTAL2_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const access = (action, id) => { try { execFileSync('ssh', ['-o', 'BatchMode=yes', VPS, `python3 /tmp/ns_access.py ${action} '${env.RIZZOMA_MODERN_FRACTAL2_USER}' ${id} >/dev/null`], { stdio: 'ignore', timeout: 180000 }); } catch { console.log('access', action, id, 'failed'); } };

const browser = await chromium.launch({ headless: true, args: ['--enable-precise-memory-info'] });
for (const T of TOPICS) access('add', T.id);
try {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 600 } });
  await ctx.addInitScript(() => {
    window.__lt = [];
    window.__ws = 0; window.__timers = 0;
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push({ t: e.startTime, d: e.duration }); }).observe({ entryTypes: ['longtask'] }); } catch { /* not supported */ }
    const WS = window.WebSocket; window.WebSocket = function (...a) { window.__ws += 1; return new WS(...a); }; window.WebSocket.prototype = WS.prototype;
    const si = window.setInterval; window.setInterval = function (...a) { window.__timers += 1; return si.apply(this, a); };
  });
  const page = await ctx.newPage(); page.setDefaultTimeout(240000);
  const k = page.keyboard;
  await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
  await page.getByPlaceholder('Email address').click(); await k.type(env.RIZZOMA_MODERN_FRACTAL2_USER, { delay: 8 });
  await page.getByPlaceholder('Password', { exact: true }).click(); await k.type(env.RIZZOMA_MODERN_FRACTAL2_PASSWORD, { delay: 8 });
  await page.locator('.submit-btn').click();
  await page.locator('.shell-auth-logout').waitFor({ timeout: 30000 });
  await sleep(2000);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  let n = 0;
  const snap = () => page.evaluate(() => ({ heapMB: Math.round(performance.memory.usedJSHeapSize / 1048576), dom: document.getElementsByTagName('*').length, ws: window.__ws, intervals: window.__timers, lt: window.__lt.length }));
  for (let r = 0; r < ROUNDS; r += 1) {
    for (const T of TOPICS) {
      n += 1;
      const t0 = Date.now();
      await page.evaluate((id) => { window.location.hash = `#/topic/${id}`; }, T.id);
      let ready = null;
      while (Date.now() - t0 < 180000) {
        const ok = await page.evaluate(() => !!document.querySelector('button.next-button') && !Array.from(document.querySelectorAll('.loading, .topic-loading')).some((e) => /Loading/i.test(e.textContent || '') && e.offsetParent) && (document.querySelector('.topic-content-view, .blip-text')?.textContent || '').trim().length > 0).catch(() => false);
        if (ok) { ready = Date.now() - t0; break; }
        await sleep(100);
      }
      await sleep(1500);
      let pressMs = [];
      for (let i = 0; i < PRESSES; i += 1) {
        const p0 = Date.now();
        const clicked = await page.evaluate(() => { const b = document.querySelector('button.next-button'); if (!b || b.disabled) return false; b.click(); return true; });
        if (!clicked) break;
        await sleep(900);
        pressMs.push(Date.now() - p0 - 900);
      }
      const s = await snap();
      console.log(JSON.stringify({ n, round: r + 1, topic: T.label, readyMs: ready, ...s }));
    }
  }
  const t1 = Date.now();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('button.next-button').first().waitFor({ timeout: 120000 }).catch(() => {});
  console.log(JSON.stringify({ after: 'reload', ms: Date.now() - t1, ...(await snap().catch(() => ({}))) }));
} finally {
  await browser.close();
  for (const T of TOPICS) if (process.env.KEEP_ACCESS !== '1') access('remove', T.id);
}
