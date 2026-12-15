// AI Studio Lag Fix: runs in the page's own JavaScript world ("world": "MAIN" in
// manifest.json), at document_start, before AI Studio's code.
//
// With "Hide older turns" on, older turns are taken out of the page's layout, so
// scrolling to one would go nowhere. When something scrolls to an element inside
// a hidden turn with scrollIntoView (AI Studio's chat navigation, a link, another
// extension's table of contents), this first tells content.js, which shows that
// turn and the ones after it. The scroll then lands where it should.
//
// In Firefox, turns far off-screen are also frozen (see content.js): their contents
// are taken out of the page. Scrolling into one tells content.js to thaw it first.
//
// It costs one or two attribute checks per call while no turns are hidden, and adds no
// listeners or timers. It doesn't read or change anything else on the page.
(() => {
  'use strict';
  const KEY = Symbol.for('aistudio-lag-fix.page');
  if (window[KEY]) return; // Firefox injects again when the extension updates
  window[KEY] = true;

  for (const name of ['scrollIntoView', 'scrollIntoViewIfNeeded']) {
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, name);
    if (!desc || typeof desc.value !== 'function') continue;
    const orig = desc.value;
    const wrapped = {
      [name](...args) {
        const html = document.documentElement;
        if (html.hasAttribute('data-asf-hide') && typeof this.closest === 'function') {
          const turn = this.closest('[data-asf-old]');
          if (turn) turn.dispatchEvent(new CustomEvent('asf-reveal')); // content.js handles it before the scroll
        }
        // Firefox: turns far off-screen are frozen, their contents taken out of the page.
        if (html.hasAttribute('data-asf-freeze') && typeof this.closest === 'function') {
          const turn = this.closest('[data-asf-off]');
          if (turn) this.dispatchEvent(new CustomEvent('asf-thaw', { bubbles: true }));
        }
        return orig.apply(this, args);
      },
    }[name];
    Object.defineProperty(Element.prototype, name, { ...desc, value: wrapped });
  }
})();
