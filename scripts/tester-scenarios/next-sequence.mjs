#!/usr/bin/env node
// Does Next walk the unread blips of a REAL, scattered pattern in the order the page shows them?
//
// A test account (Fractal Tester 2) is given a COPY of a real account's read marks for some topics (scripts/tester-scenarios/
// real_pattern_reads.py; the real account's own records are only read) so it sees the same unread blips. For each topic:
//   1. open it, unfold everything once and read the order of all blips in the DOM: that is the order the page shows them
//   2. open it again from a fresh state and press Next up to PRESSES times; per press log the blip that was opened, its index
//      in page order, its index in the server's unread order, whether it was the lowest-index unread blip still remaining,
//      and whether it is visible and in the viewport
//   3. assert: (a) the first press lands on the first unread blip in page order, (b) every press lands on the next unread
//      blip in page order, none skipped, none repeated, (c) the target is visible and scrolled into view, (d) after a reload the
//      unread list is exactly the unread blips that were not opened
// Run:  GDRIVE_ROOT=... xvfb-run -a env -u WAYLAND_DISPLAY node scripts/tester-scenarios/next-sequence.mjs
// Env:  LIVE_BASE, TOPICS="id:label,..." , REAL_USER (the real account id), PRESSES (40), OUT, WIDTH/HEIGHT, RIZZOMA_VPS
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const BASE = (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const VPS = process.env.RIZZOMA_VPS || 'root@138.201.62.161';
const REAL = process.env.REAL_USER || '0b997d49bf636cdd371819e136000a5a';
const PRESSES = Number(process.env.PRESSES || 40);
const WIDTH = Number(process.env.WIDTH || 1366);
const HEIGHT = Number(process.env.HEIGHT || 900);
const OUT = process.env.OUT || `/home/stephan/ledger-evidence/next-sequence-${Date.now().toString(36)}`;
const TOPICS = (process.env.TOPICS || '').split(',').filter(Boolean).map((s) => { const [id, label] = s.split(':'); return { id, label: label || id.slice(0, 8) }; });
if (!TOPICS.length) { console.log('TOPICS is not set'); process.exit(2); }
if (!process.env.GDRIVE_ROOT) { console.log('GDRIVE_ROOT is not set'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const env = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = /^(RIZZOMA_MODERN_FRACTAL2_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const EMAIL = env.RIZZOMA_MODERN_FRACTAL2_USER;
if (!EMAIL) { console.log('credentials missing'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (id) => String(id).split(':').pop();
const results = [];
const check = (ok, label, detail = '') => { results.push({ ok, label, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` | ${String(detail).slice(0, 300)}` : ''}`); };
const remote = (args) => execFileSync('ssh', ['-o', 'BatchMode=yes', VPS, `python3 /tmp/real_pattern_reads.py ${args}`], { encoding: 'utf8', timeout: 300000 });

async function login(page) {
  const k = page.keyboard;
  await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
  await page.getByPlaceholder('Email address').click(); await k.press('Control+a'); await k.type(EMAIL, { delay: 12 });
  await page.getByPlaceholder('Password', { exact: true }).click(); await k.press('Control+a'); await k.type(env.RIZZOMA_MODERN_FRACTAL2_PASSWORD, { delay: 12 });
  await page.locator('.submit-btn').click();
  await page.locator('.shell-auth-logout').waitFor({ timeout: 30000 });
  await sleep(2000);
}
const unreadApi = (page, id) => page.evaluate(async (tid) => {
  const j = await (await fetch(`/api/waves/${tid}/unread`, { credentials: 'include' })).json();
  return { unread: j.unread || [], positions: j.positions || [], parentOf: j.parentOf || {} };
}, id);
const openTopic = async (page, id) => {
  await page.goto('about:blank');
  await page.goto(`${BASE}/?layout=rizzoma#/topic/${id}`, { waitUntil: 'domcontentloaded' });
  await page.locator('button.next-button').first().waitFor({ timeout: 40000 });
  await sleep(6000);
};

const browser = await chromium.launch({ headless: false });
const ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
const page = await ctx.newPage(); page.setDefaultTimeout(40000);
const report = { base: BASE, at: new Date().toISOString(), width: WIDTH, topics: [] };
const topicIds = TOPICS.map((t) => t.id).join(' ');
try {
  await login(page);
  for (const T of TOPICS) {
    console.log(`\n=== ${T.label} (${T.id.slice(0, 8)}) ===`);
    console.log(remote(`copy '${EMAIL}' ${REAL} ${T.id}`).trim());
    // 1. the unread list as the server numbers it, then walk Next from a fresh state until it is done
    await openTopic(page, T.id);
    const server = await unreadApi(page, T.id);
    const serverIndex = new Map(server.unread.map((id, i) => [id, i]));
    const unreadSet = new Set(server.unread);
    console.log(`unread ${server.unread.length}`);
    const log = [];
    const opened = [];
    for (let i = 0; i < Math.min(PRESSES, server.unread.length); i += 1) {
      await sleep(900);
      const unreadBefore = new Set((await unreadApi(page, T.id)).unread);
      const r = await page.evaluate(async () => {
        const btn = document.querySelector('button.next-button');
        if (!btn || btn.disabled) return { skipped: true };
        btn.click();
        // settle: Next opens folded blips, scrolls, activates and marks read
        for (let n = 0; n < 12; n += 1) await new Promise((res) => requestAnimationFrame(res));
        await new Promise((res) => setTimeout(res, 1500));
        return { skipped: false };
      });
      if (!r.skipped) {
        // which blip was opened: the one that stopped being unread (the server's own record of the press)
        const unreadAfter = new Set((await unreadApi(page, T.id)).unread);
        const gone = [...unreadBefore].filter((id) => !unreadAfter.has(id));
        r.id = gone.length === 1 ? gone[0] : (gone.length === 0 ? null : `MANY:${gone.length}`);
        const seen = await page.evaluate((id) => {
          if (!id) return { visible: false, inView: false };
          const els = [...document.querySelectorAll(`[data-blip-id="${CSS.escape(id)}"]`)].filter((e) => !e.classList.contains('child-blip-wrapper') && !e.classList.contains('collapsed') && e.getClientRects().length > 0);
          const el = els[0];
          const rect = el ? el.getBoundingClientRect() : null;
          return { visible: !!el, inView: !!rect && rect.bottom > 0 && rect.top < window.innerHeight };
        }, r.id);
        r.visible = seen.visible; r.inView = seen.inView;
      }
      if (r.skipped) { log.push({ n: i + 1, note: 'Next is disabled' }); break; }
      opened.push(r.id);
      log.push({ n: i + 1, id: r.id, visible: r.visible, inView: r.inView });
    }
    // 2. the order the page shows everything that was opened: the DOM, read after the walk
    const dom = await page.evaluate(() => {
      const seen = new Set(); const order = [];
      for (const el of document.querySelectorAll('[data-blip-id]')) {
        const id = el.getAttribute('data-blip-id'); if (id && !seen.has(id)) { seen.add(id); order.push(id); }
      }
      return order;
    });
    const domIndex = new Map(dom.map((id, i) => [id, i]));
    const notInPage = opened.filter((id) => !domIndex.has(id));
    const expected = [...opened].filter((id) => domIndex.has(id)).sort((a, b) => domIndex.get(a) - domIndex.get(b));
    const unreadNow = new Set(unreadSet);
    let allNext = true; let allVisible = true;
    console.log('press | blip opened | page index | server index | lowest page index among the unread left | right? | visible, in view');
    for (const l of log) {
      if (l.note) { console.log(`${l.n} | ${l.note}`); continue; }
      const lowest = [...unreadNow].filter((id) => domIndex.has(id)).sort((a, b) => domIndex.get(a) - domIndex.get(b))[0];
      const ok = l.id === lowest;
      if (!ok) allNext = false;
      if (!(l.visible && l.inView)) allVisible = false;
      unreadNow.delete(l.id);
      console.log(`${String(l.n).padStart(3)} | ${short(l.id).padEnd(24)} | ${String(domIndex.get(l.id) ?? '-').padStart(5)} | ${String(serverIndex.get(l.id) ?? '-').padStart(5)} | ${short(lowest).padEnd(24)} | ${ok ? 'yes' : 'NO '} | ${l.visible && l.inView ? 'yes' : 'NO'}`);
    }
    const inOrder = opened.length > 0 && opened.join() === expected.join();
    const pressed = log.filter((l) => !l.note);
    check(pressed.length > 0 && pressed[0].id === expected[0], `${T.label}: (a) the first press lands on the first unread blip in page order`, `opened ${short(opened[0])}, page order says ${short(expected[0])}`);
    check(inOrder && allNext, `${T.label}: (b) every press lands on the next unread blip in page order, none skipped or repeated`, `${pressed.filter((l, i) => l.id === expected[i]).length} of ${pressed.length} presses right; repeated=${opened.length - new Set(opened).size}; not found in the page=${notInPage.length}`);
    check(allVisible && pressed.length > 0, `${T.label}: (c) every target is visible and scrolled into view`, `${pressed.filter((l) => l.visible && l.inView).length} of ${pressed.length}`);
    const complete = opened.length >= server.unread.length;
    check(new Set(opened).size === opened.length && opened.every((id) => unreadSet.has(id)) && (!complete || opened.length === server.unread.length), `${T.label}: every blip opened was unread and opened once; with enough presses, all unread were opened`, `opened ${opened.length} of ${server.unread.length} unread`);
    const serverOrderOk = server.unread.slice(0, opened.length).join() === expected.join();
    check(serverOrderOk, `${T.label}: the server's unread order starts with exactly the blips opened, in page order`, serverOrderOk ? '' : `server first ${short(server.unread[0])}, page first ${short(expected[0])}`);

    // (d) the state survives a reload: exactly the blips that were opened are no longer unread
    await sleep(2500);
    await openTopic(page, T.id);
    const after = await unreadApi(page, T.id);
    const stillUnread = new Set(after.unread);
    const wronglyUnread = opened.filter((id) => stillUnread.has(id));
    const wronglyRead = [...unreadSet].filter((id) => !opened.includes(id) && !stillUnread.has(id));
    check(wronglyUnread.length === 0 && wronglyRead.length === 0, `${T.label}: (d) after a reload exactly the blips that were opened are read`, `opened but still unread=${wronglyUnread.length}, read without being opened=${wronglyRead.length}, unread now ${after.unread.length}`);
    await page.screenshot({ path: path.join(OUT, `${T.label}-${WIDTH}.png`) });
    report.topics.push({ label: T.label, id: T.id, unread: server.unread.length, serverOrderIsPageOrder: serverOrderOk, log });
    console.log(remote(`remove '${EMAIL}' ${T.id}`).trim());
  }
} catch (e) {
  console.log('SCRIPT ERROR', String(e).slice(0, 400)); results.push({ ok: false, label: 'script', detail: String(e).slice(0, 300) });
  try { console.log(remote(`remove '${EMAIL}' ${topicIds}`).trim()); } catch { /* ignore */ }
}
await browser.close();
fs.writeFileSync(path.join(OUT, `report-${WIDTH}.json`), JSON.stringify({ ...report, results }, null, 1));
const failed = results.filter((r) => !r.ok).length;
console.log(`\nRESULT: ${failed ? `FAIL (${failed} checks)` : 'OK'}`);
process.exit(failed ? 1 : 0);
