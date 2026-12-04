import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// 30 Nov 2026: nested blips were one word wide on a 390 px phone because every nested blip reserved ~138 px on the
// right for its avatar column. The phone block must keep those reservations at zero and put the avatar above the text.
const css = fs.readFileSync(path.resolve(__dirname, '../client/components/blip/RizzomaBlip.css'), 'utf8');
const phone = css.slice(css.indexOf('PHONE READING WIDTH'));

describe('phone reading width (nested blips at <= 600 px)', () => {
  it('has the phone block inside a max-width 600px media query', () => {
    expect(phone).toContain('@media (max-width: 600px)');
  });
  it('drops the right reservations of nested text, main content and list items', () => {
    expect(phone).toMatch(/\.inline-child-expanded \.blip-text[^{]*\{\s*padding-right: 0 !important;/);
    expect(phone).toMatch(/blip-main-content[^{]*\{\s*padding-right: 0 !important;/);
    expect(phone).toMatch(/--li-reserve: 0px/);
  });
  it('puts the avatar and date top right, level with the first bullet, and reserves room for them on the first item only', () => {
    // 3 Dec 2026, SDS: "The avatar has to be top-aligned with the first bullet." (it used to take a line of its own.)
    expect(phone).toMatch(/position: absolute !important;[\s\S]*top: 2px !important;[\s\S]*right: 2px !important;/);
    expect(phone).toMatch(/blip-text > ul:first-child > li:first-child[\s\S]*padding-right: 44px !important;/);
    expect(phone).not.toMatch(/order: -1 !important;/);
  });
  it('gives the 44 px slot of the first item back to a child box or sub-list opened inside it (4 Dec 2026: depth 5 was 3 px wide)', () => {
    expect(phone).toMatch(/ul:first-child > li:first-child > \.inline-child-expanded[\s\S]*?margin-right: -44px !important;/);
    expect(phone).toMatch(/ul:first-child > li:first-child > ul[\s\S]*?margin-right: -44px !important;/);
  });
});
