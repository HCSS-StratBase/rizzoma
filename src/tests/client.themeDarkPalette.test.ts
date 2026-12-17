// @vitest-environment node
// House-navy dark theme: the generated stylesheet must be current, scoped to dark mode only,
// and its text colours must meet WCAG AA against the navy surfaces.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-ignore: plain ES module script without type declarations
import * as gen from '../../scripts/gen-dark-theme.mjs';

const OUT = path.resolve(__dirname, '../client/styles/theme-dark.generated.css');
const { NAVY, mapValue, contrast, rgbOf, parseColour, applySpriteFilter, spritePreimage } = gen as any;

describe('house-navy dark theme', () => {
  const { css } = gen.generate();

  it('generated stylesheet is up to date (run node scripts/gen-dark-theme.mjs)', () => {
    expect(fs.readFileSync(OUT, 'utf8')).toBe(css);
  });

  it('every generated selector is scoped to html[data-theme=dark], so light mode cannot change', () => {
    const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors: string[] = [];
    body.replace(/([^{}@;]+)\{/g, (_m: string, sel: string) => { selectors.push(sel.trim()); return ''; });
    const ruleSelectors = selectors.filter((s) => !/^@|^\d|^(from|to)$/.test(s) && !/^\(/.test(s));
    expect(ruleSelectors.length).toBeGreaterThan(500);
    for (const s of ruleSelectors) {
      if (s.startsWith('media') || s.startsWith('supports')) continue;
      for (const part of s.split(',')) expect(part.trim()).toMatch(/^html\[data-theme='dark'\]/);
    }
  });

  it('uses the house tokens for page and panel', () => {
    expect(NAVY.bg).toBe('#0d1f3c');
    expect(NAVY.panel).toBe('#1a3761');
    expect(NAVY.gold).toBe('#dbad50');
    expect(NAVY.text).toBe('#e8edf3');
    expect(mapValue('background', '#fff')).toBe(NAVY.panel);
    expect(mapValue('background-color', 'white')).toBe(NAVY.panel);
  });

  it('body, muted and link text meet WCAG AA (4.5:1) on page and panel', () => {
    const surfaces = [NAVY.bg, NAVY.panel, NAVY.raised].map(rgbOf);
    for (const light of ['#000', '#333', '#294158', '#666', '#2a6fb0', '#1a73e8', '#c0392b', '#2e7d32']) {
      const mapped = mapValue('color', light) ?? light;
      for (const s of surfaces.slice(0, 2)) expect(contrast(parseColour(mapped).rgb, s)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(rgbOf(NAVY.text), rgbOf(NAVY.panel))).toBeGreaterThanOrEqual(7);
  });

  it('coloured text stays readable on tinted notice fills (calendar notice bar, read-only notice)', () => {
    const pairs: Array<[string, string]> = [['#fbf3d0', '#705a14'], ['#f5e7af', '#705a14'], ['#fff3cd', '#856404'], ['#e8f4fd', '#2a6fb0']];
    for (const [bg, fg] of pairs) {
      const b = parseColour(mapValue('background', bg) ?? bg).rgb;
      const f = parseColour(mapValue('color', fg) ?? fg).rgb;
      expect(contrast(f, b)).toBeGreaterThanOrEqual(4.5);
    }
  });

  // ---- non-text contrast (WCAG 1.4.11: icons, bullets and control glyphs need 3:1) ----
  const surfaces = () => [NAVY.bg, NAVY.panel, NAVY.raised, '#1e3d6c'].map(rgbOf);

  it('list bullets and glyph dots are light in dark mode (3:1 or better on every navy surface)', () => {
    const bullets = css.split('}').filter((r: string) => /ul > li::before/.test(r) && /background:/.test(r));
    expect(bullets.length).toBeGreaterThan(0);
    for (const r of bullets) {
      const c = parseColour(/background:\s*([^;\n]+)/.exec(r)![1].trim());
      if (!c) continue;
      for (const s of surfaces()) expect(contrast(c.rgb, s)).toBeGreaterThanOrEqual(3);
    }
  });

  it('every legacy sprite has a decided dark treatment, and filtered glyphs reach 3:1 on navy', async () => {
    const sharp = (await import('sharp')).default;
    const srcCss = fs.readFileSync(OUT, 'utf8');
    const used = new Set<string>();
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.css') && !/styles[\\/]theme/.test(p)) for (const m of fs.readFileSync(p, 'utf8').matchAll(/\/s\/img\/([\w@.-]+\.png)/g)) used.add(m[1]); } };
    walk(path.resolve(__dirname, '../client'));
    const KEEP = /diag-tips-border|active_blip_control_icons|plus_minus|range_menu_icons|wave_lock_sprite|wave_buttons_text_background|blip-menu-v/;
    const REPLACED = /search_buttons/; // drawn as an SVG glass in theme.css
    expect(fs.readFileSync(path.resolve(__dirname, '../client/styles/theme.css'), 'utf8')).toContain("html[data-theme='dark'] .search-icon");
    for (const name of used) {
      if (KEEP.test(name) || REPLACED.test(name)) continue;
      const whiten = /tabs-sprite|mapmode|show-hide-tips/.test(name);
      // the generated sheet must carry the matching filter for this sprite's elements
      expect(srcCss).toContain(whiten ? gen.WHITEN_FILTER : 'invert(1) hue-rotate(180deg)');
      if (whiten) { for (const s of surfaces()) expect(contrast([237, 237, 237], s)).toBeGreaterThanOrEqual(3); continue; }
      const k = gen.spriteK(name);
      const { data } = await sharp(path.resolve(__dirname, '../../public/s/img', name)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const ratios: number[] = [];
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200) ratios.push(contrast(applySpriteFilter([data[i], data[i + 1], data[i + 2]], k), rgbOf(NAVY.panel)));
      ratios.sort((a, b) => a - b);
      // the median glyph pixel of every inverted sprite reads at 3:1 on the panel (disabled states may be dimmer)
      expect(ratios[Math.floor(ratios.length / 2)], name).toBeGreaterThanOrEqual(3);
    }
  }, 30000); // decodes every sprite pixel by pixel; slow when the whole suite runs in parallel

  it('the Next button keeps green but reaches 4.5:1 for its white label in dark mode', () => {
    const t = fs.readFileSync(path.resolve(__dirname, '../client/styles/theme.css'), 'utf8');
    const m = /html\[data-theme='dark'\] \.next-unread-blip \{[^}]*background:\s*(#[0-9a-f]{6})/i.exec(t);
    expect(m).not.toBeNull();
    const g = rgbOf(m![1]);
    expect(g[1]).toBeGreaterThan(g[0]); // still green
    expect(g[1]).toBeGreaterThan(g[2]);
    expect(contrast(g, [255, 255, 255])).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps url() contents and non-colour values untouched', () => {
    expect(mapValue('background', "#fff url('/s/img/x#fff.png') no-repeat")).toContain("url('/s/img/x#fff.png')");
    expect(mapValue('width', '10px')).toBeNull();
  });

  it('sprite pre-image survives the icon filter as the intended colour', () => {
    for (const target of [NAVY.panel, NAVY.accent, NAVY.raised]) {
      const out = applySpriteFilter(spritePreimage(rgbOf(target)));
      out.forEach((v: number, i: number) => expect(Math.abs(v - rgbOf(target)[i])).toBeLessThan(3));
    }
  });

  it('does not filter the coloured [+] markers', () => {
    expect(css).not.toMatch(/plus_minus[\s\S]{0,40}filter/);
    const plusRules = css.split('}').filter((r: string) => /inline-comment-marker|blip-thread-marker/.test(r));
    for (const r of plusRules) expect(r).not.toContain('invert(');
  });
});
