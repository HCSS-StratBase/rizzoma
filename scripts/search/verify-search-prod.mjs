// Production check of search as a NON-OWNER (Fractal Tester 1), one-shot, on a private Xvfb display:
//   GDRIVE_ROOT=... xvfb-run -a -s "-screen 0 1600x1000x24 -nolisten tcp" node scripts/search/verify-search-prod.mjs <outDir>
// Fractal Tester 2 creates two scratch topics through the API: a fixture shared with Tester 1 (English, Ukrainian and
// Russian blips, a phrase split by bold, a NEAR pair, a pasted password) and a private topic with a unique word that
// Tester 1 must NOT find. Tester 1 then types each query into the real search box at 1366, 1600 and 390 px; every
// screenshot is saved and the /api/search answers (results, counts, timings) are written to results.json.
// Both scratch topics are deleted at the end. Credentials are read from SYSTEM_CREDENTIALS.env and never printed.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = (process.env.RIZZOMA_BASE_URL || 'https://138-201-62-161.nip.io').replace(/\/$/, '');
const OUT = process.argv[2] || path.resolve('screenshots', 'search-prod');
const RUN = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
if (!process.env.GDRIVE_ROOT) throw new Error('set GDRIVE_ROOT (the Google Drive root holding SYSTEM_CREDENTIALS.env)');

const vars = {};
for (const line of fs.readFileSync(path.join(process.env.GDRIVE_ROOT, 'SYSTEM_CREDENTIALS.env'), 'utf8').split('\n')) {
  const m = /^(RIZZOMA_MODERN_FRACTAL[12]_(?:USER|PASSWORD))=(.*)$/.exec(line.replace(/\r$/, ''));
  if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const T1 = { email: vars.RIZZOMA_MODERN_FRACTAL1_USER, password: vars.RIZZOMA_MODERN_FRACTAL1_PASSWORD, name: 'Fractal Tester 1' };
const T2 = { email: vars.RIZZOMA_MODERN_FRACTAL2_USER, password: vars.RIZZOMA_MODERN_FRACTAL2_PASSWORD, name: 'Fractal Tester 2' };
if (!T1.email || !T2.email) throw new Error('test account credentials missing');

// the unique words must not share the run id with the fixture title, or the re-ranker rightly links them
const UNIQ = () => Math.random().toString(36).slice(2, 10);
const PRIVATE_WORD = `zqprivate${UNIQ()}`;
const PASSWORD_WORD = `hunter${UNIQ()}`;
const FIXTURE = [
  'Законопроєкт про мобілізацію обговорювали у Верховній Раді: депутати сперечалися про строки служби.',
  'Земельная реформа вызвала споры: фермеры требуют отсрочки продажи земли.',
  'Satellite images show the depot was allegedly <span style="font-weight: bold;">struck</span> twice by drones last night.',
  'The drone attack on the refinery came after a long pause.',
  'Integrum scraping works through the browser session, not through the login form.',
  `Test login for the dashboard: password: ${PASSWORD_WORD}`,
];
const QUERIES = [
  { id: 'phrase', q: '"allegedly struck"', expect: 'allegedly' },
  { id: 'boolean', q: 'Integrum AND (scrap* OR crawl*) NOT password', expect: 'Integrum scraping' },
  { id: 'near', q: 'drone NEAR/3 refinery', expect: 'refinery' },
  { id: 'ukrainian-morphology', q: 'мобілізація', expect: 'мобілізацію' },
  { id: 'english-to-ukrainian', q: 'draft law on mobilisation', expect: 'мобілізацію' },
  { id: 'english-to-russian', q: 'land reform', expect: 'Земельная' },
  { id: 'no-access-negative', q: PRIVATE_WORD, expectNone: true, mustNotContain: PRIVATE_WORD, mustNotTopic: 'private' },
  { id: 'masked-password', q: PASSWORD_WORD, expectNone: true, mustNotContain: PASSWORD_WORD },
];
const VIEWS = [
  { name: '1366', viewport: { width: 1366, height: 900 } },
  { name: '1600', viewport: { width: 1600, height: 1000 } },
  { name: '390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
];

async function signIn(browser, user, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, ...opts });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  await page.getByPlaceholder('Email address').click();
  await page.keyboard.type(user.email, { delay: 10 });
  await page.getByPlaceholder('Password', { exact: true }).click();
  await page.keyboard.type(user.password, { delay: 10 });
  await page.locator('.submit-btn').click();
  await page.locator('.shell-auth-logout').waitFor({ timeout: 20000 });
  return { ctx, page };
}

async function api(page, method, url, body) {
  return page.evaluate(async ({ method, url, body }) => {
    const raw = document.cookie.split('; ').find((e) => e.startsWith('XSRF-TOKEN='));
    const csrf = raw ? decodeURIComponent(raw.split('=')[1] || '') : '';
    const t0 = performance.now();
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, credentials: 'include', body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, ms: Math.round(performance.now() - t0) };
  }, { method, url, body });
}

