#!/usr/bin/env node
// How many bytes does opening a topic move, and are they compressed? (3 Dec 2026: Liliia, "the topic needs 1 to 3 minutes
// to load" while every server answer took well under 2 s: a slow link and an uncompressed payload would explain it.)
// Walks the same pages the client walks (topic, participants, blips in pages of 500, unread) as a non-owner editor and
// reports, per request, the decoded size and the size on the wire (PerformanceResourceTiming, with the browser's own
// Accept-Encoding), then the time it would take at 1, 3 and 10 Mbit/s.
// Run:  GDRIVE_ROOT=... node scripts/perf/topic-payload.mjs      Env: TOPICS="id:label,...", LIVE_BASE, RIZZOMA_VPS
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const VPS = process.env.RIZZOMA_VPS || 'root@138.201.62.161';
const TOPICS = (process.env.TOPICS || '').split(',').filter(Boolean).map((s) => { const [id, label] = s.split(':'); return { id, label: label || id.slice(0, 8) }; });
if (!TOPICS.length || !process.env.GDRIVE_ROOT) { console.log('TOPICS and GDRIVE_ROOT are required'); process.exit(2); }
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = /^(RIZZOMA_MODERN_FRACTAL2_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const access = (action, id) => { try { execFileSync('ssh', ['-o', 'BatchMode=yes', VPS, `python3 /tmp/ns_access.py ${action} '${env.RIZZOMA_MODERN_FRACTAL2_USER}' ${id} >/dev/null`], { stdio: 'ignore', timeout: 180000 }); } catch { console.log('access', action, id, 'failed'); } };

const browser = await chromium.launch({ headless: true });
try {
  for (const T of TOPICS) {
    access('add', T.id);
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 600 } });
    const page = await ctx.newPage(); page.setDefaultTimeout(120000);
    const k = page.keyboard;
    await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
    await page.getByPlaceholder('Email address').click(); await k.type(env.RIZZOMA_MODERN_FRACTAL2_USER, { delay: 8 });
    await page.getByPlaceholder('Password', { exact: true }).click(); await k.type(env.RIZZOMA_MODERN_FRACTAL2_PASSWORD, { delay: 8 });
    await page.locator('.submit-btn').click();
    await page.locator('.shell-auth-logout').waitFor({ timeout: 30000 });
    await sleep(1500);
    const out = await page.evaluate(async (id) => {
      const rows = [];
      const get = async (u) => {
        const t0 = performance.now();
        const r = await fetch(u, { credentials: 'include' });
        const txt = await r.text();
        rows.push({ u: u.replace(/[0-9a-f]{32}/g, 'ID').replace(/bookmark=[^&]+/, 'bookmark=..'), status: r.status, decoded: txt.length, ms: Math.round(performance.now() - t0), txt });
        return txt;
      };
      await get(`/api/topics/${id}`);
      await get(`/api/waves/${id}/participants`);
      let url = `/api/blips?waveId=${id}&limit=500`; let blips = 0; let pages = 0;
      for (let i = 0; i < 80; i += 1) {
        const txt = await get(url); pages += 1;
        let j = null; try { j = JSON.parse(txt); } catch { break; }
        const list = j.blips || j.items || j.rows || (Array.isArray(j) ? j : []);
        blips += list.length;
        const bm = j.bookmark || j.nextBookmark || j.next;
        if (!bm || list.length === 0) break;
        url = `/api/blips?waveId=${id}&limit=500&bookmark=${encodeURIComponent(bm)}`;
      }
      await get(`/api/waves/${id}/unread`);
      const res = performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/')).map((e) => ({ n: e.name.replace(/[0-9a-f]{32}/g, 'ID').replace(/bookmark=[^&]+/, 'bookmark=..').slice(-70), enc: e.encodedBodySize, dec: e.decodedBodySize, xfer: e.transferSize }));
      return { rows: rows.map((r) => ({ ...r, txt: undefined })), blips, pages, res };
    }, T.id);
    const dec = out.rows.reduce((a, b) => a + b.decoded, 0);
    const wire = out.res.reduce((a, b) => a + (b.enc || b.xfer || 0), 0);
    const apiMs = out.rows.reduce((a, b) => a + b.ms, 0);
    const mb = (x) => (x / 1048576).toFixed(2);
    console.log(`${T.label}: ${out.blips} blips in ${out.pages} pages | decoded ${mb(dec)} MB | on the wire ${mb(wire)} MB (${wire && dec ? Math.round((100 * wire) / dec) : '?'}%) | api time ${apiMs} ms`);
    for (const bw of [1, 3, 10]) console.log(`   at ${bw} Mbit/s: ${((wire * 8) / (bw * 1e6)).toFixed(0)} s on the wire (${((dec * 8) / (bw * 1e6)).toFixed(0)} s if uncompressed)`);
    console.log('   biggest:', out.res.sort((a, b) => (b.dec || 0) - (a.dec || 0)).slice(0, 3).map((r) => `${Math.round((r.dec || 0) / 1024)}KB dec / ${Math.round((r.enc || 0) / 1024)}KB enc ${r.n}`).join(' | '));
    await ctx.close();
    access('remove', T.id);
  }
} finally { await browser.close(); }
