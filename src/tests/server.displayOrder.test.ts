import { describe, it, expect } from 'vitest';
import { markerOwnerOrder, orderChildrenForDisplay } from '../shared/displayOrder';

const m = (id: string) => `<span class="blip-thread-marker" data-blip-thread="${id}">+</span>`;
const kids = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);

describe('shared: displayOrder (the order the page shows the replies of a blip)', () => {
  it('follows the markers in the text, not the order of creation', () => {
    const html = `<ul><li><p>one ${m('c3')}</p></li><li><p>two ${m('c1')}</p></li><li><p>three ${m('c2')}</p></li></ul>`;
    expect(ids(orderChildrenForDisplay(html, kids('c1', 'c2', 'c3')))).toEqual(['c3', 'c1', 'c2']);
  });

  it('a reply of an item with sub-items comes after the sub-items (it is shown when the whole item has been shown)', () => {
    const html = `<ul><li><p>outer ${m('outer')}</p><ul><li><p>inner ${m('inner')}</p></li></ul></li><li><p>next ${m('next')}</p></li></ul>`;
    expect(markerOwnerOrder(html)).toEqual(['inner', 'outer', 'next']);
  });

  it('a marker in a paragraph that is in no list item belongs to the paragraph; the closest item wins over a nearer paragraph', () => {
    expect(markerOwnerOrder(`<p>a ${m('x')}</p><ul><li><p>b ${m('y')}</p></li></ul><p>c ${m('z')}</p>`)).toEqual(['x', 'y', 'z']);
    // the paragraph is inside the item: the item owns the marker, so it is emitted when the item closes (after the sub-list)
    expect(markerOwnerOrder(`<ul><li><p>a ${m('a')}</p><ul><li><p>b ${m('b')}</p></li></ul></li></ul>`)).toEqual(['b', 'a']);
  });

  it('a reply named in the text but not under an item or paragraph is shown at the end of the text, before the plain replies', () => {
    const html = `<h1>Title ${m('t')}</h1><ul><li><p>a ${m('c1')}</p></li></ul>`;
    // c1 under an item (placed), t in a heading (not owned: end of text), c9 not mentioned (list reply)
    expect(ids(orderChildrenForDisplay(html, kids('c9', 't', 'c1')))).toEqual(['c1', 't', 'c9']);
  });

  it('replies that are not in the text keep their creation order, after the inline ones', () => {
    const html = `<ul><li><p>a ${m('b')}</p></li></ul>`;
    expect(ids(orderChildrenForDisplay(html, kids('a', 'b', 'c')))).toEqual(['b', 'a', 'c']);
  });

  it('survives text that is not clean (unclosed items, stray closes, quotes in attributes, no text at all)', () => {
    expect(markerOwnerOrder(`<ul><li><p>a ${m('a')}`)).toEqual(['a']);
    expect(markerOwnerOrder(`</li></p><li>x ${m('q')}</li>`)).toEqual(['q']);
    expect(markerOwnerOrder(`<li><span class='blip-thread-marker' data-blip-thread='s'>+</span></li>`)).toEqual(['s']);
    expect(markerOwnerOrder('')).toEqual([]);
    expect(markerOwnerOrder(null)).toEqual([]);
    expect(ids(orderChildrenForDisplay('', kids('a', 'b')))).toEqual(['a', 'b']);
  });

  it('a duplicated marker places its reply once', () => {
    const html = `<ul><li><p>${m('a')}</p></li><li><p>${m('b')} ${m('a')}</p></li></ul>`;
    expect(ids(orderChildrenForDisplay(html, kids('a', 'b')))).toEqual(['a', 'b']);
  });

  it('a scattered unread pattern over several levels: Next order = display order (the real-data shape)', () => {
    // section bullets in an order unrelated to when the sections were created, one with a nested level
    const root = `<ul><li><p>Oneliner ${m('s3')}</p></li><li><p>Background ${m('s1')}</p></li><li><p>Research ${m('s2')}</p></li></ul>`;
    expect(ids(orderChildrenForDisplay(root, kids('s1', 's2', 's3')))).toEqual(['s3', 's1', 's2']);
    const research = `<ul><li><p>design ${m('r2')}</p></li><li><p>method ${m('r1')}</p></li></ul>`;
    expect(ids(orderChildrenForDisplay(research, kids('r1', 'r2')))).toEqual(['r2', 'r1']);
  });
});
