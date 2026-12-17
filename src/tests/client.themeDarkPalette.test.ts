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
