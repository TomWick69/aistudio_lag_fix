/*
 * AI Studio Lag Fix: content script
 * https://aistudio.google.com/*
 *
 * WHY THE PROMPT BOX LAGS
 *   Typing in AI Studio's prompt box makes the browser redo style and layout for
 *   the whole conversation, including messages you can't see. AI Studio does not
 *   virtualize its chat list. Every keystroke also runs Angular change detection
 *   over the whole app, and a debounced CountTokens request re-sends the chat.
 *   All of this grows with chat length.
 *
 * WHAT THIS SCRIPT DOES
 *   1. Fast compose box. An editor inside an about:blank <iframe> sits exactly
 *      over the text area of AI Studio's input box and copies its look.
 *      Keystrokes in the iframe never reach AI Studio's document, so none of the
 *      work above happens while you type. On send, the text goes into the real
 *      box once and AI Studio's own Run button is clicked. AI Studio's toolbar
 *      (attach, Tools, mic, Run…) stays visible and usable.
 *   2. Off-screen messages skip rendering (`content-visibility: auto`, in content.css).
 *   3. Optional: hide all but the last N messages.
 *
 * This file runs in the extension's isolated world. Its listeners and timers are
 * not patched by the page's zone.js, so they never trigger Angular change detection.
 * Never use innerHTML here: AI Studio enforces Trusted Types.
 */
