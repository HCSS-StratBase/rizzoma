#!/usr/bin/env node
// How long does OPENING a topic take on a slow laptop? (3 Dec 2026: Liliia reported 1 to 10 minutes of "Loading..." on a
// 13.3 inch laptop while the server answered every request in well under 2 s.) Measured as a non-owner editor (Fractal
// Tester 2) in a private browser context, with the page's CPU slowed by a factor (Chrome Emulation.setCPUThrottlingRate)
// to stand in for a weaker machine, and the network slowed (Emulation + Network.emulateNetworkConditions).
//
// Per topic and per CPU factor, from navigation to:
//   chrome     first blip text visible
//   ready      "Loading..." gone and the Next button usable
//   settled    no long task for 1.5 s
// plus long tasks (count, total ms, longest), DOM nodes, JS heap, requests and bytes.
//
// Run:  GDRIVE_ROOT=... node scripts/perf/topic-open-throttled.mjs
// Env:  LIVE_BASE, TOPICS="id:label,..." , RATES="1,4,6", NET=fast|slow|none (default none), WIDTH, HEIGHT, OUT,
//       RIZZOMA_VPS (access rows are added and removed again on the VPS through /tmp/ns_access.py), KEEP_ACCESS=1.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const WIDTH = Number(process.env.WIDTH || 1100);
const HEIGHT = Number(process.env.HEIGHT || 600);
const RATES = (process.env.RATES || '1,4,6').split(',').map(Number);
const NET = process.env.NET || 'none';
const OUT = process.env.OUT || `/home/stephan/ledger-evidence/topic-open-${Date.now().toString(36)}`;
const VPS = process.env.RIZZOMA_VPS || 'root@138.201.62.161';
const TOPICS = (process.env.TOPICS || '').split(',').filter(Boolean).map((s) => { const [id, label] = s.split(':'); return { id, label: label || id.slice(0, 8) }; });
if (!TOPICS.length) { console.log('TOPICS is not set'); process.exit(2); }
if (!process.env.GDRIVE_ROOT) { console.log('GDRIVE_ROOT is not set'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = /^(RIZZOMA_MODERN_FRACTAL2_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
if (!env.RIZZOMA_MODERN_FRACTAL2_USER) { console.log('credentials missing'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const access = (action, id) => {
  try {
    execFileSync('ssh', ['-o', 'BatchMode=yes', VPS, `python3 /tmp/ns_access.py ${action} '${env.RIZZOMA_MODERN_FRACTAL2_USER}' ${id} >/dev/null`], { stdio: 'ignore', timeout: 180000 });
  } catch (e) { console.log(`access ${action} ${id} failed`, String(e).slice(0, 80)); }
};

const INIT = () => {
  window.__lt = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push({ t: e.startTime, d: e.duration }); }).observe({ entryTypes: ['longtask'] }); } catch { /* not supported */ }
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

const NETPROFILE = {
  none: null,
  fast: { offline: false, latency: 40, downloadThroughput: (10 * 1024 * 1024) / 8, uploadThroughput: (2 * 1024 * 1024) / 8 },
  slow: { offline: false, latency: 250, downloadThroughput: (1.5 * 1024 * 1024) / 8, uploadThroughput: (0.4 * 1024 * 1024) / 8 },
};

const browser = await chromium.launch({ headless: true });
const report = { when: new Date().toISOString(), base: BASE, width: WIDTH, height: HEIGHT, net: NET, runs: [] };
try {
  for (const T of TOPICS) {
    access('add', T.id);
    for (const rate of RATES) {
      const ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
      await ctx.addInitScript(INIT);
      const page = await ctx.newPage(); page.setDefaultTimeout(240000);
      let bytes = 0; let requests = 0;
      page.on('response', async (r) => { requests += 1; try { const h = r.headers()['content-length']; if (h) bytes += Number(h); } catch { /* ignore */ } });
      await login(page);
      await page.goto('about:blank');
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate });
      if (NETPROFILE[NET]) { await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', NETPROFILE[NET]); }
      bytes = 0; requests = 0;
      const net = new Map();
      await cdp.send('Network.enable');
      cdp.on('Network.requestWillBeSent', (e) => { net.set(e.requestId, { url: e.request.url.replace(/[0-9a-f]{32}(:b[0-9a-z]+)?/g, 'ID').replace(/bookmark=[^&]+/, 'bookmark=..').slice(0, 90), enc: 0, ce: '' }); });
      cdp.on('Network.responseReceived', (e) => { const r = net.get(e.requestId); if (r) r.ce = (e.response.headers['content-encoding'] || e.response.headers['Content-Encoding'] || '-'); });
      cdp.on('Network.loadingFinished', (e) => { const r = net.get(e.requestId); if (r) r.enc = e.encodedDataLength; });
      const t0 = Date.now();
      await page.goto(`${BASE}/?layout=rizzoma#/topic/${T.id}`, { waitUntil: 'domcontentloaded' });
      let chrome = null; let ready = null;
      const deadline = t0 + 240000;
      while (Date.now() < deadline) {
        const st = await page.evaluate(() => ({
          loading: !!Array.from(document.querySelectorAll('.loading, .topic-loading')).find((e) => /Loading/i.test(e.textContent || '') && e.offsetParent),
          blips: document.querySelectorAll('.blip-container').length,
          text: (document.querySelector('.topic-content-view, .blip-text')?.textContent || '').trim().length,
          next: !!document.querySelector('button.next-button'),
        })).catch(() => null);
        if (st && st.text > 0 && chrome === null) chrome = Date.now() - t0;
        if (st && !st.loading && st.next && st.text > 0) { ready = Date.now() - t0; break; }
        await sleep(100);
      }
      // settled: no long task for 1.5 s
      let settled = null;
      const s0 = Date.now();
      while (Date.now() - s0 < 120000) {
        const lt = await page.evaluate(() => window.__lt.slice(-1)[0]?.t ?? 0).catch(() => 0);
        const now = await page.evaluate(() => performance.now()).catch(() => 0);
        if (now - lt > 1500 + 0) { settled = Date.now() - t0 - 1500; break; }
        await sleep(300);
      }
      const m = await page.evaluate(() => ({
        lt: window.__lt, dom: document.getElementsByTagName('*').length, blips: document.querySelectorAll('.blip-container').length,
        heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
      }));
      const ltTotal = Math.round(m.lt.reduce((a, b) => a + b.d, 0));
      const ltMax = Math.round(m.lt.reduce((a, b) => Math.max(a, b.d), 0));
      const row = { topic: T.label, rate, chromeMs: chrome, readyMs: ready, settledMs: settled, longTasks: m.lt.length, longTaskTotalMs: ltTotal, longTaskMaxMs: ltMax, dom: m.dom, blipContainers: m.blips, heapMB: m.heapMB, requests, bytesKB: Math.round(bytes / 1024) };
      const all = [...net.values()];
      row.transferKB = Math.round(all.reduce((a, b) => a + b.enc, 0) / 1024);
      row.apiKB = Math.round(all.filter((r) => r.url.includes('/api/')).reduce((a, b) => a + b.enc, 0) / 1024);
      row.assetKB = Math.round(all.filter((r) => r.url.includes('/assets/')).reduce((a, b) => a + b.enc, 0) / 1024);
      row.uncompressedApi = all.filter((r) => r.url.includes('/api/') && (r.ce === '-' || r.ce === '') && r.enc > 20000).length;
      row.top = all.sort((a, b) => b.enc - a.enc).slice(0, 6).map((r) => `${Math.round(r.enc / 1024)}KB ${r.ce} ${r.url}`);
      report.runs.push(row);
      console.log(JSON.stringify(row));
      await page.screenshot({ path: path.join(OUT, `${T.label}-x${rate}.png`) });
      await ctx.close();
    }
    if (process.env.KEEP_ACCESS !== '1') access('remove', T.id);
  }
} finally {
  await browser.close();
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  console.log('report:', path.join(OUT, 'report.json'));
}
