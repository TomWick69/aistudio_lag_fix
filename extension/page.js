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
  // Shared by every copy of this script in the page. The wrappers call `hook`, so a
  // newer copy (the extension was updated while the tab stayed open) swaps in its own
  // hook instead of wrapping again. Before 1.7.0 the slot held just `true`: that copy
  // never thawed frozen turns, so a newer one wraps on top of it.
  const KEY = Symbol.for('aistudio-lag-fix.page');
  const VERSION = 2;

  // Runs before each scrollIntoView, with the element scrolled to.
  const hook = (el) => {
    if (typeof el.closest !== 'function') return;
    const html = document.documentElement;
    if (html.hasAttribute('data-asf-hide')) {
      const turn = el.closest('[data-asf-old]');
      if (turn) turn.dispatchEvent(new CustomEvent('asf-reveal')); // content.js handles it before the scroll
    }
    // Firefox: turns far off-screen are frozen, their contents taken out of the page.
    if (html.hasAttribute('data-asf-freeze') && el.closest('[data-asf-off]')) {
      el.dispatchEvent(new CustomEvent('asf-thaw', { bubbles: true }));
    }
  };

  const cur = window[KEY];
  if (cur && typeof cur === 'object') {
    if (!(cur.v >= VERSION)) { cur.hook = hook; cur.v = VERSION; }
    return;
  }
  const state = { v: VERSION, hook };
  window[KEY] = state;

  for (const name of ['scrollIntoView', 'scrollIntoViewIfNeeded']) {
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, name);
    if (!desc || typeof desc.value !== 'function') continue;
    const orig = desc.value;
    const wrapped = {
      [name](...args) {
        try { state.hook(this); } catch (_) { /* never stand in the way of the scroll */ }
        return orig.apply(this, args);
      },
    }[name];
    Object.defineProperty(Element.prototype, name, { ...desc, value: wrapped });
  }
})();
