import { describe, expect, it } from 'vitest';
import { glueThreadMarker, glueThreadMarkers, glueThreadMarkersHtml } from '../client/lib/threadMarkerGlue';

const M = (id: string) => `<span class="blip-thread-marker" data-blip-thread="${id}">+</span>`;
const box = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return d; };

describe('thread marker glue (SDS 30 Nov 2026: [+] alone on the next line at 390 px)', () => {
  it('wraps the last word and the marker after a no-break space (the imported shape)', () => {
    const d = box(`<ul><li><p>Three tracks checked again&nbsp;${M('a')}</p></li></ul>`);
    expect(glueThreadMarkers(d)).toBe(1);
    const g = d.querySelector('.thread-glue')!;
    expect(g.textContent).toBe('again +');
    expect(g.querySelector('.blip-thread-marker')!.getAttribute('data-blip-thread')).toBe('a');
    expect(d.querySelector('p')!.textContent).toBe('Three tracks checked again +');
  });

  it('turns a plain space before the marker into a no-break space inside the wrapper', () => {
    const d = box(`<p>Urgent T3 feedback request ${M('b')}</p>`);
    glueThreadMarkers(d);
    expect(d.querySelector('.thread-glue')!.textContent).toBe('request +');
    expect(d.querySelector('p')!.textContent).toBe('Urgent T3 feedback request +');
  });

  it('keeps bold and link formatting of the glued word', () => {
    const d = box(`<p>see <a href="https://x.org/a">the <strong>long report</strong></a>${M('c')}</p>`);
    glueThreadMarkers(d);
    const g = d.querySelector('.thread-glue')!;
    expect(g.innerHTML).toContain('<a href="https://x.org/a"><strong>report</strong></a>');
    expect(d.querySelector('p')!.textContent).toBe('see the long report+');
    expect(d.querySelectorAll('a').length).toBe(2);
  });

  it('removes a formatting element the split emptied', () => {
    const d = box(`<p>word <em>alone</em>${M('d')}</p>`);
    glueThreadMarkers(d);
    expect(d.querySelectorAll('em').length).toBe(1);
    expect(d.querySelector('.thread-glue em')!.textContent).toBe('alone');
  });

  it('leaves a marker at the start of a line and two adjacent markers alone', () => {
    const d = box(`<p>${M('e')}</p><p>x ${M('f')}${M('g')}</p>`);
    glueThreadMarkers(d);
    expect(d.querySelectorAll('.thread-glue').length).toBe(1);
    expect(d.querySelector('.thread-glue')!.textContent).toBe('x +');
  });

  it('is idempotent', () => {
    const d = box(`<p>alpha beta ${M('h')}</p>`);
    glueThreadMarkers(d); const once = d.innerHTML;
    expect(glueThreadMarkers(d)).toBe(0);
    expect(d.innerHTML).toBe(once);
  });

  it('glues a native thread span whose children hang inside it', () => {
    const d = box('<p>Progress</p>');
    const thread = document.createElement('span'); thread.className = 'blip-thread';
    thread.innerHTML = '<div class="fold-button-container"></div><div class="js-blips-container"><p>child text</p></div>';
    d.querySelector('p')!.appendChild(thread);
    expect(glueThreadMarker(thread)).toBe(true);
    expect(d.querySelector('.thread-glue')!.firstChild!.textContent).toBe('Progress');
    expect(d.querySelector('.thread-glue .js-blips-container')).not.toBeNull();
  });

  it('string form returns the HTML unchanged when there is no marker', () => {
    expect(glueThreadMarkersHtml('<p>plain</p>')).toBe('<p>plain</p>');
    expect(glueThreadMarkersHtml(`<p>a b${M('i')}</p>`)).toContain('class="thread-glue"');
  });
});
