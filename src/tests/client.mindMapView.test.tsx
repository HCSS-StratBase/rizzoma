import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MindMapView, parseMindMapLines } from '../client/components/MindMapView';
import type { BlipData } from '../client/components/blip/RizzomaBlip';

/**
 * Mind map parity with rizzoma.com (SDS 18 Dec 2026, "are you sure the mindmap view is implemented correctly?").
 * Measured on topic AICA in both apps: the new map opened all 254 cards, cut cards to three lines in short mode,
 * had one toggle per card, ordered children by creation date and showed no green [+] for unread content beneath.
 * rizzoma.com starts with only the root card folded, has one [+] per LINE with its children drawn beside that
 * line, keeps the parent's line order, and marks a line green when unread content sits beneath it.
 */

const marker = (id: string) => `<span class="blip-thread-marker" data-blip-thread="${id}">+</span>`;

function blip(id: string, content: string, extra: Partial<BlipData> = {}): BlipData {
  return {
    id,
    content,
    authorId: 'u1',
    authorName: 'Author',
    createdAt: 1,
    updatedAt: 1,
    isRead: true,
    permissions: { canEdit: true, canComment: true, canRead: true },
    childBlips: [],
    ...extra,
  };
}

// Root lines: Oneliner, Background, Relevant links, Research design, Progress.
// Children were CREATED in a different order (research first) than the lines run.
const ROOT = `<h1>AICA</h1><ul>
  <li>Oneliner${marker('one')}</li>
  <li>Background${marker('bg')}</li>
  <li>Relevant links${marker('links')}</li>
  <li>Research design${marker('rd')}</li>
  <li>Progress${marker('prog')}</li>
</ul>`;

function makeBlips(): BlipData[] {
  return [
    blip('rd', `<ul><li>Corpus building${marker('cb')}</li><li>Candidate selection</li></ul>`, {
      createdAt: 1,
      hasUnreadBeneath: true,
      childBlips: [blip('cb', '<ul><li>Deep line</li></ul>', { createdAt: 2, parentBlipId: 'rd', isRead: false })],
    }),
    blip('links', '<ul><li>Project folder</li></ul>', { createdAt: 2 }),
    blip('one', '<ul><li>AICA studies how</li></ul>', { createdAt: 3 }),
    blip('bg', '<ul><li>The project supports</li><li>Scope<ul><li>Nested scope line</li></ul></li></ul>', { createdAt: 4 }),
    blip('prog', '<ul><li>261218 progress</li></ul>', { createdAt: 5, isRead: false }),
    blip('reply', '<ul><li>A reply to the topic</li></ul>', { createdAt: 6 }),
  ];
}

describe('MindMapView legacy parity', () => {
  let host: HTMLDivElement;
  let root: Root;
  const onSelect = vi.fn();

  async function mount(displayMode: 'short' | 'expanded' = 'short') {
    await act(async () => {
      root.render(
        <MindMapView topicTitle="AICA" topicId="t1" rootContent={ROOT} blips={makeBlips()} displayMode={displayMode} onSelectBlip={onSelect} />,
      );
    });
  }
  const cards = () => Array.from(host.querySelectorAll('.mindmap-node')) as HTMLElement[];
  const toggle = (blipId: string, line: number) =>
    host.querySelector(`[data-mm-toggle="${blipId}:${line}"]`) as HTMLButtonElement | null;
  const click = async (el: Element | null) => {
    expect(el).not.toBeNull();
    await act(async () => { (el as HTMLElement).click(); });
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    onSelect.mockReset();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('starts folded: only the root card is shown, with every line present', async () => {
    await mount();
    expect(cards()).toHaveLength(1);
    const text = cards()[0].textContent || '';
    for (const label of ['Oneliner', 'Background', 'Relevant links', 'Research design', 'Progress']) {
      expect(text).toContain(label);
    }
    expect(host.textContent).not.toContain('AICA studies how');
    // Every anchored line carries a folded [+].
    for (let i = 0; i < 5; i += 1) expect(toggle('t1', i)?.textContent).toBe('+');
  });

  it('opens one LINE at a time, and the child is attached to that line', async () => {
    await mount();
    await click(toggle('t1', 1)); // Background
    expect(host.textContent).toContain('The project supports');
    expect(host.textContent).not.toContain('AICA studies how');
    expect(toggle('t1', 1)?.textContent).toBe('−');
    const child = host.querySelector('[data-blip-id="bg"] .mindmap-node') as HTMLElement;
    expect(child.getAttribute('data-mm-anchor')).toBe('t1:1');
    // Opening a parent does not open its children.
    expect(cards()).toHaveLength(2);
    await click(toggle('t1', 1));
    expect(cards()).toHaveLength(1);
  });

  it("orders children by the parent's lines, not by creation date", async () => {
    await mount();
    for (let i = 0; i < 5; i += 1) await click(toggle('t1', i));
    const order = Array.from(host.querySelectorAll('.root-children > .mindmap-line-group [data-blip-id]'))
      .filter((el) => el.parentElement?.classList.contains('mindmap-line-group'))
      .map((el) => el.getAttribute('data-blip-id'));
    expect(order).toEqual(['one', 'bg', 'links', 'rd', 'prog']);
  });

  it('marks a line green when unread content sits beneath it, folded or not', async () => {
    await mount();
    expect(toggle('t1', 3)?.classList.contains('has-unread')).toBe(true); // rd: hasUnreadBeneath
    expect(toggle('t1', 4)?.classList.contains('has-unread')).toBe(true); // prog: unread itself
    expect(toggle('t1', 0)?.classList.contains('has-unread')).toBe(false);
    await click(toggle('t1', 3));
    expect(toggle('rd', 0)?.classList.contains('has-unread')).toBe(true); // cb unread
  });

  it('short mode shortens labels but never drops lines', async () => {
    await mount('short');
    await click(toggle('t1', 1));
    const bg = host.querySelector('[data-blip-id="bg"] .mindmap-node') as HTMLElement;
    expect(bg.querySelectorAll('.mindmap-node-line')).toHaveLength(3);
    expect(bg.textContent).toContain('Nested scope line');
    const css = readFileSync(join(__dirname, '../client/components/MindMapView.css'), 'utf8');
    expect(css).not.toMatch(/\.short[^{]*\{[^}]*max-height/);
  });

  it('puts unanchored replies behind their own toggle on the card', async () => {
    await mount();
    expect(host.textContent).not.toContain('A reply to the topic');
    await click(host.querySelector('[data-mm-toggle="t1:replies"]'));
    expect(host.textContent).toContain('A reply to the topic');
  });

  it('keeps open lines when switching short and expanded', async () => {
    await mount('short');
    await click(toggle('t1', 1));
    await mount('expanded');
    expect(host.textContent).toContain('The project supports');
  });
});

describe('parseMindMapLines', () => {
  it('reads nested list items as separate lines with their own anchors', () => {
    const lines = parseMindMapLines(`<ul><li>A${marker('x')}<ul><li>B${marker('y')}</li></ul></li><li>C</li></ul>`);
    expect(lines.map((l) => [l.text, l.depth, l.childIds])).toEqual([
      ['A', 0, ['x']],
      ['B', 1, ['y']],
      ['C', 0, []],
    ]);
  });

  it('skips the title heading of the root and falls back to paragraphs', () => {
    expect(parseMindMapLines('<h1>T</h1><p>one</p><p>two</p>', true).map((l) => l.text)).toEqual(['one', 'two']);
  });
});
