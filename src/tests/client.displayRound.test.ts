import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// 1 Dec 2026 display round: app frames grow to their content, the phone bottom controls sit in their own bar,
// the root title clears the avatar on a phone, and the search help is not covered by the account bubble.
const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '..', '..', p), 'utf8');

describe('display round 1 Dec 2026', () => {
  it('app shell reports its content height to the host and no longer fills a fixed viewport', () => {
    const shell = read('public/gadgets/apps/app-shell.js');
    expect(shell).toMatch(/ResizeObserver/);
    expect(shell).toMatch(/host\.resize\(h\)/);
    const styles = read('public/gadgets/apps/shared-styles.css');
    expect(styles).not.toMatch(/min-height: 100vh/);
    expect(styles).not.toMatch(/min-height: calc\(100vh - 36px\)/);
    expect(styles).toMatch(/@media \(max-width: 420px\)/);
  });
  it('both resize handlers accept short apps (minimum 120 px, not 320 px)', () => {
    for (const f of ['src/client/components/RizzomaTopicDetail.tsx', 'src/client/components/editor/extensions/SandboxAppGadgetView.tsx']) {
      const s = read(f);
      expect(s).toMatch(/Math\.max\(120, Number\(payload\.height/);
      expect(s).not.toMatch(/Math\.max\(320, Number\(payload\.height/);
    }
  });
  it('phone topic: Text view / Mind map / Next live in a solid bottom bar and the topic ends above it', () => {
    const css = read('src/client/components/RizzomaLayout.css');
    const block = css.slice(css.indexOf('solid bottom bar'));
    expect(block).toMatch(/\.mobile-view-content \.right-tools-container \{[\s\S]*background: #ffffff;/);
    expect(block).toMatch(/\.mobile-view-content \.rizzoma-topic-detail \{\s*padding-bottom: calc\(72px/);
    expect(block).toMatch(/flex-direction: row !important;/);
  });
  it('phone: the root title leaves room for the avatar', () => {
    const css = read('src/client/components/RizzomaTopicDetail.css');
    expect(css).toMatch(/@media \(max-width: 600px\) \{\s*\.topic-content-view h1 \{\s*padding-right: 52px;/);
  });
  it('search help hides the account bubble while open and keeps its own scroll', () => {
    expect(read('src/client/components/SearchResults.tsx')).toMatch(/classList\.add\('search-help-open'\)/);
    const css = read('src/client/components/SearchResults.css');
    expect(css).toMatch(/body\.search-help-open \.mobile-shell-auth-dock/);
    expect(css).toMatch(/overscroll-behavior: contain/);
  });
});