const report = { base: BASE, run: RUN, when: new Date().toISOString(), searcher: T1.name, owner: T2.name, queries: [], latency: {} };
const browser = await chromium.launch({ headless: false });
let owner;
const created = [];
try {
  owner = await signIn(browser, T2);
  await api(owner.page, 'GET', '/api/auth/csrf');
  const fx = await api(owner.page, 'POST', '/api/topics', { title: `ZZ SCRATCH search fixture ${RUN}`, content: `<h1>ZZ SCRATCH search fixture ${RUN}</h1><ul><li>Search fixture</li></ul>` });
  const fixtureId = fx.json?.id || fx.json?._id;
  if (!fixtureId) throw new Error(`fixture topic not created: ${fx.status}`);
  created.push(fixtureId);
  for (const html of FIXTURE) {
    const b = await api(owner.page, 'POST', '/api/blips', { waveId: fixtureId, parentId: null, content: `<ul><li>${html}</li></ul>` });
    if (b.status >= 300) throw new Error(`blip not created: ${b.status}`);
  }
  const share = await api(owner.page, 'POST', `/api/waves/${fixtureId}/participants`, { emails: [T1.email], role: 'editor' });
  report.share_status = share.status;
  const pv = await api(owner.page, 'POST', '/api/topics', { title: `ZZ SCRATCH search private ${RUN}`, content: `<h1>ZZ SCRATCH search private ${RUN}</h1><ul><li>Only the owner can read ${PRIVATE_WORD}</li></ul>` });
  const privateId = pv.json?.id || pv.json?._id;
  if (privateId) created.push(privateId);
  report.fixture_topic = fixtureId;
  report.private_topic = privateId;

  // wait until the indexer has the content (positive control as the owner)
  let indexedAfter = null;
  for (let i = 0; i < 40 && indexedAfter === null; i += 1) {
    const r = await api(owner.page, 'GET', `/api/search?q=${encodeURIComponent(PRIVATE_WORD)}`);
    const r2 = await api(owner.page, 'GET', `/api/search?q=${encodeURIComponent('"allegedly struck"')}`);
    if ((r.json?.results || []).length && (r2.json?.results || []).length) indexedAfter = (i + 1) * 3;
    else await sleep(3000);
  }
  report.indexed_within_seconds = indexedAfter;
  report.owner_finds_private_word = indexedAfter !== null;

  for (const view of VIEWS) {
    const t1 = await signIn(browser, T1, { viewport: view.viewport, isMobile: view.isMobile, hasTouch: view.hasTouch, deviceScaleFactor: view.deviceScaleFactor });
    for (const q of QUERIES) {
      await t1.page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' });
      await sleep(3500);
      const box = t1.page.locator('input.search-query').first();
      const visible = await box.isVisible().catch(() => false);
      if (visible) {
        await box.click();
        await t1.page.keyboard.type(q.q, { delay: 25 });
        await t1.page.keyboard.press('Enter');
        await t1.page.waitForSelector('[data-testid="search-summary"]', { timeout: 15000 }).catch(() => undefined);
        await sleep(3500);
      }
      const png = path.join(OUT, `${view.name}-${q.id}.png`);
      await t1.page.screenshot({ path: png });
      const res = await api(t1.page, 'GET', `/api/search?q=${encodeURIComponent(q.q)}`);
      const results = res.json?.results || [];
      const found = q.expect ? results.some((r) => String(r.snippetHtml).replace(/<[^>]+>/g, '').includes(q.expect)) : null;
      const hidden = q.id === 'no-access-negative' || q.id === 'masked-password';
      report.queries.push({
        view: view.name, id: q.id, query: hidden ? '(unique word)' : q.q, png, searchBoxVisible: visible,
        status: res.status, mode: res.json?.mode, results: results.length, wordMatches: res.json?.wordMatches,
        foundExpected: found,
        // the hard requirement: the private topic and the password never reach the searcher; zero results is the ideal
        leak: q.mustNotContain ? results.some((r) => String(r.snippetHtml).includes(q.mustNotContain) || r.waveId === report.private_topic) : null,
        ok: q.expectNone ? results.length === 0 : found === true,
        top: results.slice(0, 3).map((r) => ({ topic: r.topicTitle, by: r.matchedBy, snippet: String(r.snippetHtml).replace(/<[^>]+>/g, '').slice(0, 90) })),
        timings: res.json?.timings, clientMs: res.ms,
      });
    }
    if (view.name === '1366') {
      for (const [label, q] of [['hybrid', 'draft law on mobilisation'], ['keyword', 'Integrum AND (scrap* OR crawl*)']]) {
        const ms = [];
        const server = [];
        for (let i = 0; i < 10; i += 1) {
          const r = await api(t1.page, 'GET', `/api/search?q=${encodeURIComponent(q)}`);
          ms.push(r.ms); server.push(r.json?.timings?.total_ms ?? null);
        }
        const sorted = [...ms].sort((a, b) => a - b);
        report.latency[label] = { client_ms: ms, server_total_ms: server, p50: sorted[4], p95: sorted[9] };
      }
    }
    await t1.ctx.close();
  }
  const t1 = await signIn(browser, T1);
  await t1.page.goto(`${BASE}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' }); await sleep(3500);
  await t1.page.locator('[data-testid="search-help-toggle"]').click(); await sleep(800);
  await t1.page.screenshot({ path: path.join(OUT, '1366-help-popover.png') });
  await t1.ctx.close();
} finally {
  if (owner) {
    for (const id of created) {
      const d = await api(owner.page, 'DELETE', `/api/topics/${id}`).catch(() => ({ status: 'error' }));
      (report.cleanup ||= []).push({ id, status: d.status });
    }
    await owner.ctx.close();
  }
  await browser.close();
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(report, null, 1));
  const failed = report.queries.filter((q) => !q.ok);
  console.log(`queries ${report.queries.length}, failed ${failed.length}; indexed within ${report.indexed_within_seconds}s; results in ${OUT}/results.json`);
}
