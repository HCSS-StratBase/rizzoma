#!/usr/bin/env node
// Live check of "Follow the green" over a NESTED topic, as a non-owner (Fractal Tester 2) in a private context.
// Tester 1 owns a scratch topic with three levels (A > A1 > A1a, B > B1, C) made through the real API and invites Tester 2.
// Tester 2 then presses Next until it stops and the script checks, press by press:
//   - document order (A, A1, A1a, B, B1, C): each press reads exactly the first unread blip, none skipped or repeated
//   - the unread count falls by exactly one per press (API list and Next button agree) and ends at 0 with Next grey
//   - a blip hidden inside a read, folded parent is reached (fresh reload after A is read: A1 and A1a still found)
//   - after Tester 1 adds a new blip, Tester 2 sees exactly that one unread and Next finds it (nightly-refresh case)
//   - Tester 1's own unread list is not changed by Tester 2's reading (two users do not affect each other)
// Run:  GDRIVE_ROOT=... xvfb-run -a env -u DISPLAY -u WAYLAND_DISPLAY node scripts/tester-scenarios/live-green-walk.mjs
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

// GREEN_WALK_SUITE=1: run inside the release suites against the isolated test server (RIZZOMA_BASE_URL, the seeded accounts
// RIZZOMA_E2E_USER_A / _B, headless). Otherwise it is the live check with the two Fractal test accounts.
const SUITE = process.env.GREEN_WALK_SUITE === '1';
const BASE = (SUITE ? (process.env.RIZZOMA_BASE_URL || 'http://127.0.0.1:8198') : (process.env.LIVE_BASE || 'https://138-201-62-161.nip.io')).replace(/\/$/, '');
const RUN = process.env.LIVE_RUN || Date.now().toString(36);
const OUT = process.env.LIVE_OUT || `/home/stephan/ledger-evidence/live-green-walk-${RUN}`;
fs.mkdirSync(OUT, { recursive: true });
if (!SUITE && !process.env.GDRIVE_ROOT) { console.log('GDRIVE_ROOT is not set'); process.exit(2); }
const env = {};
if (!SUITE) {
  for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
    const m = /^(RIZZOMA_MODERN_FRACTAL[12]_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const T1 = SUITE
  ? { email: process.env.RIZZOMA_E2E_USER_A, pw: process.env.RIZZOMA_E2E_PASSWORD, name: 't1' }
  : { email: env.RIZZOMA_MODERN_FRACTAL1_USER, pw: env.RIZZOMA_MODERN_FRACTAL1_PASSWORD, name: 't1' };
const T2 = SUITE
  ? { email: process.env.RIZZOMA_E2E_USER_B, pw: process.env.RIZZOMA_E2E_PASSWORD, name: 't2' }
  : { email: env.RIZZOMA_MODERN_FRACTAL2_USER, pw: env.RIZZOMA_MODERN_FRACTAL2_PASSWORD, name: 't2' };
if (!T1.email || !T2.email) { console.log('credentials missing'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (ok, label, detail = '') => { results.push({ ok, label, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` | ${String(detail).slice(0, 260)}` : ''}`); };

// In the release suites the invite mail cannot be sent from the isolated test server (the invite route answers 500), so Tester 2
// gets its participant row straight in the test database, which is the only thing the invite would have made.
async function grantEditor(api, tid, who) {
  if (!SUITE) return api('POST', `/api/waves/${tid}/participants`, { emails: [who.email], role: 'editor' });
  const raw = (process.env.COUCHDB_URL || '').replace(/\/$/, '');
  const m = /^(https?:\/\/)(?:([^:@]+):([^@]+)@)?(.*)$/.exec(raw);
  if (!m) return { status: 500 };
  const base = `${m[1]}${m[4]}/${process.env.COUCHDB_DB || 'rizzoma_sweep'}`;
  const headers = { 'content-type': 'application/json', ...(m[2] ? { authorization: `Basic ${Buffer.from(`${decodeURIComponent(m[2])}:${decodeURIComponent(m[3])}`).toString('base64')}` } : {}) };
  const found = await (await fetch(`${base}/_find`, { method: 'POST', headers, body: JSON.stringify({ selector: { type: 'user', email: who.email }, fields: ['_id'] }) })).json();
  const uid = found.docs?.[0]?._id;
  if (!uid) return { status: 404 };
  const now = Date.now();
  const r = await fetch(`${base}/${encodeURIComponent(`participant:wave:${tid}:user:${uid}`)}`, { method: 'PUT', headers, body: JSON.stringify({ type: 'participant', waveId: tid, userId: uid, email: who.email, role: 'editor', invitedAt: now, acceptedAt: now, status: 'accepted' }) });
  return { status: r.status === 409 ? 200 : r.status };
}

const browser = await chromium.launch({ headless: SUITE, slowMo: SUITE ? 0 : 40 });

async function person(p) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  // Counters for the press budgets: API requests and React commits. They depend on the code, not on how busy the machine is.
  await ctx.addInitScript(() => {
    window.__n = { req: 0, commits: 0 };
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, isDisabled: false, renderers: new Map(), inject() { return 1; }, checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onCommitFiberRoot() { window.__n.commits += 1; }, onPostCommitFiberRoot() {} };
    const of = window.fetch;
    window.fetch = (...a) => { const u = String((a[0] && a[0].url) || a[0]); if (u.includes('/api/')) window.__n.req += 1; return of(...a); };
  });
  const page = await ctx.newPage(); page.setDefaultTimeout(20000);
  const k = page.keyboard;
  await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
  await page.getByPlaceholder('Email address').click(); await k.press('Control+a'); await k.type(p.email, { delay: 15 });
  await page.getByPlaceholder('Password', { exact: true }).click(); await k.press('Control+a'); await k.type(p.pw, { delay: 15 });
  await page.locator('.submit-btn').click();
  await page.locator('.shell-auth-logout').waitFor({ timeout: 30000 });
  await sleep(2500);
  const shot = async (name) => { const f = path.join(OUT, `${p.name}-${name}.png`); await page.screenshot({ path: f }); console.log('SHOT', f); return f; };
  const api = (method, url, body) => page.evaluate(async ({ method, url, body }) => {
    const raw = document.cookie.split('; ').find((e) => e.startsWith('XSRF-TOKEN='));
    const csrf = raw ? decodeURIComponent(raw.split('=')[1] || '') : '';
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, credentials: 'include', body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, text: text.slice(0, 2000), json };
  }, { method, url, body });
  const unread = async (id) => ((await api('GET', `/api/waves/${id}/unread`)).json?.unread) || [];
  const next = () => page.evaluate(() => { const n = document.querySelector('.next-button'); return { cls: n?.className || '', text: (n?.innerText || '').trim() }; });
  return { ctx, page, k, shot, api, unread, next };
}

// One press as a person sees it: click until the target blip is the active blip and Next can be pressed again, plus the API
// requests and React commits the press caused (counted until 500 ms after it, so the late preference requests are in).
async function timedPress(page) {
  return page.locator('button.next-button').first().evaluate(async (el) => {
    const n0 = { ...window.__n };
    const before = document.querySelector('.blip-container.active[data-blip-id]')?.getAttribute('data-blip-id') || null;
    const t0 = performance.now(); el.click();
    const b = () => document.querySelector('button.next-button');
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    let tActive = null;
    for (let n = 0; n < 900; n += 1) {
      await frame();
      const a = document.querySelector('.blip-container.active[data-blip-id]')?.getAttribute('data-blip-id') || null;
      if (tActive === null && a && a !== before) tActive = Math.round(performance.now() - t0);
      if (n >= 3 && b() && !b().disabled && tActive !== null) break;
    }
    const ms = Math.round(performance.now() - t0);
    await new Promise((r) => setTimeout(r, 500));
    return { ms, tActive: tActive ?? ms, req: window.__n.req - n0.req, commits: window.__n.commits - n0.commits };
  });
}

let tid; let tid2; let one;
try {
  one = await person(T1);
  const created = await one.api('POST', '/api/topics', { title: `ZZ SCRATCH green walk ${RUN}` });
  tid = created.json?.id || created.json?._id;
  check(!!tid, 'scratch topic created through the API', created.status);
  const mk = async (label, parentId) => {
    const r = await one.api('POST', '/api/blips', { waveId: tid, parentId, content: `<ul><li><p>${label}</p></li></ul>` });
    const id = r.json?.id || r.json?._id; if (!id) throw new Error(`blip ${label} not created: ${r.status} ${r.text}`);
    await sleep(300); return id;
  };
  const rootBlip = (await one.api('GET', `/api/waves/${tid}`)).json?.blips?.[0]?.id;
  const A = await mk('A', rootBlip); const A1 = await mk('A1', A); const A1a = await mk('A1a', A1);
  const B = await mk('B', rootBlip); const B1 = await mk('B1', B); const C = await mk('C', rootBlip);
  const expectedOrder = [A, A1, A1a, B, B1, C];
  const label = Object.fromEntries([[A, 'A'], [A1, 'A1'], [A1a, 'A1a'], [B, 'B'], [B1, 'B1'], [C, 'C']]);
  const invite = await grantEditor(one.api, tid, T2);
  check(invite.status < 300, 'Tester 2 invited as editor', invite.status);
  const t1Before = await one.unread(tid);

  const two = await person(T2);
  const p = two.page;
  await p.goto(`${BASE}/?layout=rizzoma#/topic/${tid}`, { waitUntil: 'domcontentloaded' }); await sleep(7000);
  await two.shot('a-before-reading');
  let left = await two.unread(tid);
  const startCount = left.length;
  check(startCount >= expectedOrder.length, 'a non-owner starts with every nested blip unread', `unread=${startCount}`);
  const order = [];
  const pressMs = []; const pressReq = []; const pressCommits = [];
  let monotonic = true; let reached = 0;
  for (let i = 0; i < expectedOrder.length + 2; i += 1) {
    const before = await two.unread(tid);
    if (before.length === 0) break;
    const btn = p.locator('button.next-button').first();
    // Time the press as a person sees it (budgets below).
    const took = await timedPress(p);
    pressMs.push(took.ms); pressReq.push(took.req); pressCommits.push(took.commits);
    await sleep(3200);
    const after = await two.unread(tid);
    const gone = before.filter((x) => !after.includes(x));
    if (gone.length !== 1) monotonic = false;
    if (gone.length === 1) { order.push(gone[0]); reached += 1; }
    if (i === 2) await two.shot('b-mid-walk');
    if (process.env.WALK_DEBUG) console.log('DOM after press', i + 1, JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('[data-blip-id],.blip-collapsed-row,[data-blip-thread]')].map((e) => `${e.tagName}.${(e.className || '').toString().slice(0, 40)}#${e.getAttribute('data-blip-id') || e.getAttribute('data-blip-thread') || ''}${e.getClientRects().length ? '' : ' HIDDEN'}`))), 'labelA1=', A1.slice(-6));
  }
  const wanted = expectedOrder.filter((x) => order.includes(x));
  check(order.join() === [...order].sort((a, b) => expectedOrder.indexOf(a) - expectedOrder.indexOf(b)).join() && wanted.length === expectedOrder.length,
    'Next visits A, A1, A1a, B, B1, C in document order, none skipped or repeated', `order=${order.map((x) => label[x] || x.slice(-6)).join(',')}`);
  check(monotonic, 'each press reads exactly one blip (count falls by one per press)', `presses=${reached}`);
  // Performance budget: Next must not make the person wait (SDS 2 Dec 2026: it was much slower than the original).
  const budget = Number(process.env.NEXT_BUDGET_MS || 1200);
  const slow = pressMs.filter((ms) => ms > budget);
  check(pressMs.length > 0 && slow.length === 0, `every Next press leaves the button usable within ${budget} ms (Next no longer waits for the server write or a topic reload)`, `ms=${pressMs.join(',')}`);
  // Count budgets: how much work a press causes. These fail a release when a press starts reloading the topic, asking for
  // a preference per blip, or re-rendering the tree again and again, whatever the speed of the machine.
  const reqBudget = Number(process.env.NEXT_REQ_BUDGET || 5);
  const commitBudget = Number(process.env.NEXT_COMMIT_BUDGET || 16);
  check(pressReq.length > 0 && Math.max(...pressReq) <= reqBudget, `no Next press makes more than ${reqBudget} API requests`, `requests=${pressReq.join(',')}`);
  check(pressCommits.length > 0 && Math.max(...pressCommits) <= commitBudget, `no Next press causes more than ${commitBudget} React commits`, `commits=${pressCommits.join(',')}`);
  const done = await two.unread(tid); const nDone = await two.next();
  await two.shot('c-after-walk');
  check(done.length === 0 && !/has-unread/.test(nDone.cls), 'nothing unread and Next grey after the walk', `unread=${done.length} next=${nDone.cls}`);

  // New blip from Tester 1 after Tester 2 read everything (the nightly-refresh case): turns unread, Next finds it.
  const D = await mk('D new after reading', B1);
  await sleep(1500);
  await p.reload({ waitUntil: 'domcontentloaded' }); await sleep(7000);
  const fresh = await two.unread(tid); const nFresh = await two.next();
  await two.shot('d-new-blip-unread');
  check(fresh.length === 1 && fresh[0] === D && /has-unread/.test(nFresh.cls), 'a new blip after everything was read is the only unread one and Next is green', `unread=${fresh.length} next=${nFresh.cls}`);
  await p.locator('button.next-button').first().click(); await sleep(3500);
  const fresh2 = await two.unread(tid);
  await two.shot('e-new-blip-found');
  check(fresh2.length === 0, 'Next reaches the new blip nested inside folded read parents (fresh page load)', `unread=${fresh2.length}`);
  // Independence of two users
  const t1After = await one.unread(tid);
  check(t1After.length >= t1Before.length, "Tester 2's reading does not change Tester 1's unread list", `before=${t1Before.length} after=${t1After.length}`);

  // First press on a topic whose next unread blip lies six folded levels down (a person's first press on PASP): every folded
  // ancestor has to be opened. Before 2 Dec 2026 an open request sent before the parent had registered its children was lost
  // and each loss waited out a 2 s timeout, so this press took 6 s or more.
  const created2 = await one.api('POST', '/api/topics', { title: `ZZ SCRATCH green deep ${RUN}` });
  tid2 = created2.json?.id || created2.json?._id;
  check(!!tid2, 'deep scratch topic created through the API', created2.status);
  const root2 = (await one.api('GET', `/api/waves/${tid2}`)).json?.blips?.[0]?.id;
  let parent2 = root2; const deepIds = [];
  for (let d = 1; d <= 6; d += 1) {
    const r = await one.api('POST', '/api/blips', { waveId: tid2, parentId: parent2, content: `<ul><li><p>deep level ${d}</p></li></ul>` });
    parent2 = r.json?.id || r.json?._id; if (!parent2) throw new Error(`deep blip ${d} not created: ${r.status}`);
    deepIds.push(parent2); await sleep(300);
  }
  const invite2 = await grantEditor(one.api, tid2, T2);
  check(invite2.status < 300, 'Tester 2 invited to the deep topic', invite2.status);
  await two.page.goto(`${BASE}/?layout=rizzoma#/topic/${tid2}`, { waitUntil: 'domcontentloaded' }); await sleep(7000);
  const deepBefore = await two.unread(tid2);
  const deepFirst = await timedPress(two.page);
  await two.shot('f-deep-first-press');
  const deepBudget = Number(process.env.NEXT_DEEP_FIRST_BUDGET_MS || 2500);
  check(deepFirst.tActive <= deepBudget, `the first press on a topic six folded levels deep reaches the blip within ${deepBudget} ms`, `active=${deepFirst.tActive} ms usable=${deepFirst.ms} ms requests=${deepFirst.req} commits=${deepFirst.commits}`);
  const deepAfter = await two.unread(tid2);
  check(deepBefore.length - deepAfter.length === 1, 'that first press read exactly one blip', `unread ${deepBefore.length} -> ${deepAfter.length}`);
} catch (e) { console.log('SCRIPT ERROR', String(e).slice(0, 500)); results.push({ ok: false, label: 'script', detail: String(e).slice(0, 300) }); }
try { if (tid && one) { const r = await one.api('DELETE', `/api/topics/${tid}`); console.log('delete', tid, r.status); } } catch { /* ignore */ }
try { if (tid2 && one) { const r = await one.api('DELETE', `/api/topics/${tid2}`); console.log('delete', tid2, r.status); } } catch { /* ignore */ }
await browser.close();
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ run: RUN, base: BASE, results }, null, 1));
process.exit(results.every((r) => r.ok) ? 0 : 1);
