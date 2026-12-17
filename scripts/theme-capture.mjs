#!/usr/bin/env node
// Light/dark screenshots of the topic view for the sun/moon toggle (17 Dec 2026).
// Signs in through the app's own login route, opens the newest topic, and captures at 1366 and 390 px:
// light, the toggle's position next to the topic gear, dark after a click, and dark after a reload
// (the choice is remembered), the gear menu, the Share dialog and the editor in edit mode in dark. Prints measured
// facts (toggle/gear boxes, data-theme, labels) and, in dark, the WCAG contrast of text against its real background
// for the main surfaces.
//
//   THEME_BASE=http://127.0.0.1:8198 THEME_EMAIL=... THEME_PASS=... THEME_OUT=dir node scripts/theme-capture.mjs
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const base = process.env.THEME_BASE || 'http://127.0.0.1:8198';
const email = process.env.THEME_EMAIL;
const password = process.env.THEME_PASS;
const out = process.env.THEME_OUT || 'screenshots/theme-capture';
if (!email || !password) throw new Error('THEME_EMAIL and THEME_PASS are required');
fs.mkdirSync(out, { recursive: true });

const facts = [];
const browser = await chromium.launch({ headless: true });

async function login(page) {
  await page.goto(`${base}/?layout=rizzoma`, { waitUntil: 'domcontentloaded' });
  const res = await page.evaluate(async ({ email, password }) => {
    await fetch('/api/auth/csrf', { credentials: 'include' });
    const raw = document.cookie.split('; ').find((e) => e.startsWith('XSRF-TOKEN='));
    const csrf = raw ? decodeURIComponent(raw.split('=')[1] || '') : '';
    const r = await fetch('/api/auth/login', {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ email, password }),
    });
    return r.status;
  }, { email, password });
  if (res !== 200) throw new Error(`login status ${res}`);
}

async function openTopic(page) {
  const topics = await page.evaluate(async () => {
    const r = await fetch('/api/topics?limit=5', { credentials: 'include' });
    return r.ok ? r.json() : null;
  });
  const list = Array.isArray(topics) ? topics : (topics?.topics || topics?.items || []);
  const id = list[0]?._id || list[0]?.id;
  if (!id) throw new Error('no topic to open');
  await page.goto(`${base}/?layout=rizzoma#/topic/${id}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="theme-toggle"]', { timeout: 30000 });
  await page.waitForTimeout(1500);
  return id;
}

async function measure(page, label) {
  const m = await page.evaluate(() => {
    const t = document.querySelector('[data-testid="theme-toggle"]');
    const g = document.querySelector('.gear-menu-container');
    const a = document.querySelector('.user-avatar-small');
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    return {
      theme: document.documentElement.getAttribute('data-theme'),
      label: t?.getAttribute('aria-label'), title: t?.getAttribute('title'),
      toggle: box(t), gear: box(g), avatar: box(a),
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  facts.push({ label, ...m });
  return m;
}

// WCAG contrast of each matched element's text colour against the first opaque background up its ancestor chain.
async function contrastReport(page, label) {
  const rows = await page.evaluate(() => {
    const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map((x) => parseFloat(x)); return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 }; };
    const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.5) return c.rgb; } return parse(getComputedStyle(document.documentElement).backgroundColor)?.rgb || [255, 255, 255]; };
    const probes = {
      'blip text': '.blip-text, .ProseMirror p', 'topic title': '.blip-text h1, .topic-title, .blip-text strong',
      'topics list title': '.topics-list .topic-title, .topic-item-title, .topic-list-item .title',
      'topics list snippet': '.topic-item-snippet, .topic-list-item .snippet, .topic-snippet',
      'nav tab label': '.nav-tab, .navigation-panel a, .nav-label', 'toolbar button': '.collab-btn',
      'reply box placeholder': '.write-reply, .reply-placeholder, [placeholder]', 'link': '.blip-text a, a',
      'menu item': '.gear-menu-item, .gear-dropdown button, .dropdown-item', 'mention chip': '.mention',
      'tag chip': '.hashtag, .tag', 'search input': 'input[type=search], .search-input input, input',
      'right panel label': '.right-tools-panel span, .rtp-label', 'date': '.blip-date, .blip-time, .topic-date', 'notice bar': '.notification-bar-text',
    };
    const out = [];
    for (const [name, sel] of Object.entries(probes)) {
      const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length && (e.textContent || '').trim());
      if (!el) { out.push({ name, missing: true }); continue; }
      const fg = parse(getComputedStyle(el).color).rgb, bg = bgOf(el);
      const r = (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
      out.push({ name, fg: `rgb(${fg})`, bg: `rgb(${bg})`, ratio: +r.toFixed(2) });
    }
    return out;
  });
  facts.push({ label: `${label} contrast`, rows });
}

async function clickByName(page, name) {
  const b = page.getByRole('button', { name, exact: true }).first();
  if (await b.count()) { await b.click(); return true; }
  return false;
}

for (const [w, h] of [[1366, 900], [390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await login(page);
  await openTopic(page);
  await measure(page, `${w} light`);
  await page.screenshot({ path: path.join(out, `${w}-1-light.png`) });
  await page.click('[data-testid="theme-toggle"]');
  await page.waitForTimeout(500);
  await measure(page, `${w} dark after click`);
  await page.screenshot({ path: path.join(out, `${w}-2-dark.png`) });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="theme-toggle"]', { timeout: 30000 });
  await page.waitForTimeout(1500);
  await measure(page, `${w} dark after reload`);
  await page.screenshot({ path: path.join(out, `${w}-3-dark-reload.png`) });
  await contrastReport(page, `${w} dark`);
  // Share dialog (a modal) in dark
  if (await clickByName(page, '🔒 Share') || await page.locator('button:has-text("Share")').first().click().then(() => true, () => false)) {
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(out, `${w}-5-dark-share-modal.png`) });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    const cancel = page.getByRole('button', { name: 'Cancel' }).first();
    if (await cancel.count() && await cancel.isVisible()) await cancel.click();
  }
  // Editor in edit mode in dark
  const edit = page.getByRole('button', { name: 'Edit', exact: true }).first();
  if (await edit.count() && await edit.isVisible()) {
    await edit.click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(out, `${w}-6-dark-edit-mode.png`) });
    await contrastReport(page, `${w} dark edit`);
    const done = page.getByRole('button', { name: 'Done', exact: true }).first();
    if (await done.count() && await done.isVisible()) await done.click();
    await page.waitForTimeout(400);
  }
  if (w === 1366) {
    // topic gear menu open in dark mode (menus must stay in place and readable)
    await page.click('.gear-btn');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(out, `${w}-4-dark-gear-menu.png`) });
    await page.keyboard.press('Escape');
  }
  // back to light for the next viewport's fresh context; also proves the switch back
  await page.click('[data-testid="theme-toggle"]');
  await page.waitForTimeout(400);
  await measure(page, `${w} light again`);
  facts.push({ label: `${w} page errors`, errors });
  await ctx.close();
}
await browser.close();
fs.writeFileSync(path.join(out, 'facts.json'), JSON.stringify(facts, null, 1));
console.log(JSON.stringify(facts, null, 1));