(() => {
  'use strict';
  if (window.__asfLoaded) return;
  window.__asfLoaded = true;

  // ===========================================================================
  // Settings
  // ===========================================================================

  // Keep in sync with DEFAULTS in popup.js.
  const DEFAULTS = {
    composer: true,      // fast compose box on/off
    redirect: 'long',    // 'always' | 'long' | 'off': when clicking/typing in AI Studio's box opens the fast box
    longTurns: 16,       // a chat is "long" at this many turns…
    longNodes: 40000,    // …or at this many DOM nodes
    skipOffscreen: true, // content-visibility on off-screen turns
    hideOld: false,      // hide all but the last `keepTurns` turns
    keepTurns: 12,
    boxWidth: 100,       // % of the covered text area's width
    boxHeight: 0,        // px; 0 = match AI Studio's text area
    boxMaxHeight: 45,    // % of window height before the box scrolls
    boxFont: 0,          // px; 0 = match AI Studio's font size
  };
  let S = { ...DEFAULTS };

  const safe = (fn) => { try { return fn(); } catch (_) { /* extension reloaded or context gone */ } };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Debug logging: run `localStorage.asfDebug = 1` in the tab's console, then reload.
  const DEBUG = safe(() => localStorage.getItem('asfDebug') === '1');
  const log = (...a) => console.log('[AI Studio Lag Fix]', ...a);

  safe(() => chrome.storage.sync.get(DEFAULTS, (s) => { S = { ...DEFAULTS, ...s }; applySettings(); }));
  safe(() => chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const k in changes) if (k in DEFAULTS) S[k] = changes[k].newValue ?? DEFAULTS[k]; // removed keys fall back to defaults
    applySettings();
  }));

  function saveSetting(obj) {
    Object.assign(S, obj);
    safe(() => chrome.storage.sync.set(obj));
    refreshLook();
  }

  let showAllOnce = false; // "Show all" clicked on the hidden-turns pill (resets per chat)
  let bypass = false;      // "Switch to AI Studio's box" clicked (resets when the fast box reopens)
  let lastPath = location.pathname; // the chat this script is set up for (see onRoute)

  function applySettings() {
    const html = document.documentElement;
    html.toggleAttribute('data-asf-cv-off', !S.skipOffscreen);
    html.toggleAttribute('data-asf-hide', !!S.hideOld && !showAllOnce);
    markTurns(true);
    if (S.composer) ensureLauncher();
    if (launcher) launcher.hidden = !S.composer;
    if (!S.composer) closePanel();
    else if (panelOpen()) refreshLook();
  }

  // ===========================================================================
  // Finding AI Studio's UI
  // ===========================================================================

  const TURN_TAG = 'ms-chat-turn';
  const TURN_SEL = 'ms-chat-turn, [data-asf-turn]'; // [data-asf-turn]: turns found by layout (see findTurnsByLayout)
  const nativeTurns = document.getElementsByTagName(TURN_TAG); // live collection

  // Most specific first. The first ones are confirmed on the live site; the rest are fallbacks.
  const PROMPT_SELECTORS = [
    'textarea[aria-label="Type something"]',
    'ms-autosize-textarea textarea',
    'ms-prompt-input-wrapper textarea',
    'textarea.prompt-textarea',
    'ms-prompt-box textarea',
    'ms-chunk-input textarea',
    'footer textarea',
    'textarea[placeholder*="start typing" i]',
    'textarea[aria-label*="type something" i]',
    'textarea[aria-label*="prompt" i]',
  ];
  // Run button by markup, whatever the UI language.
  const RUN_MARKUP = 'button.run-button, run-button button, ms-run-button button, ms-run-button[role="button"]';
  const RUN_SELECTORS = RUN_MARKUP + ', button[aria-label*="Run" i], button[type="submit"]';
  const SYSTEM_INSTRUCTIONS = 'ms-system-instructions, ms-system-instructions-panel, [class*="system-instruction"]';
  const OWN_UI = '#asf-root, #asf-menu, #asf-toast, #asf-catch, #asf-launch, #asf-pill';

  function isCandidate(el) {
    if (!el || el.closest(OWN_UI) || el.closest(TURN_SEL)) return false; // ours, or editing an old message
    const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('placeholder') || '')).toLowerCase();
    if (label.includes('system') || el.closest(SYSTEM_INSTRUCTIONS)) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findPrompt() {
    for (const sel of PROMPT_SELECTORS) {
      for (const el of document.querySelectorAll(sel)) if (isCandidate(el)) return el;
    }
    // Fallback: the lowest wide text box on the page.
    let best = null, bestBottom = -Infinity;
    for (const el of document.querySelectorAll('textarea, [contenteditable="true"][role="textbox"], div[contenteditable="true"]')) {
      if (!isCandidate(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 250 && r.bottom > bestBottom) { best = el; bestBottom = r.bottom; }
    }
    return best;
  }

  let promptCache = null, promptMissAt = -Infinity;
  function getPrompt(fresh) {
    if (!fresh && promptCache && promptCache.isConnected) return promptCache;
    if (!fresh && !promptCache && performance.now() - promptMissAt < 2000) return null; // don't rescan on every key
    promptCache = findPrompt();
    if (!promptCache) promptMissAt = performance.now();
    return promptCache;
  }

  function isPromptEl(t) {
    if (!t || t.nodeType !== 1 || !(t.tagName === 'TEXTAREA' || t.isContentEditable)) return false;
    const p = getPrompt();
    return !!p && (p === t || p.contains(t));
  }

  const readNative = (el) => (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? el.value : (el.innerText || ''));

  const labelOf = (b) => ((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')).trim().toLowerCase().replace(/\s+/g, ' ');
  const isDisabled = (b) => b.disabled || b.getAttribute('aria-disabled') === 'true';
  const RUN_WORDS = /\b(run|send|submit)\b/, STOP_WORDS = /\b(stop|cancel)\b/;

  // Run turns into Stop while the model responds. In English the label says so.
  // In other UI languages, Stop is recognized as a label different from the one
  // the button had while it was idle (disabled, with AI Studio's box empty).
  let idleRunLabel = '';
  function noteRunButton(b) {
    if (b && isDisabled(b)) idleRunLabel = labelOf(b);
    return b;
  }
  function isBusy(b) {
    if (!b) return false;
    const l = labelOf(b);
    if (STOP_WORDS.test(l)) return true;
    if (RUN_WORDS.test(l)) return false;
    return !!idleRunLabel && l !== idleRunLabel && !isDisabled(b);
  }

  function pickRunOrStop(list) {
    for (const b of list) {
      if (b.closest(OWN_UI) || b.closest(TURN_SEL)) continue;
      if (b.matches(RUN_MARKUP)) return b;
      const l = labelOf(b);
      if (/settings|safety|code|history|tool|feedback|share/.test(l)) continue; // "Run settings", "Send feedback"…
      if (RUN_WORDS.test(l) || STOP_WORDS.test(l)) return b;
    }
    return null;
  }

  function findRunButton(prompt) {
    // Search outward from the prompt box first, to get *its* Run button.
    let scope = prompt && prompt.parentElement;
    for (let i = 0; i < 7 && scope && scope !== document.body; i++, scope = scope.parentElement) {
      const b = pickRunOrStop(scope.querySelectorAll('button, [role="button"]'));
      if (b) return noteRunButton(b);
    }
    return noteRunButton(pickRunOrStop(document.querySelectorAll(RUN_SELECTORS)));
  }

  // ---------------------------------------------------------------------------
  // Colors. Computed styles can be partly transparent, or in formats like oklch().
  // A 1×1 canvas turns any CSS color into RGBA.
  // ---------------------------------------------------------------------------

  let colorCtx = null;
  const colorCache = new Map();
  function rgba(c) {
    if (!c || c === 'transparent') return [0, 0, 0, 0];
    let v = colorCache.get(c);
    if (v) return v;
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(c);
    if (m) {
      v = [+m[1], +m[2], +m[3], m[4] == null ? 1 : (m[5] ? +m[4] / 100 : +m[4])];
    } else {
      v = safe(() => {
        if (!colorCtx) colorCtx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        colorCtx.clearRect(0, 0, 1, 1);
        colorCtx.fillStyle = 'rgba(0, 0, 0, 0)';
        colorCtx.fillStyle = c;
        colorCtx.fillRect(0, 0, 1, 1);
        const d = colorCtx.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2], d[3] / 255];
      }) || [0, 0, 0, 1];
    }
    if (colorCache.size > 200) colorCache.clear();
    colorCache.set(c, v);
    return v;
  }

  const isTransparent = (c) => rgba(c)[3] < 0.01;

  // The visible "card" around the prompt: the nearest ancestor with its own
  // background, border or rounded corners that isn't a whole page section.
  function findBox(p) {
    const pr = p.getBoundingClientRect();
    let n = p.parentElement;
    for (let i = 0; i < 6 && n && n !== document.body; i++, n = n.parentElement) {
      const r = n.getBoundingClientRect();
      if (r.height > pr.height + 220 || r.width > pr.width + 420) break;
      const cs = getComputedStyle(n);
      const hasBorder = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' && !isTransparent(cs.borderTopColor);
      if (!isTransparent(cs.backgroundColor) || hasBorder || parseFloat(cs.borderTopLeftRadius) > 0) return n;
    }
    return p;
  }

  const darkMQ = matchMedia('(prefers-color-scheme: dark)');

  // The solid color you see behind `start`: semi-transparent layers are blended
  // over the first opaque ancestor. The fast box must be opaque, or AI Studio's
  // own placeholder would show through it.
  function opaqueBg(start) {
    const layers = [];
    let base = null;
    for (let n = start; n && n.nodeType === 1; n = n.parentElement) {
      const c = rgba(getComputedStyle(n).backgroundColor);
      if (c[3] >= 0.99) { base = c; break; }
      if (c[3] >= 0.01) layers.push(c);
    }
    let [r, g, b] = base || (darkMQ.matches ? [30, 31, 32] : [255, 255, 255]);
    for (let i = layers.length - 1; i >= 0; i--) {
      const [lr, lg, lb, a] = layers[i];
      r = lr * a + r * (1 - a); g = lg * a + g * (1 - a); b = lb * a + b * (1 - a);
    }
    return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
  }

  function luminance(c) {
    const [r, g, b] = rgba(c);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  // ===========================================================================
  // Chat turns. Normally <ms-chat-turn>. If AI Studio renames it, the turns are
  // found by layout: the outermost run of same-tag siblings in the chat area above
  // the prompt box. Those get [data-asf-turn], which content.css treats the same.
  // ===========================================================================

  let fbList = null, fbTag = '', fbTurns = [], fbChildCount = -1, fbProbeAt = -Infinity;

  function getTurns() {
    if (nativeTurns.length) {
      if (fbList) clearFallbackTurns();
      return nativeTurns;
    }
    updateFallbackTurns();
    return fbTurns;
  }

  function clearFallbackTurns() {
    for (const t of fbTurns) { t.removeAttribute('data-asf-turn'); t.removeAttribute('data-asf-old'); }
    fbList = null; fbTag = ''; fbTurns = []; fbChildCount = -1;
  }

  function updateFallbackTurns() {
    if (fbList && !fbList.isConnected) clearFallbackTurns();
    if (!fbList) {
      // A new chat has no turns yet, just a welcome screen whose cards aren't turns.
      if (isNewChatPath(lastPath) || performance.now() - fbProbeAt < 3000) return;
      fbProbeAt = performance.now();
      const found = findTurnsByLayout();
      if (!found) return;
      fbList = found.list; fbTag = found.tag;
      if (DEBUG) log('chat turns found by layout:', fbTag.toLowerCase(), 'in', fbList);
    }
    // Unchanged if the child count is the same and the last turn is still in place.
    if (fbList.childElementCount === fbChildCount && (!fbTurns.length || fbTurns[fbTurns.length - 1].parentElement === fbList)) return;
    fbChildCount = fbList.childElementCount;
    const p = getPrompt();
    const next = [];
    for (const c of fbList.children) {
      if (c.tagName !== fbTag || c.matches(OWN_UI) || (p && c.contains(p))) continue;
      if (!c.hasAttribute('data-asf-turn')) c.setAttribute('data-asf-turn', '');
      next.push(c);
    }
    for (const t of fbTurns) if (t.parentElement !== fbList) { t.removeAttribute('data-asf-turn'); t.removeAttribute('data-asf-old'); }
    fbTurns = next;
  }

  function findTurnsByLayout() {
    if (!document.body) return null;
    const p = getPrompt();
    const pr = p && (box && box.isConnected ? box : p).getBoundingClientRect();
    const x = pr && pr.width ? pr.left + pr.width / 2 : window.innerWidth / 2;
    const bottom = pr && pr.width ? pr.top - 8 : window.innerHeight * 0.8;
    let best = null;
    for (const f of [0.5, 0.25, 0.75, 0.9]) {
      const y = bottom * f;
      if (y < 1) continue;
      for (const hit of document.elementsFromPoint(x, y)) {
        if (hit.closest(OWN_UI)) continue;
        const found = outermostRepeat(hit, p);
        if (found && (!best || found.count > best.count)) best = found;
        break;
      }
    }
    return best;
  }

  // Walks up from `node` and returns the outermost ancestor level that is one of
  // 3+ same-tag, full-width, vertically stacked siblings, stopping at the level
  // that holds the prompt box.
  function outermostRepeat(node, p) {
    let found = null;
    for (let n = node; n && n.parentElement && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (p && n.contains(p)) break;
      const parent = n.parentElement;
      if (parent.childElementCount < 3) continue;
      let same = 0, first = null, last = null;
      for (const c of parent.children) if (c.tagName === n.tagName) { same++; if (!first) first = c; last = c; }
      if (same < 3 || same < parent.childElementCount * 0.5) continue;
      const r = n.getBoundingClientRect();
      if (r.width < 200 || r.height < 16) continue;
      if (first.getBoundingClientRect().top >= last.getBoundingClientRect().top) continue; // a row, not a stack
      found = { list: parent, tag: n.tagName, count: same };
    }
    return found;
  }

  // ===========================================================================
  // When to open the fast box
  // ===========================================================================

  let nodeCount = 0, nodeCountAt = -Infinity;
  function isLongChat() {
    if (getTurns().length >= S.longTurns) return true;
    const now = performance.now();
    if (now - nodeCountAt > 5000) { nodeCount = document.getElementsByTagName('*').length; nodeCountAt = now; }
    return nodeCount >= S.longNodes;
  }

  function shouldRedirect() {
    if (!S.composer || bypass) return false;
    if (panelOpen() || S.redirect === 'always') return true;
    return S.redirect === 'long' && isLongChat();
  }

  let writing = false;      // true while we write into AI Studio's box ourselves
  let lastTabAt = -Infinity;

  // These listen on window in the capture phase, so they run before any listener AI Studio adds.
  window.addEventListener('mousedown', (e) => {
    if (menu && !menu.hidden && !menu.contains(e.target) && e.target !== moreBtn) closeMenu();
    if (writing || e.button !== 0 || !e.isTrusted) return;
    const t = e.target && e.target.closest ? e.target.closest('textarea, [contenteditable="true"]') : null;
    if (!t) return;
    if (DEBUG) log('mousedown on a text box', { isPrompt: isPromptEl(t), redirect: shouldRedirect(), turns: getTurns().length });
    if (!isPromptEl(t) || !shouldRedirect()) return;
    e.preventDefault(); // keep focus out of the slow box
    e.stopImmediatePropagation();
    openPanel({ importNative: true });
  }, true);

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') lastTabAt = performance.now();
    if (e.key === 'Escape' && menu && !menu.hidden) { closeMenu(); return; }

    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyQ' && S.composer) { // Alt+Q toggles the box
      e.preventDefault();
      e.stopImmediatePropagation();
      togglePanel();
      return;
    }

    // Typing in AI Studio's box (e.g. after it auto-focused itself) goes to the fast box.
    if (writing || !e.isTrusted || e.isComposing) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    if (!isPromptEl(e.target) || !shouldRedirect()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    openPanel({ importNative: true, char: e.key });
  }, true);

  window.addEventListener('focusin', (e) => { // Tab-ing into AI Studio's box
    if (writing || performance.now() - lastTabAt > 300) return;
    if (!isPromptEl(e.target) || !shouldRedirect()) return;
    e.target.blur();
    openPanel({ importNative: true });
  }, true);

  // ===========================================================================
  // DOM helpers
  // ===========================================================================

  let root = null, frame = null, ta = null, grip = null, sendBtn = null, moreBtn = null;
  let menu = null, menuInfo = null, toast = null, catcher = null, launcher = null, pill = null;

  function el(tag, attrs, text) {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text != null) e.textContent = text;
    return e;
  }

  function button(label, title, onClick, cls) {
    const b = el('button', { type: 'button', title, 'aria-label': title }, label);
    if (cls) b.className = cls;
    b.addEventListener('click', (e) => { e.preventDefault(); onClick(); });
    return b;
  }

  // Keep events on our UI from bubbling into AI Studio's delegated handlers.
  const ISOLATED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'input', 'focusin', 'focusout', 'wheel'];
  function isolateEvents(node) {
    for (const type of ISOLATED_EVENTS) node.addEventListener(type, (e) => e.stopPropagation());
  }

  const panelOpen = () => !!root && root.isConnected && !root.hidden;

  // ===========================================================================
  // The fast compose box
  // ===========================================================================

  function buildPanel() {
    root = el('div', { id: 'asf-root', role: 'group', 'aria-label': 'Fast compose' });
    root.hidden = true;
    grip = el('div', { class: 'asf-grip', title: 'Drag to resize. Double-click to reset.' });
    frame = el('iframe', { id: 'asf-frame', title: 'Fast compose editor' });
    moreBtn = button('⋯', 'Fast compose options', toggleMenu, 'asf-more');
    sendBtn = button('↑', 'Send (Ctrl+Enter)', send, 'asf-send'); // shown only if AI Studio's Run isn't found
    root.append(frame, grip, moreBtn, sendBtn);
    isolateEvents(root);
    document.body.appendChild(root);
    // Firefox may replace the iframe's initial about:blank document on load. If so, rebuild the editor.
    frame.addEventListener('load', () => {
      if (frameReady()) return;
      const wasOpen = panelOpen();
      initFrame();
      refreshLook();
      if (wasOpen) focusEditor();
    });
    initFrame();
    setupGrip();
  }

  const frameReady = () => !!ta && !!frame && ta.ownerDocument === frame.contentDocument && ta.isConnected;

  function focusEditor() {
    frame.contentWindow.focus();
    ta.focus();
  }

  let placeholderSheet = null;

  function initFrame() {
    const carry = ta ? ta.value : '';
    const d = frame.contentDocument;
    if (!d.documentElement) d.appendChild(d.createElement('html'));
    const body = d.body || d.documentElement.appendChild(d.createElement('body'));
    Object.assign(d.documentElement.style, { height: '100%', margin: '0', background: 'transparent' });
    Object.assign(body.style, { height: '100%', margin: '0', overflow: 'hidden', background: 'transparent' });
    ta = d.createElement('textarea');
    ta.placeholder = placeholderFor(null);
    ta.spellcheck = true;
    Object.assign(ta.style, {
      boxSizing: 'border-box', display: 'block', width: '100%', height: '100%', margin: '0',
      padding: '10px 30px 4px 14px', border: '0', outline: 'none', resize: 'none', background: 'transparent',
      font: '14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', overflowY: 'auto',
    });
    body.appendChild(ta);
    ta.addEventListener('beforeinput', (e) => {
      // Anything but plain typing at a caret (paste, delete, replacing a selection, undo) can shrink the text.
      if (ta.selectionStart !== ta.selectionEnd || !/^insert(Text|LineBreak|Paragraph)$/.test(e.inputType)) resetMeasure();
    });
    ta.addEventListener('input', onInput);
    ta.addEventListener('keydown', onEditorKey);
    ta.addEventListener('paste', onPaste);
    if (carry) ta.value = carry;
    else if (pendingDraft != null) ta.value = pendingDraft;
    pendingDraft = null;
    placeholderSheet = null;
    resetMeasure();
  }

  const placeholderFor = (native) => `Fast compose · ${native || 'Start typing a prompt'}`;

  // ---------------------------------------------------------------------------
  // Look: copy AI Studio's colors, corners and font
  // ---------------------------------------------------------------------------

  let box = null, runBtn = null, boxRO = null, look = null;

  function syncLook() {
    const p = getPrompt(true);
    const newBox = p ? findBox(p) : null;
    if (newBox !== box) {
      if (boxRO) boxRO.disconnect();
      box = newBox;
      if (box && typeof ResizeObserver === 'function') {
        boxRO = new ResizeObserver(() => scheduleMeasure(true));
        boxRO.observe(box);
      }
    }
    runBtn = p ? findRunButton(p) : null;

    const pcs = p ? getComputedStyle(p) : null;
    const bcs = box && box !== p ? getComputedStyle(box) : null;
    const bg = opaqueBg(box || document.body);
    const dark = luminance(bg) < 128;
    const hasBorder = !!bcs && parseFloat(bcs.borderTopWidth) > 0 && bcs.borderTopStyle !== 'none';
    look = {
      p, dark, bg,
      fg: pcs && !isTransparent(pcs.color) ? pcs.color : (dark ? '#e3e3e3' : '#1f1f1f'),
      accent: dark ? '#8ab4f8' : '#1a73e8',
      accentFg: dark ? '#0b1d3a' : '#ffffff',
      radiusTL: bcs ? bcs.borderTopLeftRadius : '12px',
      radiusTR: bcs ? bcs.borderTopRightRadius : '12px',
      border: hasBorder ? `${bcs.borderTopWidth} ${bcs.borderTopStyle} ${bcs.borderTopColor}` : `1px solid ${dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.12)'}`,
      borderW: hasBorder ? parseFloat(bcs.borderTopWidth) : 0,
      fontFamily: pcs ? pcs.fontFamily : 'system-ui, sans-serif',
      fontSize: pcs ? parseFloat(pcs.fontSize) || 14 : 14,
      lineHeight: pcs && pcs.lineHeight !== 'normal' ? pcs.lineHeight : '1.5',
      fontWeight: pcs ? pcs.fontWeight : '400',
      letterSpacing: pcs ? pcs.letterSpacing : 'normal',
      padL: pcs ? parseFloat(pcs.paddingLeft) || 0 : 14,
      padT: pcs ? parseFloat(pcs.paddingTop) || 0 : 10,
      padR: pcs ? parseFloat(pcs.paddingRight) || 0 : 8,
      padB: pcs ? parseFloat(pcs.paddingBottom) || 0 : 4,
      placeholder: placeholderFor(p && p.getAttribute('placeholder')),
    };
    applyLook();
    measure();
  }

  function applyLook() {
    if (!root || !look) return;
    const L = look;
    const vars = {
      bg: L.bg, fg: L.fg, accent: L.accent, accentFg: L.accentFg, border: L.border, menuBg: L.bg,
      muted: L.dark ? 'rgba(255,255,255,.62)' : 'rgba(0,0,0,.6)',
      hover: L.dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)',
      warn: L.dark ? '#f28b82' : '#c5221f',
    };
    // Variables go on our own elements only. Setting them on <html> would restyle the whole huge page.
    for (const node of [root, menu, toast]) {
      if (!node) continue;
      for (const [k, v] of Object.entries(vars)) node.style.setProperty('--asf-' + k, v);
    }
    root.style.background = L.bg;
    const scheme = L.dark ? 'dark' : 'light';
    frame.style.colorScheme = scheme; // must match the iframe's own color-scheme, or Chrome paints it opaque
    const d = frame.contentDocument;
    d.documentElement.style.colorScheme = scheme;
    const custom = S.boxFont > 0;
    ta.placeholder = L.placeholder;
    Object.assign(ta.style, {
      color: L.fg, caretColor: L.fg,
      fontFamily: L.fontFamily,
      fontSize: (custom ? S.boxFont : L.fontSize) + 'px',
      lineHeight: custom ? '1.5' : L.lineHeight,
      fontWeight: L.fontWeight,
      letterSpacing: L.letterSpacing,
    });
    // The placeholder color needs a stylesheet. Constructed stylesheets work under a strict CSP.
    safe(() => {
      if (!placeholderSheet) {
        placeholderSheet = new d.defaultView.CSSStyleSheet();
        d.adoptedStyleSheets = [placeholderSheet];
      }
      placeholderSheet.replaceSync(`textarea::placeholder{color:${L.fg};opacity:.55}`);
    });
    resetMeasure(); // the font may have changed
  }

  function refreshLook() {
    if (!panelOpen()) return;
    syncLook();
    layout();
  }

  // ---------------------------------------------------------------------------
  // Region: the area to cover. That's AI Studio's text area, out to the card's
  // edges, but never over the card's own buttons or attachment chips.
  // Measured on open, resize and card changes, never per keystroke.
  // ---------------------------------------------------------------------------

  let region = null, cardKey = '';
  const rectKey = (r) => `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;

  function measure() {
    region = null;
    const p = look && look.p;
    if (!p || !p.isConnected) return;
    const pr = p.getBoundingClientRect();
    if (!pr.width || !pr.height) return;
    const card = box && box.isConnected ? box : p;
    const cr = card.getBoundingClientRect();
    cardKey = rectKey(cr);
    let left = cr.left, right = cr.right, top = cr.top;
    if (card !== p) {
      for (const e of card.querySelectorAll('*')) {
        if (e === p || e.contains(p) || p.contains(e)) continue;
        const r = e.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        const besideText = r.bottom > pr.top + 1 && r.top < pr.bottom - 1;
        if (r.bottom <= pr.top + 1 && r.top >= cr.top - 1) top = Math.max(top, r.bottom);          // chips above the text
        else if (besideText && r.left >= pr.right - 1) right = Math.min(right, r.left);           // buttons to the right
        else if (besideText && r.right <= pr.left + 1) left = Math.max(left, r.right);            // buttons to the left
      }
    }
    const flushL = left <= cr.left + 0.5, flushR = right >= cr.right - 0.5, flushT = top <= cr.top + 0.5;
    const bw = look.borderW;
    region = {
      left, right, top, bottom: pr.bottom, cardTop: cr.top, flushL, flushR, flushT,
      // Padding that puts our text exactly where AI Studio's text would be.
      padL: (pr.left - left) + look.padL - (flushL ? bw : 0),
      padT: (pr.top - top) + look.padT - (flushT ? bw : 0),
      padR: (right - pr.right) + look.padR - (flushR ? bw : 0),
      padB: look.padB,
      run: null,
    };
    if (runBtn && runBtn.isConnected) {
      const r = runBtn.getBoundingClientRect();
      if (r.width) region.run = { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    }
  }

  let measurePending = false, measureForce = false;
  function scheduleMeasure(force) {
    if (!panelOpen()) return;
    if (force) measureForce = true;
    if (measurePending) return;
    measurePending = true;
    requestAnimationFrame(() => {
      measurePending = false;
      const forced = measureForce;
      measureForce = false;
      if (!panelOpen()) return;
      const card = box && box.isConnected ? box : (look && look.p);
      if (!forced && card && card.isConnected && rectKey(card.getBoundingClientRect()) === cardKey) return;
      measure();
      layout();
    });
  }

  // ---------------------------------------------------------------------------
  // Content height of the editor. This lays out only the iframe's tiny document.
  // Plain typing at a caret can only make the text taller, so one scrollHeight
  // read is enough. Anything else (paste, delete, resize, font) gets a full measure.
  // ---------------------------------------------------------------------------

  let fullMeasure = true, measuredWidth = -1, measuredNeed = 0;
  function resetMeasure() { fullMeasure = true; } // sticky until the next measurement

  function contentHeight() {
    const width = ta.clientWidth;
    if (!fullMeasure && width === measuredWidth) {
      const sh = ta.scrollHeight; // = max(content height, visible height)
      if (sh > ta.clientHeight) measuredNeed = sh;
      return measuredNeed;
    }
    const top = ta.scrollTop;
    ta.style.height = '0px';
    measuredNeed = ta.scrollHeight;
    ta.style.height = '100%';
    ta.scrollTop = top;
    measuredWidth = width;
    fullMeasure = false;
    return measuredNeed;
  }

  // ---------------------------------------------------------------------------
  // Layout: uses the cached region, so typing never reads AI Studio's layout
  // ---------------------------------------------------------------------------

  let lastGeom = '', lastBorders = '', lastPad = '';
  let rootRect = null, cover = null; // last geometry we set, so nothing has to read it back from the page
  function layout() {
    if (!panelOpen() || !look) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const R = region;
    const floating = !R; // AI Studio's box not found: float at the bottom of the window
    root.toggleAttribute('data-floating', floating);
    root.toggleAttribute('data-nosend', floating || !R.run);

    let left, width, bottomY, baseH, padL, padT, padR, padB;
    if (!floating) {
      const natural = R.right - R.left;
      width = natural * S.boxWidth / 100;
      left = R.left + (natural - width) / 2;
      bottomY = R.bottom;
      baseH = R.bottom - R.top;
      padL = R.padL - (left - R.left);
      padT = R.padT;
      padR = R.padR - (R.right - (left + width));
      padB = R.padB;
    } else {
      width = Math.min(760, vw - 32) * S.boxWidth / 100;
      left = (vw - width) / 2;
      bottomY = vh - 16;
      baseH = 56;
      padL = 14; padT = 10; padR = 8; padB = 10;
    }
    width = Math.min(width, vw - 16);
    left = clamp(left, 8, Math.max(8, vw - width - 8));
    if (S.boxHeight > 0) baseH = S.boxHeight;

    padL = clamp(Math.round(padL), 4, 64);
    padT = clamp(Math.round(padT), 2, 48);
    padB = clamp(Math.round(padB), 2, 24);
    padR = clamp(Math.round(padR), 4, 64) + (floating || !R.run ? 40 : 26); // room for ⋯ (and ↑)
    const pad = `${padT}px ${padR}px ${padB}px ${padL}px`;
    if (pad !== lastPad) { lastPad = pad; ta.style.padding = pad; resetMeasure(); }

    const maxH = Math.max(baseH, vh * S.boxMaxHeight / 100);
    const h = Math.round(Math.min(Math.max(baseH, contentHeight() + (floating ? 2 : look.borderW)), maxH, bottomY - 8));
    const top = bottomY - h;

    // Borders only on edges that line up with the card's edges, so the two read as one box.
    let borders;
    if (floating) {
      borders = 'floating';
      if (borders !== lastBorders) {
        Object.assign(root.style, { borderTop: look.border, borderLeft: look.border, borderRight: look.border, borderBottom: look.border, borderRadius: '12px' });
      }
    } else {
      const full = S.boxWidth === 100;
      const edgeL = R.flushL && full, edgeR = R.flushR && full;
      const edgeT = R.flushT || top < R.cardTop - 0.5; // grown above the card: draw its top edge
      borders = `${edgeL}|${edgeR}|${edgeT}`;
      if (borders !== lastBorders) {
        const b = look.borderW ? look.border : 'none';
        Object.assign(root.style, {
          borderTop: edgeT ? b : 'none', borderLeft: edgeL ? b : 'none', borderRight: edgeR ? b : 'none', borderBottom: 'none',
          borderRadius: `${edgeT && edgeL ? look.radiusTL : '0px'} ${edgeT && edgeR ? look.radiusTR : '0px'} 0px 0px`,
        });
      }
    }
    lastBorders = borders;

    const geom = `${Math.round(left)}|${Math.round(width)}|${Math.round(top)}|${h}`;
    if (geom !== lastGeom) {
      lastGeom = geom;
      Object.assign(root.style, { left: Math.round(left) + 'px', width: Math.round(width) + 'px', top: Math.round(top) + 'px', height: h + 'px', bottom: 'auto' });
    }
    rootRect = { left: Math.round(left), top };
    cover = { left, top, right: left + width, bottom: bottomY };
    updateCatcher();
    if (toast && !toast.hidden) positionToast();
    if (menu && !menu.hidden) positionMenu();
  }

  function forceLayout() { lastGeom = ''; lastPad = ''; lastBorders = ''; }

  // ---------------------------------------------------------------------------
  // AI Studio's Run button can't see the fast box's text. A transparent layer
  // over it sends that text instead.
  // ---------------------------------------------------------------------------

  let lastCatch = '';
  const runIsStop = () => !!runBtn && runBtn.isConnected && isBusy(runBtn);
  function updateCatcher() {
    const r = region && region.run;
    const overlaps = r && cover && r.left < cover.right && r.right > cover.left && r.top < cover.bottom && r.bottom > cover.top;
    // While the model responds the button is Stop: leave it alone so it can be clicked.
    const show = panelOpen() && !!ta && !!ta.value.trim() && !!r && !!cover && !overlaps && !!runBtn && runBtn.isConnected && !isBusy(runBtn);
    if (!show) {
      if (catcher) catcher.hidden = true;
      return;
    }
    if (!catcher) {
      catcher = el('div', { id: 'asf-catch', title: 'Run (Ctrl+Enter)' });
      catcher.addEventListener('click', (e) => {
        e.preventDefault();
        if (runIsStop()) { catcher.hidden = true; runBtn.click(); return; } // you clicked Stop: pass it on
        send();
      });
      catcher.addEventListener('pointerenter', () => { if (runIsStop()) catcher.hidden = true; });
      isolateEvents(catcher);
      document.body.appendChild(catcher);
    }
    const key = `${r.left}|${r.top}|${r.width}|${r.height}`;
    if (key !== lastCatch) {
      lastCatch = key;
      Object.assign(catcher.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    }
    catcher.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // Drag the top edge to resize; double-click it to reset
  // ---------------------------------------------------------------------------

  function setupGrip() {
    let startY = 0, startH = 0, dragging = false, heightBefore = 0, lastDownAt = -Infinity, lastDownY = 0;
    const resetSize = () => { saveSetting({ boxHeight: 0 }); setStatus('Box size reset'); };

    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      // Detect double-clicks here too: Firefox doesn't reliably fire dblclick on a pointer-captured handle.
      const now = performance.now();
      if (now - lastDownAt < 450 && Math.abs(e.clientY - lastDownY) < 6) { lastDownAt = -Infinity; resetSize(); return; }
      lastDownAt = now;
      lastDownY = e.clientY;
      heightBefore = S.boxHeight;
      dragging = true;
      startY = e.clientY;
      startH = root.getBoundingClientRect().height;
      grip.setPointerCapture(e.pointerId);
      root.setAttribute('data-resizing', '');
    });
    grip.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      S.boxHeight = Math.round(clamp(startH + (startY - e.clientY), 24, window.innerHeight * 0.9));
      layout();
    });
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      root.removeAttribute('data-resizing');
      if (Math.abs(e.clientY - startY) < 3) { S.boxHeight = heightBefore; layout(); return; } // a click, not a drag
      saveSetting({ boxHeight: S.boxHeight });
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
    grip.addEventListener('dblclick', () => { if (S.boxHeight !== 0) resetSize(); });
  }

  // ---------------------------------------------------------------------------
  // ⋯ menu and status toast
  // ---------------------------------------------------------------------------

  function buildMenu() {
    menu = el('div', { id: 'asf-menu', role: 'menu' });
    menu.hidden = true;
    menuInfo = el('div', { class: 'asf-info' });
    const item = (label, fn) => button(label, label, () => { closeMenu(); fn(); }, 'asf-item');
    menu.append(
      menuInfo,
      item("Switch to AI Studio's box (keeps text)", useNative),
      item('Reset box size', () => { saveSetting({ boxHeight: 0, boxWidth: 100, boxFont: 0 }); setStatus('Box size reset'); }),
      item('Hide  (Esc)', closePanel),
    );
    isolateEvents(menu);
    document.body.appendChild(menu);
    applyLook();
  }

  function positionMenu() {
    const r = moreBtn.getBoundingClientRect();
    menu.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    menu.style.bottom = (window.innerHeight - r.top + 6) + 'px';
  }

  function toggleMenu() {
    if (!menu || !menu.isConnected) buildMenu();
    if (!menu.hidden) { closeMenu(); return; }
    const n = ta ? ta.value.length : 0;
    menuInfo.textContent = n ? `${n.toLocaleString()} chars · ~${Math.ceil(n / 4).toLocaleString()} tokens` : 'Fast compose';
    positionMenu();
    menu.hidden = false;
  }

  function closeMenu() { if (menu) menu.hidden = true; }

  let toastTimer = 0;
  function positionToast() {
    if (panelOpen() && rootRect) {
      toast.style.left = (rootRect.left + 12) + 'px';
      toast.style.bottom = Math.round(window.innerHeight - rootRect.top + 8) + 'px';
    } else {
      toast.style.left = '16px';
      toast.style.bottom = '16px';
    }
  }

  function setStatus(msg, warn) {
    if (!toast || !toast.isConnected) {
      toast = el('div', { id: 'asf-toast', role: 'status', 'aria-live': 'polite' });
      isolateEvents(toast);
      document.body.appendChild(toast);
      applyLook();
    }
    toast.textContent = msg;
    toast.toggleAttribute('data-warn', !!warn);
    toast.hidden = false;
    positionToast();
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, warn ? 9000 : 3500);
  }

  // ---------------------------------------------------------------------------
  // Open / close
  // ---------------------------------------------------------------------------

  function ensureLauncher() {
    if ((launcher && launcher.isConnected) || !document.body) return;
    launcher = el('button', { id: 'asf-launch', type: 'button', title: 'Fast compose (Alt+Q)', 'aria-label': 'Open fast compose' }, '✎');
    launcher.addEventListener('click', (e) => { e.preventDefault(); togglePanel(); });
    isolateEvents(launcher);
    document.body.appendChild(launcher);
    applyPalette(launcher);
  }

  function togglePanel() { panelOpen() ? closePanel() : openPanel({ importNative: true }); }

  function openPanel(opts = {}) {
    if (!S.composer || !document.body) return;
    if (!root || !root.isConnected) buildPanel();
    if (!frameReady()) initFrame();
    bypass = false;
    const wasHidden = root.hidden;
    root.hidden = false;
    if (wasHidden) { forceLayout(); syncLook(); }
    if (opts.importNative) absorbNative();
    focusEditor();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    if (opts.char) ta.setRangeText(opts.char, ta.selectionStart, ta.selectionEnd, 'end');
    resetMeasure();
    layout();
    onInput();
  }

  function closePanel() {
    if (!root) return;
    if (ta) saveDraftNow();
    closeMenu();
    root.hidden = true;
    if (catcher) catcher.hidden = true;
    if (ta && ta.ownerDocument.activeElement === ta) ta.blur();
  }

  // Move the text into AI Studio's own box and use that box until the fast box is reopened.
  function useNative() {
    closePanel();
    bypass = true;
    const p = getPrompt(true);
    if (p && ta && ta.value && !readNative(p).trim() && writeNative(p, ta.value)) {
      ta.value = '';
      resetMeasure();
      saveDraftNow();
    }
    if (p) { writing = true; try { p.focus(); } finally { writing = false; } }
  }

  // Text that lands in AI Studio's own box while ours covers it (an earlier
  // draft, dictation…) is moved into the fast box so it isn't hidden.
  let lastWriteAt = -Infinity, lastWritten = '';
  function absorbNative() {
    if (sending || performance.now() - lastWriteAt < 800) return;
    const p = look && look.p && look.p.isConnected ? look.p : getPrompt();
    if (!p || !ta) return;
    const t = readNative(p);
    if (!t.trim()) return;
    if (t === lastWritten && performance.now() - lastWriteAt < 15000) return; // just sent; AI Studio will clear it
    ta.value = ta.value ? ta.value.replace(/\s*$/, '') + '\n' + t : t;
    resetMeasure();
    writeNative(p, '');
    onInput();
  }

  // ===========================================================================
  // Editor events
  // ===========================================================================

  let inputPending = false;
  function onInput() {
    if (inputPending) return;
    inputPending = true;
    requestAnimationFrame(() => {
      inputPending = false;
      if (!ta) return;
      layout();
      saveDraftSoon();
    });
  }

  function onEditorKey(e) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
    else if (e.key === 'Escape') { e.preventDefault(); if (menu && !menu.hidden) closeMenu(); else closePanel(); }
    else if (e.altKey && e.code === 'KeyQ') { e.preventDefault(); closePanel(); }
  }

  // Pasted files are forwarded to AI Studio's box. Plain text pastes normally.
  function onPaste(e) {
    const files = e.clipboardData ? Array.from(e.clipboardData.files || []) : [];
    if (!files.length) return;
    const p = getPrompt(true);
    if (!p) { setStatus("Couldn't find AI Studio's box to attach the file", true); return; }
    try {
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      p.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      setStatus(`Forwarded ${files.length} file(s). If nothing was attached, use AI Studio's + button.`);
    } catch (_) {
      setStatus("Attach files with AI Studio's + button", true);
    }
  }

  // ===========================================================================
  // Hand-off to AI Studio
  // ===========================================================================

  function writeNative(target, text) {
    writing = true;
    lastWriteAt = performance.now();
    lastWritten = text;
    try {
      if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') {
        if (target.value === text) return true;
        const proto = target.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(target, text);
        target.dispatchEvent(new Event('input', { bubbles: true }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        target.focus();
        const sel = target.ownerDocument.getSelection();
        const range = target.ownerDocument.createRange();
        range.selectNodeContents(target);
        sel.removeAllRanges();
        sel.addRange(range);
        if (!document.execCommand('insertText', false, text)) {
          target.textContent = text;
          target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        }
      }
      return true;
    } catch (err) {
      console.warn('[AI Studio Lag Fix] could not write to the prompt box', err);
      return false;
    } finally {
      writing = false;
    }
  }

  async function clickRun(prompt) {
    // Give Angular a moment to register the new text and enable Run.
    const deadline = performance.now() + 4000;
    while (performance.now() < deadline) {
      await sleep(120);
      const b = findRunButton(prompt);
      if (!b) continue;
      if (isBusy(b)) return 'busy';
      if (!isDisabled(b)) { b.click(); return 'clicked'; }
    }
    // Last resort: AI Studio's Ctrl+Enter shortcut.
    writing = true;
    try {
      prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, ctrlKey: true, bubbles: true, cancelable: true }));
    } finally {
      writing = false;
    }
    return 'key';
  }

  let sending = false, lastSendAt = -Infinity;
  async function send() {
    if (sending || !ta) return;
    const text = ta.value;
    if (!text.trim()) { setStatus('Nothing to send'); return; }
    const p = getPrompt(true);
    if (!p) { setStatus("Couldn't find AI Studio's prompt box. Your text is kept.", true); return; }
    if (isBusy(findRunButton(p))) { setStatus('The model is still responding. Your text is kept; send again when it finishes.', true); return; }
    sending = true;
    try {
      if (!writeNative(p, text)) { setStatus("Couldn't write into AI Studio's box. Your text is kept.", true); return; }
      lastSendAt = performance.now();
      ta.value = '';
      resetMeasure();
      onInput();
      saveDraftNow();
      const r = await clickRun(p);
      if (r === 'busy') {
        // The model started responding in the meantime. Take the text back.
        if (readNative(p) === text) writeNative(p, '');
        ta.value = ta.value ? text.replace(/\s*$/, '') + '\n' + ta.value : text;
        resetMeasure();
        onInput();
        saveDraftNow();
        setStatus('The model is still responding. Your text is kept; send again when it finishes.', true);
      } else if (r === 'key') {
        setStatus('Inserted. Run button not found, so Ctrl+Enter was tried.', true);
      }
    } finally {
      sending = false;
    }
    if (panelOpen()) { focusEditor(); scheduleMeasure(true); }
  }

  // ===========================================================================
  // Drafts (saved per chat in chrome.storage.local, never leave the browser)
  // ===========================================================================

  // Drafts are keyed by `lastPath`, the chat this script last saw, not by
  // location.pathname: the URL changes up to a second before onRoute() runs, and
  // a save in between must not land in the next chat.
  let draftTimer = 0, pendingDraft = null;
  const draftKey = (path) => 'draft:' + (path || lastPath);

  function saveDraftSoon() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => saveDraftNow(), 400);
  }

  function saveDraftNow(path) {
    clearTimeout(draftTimer);
    if (!ta) return;
    const key = draftKey(path), val = ta.value;
    safe(() => (val ? chrome.storage.local.set({ [key]: val }) : chrome.storage.local.remove(key)));
  }

  function loadDraft() {
    const path = lastPath, key = draftKey(path);
    safe(() => chrome.storage.local.get(key, (r) => {
      if (path !== lastPath) return; // moved on to another chat meanwhile
      const v = r && r[key];
      if (!v) return;
      if (!ta) { pendingDraft = v; return; }
      if (!ta.value) { ta.value = v; resetMeasure(); onInput(); } // never overwrite text being typed
    }));
  }

  // ===========================================================================
  // Hide older turns
  // ===========================================================================

  let lastTurnCount = -1, markedCount = 0;
  function markTurns(force) {
    // Counting turns walks a huge DOM, so skip it when there's nothing to hide or un-hide.
    if (!S.hideOld && markedCount === 0) { updatePill(0); return; }
    const turns = getTurns();
    const n = turns.length;
    const active = S.hideOld && !showAllOnce;
    const keep = Math.max(1, S.keepTurns | 0);
    // Same count and the newest hidden turn still marked: nothing changed. AI Studio
    // can re-render turns without changing the count, so the count alone isn't enough.
    const probe = n - keep - 1;
    if (!force && n === lastTurnCount && (!active || probe < 0 || turns[probe].hasAttribute('data-asf-old'))) return;
    lastTurnCount = n;
    let marked = 0;
    for (let i = 0; i < n; i++) {
      const t = turns[i];
      const old = active && i < n - keep;
      if (old !== t.hasAttribute('data-asf-old')) t.toggleAttribute('data-asf-old', old);
      if (old) marked++;
    }
    markedCount = marked;
    updatePill(S.hideOld ? Math.max(0, n - keep) : 0);
  }

  function updatePill(hiddenCount) {
    if (!hiddenCount) { if (pill) pill.hidden = true; return; }
    if (!pill || !pill.isConnected) {
      if (!document.body) return;
      pill = el('button', { id: 'asf-pill', type: 'button' });
      pill.addEventListener('click', (e) => { e.preventDefault(); showAllOnce = !showAllOnce; applySettings(); });
      isolateEvents(pill);
      document.body.appendChild(pill);
      applyPalette(pill);
    }
    pill.textContent = showAllOnce
      ? `Showing all turns. Hide the ${hiddenCount} older ones?`
      : `${hiddenCount} older turn${hiddenCount > 1 ? 's' : ''} hidden. Show all?`;
    pill.hidden = false;
  }

  // Launcher and pill colors, from the page's light/dark look.
  function applyPalette(node) {
    if (!node || !document.body) return;
    const dark = luminance(opaqueBg(document.body)) < 128;
    const P = dark ? { bg: '#2d2f33', fg: '#e3e3e3', border: '#3c4043' } : { bg: '#f1f3f4', fg: '#1f1f1f', border: '#dadce0' };
    for (const [k, v] of Object.entries(P)) node.style.setProperty('--asf-' + k, v);
  }

  // ===========================================================================
  // Navigation and upkeep
  // ===========================================================================

  // A new chat gets its own URL right after it's first sent. Text typed there moves with it.
  const isNewChatPath = (path) => /new_chat/.test(path) || /^\/(prompts\/?)?$/.test(path);

  function onRoute() {
    const from = lastPath, to = location.pathname;
    pendingDraft = null;
    if (ta) {
      if (isNewChatPath(from) && performance.now() - lastSendAt < 30000) {
        if (ta.value) saveDraftNow(to); // an empty box mustn't erase a draft saved for `to`
        safe(() => chrome.storage.local.remove(draftKey(from)));
      } else {
        saveDraftNow(from); // each chat keeps its own draft
        ta.value = '';
        resetMeasure();
        if (panelOpen()) onInput();
      }
    }
    lastPath = to;
    bypass = false;
    showAllOnce = false;
    promptCache = null;
    lastTurnCount = -1;
    if (fbList) clearFallbackTurns();
    fbProbeAt = -Infinity;
    applySettings();
    loadDraft();
  }

  let resizePending = false;
  window.addEventListener('resize', () => {
    if (!panelOpen() || resizePending) return;
    resizePending = true;
    requestAnimationFrame(() => { resizePending = false; refreshLook(); });
  }, { passive: true });

  // Light/dark switches (AI Studio's own setting or the system's) recolor our UI.
  let themeKey = '';
  function checkTheme() {
    const key = document.documentElement.className + '|' + (document.body ? document.body.className : '') + '|' + darkMQ.matches;
    if (key === themeKey) return;
    const first = !themeKey;
    themeKey = key;
    if (first) return;
    applyPalette(launcher);
    applyPalette(pill);
    refreshLook();
  }

  // Only scrolls that can move AI Studio's input box matter. The chat list scrolling,
  // which happens constantly while a reply streams in, doesn't.
  window.addEventListener('scroll', (e) => {
    if (!panelOpen()) return;
    const t = e.target;
    if (t === document || t === document.documentElement || t === document.body || (box && t.contains && t.contains(box))) scheduleMeasure(false);
  }, { capture: true, passive: true });

  setInterval(() => {
    if (location.pathname !== lastPath) onRoute();
    if (!nativeTurns.length && S.skipOffscreen) getTurns(); // keep layout-found turns marked
    markTurns(false);
    if (S.composer) ensureLauncher();
    checkTheme();
    if (panelOpen()) {
      // AI Studio may re-render its box (new chat, layout change). Re-attach if so.
      if (!look || !look.p || !look.p.isConnected || !box || !box.isConnected) { syncLook(); layout(); }
      else scheduleMeasure(false);
      absorbNative();
      updateCatcher(); // Run may have turned into Stop, or back
    }
  }, 1000);

  // ===========================================================================
  // Diagnostics for the popup's "This tab" section
  // ===========================================================================

  function describe(node) {
    const parts = [];
    for (let n = node; n && parts.length < 4 && n !== document.body; n = n.parentElement) {
      if (n === node || n.tagName.includes('-')) parts.push(n.tagName.toLowerCase());
    }
    return parts.reverse().join(' › ');
  }

  safe(() => chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!msg || msg.type !== 'asf-diag') return;
    const p = getPrompt(true);
    const rb = p ? findRunButton(p) : null;
    const bx = p ? findBox(p) : null;
    fbProbeAt = -Infinity; // look again now
    const turns = getTurns();
    reply({
      turns: turns.length,
      turnSource: nativeTurns.length ? TURN_TAG : turns.length ? `found by layout (<${fbTag.toLowerCase()}>)` : null,
      nodes: document.getElementsByTagName('*').length,
      prompt: p ? describe(p) : null,
      box: bx && bx !== p ? describe(bx) : null,
      run: rb ? labelOf(rb).slice(0, 40) + (isBusy(rb) ? '  (busy: Stop)' : '') : null,
      long: isLongChat(),
    });
  }));

  applySettings();
  loadDraft();
})();
