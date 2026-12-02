import { describe, expect, it } from 'vitest';
import { isMarkupOnlyChange } from '../server/lib/markupOnly';

const marker = (id: string) => `<span class="blip-thread-marker" data-blip-thread="${id}">+</span>`;
const host = (id: string) => `<span class="blip-thread-host" contenteditable="false">${marker(id)}<span class="inline-child-portal" data-portal-child="${id}"></span></span>`;

describe('markup-only save detection (editor re-serialisation is not an edit)', () => {
  const stored = `<h1>PASP</h1><ul><li><p>Oneliner&nbsp;${marker('t:bi0')}</p></li><li><p>Background ${marker('t:bi1')}</p></li></ul>`;
  it('same text and markers in other wrappers is markup only (so dates are kept)', () => {
    const reserialised = `<h1>PASP</h1><ul><li><p>Oneliner ${host('t:bi0')}</p></li><li><p>Background ${host('t:bi1')}</p></li></ul>`;
    expect(isMarkupOnlyChange(stored, reserialised)).toBe(true);
  });
  it('identical content is not a change at all', () => {
    expect(isMarkupOnlyChange(stored, stored)).toBe(false);
  });
  it('a real text edit is not markup only (so dates are stamped as before)', () => {
    const edited = stored.replace('Oneliner', 'Oneliner x');
    expect(isMarkupOnlyChange(stored, edited)).toBe(false);
  });
  it('a new or removed thread marker is a real change', () => {
    expect(isMarkupOnlyChange(stored, stored.replace(marker('t:bi1'), ''))).toBe(false);
  });
  it('turning a word bold or adding a link is a real edit', () => {
    expect(isMarkupOnlyChange(stored, stored.replace('Oneliner', '<strong>Oneliner</strong>'))).toBe(false);
    expect(isMarkupOnlyChange(stored, stored.replace('Oneliner', '<a href="https://x.org">Oneliner</a>'))).toBe(false);
  });
});
