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

  // UI left behind by an earlier copy of this script (Firefox re-injects content
  // scripts when the extension updates, but the old copy's DOM nodes stay).
  for (const id of ['asf-root', 'asf-menu', 'asf-toast', 'asf-catch', 'asf-launch', 'asf-pill', 'asf-chiptab']) {
    const stale = document.getElementById(id);
    if (stale) stale.remove();
  }

  // Every listener on window/document goes through on(), so teardown() can remove them all.
  const ac = new AbortController();
  // opts as for addEventListener: an options object, or `true` for capture.
  const on = (target, type, fn, opts) => target.addEventListener(type, fn, { ...(opts === true ? { capture: true } : opts || {}), signal: ac.signal });
  const timers = [];

  // ===========================================================================
  // Settings
  // ===========================================================================

  // Keep in sync with DEFAULTS in popup.js.
  const DEFAULTS = {
    composer: true,      // fast compose box on/off
    redirect: 'long',    // 'always' | 'long' | 'off': when clicking/typing in AI Studio's box opens the fast box
    longTurns: 16,       // a chat is "long" at this many turns…
    longNodes: 40000,    // …or at this many page elements
    enterSends: false,   // Enter sends (Shift+Enter: new line). Ctrl/Cmd+Enter always sends.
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
  const join = (a, b) => (a && b ? a.replace(/\s*$/, '') + '\n' + b : a || b); // two texts, one per line
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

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

  // Chats live at /prompts/<id> (older links: /app/prompts/<id>). Everything else
  // (library, API keys, apps, settings…) is left alone.
  const isNewChatPath = (path) => /\/new_chat\b/.test(path) || /^\/(app\/)?prompts\/?$/.test(path);
  const isChatPath = (path) => /^\/(app\/)?prompts\//.test(path);
  const onChatPage = () => isChatPath(location.pathname);

  function applySettings() {
    const html = document.documentElement;
    html.toggleAttribute('data-asf-cv-off', !S.skipOffscreen);
    html.toggleAttribute('data-asf-hide', !!S.hideOld && !showAllOnce);
    markTurns(true);
    if (S.composer && onChatPage()) ensureLauncher();
    if (launcher) launcher.hidden = !S.composer || !onChatPage();
    if (!S.composer) closePanel();
    else if (panelOpen()) refreshLook();
  }

  // ===========================================================================
  // Finding AI Studio's UI
  // ===========================================================================

  const TURN_TAG = 'ms-chat-turn';
  const TURN_SEL = 'ms-chat-turn, [data-asf-turn]'; // [data-asf-turn]: turns found by layout (see findTurnsByLayout)
  const nativeTurns = document.getElementsByTagName(TURN_TAG); // live collection

  // The main prompt box. Specific selectors first, in order; the first one is
  // confirmed on the live site. Then generic ones, where the lowest box on the
  // page wins (ms-autosize-textarea is also used for system instructions etc.).
  const PROMPT_SPECIFIC = [
    'textarea[aria-label="Type something"]',
    'ms-prompt-input-wrapper textarea',
    'ms-prompt-box textarea',
    'ms-chunk-input textarea',
    'textarea.prompt-textarea',
  ];
  const PROMPT_GENERIC = [
    'ms-autosize-textarea textarea',
    'footer textarea',
    'textarea[placeholder*="start typing" i]',
    'textarea[aria-label*="type something" i]',
    'textarea[aria-label*="prompt" i]',
  ];
  // Run button by markup, whatever the UI language.
  const RUN_MARKUP = 'button.run-button, run-button button, ms-run-button button, ms-run-button[role="button"]';
  const RUN_SELECTORS = RUN_MARKUP + ', button[aria-label*="Run" i], button[type="submit"]';
  const SYSTEM_INSTRUCTIONS = 'ms-system-instructions, ms-system-instructions-panel, [class*="system-instruction"]';
  const SYSTEM_WORDS = /system|sistema|système|systeem|systém|システム|系统|系統|시스템/;
  const OWN_UI = '#asf-root, #asf-menu, #asf-toast, #asf-catch, #asf-launch, #asf-pill, #asf-chiptab';

  function isCandidate(el) {
    if (!el || el.closest(OWN_UI) || el.closest(TURN_SEL)) return false; // ours, or editing an old message
    const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('placeholder') || '')).toLowerCase();
    if (SYSTEM_WORDS.test(label) || el.closest(SYSTEM_INSTRUCTIONS)) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function lowest(els, minWidth) {
    let best = null, bestBottom = -Infinity;
    for (const el of els) {
      if (!isCandidate(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= minWidth && r.bottom > bestBottom) { best = el; bestBottom = r.bottom; }
    }
    return best;
  }

  // The prompt box you last clicked or typed in. Usually there's one; in compare
  // mode there are two side by side, and the fast box covers the one you chose.
  let chosenPrompt = null;

  function findPrompt() {
    if (chosenPrompt && chosenPrompt.isConnected && isCandidate(chosenPrompt)) return chosenPrompt;
    chosenPrompt = null;
    for (const sel of PROMPT_SPECIFIC) {
      for (const el of document.querySelectorAll(sel)) if (isCandidate(el)) return el;
    }
    return lowest(document.querySelectorAll(PROMPT_GENERIC.join(', ')), 0)
      // Fallback: the lowest wide text box on the page.
      || lowest(document.querySelectorAll('textarea, [contenteditable="true"][role="textbox"], div[contenteditable="true"]'), 250);
  }

  const PROMPT_ANY = PROMPT_SPECIFIC.concat(PROMPT_GENERIC).join(', ');
  let promptCache = null, promptMissAt = -Infinity;
  function getPrompt(fresh) {
    if (!fresh && promptCache && promptCache.isConnected) return promptCache;
    if (!fresh && !promptCache && performance.now() - promptMissAt < 2000) return null; // don't rescan on every key
    promptCache = findPrompt();
    if (!promptCache) promptMissAt = performance.now();
    return promptCache;
  }

  // `fresh`: look the prompt up again (for clicks, which are rare). Otherwise the
  // cache is used, but a text box that itself looks like the prompt is accepted at
  // once, so a box AI Studio just mounted works before the next rescan.
  function isPromptEl(t, fresh) {
    if (!t || t.nodeType !== 1 || !(t.tagName === 'TEXTAREA' || t.isContentEditable)) return false;
    if (fresh && t.matches(PROMPT_ANY) && isCandidate(t)) { chosenPrompt = promptCache = t; return true; }
    const p = getPrompt(fresh);
    if (p && (p === t || p.contains(t))) return true;
    if ((!p || !p.isConnected) && t.matches(PROMPT_ANY) && isCandidate(t)) { promptCache = t; return true; }
    return false;
  }

  const readNative = (el) => (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? el.value : (el.innerText || ''));

  const labelOf = (b) => ((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')).trim().toLowerCase().replace(/\s+/g, ' ');
  const isDisabled = (b) => b.disabled || b.getAttribute('aria-disabled') === 'true';
  // "stop_circle" etc.: Material icon names are English whatever the UI language.
  const RUN_WORDS = /\b(run|send|submit)\b/, STOP_WORDS = /\b(stop|cancel)(?:_\w+)?\b/;
  const NOT_RUN = /settings|safety|code|history|tool|feedback|share|dictat|upload|record|voice|\bmic|edit|attach/;

  // Run turns into Stop while the model responds. In English the label says so.
  // In other UI languages, Stop is recognized as a label different from the one
  // the button had while it was idle (disabled, with AI Studio's box empty).
  let idleRunLabel = '';
  function noteRunButton(b) {
    if (b && isDisabled(b)) {
      const l = labelOf(b);
      if (!STOP_WORDS.test(l)) idleRunLabel = l;
    }
    return b;
  }

  // 'run' | 'stop' | 'unknown' (a non-English label, before Run was ever seen idle)
  function runState(b) {
    const l = labelOf(b);
    if (STOP_WORDS.test(l)) return 'stop';
    if (RUN_WORDS.test(l) || isDisabled(b)) return 'run';
    if (idleRunLabel) return l === idleRunLabel ? 'run' : 'stop';
    return 'unknown';
  }
  const isBusy = (b) => !!b && runState(b) === 'stop';

  // Markup wins over labels anywhere in the list, so a "Stop dictation" button
  // that comes first in the page can't be taken for Run/Stop.
  function pickRunOrStop(list) {
    let byLabel = null;
    for (const b of list) {
      if (b.closest(OWN_UI) || b.closest(TURN_SEL)) continue;
      if (b.matches(RUN_MARKUP)) return b;
      if (byLabel) continue;
      const l = labelOf(b);
      if (!NOT_RUN.test(l) && (RUN_WORDS.test(l) || STOP_WORDS.test(l))) byLabel = b;
    }
    return byLabel;
  }

  function findRunButton(prompt) {
    // Search outward from the prompt box first, to get *its* Run button.
    let scope = prompt && prompt.parentElement;
    for (let i = 0; i < 7 && scope && scope !== document.body; i++, scope = scope.parentElement) {
      const b = pickRunOrStop(scope.querySelectorAll('button, [role="button"]'));
      if (b) return noteRunButton(b);
    }
    if (prompt && !prompt.isConnected) return null; // a box that's gone has no Run button; never use another chat's
    return noteRunButton(pickRunOrStop(document.querySelectorAll(RUN_SELECTORS)));
  }

  // ---------------------------------------------------------------------------
  // Colors. Computed styles can be partly transparent, or in formats like
  // oklch() or lab(). They're converted here, by math rather than by reading
  // canvas pixels, which privacy settings (LibreWolf, Brave) can falsify.
  // ---------------------------------------------------------------------------

  const colorCache = new Map();
  const toByte = (v) => Math.round(clamp(v, 0, 1) * 255);
  const gammaEncode = (c) => (Math.abs(c) <= 0.0031308 ? 12.92 * c : Math.sign(c) * (1.055 * Math.pow(Math.abs(c), 1 / 2.4) - 0.055));
  const linRGB = (r, g, b) => [toByte(gammaEncode(r)), toByte(gammaEncode(g)), toByte(gammaEncode(b))];

  function oklabToRGB(L, a, b) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return linRGB(
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    );
  }

  function labToRGB(L, a, b) { // CIE Lab (D50) → sRGB
    const e = 216 / 24389, k = 24389 / 27;
    const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
    const X = 0.96422 * (fx ** 3 > e ? fx ** 3 : (116 * fx - 16) / k);
    const Y = L > k * e ? fy ** 3 : L / k;
    const Z = 0.82521 * (fz ** 3 > e ? fz ** 3 : (116 * fz - 16) / k);
    return linRGB(
      3.1338561 * X - 1.6168667 * Y - 0.4906146 * Z,
      -0.9787684 * X + 1.9161415 * Y + 0.0334540 * Z,
      0.0719453 * X - 0.2289914 * Y + 1.4052427 * Z,
    );
  }

  // A number, a percentage of `pct`, or "none".
  const num = (s, pct) => (s == null || s === 'none' ? 0 : s.endsWith('%') ? parseFloat(s) / 100 * pct : parseFloat(s));
  const hue = (s) => (s === 'none' ? 0 : parseFloat(s) * (s.endsWith('turn') ? 360 : s.endsWith('rad') ? 180 / Math.PI : s.endsWith('grad') ? 0.9 : 1)) * Math.PI / 180;

  function parseColor(c) {
    const m = /^([a-z-]+)\((.*)\)$/i.exec(c.trim());
    if (!m) return null;
    const fn = m[1].toLowerCase();
    let parts = m[2].replace(/,/g, ' ').replace(/\//g, ' / ').trim().split(/\s+/);
    let alpha = 1;
    const slash = parts.indexOf('/');
    if (slash >= 0) { alpha = num(parts[slash + 1], 1); parts = parts.slice(0, slash); }
    else if (parts.length === 4 && (fn === 'rgb' || fn === 'rgba')) { alpha = num(parts[3], 1); parts = parts.slice(0, 3); }
    let rgb = null;
    if (fn === 'rgb' || fn === 'rgba') rgb = parts.map((p) => Math.round(clamp(num(p, 255), 0, 255)));
    else if (fn === 'oklab') rgb = oklabToRGB(num(parts[0], 1), num(parts[1], 0.4), num(parts[2], 0.4));
    else if (fn === 'oklch') { const C = num(parts[1], 0.4), h = hue(parts[2]); rgb = oklabToRGB(num(parts[0], 1), C * Math.cos(h), C * Math.sin(h)); }
    else if (fn === 'lab') rgb = labToRGB(num(parts[0], 100), num(parts[1], 125), num(parts[2], 125));
    else if (fn === 'lch') { const C = num(parts[1], 150), h = hue(parts[2]); rgb = labToRGB(num(parts[0], 100), C * Math.cos(h), C * Math.sin(h)); }
    else if (fn === 'color') {
      const space = parts.shift();
      const v = parts.map((p) => num(p, 1));
      if (space === 'srgb' || space === 'display-p3' || space === 'a98-rgb' || space === 'prophoto-rgb' || space === 'rec2020') rgb = v.map(toByte); // close enough for a background
      else if (space === 'srgb-linear') rgb = linRGB(v[0], v[1], v[2]);
    }
    if (!rgb || rgb.length !== 3 || rgb.some((x) => !Number.isFinite(x))) return null;
    return [rgb[0], rgb[1], rgb[2], Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1];
  }

  // [r, g, b, a] or null if the color can't be read.
  function rgba(c) {
    if (!c) return null;
    if (c === 'transparent') return [0, 0, 0, 0];
    if (colorCache.has(c)) return colorCache.get(c);
    const v = parseColor(c);
    if (colorCache.size > 200) colorCache.clear();
    colorCache.set(c, v);
    return v;
  }

  const isTransparent = (c) => { const v = rgba(c); return v ? v[3] < 0.01 : !c; };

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
      if (!c) continue; // unreadable: look further out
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
    const v = rgba(c) || [0, 0, 0];
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }

  // ===========================================================================
  // Chat turns. Normally <ms-chat-turn>. If AI Studio renames it, the turns are
  // found by layout: the outermost run of same-tag siblings in the chat area above
  // the prompt box. Those get [data-asf-turn], which content.css treats the same.
  // Only on chat pages: elsewhere, lists of same-tag rows are not chat turns.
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
    for (const t of fbTurns) { t.removeAttribute('data-asf-turn'); setOld(t, false); }
    fbList = null; fbTag = ''; fbTurns = []; fbChildCount = -1;
  }

  function updateFallbackTurns() {
    if (fbList && (!fbList.isConnected || !onChatPage())) clearFallbackTurns();
    if (!fbList) {
      // Not a chat, or a new chat: no turns yet, just a welcome screen whose cards aren't turns.
      if (!onChatPage() || isNewChatPath(location.pathname) || performance.now() - fbProbeAt < 3000) return;
      fbProbeAt = performance.now();
      if (!getPrompt()) return; // a chat page shows a prompt box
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
    for (const t of fbTurns) if (t.parentElement !== fbList) { t.removeAttribute('data-asf-turn'); setOld(t, false); }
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
    if (!S.composer || bypass || !onChatPage()) return false;
    if (panelOpen() || S.redirect === 'always') return true;
    return S.redirect === 'long' && isLongChat();
  }

  // Alt+Q, but not AltGr+Q (that types "@" on German and other layouts), and not
  // Option+Q on a Mac (that types "œ"). Matched by the character, so it's the key
  // labeled Q on AZERTY too; layouts without Latin letters fall back to the key position.
  function isAltQ(e) {
    if (!e.altKey || e.ctrlKey || e.metaKey || (e.getModifierState && e.getModifierState('AltGraph'))) return false;
    const k = e.key || '';
    if (k === 'q' || k === 'Q') return true;
    return e.code === 'KeyQ' && [...k].length === 1 && /[^\u0000-\u024f]/.test(k); // a non-Latin letter
  }

  let writing = false;      // true while we write into AI Studio's box ourselves
  let lastTabAt = -Infinity;

  // These listen on window in the capture phase, so they run before any listener AI Studio adds.
  on(window, 'mousedown', (e) => {
    if (menu && !menu.hidden && !menu.contains(e.target) && e.target !== moreBtn) closeMenu();
    if (writing || e.button !== 0 || !e.isTrusted) return;
    const t = e.target && e.target.closest ? e.target.closest('textarea, [contenteditable="true"]') : null;
    if (!t) return;
    if (DEBUG) log('mousedown on a text box', { isPrompt: isPromptEl(t, true), redirect: shouldRedirect(), turns: getTurns().length });
    if (!isPromptEl(t, true) || !shouldRedirect()) return;
    e.preventDefault(); // keep focus out of the slow box
    e.stopImmediatePropagation();
    openPanel({ importNative: true });
  }, { capture: true });

  on(window, 'keydown', (e) => {
    if (e.key === 'Tab') lastTabAt = performance.now();
    if (e.key === 'Escape' && menu && !menu.hidden) { closeMenu(); if (panelOpen()) focusEditor(); return; }

    if (isAltQ(e) && S.composer && onChatPage()) { // Alt+Q toggles the box
      e.preventDefault();
      e.stopImmediatePropagation();
      togglePanel();
      return;
    }

    // Typing in AI Studio's box (e.g. after it auto-focused itself) goes to the fast box.
    if (writing || !e.isTrusted) return;
    const k = e.key || ''; // Chrome's autofill sends keydowns without a key
    // An IME or a dead key: move focus to the fast box now, and let the composition happen there.
    const ime = e.isComposing || k === 'Process' || k === 'Dead';
    const altGr = !!(e.getModifierState && e.getModifierState('AltGraph'));
    if (!ime && (e.metaKey || (!altGr && (e.ctrlKey || e.altKey)) || [...k].length !== 1)) return;
    if (!isPromptEl(e.target) || !shouldRedirect()) return;
    if (ime) { openPanel({ importNative: true }); return; }
    e.preventDefault();
    e.stopImmediatePropagation();
    openPanel({ importNative: true, text: k });
  }, { capture: true });

  on(window, 'focusin', (e) => { // Tab-ing into AI Studio's box
    if (writing || performance.now() - lastTabAt > 300) return;
    if (!isPromptEl(e.target, true) || !shouldRedirect()) return;
    e.target.blur();
    openPanel({ importNative: true });
  }, { capture: true });

  // Ctrl+V into AI Studio's box goes to the fast box. Files are left to AI Studio,
  // which attaches them as usual.
  on(window, 'paste', (e) => {
    if (writing || !isPromptEl(e.target) || !shouldRedirect()) return;
    const cd = e.clipboardData;
    if (!cd || (cd.files && cd.files.length)) return;
    const text = cd.getData('text/plain');
    if (!text) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    openPanel({ importNative: true, text });
  }, { capture: true });

  // ===========================================================================
  // DOM helpers
  // ===========================================================================

  let root = null, frame = null, ta = null, grip = null, sendBtn = null, moreBtn = null;
  let menu = null, menuInfo = null, toast = null, catcher = null, launcher = null, pill = null, chipTab = null;

  function el(tag, attrs, text) {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text != null) e.textContent = text;
    return e;
  }

  function button(label, title, onClick, cls) {
    const b = el('button', { type: 'button', title, 'aria-label': title }, label);
    if (cls) b.className = cls;
    b.addEventListener('click', (e) => { e.preventDefault(); onClick(e); });
    return b;
  }

  // Keep events on our UI from bubbling into AI Studio's delegated handlers.
  // Drag events are left alone: AI Studio must still see file drops.
  const ISOLATED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'input', 'focusin', 'focusout', 'wheel', 'touchstart', 'touchend', 'contextmenu'];
  function isolateEvents(node) {
    for (const type of ISOLATED_EVENTS) node.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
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
    moreBtn.setAttribute('aria-haspopup', 'menu');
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
    // Files dragged over the box go to AI Studio. Left alone, the browser would
    // open the file in place of the editor.
    d.addEventListener('dragenter', onFrameDrag);
    d.addEventListener('dragover', onFrameDrag);
    d.addEventListener('drop', onFrameDrop);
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

  let box = null, runBtn = null, boxRO = null, look = null, covered = null;

  // AI Studio's own placeholder is hidden while the fast box covers its box,
  // so it can't peek out around a narrower fast box.
  function setCovered(p) {
    if (covered === p) return;
    if (covered) covered.removeAttribute('data-asf-covered');
    covered = p;
    if (covered) covered.setAttribute('data-asf-covered', '');
  }

  function observeBox() {
    if (boxRO) boxRO.disconnect();
    boxRO = null;
    if (!box || typeof ResizeObserver !== 'function') return;
    // The card's own size, plus its containers': opening a sidebar or drawer moves
    // the card by resizing the column it sits in, without resizing the card.
    boxRO = new ResizeObserver((entries) => scheduleMeasure(entries.some((en) => en.target === box)));
    boxRO.observe(box);
    for (let n = box.parentElement, i = 0; n && n !== document.documentElement && i < 6; n = n.parentElement, i++) boxRO.observe(n);
  }

  function syncLook() {
    const p = getPrompt(true);
    const newBox = p ? findBox(p) : null;
    if (newBox !== box) { box = newBox; observeBox(); }
    runBtn = p ? findRunButton(p) : null;
    setCovered(panelOpen() ? p : null);

    const pcs = p ? getComputedStyle(p) : null;
    const bcs = box && box !== p ? getComputedStyle(box) : null;
    const bg = opaqueBg(box || p || document.body);
    const dark = luminance(bg) < 128;
    const hasBorder = !!bcs && parseFloat(bcs.borderTopWidth) > 0 && bcs.borderTopStyle !== 'none';
    look = {
      p, dark, bg,
      fg: pcs && !isTransparent(pcs.color) ? pcs.color : (dark ? '#e3e3e3' : '#1f1f1f'),
      accent: dark ? '#8ab4f8' : '#1a73e8',
      accentFg: dark ? '#0b1d3a' : '#ffffff',
      radiusTL: bcs ? bcs.borderTopLeftRadius : '12px',
      radiusTR: bcs ? bcs.borderTopRightRadius : '12px',
      radiusBL: bcs ? bcs.borderBottomLeftRadius : '12px',
      radiusBR: bcs ? bcs.borderBottomRightRadius : '12px',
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
    for (const node of [root, menu, toast, chipTab]) {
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
  const shown = (e) => (e.checkVisibility ? e.checkVisibility({ visibilityProperty: true }) : true);

  function measure() {
    region = null;
    const p = look && look.p;
    if (!p || !p.isConnected) return;
    const pr = p.getBoundingClientRect();
    if (!pr.width || !pr.height) return;
    const card = box && box.isConnected ? box : p;
    const cr = card.getBoundingClientRect();
    cardKey = rectKey(cr);
    let left = cr.left, right = cr.right, top = cr.top, below = card === p;
    if (card !== p) {
      for (const e of card.querySelectorAll('*')) {
        if (e === p || e.contains(p) || p.contains(e)) continue;
        const r = e.getBoundingClientRect();
        if (r.width < 1 || r.height < 1 || !shown(e)) continue;
        const besideText = r.bottom > pr.top + 1 && r.top < pr.bottom - 1;
        if (r.bottom <= pr.top + 1 && r.top >= cr.top - 1) top = Math.max(top, r.bottom);          // chips above the text
        else if (besideText && r.left >= pr.right - 1) right = Math.min(right, r.left);           // buttons to the right
        else if (besideText && r.right <= pr.left + 1) left = Math.max(left, r.right);            // buttons to the left
        else if (r.top >= pr.bottom - 1) below = true;                                             // a toolbar below
      }
    }
    // Nothing below the text (buttons beside it): cover down to the card's rounded
    // bottom edge, or the card's corner would show as a notch under the box.
    const bottom = below ? pr.bottom : cr.bottom;
    // Something odd in the card left no room: cover just the text area.
    if (right - left < 40) { left = pr.left; right = pr.right; }
    if (pr.bottom - top < 8) top = pr.top;
    const flushL = left <= cr.left + 0.5, flushR = right >= cr.right - 0.5, flushT = top <= cr.top + 0.5, flushB = !below;
    const bw = look.borderW;
    measureSeq++;
    region = {
      left, right, top, bottom, cardTop: cr.top, flushL, flushR, flushT, flushB, promptH: pr.height,
      // Padding that puts our text exactly where AI Studio's text would be.
      padL: (pr.left - left) + look.padL - (flushL ? bw : 0),
      padT: (pr.top - top) + look.padT - (flushT ? bw : 0),
      padR: (right - pr.right) + look.padR - (flushR ? bw : 0),
      padB: look.padB + (flushB ? cr.bottom - pr.bottom - bw : 0),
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

  let lastBorders = '', lastPad = '', lastH = '', appliedX = '';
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
    width = Math.round(Math.min(width, vw - 16));
    left = Math.round(clamp(left, 8, Math.max(8, vw - width - 8)));
    if (S.boxHeight > 0) baseH = S.boxHeight;

    // Width first: the text's height depends on where it wraps.
    const x = `${left}|${width}`;
    if (x !== appliedX) {
      appliedX = x;
      Object.assign(root.style, { left: left + 'px', width: width + 'px' });
      resetMeasure();
    }

    padL = clamp(Math.round(padL), 4, 64);
    padT = clamp(Math.round(padT), 2, 48);
    padB = clamp(Math.round(padB), 2, 48);
    padR = clamp(Math.round(padR), 4, 64) + (floating || !R.run ? 40 : 26); // room for ⋯ (and ↑)
    const pad = `${padT}px ${padR}px ${padB}px ${padL}px`;
    if (pad !== lastPad) { lastPad = pad; ta.style.padding = pad; resetMeasure(); }

    const full = !floating && S.boxWidth === 100;
    const frameW = floating ? 2 * (look.borderW || 1) : full ? look.borderW * (R.flushB ? 2 : 1) : 2 * (look.borderW || 1);
    const maxH = Math.max(baseH, vh * S.boxMaxHeight / 100);
    const need = contentHeight() + frameW;
    // Attachments above the text: AI Studio's card grows instead (see growNative), and
    // until it has, the box keeps the card's height rather than cover them.
    const growing = !floating && growNative(Math.min(need, vh * S.boxMaxHeight / 100));
    const h = Math.round(Math.min(growing ? baseH : Math.max(baseH, need), maxH, bottomY - 8));
    const top = Math.round(bottomY - h);

    let borders;
    const card = look.borderW ? look.border : `1px solid ${look.dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.12)'}`;
    if (!full) {
      // Floating, or narrower/wider than AI Studio's box: a card of its own, with all its edges.
      borders = floating ? 'floating' : 'card';
      if (borders !== lastBorders) {
        const radius = floating ? '12px' : look.radiusTL;
        Object.assign(root.style, { borderTop: card, borderLeft: card, borderRight: card, borderBottom: card, borderRadius: radius });
      }
    } else {
      // Borders only on edges that line up with the card's edges, so the two read as one box.
      const edgeL = R.flushL, edgeR = R.flushR;
      const edgeT = R.flushT || top < R.cardTop - 0.5; // grown above the card: draw its top edge
      const edgeB = R.flushB;
      borders = `${edgeL}|${edgeR}|${edgeT}|${edgeB}`;
      if (borders !== lastBorders) {
        const b = look.borderW ? look.border : 'none';
        Object.assign(root.style, {
          borderTop: edgeT ? b : 'none', borderLeft: edgeL ? b : 'none', borderRight: edgeR ? b : 'none', borderBottom: edgeB ? b : 'none',
          borderRadius: `${edgeT && edgeL ? look.radiusTL : '0px'} ${edgeT && edgeR ? look.radiusTR : '0px'} `
            + `${edgeB && edgeR ? look.radiusBR : '0px'} ${edgeB && edgeL ? look.radiusBL : '0px'}`,
        });
      }
    }
    lastBorders = borders;

    const hk = `${top}|${h}`;
    if (hk !== lastH) {
      lastH = hk;
      Object.assign(root.style, { top: top + 'px', height: h + 'px', bottom: 'auto' });
    }
    rootRect = { left, top };
    cover = { left, top, right: left + width, bottom: bottomY };
    // Grown over attachment chips above the text: say so, with a way to see them.
    updateChipTab(!floating && !R.flushT && top < R.top - 0.5);
    updateCatcher();
    if (toast && !toast.hidden) positionToast();
    if (menu && !menu.hidden) positionMenu();
  }

  function forceLayout() { lastH = ''; lastPad = ''; lastBorders = ''; appliedX = ''; }

  // With attachments above the text, a taller box would cover them. Instead, AI
  // Studio's own text area gets a min-height, so its card grows upward as it does
  // when you type there, and pushes the attachments up with it. That costs AI
  // Studio a layout only when the box's height changes, never per keystroke.
  // If the card doesn't grow (an unexpected layout), the box covers them after
  // all, and the "Attachments hidden" tab says so.
  let grown = null, measureSeq = 0;
  function growNative(want) {
    const R = region, p = look && look.p;
    if (!R || R.flushT || S.boxHeight > 0 || !p || !p.isConnected) { unGrow(); return false; }
    if (grown && grown.p !== p) unGrow();
    if (grown && grown.stuck) return false;
    if (grown && grown.seq === measureSeq) return true; // waiting for the card to follow
    const have = R.bottom - R.top;
    if (grown && have < grown.expect - 2) { grown.stuck = true; return false; }
    const delta = Math.round(want - have);
    if (Math.abs(delta) < 2 || (!grown && delta < 0)) return false;
    if (!grown) grown = { p, natural: R.promptH, prev: p.style.getPropertyValue('min-height'), prio: p.style.getPropertyPriority('min-height') };
    // Never push the card past the top of the window.
    const target = Math.round(R.promptH + Math.min(delta, Math.max(0, R.cardTop - 8)));
    if (target <= grown.natural + 1) { unGrow(); return false; }
    if (Math.abs(target - R.promptH) < 1) return false;
    grown.seq = measureSeq;
    grown.expect = have + (target - R.promptH);
    p.style.setProperty('min-height', target + 'px', 'important');
    return true;
  }
  function unGrow() {
    if (!grown) return;
    const g = grown;
    grown = null;
    if (g.prev) g.p.style.setProperty('min-height', g.prev, g.prio);
    else g.p.style.removeProperty('min-height');
  }

  function updateChipTab(show) {
    if (!show) { if (chipTab) chipTab.hidden = true; return; }
    if (!chipTab || !chipTab.isConnected) {
      chipTab = button('Attachments hidden · show', 'Hide the fast box to see the attachments (Alt+Q brings it back)', () => {
        closePanel();
        setStatus('Showing AI Studio\'s box. Press Alt+Q or click it to keep typing in the fast box.');
      });
      chipTab.id = 'asf-chiptab';
      isolateEvents(chipTab);
      document.body.appendChild(chipTab);
      applyLook();
    }
    chipTab.style.left = (rootRect.left + 12) + 'px';
    chipTab.style.top = Math.max(4, rootRect.top - 24) + 'px';
    chipTab.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // AI Studio's Run button can't see the fast box's text. A transparent layer
  // over it sends that text instead.
  // ---------------------------------------------------------------------------

  let lastCatch = '';
  const runIsStop = () => !!runBtn && runBtn.isConnected && isBusy(runBtn);
  function updateCatcher() {
    const r = region && region.run;
    // 1px of slack: the box's edges are rounded to whole pixels, the button's aren't.
    const overlaps = r && cover && r.left < cover.right - 1 && r.right > cover.left + 1 && r.top < cover.bottom - 1 && r.bottom > cover.top + 1;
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
  // Files dragged onto the box. While a file drag is over it, the box lets the
  // pointer through, so AI Studio's own drop handling gets the drop as if the box
  // weren't there. A drop that still lands in the editor is forwarded.
  // ---------------------------------------------------------------------------

  const hasFiles = (e) => !!e.dataTransfer && Array.prototype.includes.call(e.dataTransfer.types || [], 'Files');
  let dragTimer = 0;
  function dragThrough(onOff) {
    for (const n of [root, catcher]) if (n) n.toggleAttribute('data-drag-through', onOff);
    clearTimeout(dragTimer);
    if (onOff) dragTimer = setTimeout(() => dragThrough(false), 1500); // refreshed while the drag goes on
  }

  function onFrameDrag(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    dragThrough(true);
  }

  function onFrameDrop(e) {
    if (!hasFiles(e)) return;
    e.preventDefault(); // never let the browser open the file in place of the editor
    dragThrough(false);
    forwardFiles(Array.from(e.dataTransfer.files || []), 'drop');
  }

  on(window, 'dragenter', (e) => { if (hasFiles(e) && root && root.contains(e.target)) dragThrough(true); }, { capture: true });
  on(window, 'dragover', () => { if (root && root.hasAttribute('data-drag-through')) dragThrough(true); }, { capture: true });
  on(window, 'drop', () => { if (root && root.hasAttribute('data-drag-through')) setTimeout(() => dragThrough(false), 0); }, { capture: true });

  // Events for AI Studio are built in the page's own context. In Firefox, an
  // event built in this isolated world reaches the page with its files missing.
  const PAGE = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) || window;
  /* global cloneInto */
  const toPage = (o) => (typeof cloneInto === 'function' ? cloneInto(o, window, { wrapReflectors: true }) : o);

  function forwardFiles(files, kind) {
    if (!files.length) return;
    const p = getPrompt(true);
    if (!p) { setStatus("Couldn't find AI Studio's box to attach the file", true); return; }
    try {
      const dt = new PAGE.DataTransfer();
      files.forEach((f) => dt.items.add(f));
      const make = (Ctor, type, init) => new PAGE[Ctor](type, toPage({ bubbles: true, cancelable: true, composed: true, ...init }));
      // Firefox drops the files from a made-up paste event; those files are offered as a drop instead.
      const paste = kind === 'paste' ? make('ClipboardEvent', 'paste', { clipboardData: dt }) : null;
      if (paste && paste.clipboardData && paste.clipboardData.files.length) p.dispatchEvent(paste);
      else for (const type of ['dragenter', 'dragover', 'drop']) p.dispatchEvent(make('DragEvent', type, { dataTransfer: dt }));
      setStatus(`Forwarded ${files.length} file(s). If nothing was attached, use AI Studio's + button.`);
    } catch (err) {
      if (DEBUG) log('forwarding files failed', err);
      setStatus("Attach files with AI Studio's + button", true);
    }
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
      S.boxHeight = Math.round(clamp(startH + (startY - e.clientY), 30, window.innerHeight * 0.9)); // 30: the popup slider's minimum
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
    menu = el('div', { id: 'asf-menu', role: 'menu', 'aria-label': 'Fast compose options' });
    menu.hidden = true;
    menuInfo = el('div', { class: 'asf-info', role: 'presentation' });
    const item = (label, fn) => {
      const b = button(label, label, () => { closeMenu(); fn(); }, 'asf-item');
      b.setAttribute('role', 'menuitem');
      b.tabIndex = -1;
      return b;
    };
    menu.append(
      menuInfo,
      item("Switch to AI Studio's box (keeps text)", useNative),
      item('Reset box size', () => {
        saveSetting({ boxHeight: 0, boxWidth: DEFAULTS.boxWidth, boxMaxHeight: DEFAULTS.boxMaxHeight, boxFont: 0 });
        setStatus('Box size reset');
      }),
      item('Hide  (Esc)', closePanel),
    );
    // Arrow keys move between the items.
    menu.addEventListener('keydown', (e) => {
      const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        items[e.key === 'Home' ? 0 : items.length - 1].focus();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        closeMenu();
        if (panelOpen()) focusEditor();
      }
    });
    isolateEvents(menu);
    document.body.appendChild(menu);
    applyLook();
  }

  function positionMenu() {
    const r = moreBtn.getBoundingClientRect();
    menu.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    menu.style.bottom = (window.innerHeight - r.top + 6) + 'px';
  }

  function toggleMenu(e) {
    if (!menu || !menu.isConnected) buildMenu();
    if (!menu.hidden) { closeMenu(); return; }
    const n = ta ? ta.value.length : 0;
    menuInfo.textContent = n ? `${n.toLocaleString()} chars · ~${Math.ceil(n / 4).toLocaleString()} tokens` : 'Fast compose';
    positionMenu();
    menu.hidden = false;
    moreBtn.setAttribute('aria-expanded', 'true');
    if (e && e.detail === 0) menu.querySelector('[role="menuitem"]').focus(); // opened from the keyboard
  }

  function closeMenu() {
    if (!menu) return;
    menu.hidden = true;
    if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
  }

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

  // ✎ sits at the right edge, above the prompt box. If something clickable is
  // there (AI Studio's chat minimap, a scroll button), it moves: inward, then left
  // of the prompt card, then higher up.
  const CLICKABLE = 'button, a[href], input, select, textarea, nav, [role="button"], [role="link"], [role="tab"], '
    + '[role="slider"], [role="scrollbar"], [role="navigation"], [role="menuitem"], [tabindex]:not([tabindex="-1"])';
  let launcherSpot = '', tick = 0;
  function launcherSpots() {
    const vw = window.innerWidth, vh = window.innerHeight, spots = [[vw - 44, vh - 184], [vw - 90, vh - 184]];
    const card = box && box.isConnected ? box : getPrompt();
    if (card) { const r = card.getBoundingClientRect(); if (r.width) spots.push([r.left - 46, r.bottom - 34]); }
    spots.push([vw - 44, vh - 254], [vw - 90, vh - 254]);
    return spots;
  }
  function spotFree(x, y) {
    if (x < 4 || y < 4 || x + 34 > window.innerWidth - 4 || y + 34 > window.innerHeight - 4) return false;
    for (const [dx, dy] of [[17, 17], [4, 4], [30, 4], [4, 30], [30, 30]]) {
      for (const e of document.elementsFromPoint(x + dx, y + dy)) {
        if (e.closest(OWN_UI)) continue;
        if (e.closest(CLICKABLE)) return false;
        break; // the topmost page element is all that matters
      }
    }
    return true;
  }
  function placeLauncher() {
    if (!launcher || launcher.hidden || !launcher.isConnected) return;
    const spots = launcherSpots();
    let pick = spots.findIndex(([x, y]) => spotFree(x, y));
    if (pick < 0) pick = 0;
    const [x, y] = spots[pick];
    const key = pick + '|' + Math.round(x) + '|' + Math.round(y);
    if (key === launcherSpot) return;
    launcherSpot = key;
    Object.assign(launcher.style, { left: Math.round(x) + 'px', top: Math.round(y) + 'px', right: 'auto', bottom: 'auto' });
  }

  function togglePanel() { panelOpen() ? closePanel() : openPanel({ importNative: true }); }

  // opts.importNative: move text from AI Studio's box into the fast box.
  // opts.text: text to insert at the caret (a key typed or text pasted into AI Studio's box).
  function openPanel(opts = {}) {
    if (!S.composer || !document.body) return;
    checkRoute();
    if (!root || !root.isConnected) buildPanel();
    if (!frameReady()) initFrame();
    bypass = false;
    const wasHidden = root.hidden;
    root.hidden = false;
    // Hidden until now, or another prompt box was chosen (compare mode): line up with it.
    if (wasHidden || !look || look.p !== getPrompt()) { forceLayout(); syncLook(); }
    const caret = opts.importNative ? absorbNative(true) : -1;
    focusEditor();
    const pos = caret >= 0 ? caret : ta.value.length;
    ta.setSelectionRange(pos, pos);
    if (opts.text) ta.setRangeText(opts.text, pos, pos, 'end');
    resetMeasure();
    layout();
    onInput();
  }

  // noSave: the caller has already saved (or cleared) the draft.
  function closePanel(noSave) {
    if (!root) return;
    if (ta && noSave !== true) saveDraftNow();
    closeMenu();
    root.hidden = true;
    setCovered(null);
    unGrow();
    if (catcher) catcher.hidden = true;
    if (chipTab) chipTab.hidden = true;
    // Give focus back to the page, or keys (Alt+Q included) would go to the hidden editor.
    if (ta && ta.ownerDocument.activeElement === ta) { ta.blur(); window.focus(); }
  }

  // Move the text into AI Studio's own box and use that box until the fast box is reopened.
  function useNative() {
    closePanel();
    bypass = true;
    const p = getPrompt(true);
    if (p && ta && ta.value) {
      const existing = readNative(p);
      if (writeNative(p, existing.trim() ? join(existing, ta.value) : ta.value)) {
        lastWritten = ''; lastWriteAt = -Infinity; // not a send: reopening the fast box takes this text back
        ta.value = '';
        resetMeasure();
        saveDraftNow();
      } else {
        setStatus("Couldn't move the text into AI Studio's box. It's still in the fast box.", true);
      }
    }
    if (p) { writing = true; try { p.focus(); } finally { writing = false; } }
  }

  // Text that lands in AI Studio's own box while ours covers it (an earlier
  // draft, dictation…) is moved into the fast box so it isn't hidden.
  // Dictation writes in bursts and may rewrite what it already wrote, so text is
  // only taken once it has stopped changing, and text that repeats what was just
  // taken is not added twice.
  let lastWriteAt = -Infinity, lastWritten = '';
  let nativeSeen = '', nativeSeenAt = 0, lastAbsorbed = '', lastAbsorbAt = -Infinity;
  const STABLE_MS = 900, CONTINUE_MS = 30000;

  // Returns where the caret should go in the fast box, or -1 for "at the end".
  function absorbNative(immediate) {
    if (sending || performance.now() - lastWriteAt < 800) return -1;
    const p = look && look.p && look.p.isConnected ? look.p : getPrompt();
    if (!p || !ta) return -1;
    let t = readNative(p);
    if (!t.trim()) { nativeSeen = ''; return -1; }
    if (t === lastWritten && performance.now() - lastWriteAt < 15000) return -1; // just sent; AI Studio will clear it
    const now = performance.now();
    if (!immediate) {
      if (t !== nativeSeen) { nativeSeen = t; nativeSeenAt = now; return -1; } // still changing: wait
      if (now - nativeSeenAt < STABLE_MS) return -1;
    }
    const full = t;
    let caret = p.tagName === 'TEXTAREA' && document.activeElement === p ? p.selectionStart : t.length;
    const continuing = now - lastAbsorbAt < CONTINUE_MS;
    if (continuing && lastAbsorbed && t.startsWith(lastAbsorbed)) { // rewritten from the start: keep only what's new
      t = t.slice(lastAbsorbed.length);
      caret = Math.max(0, caret - lastAbsorbed.length);
    }
    const before = ta.value;
    const sep = !before || /\s$/.test(before) || /^\s/.test(t) ? '' : continuing ? ' ' : '\n';
    ta.value = before + sep + t;
    lastAbsorbed = full;
    lastAbsorbAt = now;
    nativeSeen = '';
    resetMeasure();
    writeNative(p, '');
    onInput();
    return before.length + sep.length + clamp(caret, 0, t.length);
  }

  // Tab and Shift+Tab move on from the box as if AI Studio's own box had focus.
  const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';
  const tabbable = (f) => !f.disabled && f.tabIndex >= 0 && !f.closest(OWN_UI) && !f.closest('[inert]') && f.getClientRects().length > 0 && shown(f);
  function focusBeside(dir) {
    const p = look && look.p && look.p.isConnected ? look.p : getPrompt();
    if (!p) return false;
    for (let scope = box && box.isConnected ? box : p.parentElement, i = 0; scope && i < 10; scope = scope.parentElement, i++) {
      const list = Array.from(scope.querySelectorAll(FOCUSABLE)).filter((f) => f === p || tabbable(f));
      const i = list.indexOf(p);
      const target = i >= 0 ? list[i + dir] : null;
      if (target) { writing = true; try { target.focus(); } finally { writing = false; } return true; }
      if (scope === document.body) break;
    }
    return false;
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
    onFindKey(e); // Ctrl+F in the box: hidden turns become findable
    checkRoute(); // a chat switch must take effect before this key lands
    if (e.key === 'Enter' && !e.isComposing) {
      if (e.ctrlKey || e.metaKey || (S.enterSends && !e.shiftKey && !e.altKey)) { e.preventDefault(); send(); }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (menu && !menu.hidden) closeMenu(); else closePanel();
    } else if (isAltQ(e)) {
      e.preventDefault();
      closePanel();
    } else if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (focusBeside(e.shiftKey ? -1 : 1)) e.preventDefault();
    }
  }

  // Pasted files are forwarded to AI Studio's box. Plain text pastes normally.
  function onPaste(e) {
    const files = e.clipboardData ? Array.from(e.clipboardData.files || []) : [];
    if (files.length) forwardFiles(files, 'paste');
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

  // 'clicked' | 'busy' (Run turned into Stop) | 'key' (shortcut tried) | 'aborted' (chat switched)
  async function clickRun(prompt, path) {
    // Give Angular a moment to register the new text and enable Run.
    const deadline = performance.now() + 4000;
    while (performance.now() < deadline) {
      await sleep(120);
      if (location.pathname !== path || !prompt.isConnected) return 'aborted';
      const b = findRunButton(prompt);
      if (!b) continue;
      if (runState(b) === 'stop') return 'busy';
      if (!isDisabled(b)) { b.click(); return 'clicked'; }
    }
    if (location.pathname !== path || !prompt.isConnected) return 'aborted';
    // Last resort: AI Studio's keyboard shortcut.
    writing = true;
    try {
      prompt.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, ctrlKey: !IS_MAC, metaKey: IS_MAC, bubbles: true, cancelable: true,
      }));
    } finally {
      writing = false;
    }
    return 'key';
  }

  // While a send is in flight its text is no longer in the box, but it stays in
  // the saved draft until Run has really been pressed.
  let sending = false, lastSendAt = -Infinity, inFlight = null;
  async function send() {
    checkRoute();
    if (sending || !ta) return;
    const text = ta.value;
    if (!text.trim()) { setStatus('Nothing to send'); return; }
    const p = getPrompt(true);
    if (!p) { setStatus("Couldn't find AI Studio's prompt box. Your text is kept.", true); return; }
    const btn = findRunButton(p);
    const state = btn ? runState(btn) : 'run';
    // 'unknown' with AI Studio's box empty: Run is normally disabled then, so an enabled button is likely Stop.
    if (state === 'stop' || (state === 'unknown' && !isDisabled(btn) && !readNative(p).trim())) {
      setStatus('The model is still responding. Your text is kept; send again when it finishes.', true);
      return;
    }
    const path = lastPath;
    const restore = () => { ta.value = join(text, ta.value); resetMeasure(); onInput(); };
    sending = true;
    try {
      if (!writeNative(p, text)) { setStatus("Couldn't write into AI Studio's box. Your text is kept.", true); return; }
      lastSendAt = performance.now();
      inFlight = { path, text };
      ta.value = '';
      resetMeasure();
      onInput();
      const r = await clickRun(p, path);
      if (r === 'busy') {
        // The model started responding in the meantime. Take the text back.
        if (readNative(p) === text) writeNative(p, '');
        restore();
        setStatus('The model is still responding. Your text is kept; send again when it finishes.', true);
      } else if (r === 'key') {
        await sleep(1500);
        if (p.isConnected && readNative(p) === text) { // the shortcut didn't send either
          writeNative(p, '');
          restore();
          setStatus("Couldn't press Run, so your text is back in the box. Try again, or use AI Studio's box from the ⋯ menu.", true);
        }
      } else if (r === 'aborted') {
        if (p.isConnected && readNative(p) === text) writeNative(p, '');
        checkRoute(); // saves the text, still in flight, as the old chat's draft
        if (lastPath === path) restore();
        else setStatus('Not sent: you switched chats. The text was kept as that chat\'s draft.', true);
      }
    } finally {
      inFlight = null;
      sending = false;
      if (lastPath === path) saveDraftNow();
    }
    if (panelOpen()) { focusEditor(); scheduleMeasure(true); }
  }

  // ===========================================================================
  // Drafts (saved per chat in chrome.storage.local, never leave the browser)
  // ===========================================================================

  // Drafts are keyed by `lastPath`, the chat this script last saw, not by
  // location.pathname, so a save never lands in a chat that's only just opening.
  // Stored as { text, at }. Only the newest DRAFT_MAX are kept, for DRAFT_DAYS.
  const DRAFT_MAX = 100, DRAFT_DAYS = 60;
  let draftTimer = 0, pendingDraft = null, draftLoading = null;
  // A new chat has no URL of its own, so its draft is kept per tab: two tabs on
  // a new chat each keep theirs. The tab's id lives in sessionStorage, which a
  // reload keeps and a new tab doesn't.
  const TAB = (() => {
    const make = () => Math.random().toString(36).slice(2, 10);
    try {
      let id = sessionStorage.getItem('asfTab');
      if (!id) { id = make(); sessionStorage.setItem('asfTab', id); }
      return id;
    } catch (_) { return make(); }
  })();
  const draftKey = (path) => { path = path || lastPath; return 'draft:' + path + (isNewChatPath(path) ? '#' + TAB : ''); };
  // The browser's id for this tab, saved with new-chat drafts: once no tab has
  // that id, the draft was left behind by a closed tab.
  let browserTab = null;
  function ask(msg, done) {
    let answered = false;
    const once = (r) => { if (!answered) { answered = true; done(r || {}); } };
    try { chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; once(r); }); } catch (_) { once({}); }
  }
  ask({ asf: 'tabId' }, (r) => { browserTab = typeof r.tabId === 'number' ? r.tabId : null; });
  const draftText = (v) => (typeof v === 'string' ? v : v && typeof v.text === 'string' ? v.text : '');

  let storageWarnAt = -Infinity;
  function checkStorage() {
    const err = safe(() => chrome.runtime.lastError);
    if (!err || performance.now() - storageWarnAt < 60000) return;
    storageWarnAt = performance.now();
    setStatus(`Couldn't save your draft (${err.message}). Copy anything important before closing the tab.`, true);
  }

  function saveDraftSoon() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => saveDraftNow(), 400);
  }

  function saveDraftNow(path) {
    clearTimeout(draftTimer);
    if (!ta) return;
    path = path || lastPath;
    const key = draftKey(path);
    const val = inFlight && inFlight.path === path ? join(inFlight.text, ta.value) : ta.value;
    if (!val && draftLoading === path) return; // that chat's draft is still loading: don't erase it
    const entry = { text: val, at: Date.now() };
    if (isNewChatPath(path) && browserTab !== null) entry.tab = browserTab;
    safe(() => (val
      ? chrome.storage.local.set({ [key]: entry }, checkStorage)
      : chrome.storage.local.remove(key, checkStorage)));
  }

  function loadDraft() {
    const path = lastPath, key = draftKey(path), newChat = isNewChatPath(path);
    draftLoading = path;
    safe(() => chrome.storage.local.get(newChat ? null : key, (r) => {
      if (draftLoading === path) draftLoading = null;
      if (path !== lastPath) return; // moved on to another chat meanwhile
      const v = draftText(r && r[key]);
      if (v) { useDraft(v); return; }
      if (newChat && r) { draftLoading = path; adoptDraft(r, path, key, useDraft); }
    }));
    function useDraft(v) {
      if (draftLoading === path) draftLoading = null;
      if (!v || path !== lastPath) return;
      if (!ta) { pendingDraft = v; return; }
      if (ta.value.includes(v)) return;
      // Text typed since the switch, before the draft arrived, goes after it: neither is lost.
      ta.value = join(v, ta.value);
      resetMeasure();
      onInput();
    }
  }

  // A new chat with no draft of its own takes the newest one a closed tab left on
  // a new chat (or one saved before drafts were kept per tab). Drafts of tabs
  // still open are left alone.
  function adoptDraft(all, path, key, done) {
    const base = 'draft:' + path;
    const others = Object.entries(all).filter(([k, v]) => k !== key && (k === base || k.startsWith(base + '#')) && draftText(v));
    if (!others.length) { done(''); return; }
    ask({ asf: 'openTabs' }, (r) => {
      const open = Array.isArray(r.ids) ? new Set(r.ids) : null;
      const left = ([k, v]) => k === base || (open && typeof v.tab === 'number' && v.tab !== browserTab && !open.has(v.tab));
      const best = others.filter(left).sort((a, b) => (b[1].at || 0) - (a[1].at || 0))[0];
      if (!best) { done(''); return; }
      const text = draftText(best[1]);
      safe(() => chrome.storage.local.remove(best[0]));
      const entry = { text, at: Date.now() };
      if (browserTab !== null) entry.tab = browserTab;
      safe(() => chrome.storage.local.set({ [key]: entry }, checkStorage));
      done(text);
    });
  }

  function pruneDrafts() {
    safe(() => chrome.storage.local.get(null, (all) => {
      if (!all) return;
      const cutoff = Date.now() - DRAFT_DAYS * 864e5;
      const drafts = Object.keys(all).filter((k) => k.startsWith('draft:'))
        .map((k) => ({ k, at: (all[k] && all[k].at) || 0 }))
        .sort((a, b) => b.at - a.at);
      const drop = drafts.filter((d, i) => (i >= DRAFT_MAX || (d.at && d.at < cutoff)) && d.k !== draftKey()).map((d) => d.k);
      if (drop.length) chrome.storage.local.remove(drop);
    }));
  }

  // Leaving or hiding the tab saves the draft now rather than after the usual pause.
  on(window, 'pagehide', () => { if (ta) saveDraftNow(); });
  on(document, 'visibilitychange', () => { if (document.hidden && ta) saveDraftNow(); });

  // ===========================================================================
  // Hide older turns
  // ===========================================================================

  let lastTurnCount = -1, lastLimit = -1, markedCount = 0;
  // A hidden turn something jumped to (AI Studio's navigation, a link, Ctrl+F):
  // it and every later turn are shown, until the chat changes.
  let revealTurn = null, revealIdx = -1;

  // How many of the oldest turns to hide.
  function hiddenLimit(turns, n) {
    if (!S.hideOld || showAllOnce || !onChatPage()) return 0;
    let limit = Math.max(0, n - Math.max(1, S.keepTurns | 0));
    if (revealTurn) {
      if (turns[revealIdx] !== revealTurn) revealIdx = revealTurn.isConnected ? Array.prototype.indexOf.call(turns, revealTurn) : -1;
      if (revealIdx < 0) revealTurn = null; // AI Studio re-rendered it: hide as usual
      else limit = Math.min(limit, revealIdx);
    }
    return limit;
  }

  // hidden="until-found" lets Ctrl+F find the text of a hidden turn (see content.css).
  // A `hidden` that AI Studio set itself is left alone.
  function setOld(t, old) {
    if (old === t.hasAttribute('data-asf-old')) return;
    if (old) {
      t.setAttribute('data-asf-old', '');
      if (!t.hasAttribute('hidden')) t.setAttribute('hidden', 'until-found');
    } else {
      t.removeAttribute('data-asf-old');
      if (t.getAttribute('hidden') === 'until-found') t.removeAttribute('hidden');
    }
  }

  function markTurns(force) {
    // Counting turns walks a huge DOM, so skip it when there's nothing to hide or un-hide.
    if (!S.hideOld && markedCount === 0) { updatePill(0, 0); return; }
    const turns = getTurns();
    const n = turns.length;
    const limit = hiddenLimit(turns, n);
    // Same count and limit, and the newest hidden turn still marked: nothing changed. AI
    // Studio can re-render turns without changing the count, so the count alone isn't enough.
    if (!force && n === lastTurnCount && limit === lastLimit && (limit === 0 || turns[limit - 1].hasAttribute('data-asf-old'))) return;
    lastTurnCount = n; lastLimit = limit;
    for (let i = 0; i < n; i++) setOld(turns[i], i < limit);
    markedCount = limit;
    if (!limit) setFindable(false);
    updatePill(limit, S.hideOld && onChatPage() ? Math.max(0, n - Math.max(1, S.keepTurns | 0)) : 0);
  }

  // Shows `turn`, a hidden one, and every turn after it. Runs before the scroll or
  // find that asked for it, so that lands on the turn's real place.
  function revealFrom(turn) {
    if (!turn || !turn.hasAttribute('data-asf-old')) return;
    revealTurn = turn; revealIdx = -1;
    markTurns(true);
    // Firefox won't scroll to an element inside a turn that has only just stopped being
    // hidden (content-visibility: hidden, then auto, in one task). Drawing this one turn
    // right away, for a moment, fixes that; it's about to be on screen anyway.
    turn.setAttribute('data-asf-jump', '');
    setTimeout(() => turn.removeAttribute('data-asf-jump'), 1000);
    if (DEBUG) log('showing hidden turns from', turn);
  }
  const revealTarget = (e) => revealFrom(e.target && e.target.closest && e.target.closest('[data-asf-old]'));
  on(document, 'beforematch', revealTarget, true); // Ctrl+F or a link found text in a hidden turn
  on(document, 'asf-reveal', revealTarget, true);  // page.js: something scrolls to a hidden turn

  // Find in page only searches turns that have a box, and boxes cost layout time on
  // every change to the page. So hidden turns have none (display: none), and get a
  // findable one (see content.css) only while find may be open: from Ctrl/Cmd+F,
  // Ctrl/Cmd+G or F3 until the next click or key in the page. The page sees those keys
  // before the browser opens its find bar.
  const isFindKey = (e) => e.key === 'F3'
    || ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyF' || e.code === 'KeyG' || /^[fg]$/i.test(e.key || '')));
  const MODIFIER_KEYS = ['Control', 'Meta', 'Shift', 'Alt', 'AltGraph'];
  let findable = false;
  function setFindable(onOff) {
    onOff = onOff && markedCount > 0;
    if (onOff === findable) return;
    findable = onOff;
    document.documentElement.toggleAttribute('data-asf-find', onOff);
  }
  function onFindKey(e) {
    if (isFindKey(e)) setFindable(true);
    else if (findable && !MODIFIER_KEYS.includes(e.key)) setFindable(false);
  }
  on(window, 'keydown', onFindKey, true);
  on(window, 'pointerdown', () => setFindable(false), true);

  // AI Studio's chat navigation (dots at the right edge). If it scrolls with
  // scrollIntoView, page.js covers it. In case it scrolls some other way, a click
  // on it shows the turns first, before AI Studio's own handler runs: when it has
  // one item per turn, the clicked item is the turn; otherwise, from a bit before
  // the turn it most likely stands for.
  const NAV_SEL = 'ms-prompt-scrollbar';
  function onNavClick(e) {
    if (!markedCount || !e.isTrusted) return;
    const nav = e.target && e.target.closest && e.target.closest(NAV_SEL);
    if (!nav) return;
    // The item: the level between the click and the navigation with the most same-tag siblings.
    let k = -1, m = 0;
    for (let n = e.target; n && n !== nav; n = n.parentElement) {
      const sibs = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
      if (sibs.length > m) { m = sibs.length; k = sibs.indexOf(n); }
    }
    if (m < 3) return; // not a list of items (a thumb, an arrow button)
    const turns = getTurns(), n = turns.length;
    const i = m === n ? k : Math.floor((k * n) / m) - Math.ceil(n / m);
    const t = turns[clamp(i, 0, n - 1)];
    if (t && t.hasAttribute('data-asf-old')) revealFrom(t);
  }
  on(window, 'pointerdown', onNavClick, true);
  on(window, 'click', onNavClick, true); // keyboard activation

  let pillShowsAll = false;
  function updatePill(hidden, hideable) {
    if (!hideable) { if (pill) pill.hidden = true; return; }
    if (!pill || !pill.isConnected) {
      if (!document.body) return;
      pill = el('button', { id: 'asf-pill', type: 'button' });
      pill.addEventListener('click', (e) => {
        e.preventDefault();
        showAllOnce = pillShowsAll; // "Show all", or back to hiding (which also drops a jump's reveal)
        revealTurn = null;
        applySettings();
      });
      isolateEvents(pill);
      document.body.appendChild(pill);
      applyPalette(pill);
    }
    pillShowsAll = hidden > 0;
    pill.textContent = hidden
      ? `${hidden} older turn${hidden > 1 ? 's' : ''} hidden. Show all?`
      : `Showing all turns. Hide the ${hideable} older ones?`;
    pill.hidden = false;
  }

  // Launcher and pill colors, from what's behind AI Studio's box (or the page).
  function applyPalette(node) {
    if (!node || !document.body) return;
    const p = getPrompt();
    const dark = luminance(opaqueBg(p || document.body)) < 128;
    const P = dark ? { bg: '#2d2f33', fg: '#e3e3e3', line: '#3c4043' } : { bg: '#f1f3f4', fg: '#1f1f1f', line: '#dadce0' };
    for (const [k, v] of Object.entries(P)) node.style.setProperty('--asf-' + k, v);
  }

  // ===========================================================================
  // Navigation and upkeep
  // ===========================================================================

  // AI Studio switches chats without reloading. A switch is picked up at once
  // where the browser says so (Navigation API, back/forward), by a cheap 250 ms
  // check otherwise, and always before a key lands in the box or a send starts.
  function checkRoute() { if (location.pathname !== lastPath) onRoute(); }

  function onRoute() {
    const from = lastPath, to = location.pathname;
    pendingDraft = null;
    if (ta) {
      // A new chat gets its own URL right after it's first sent. Text typed there moves with it.
      if (isNewChatPath(from) && performance.now() - lastSendAt < 30000 && !inFlight) {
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
    revealTurn = null;
    promptCache = null; chosenPrompt = null;
    unGrow();
    lastTurnCount = -1; lastLimit = -1;
    nativeSeen = ''; lastAbsorbed = '';
    if (fbList) clearFallbackTurns();
    fbProbeAt = -Infinity;
    if (!isChatPath(to)) closePanel(true);
    else if (panelOpen()) { forceLayout(); syncLook(); layout(); } // AI Studio may reuse its box: re-read it anyway
    applySettings();
    loadDraft();
  }

  safe(() => { if (window.navigation) on(window.navigation, 'currententrychange', () => setTimeout(checkRoute, 0)); });
  on(window, 'popstate', () => setTimeout(checkRoute, 0));
  timers.push(setInterval(checkRoute, 250));

  let resizePending = false;
  on(window, 'resize', () => {
    if (resizePending) return;
    resizePending = true;
    requestAnimationFrame(() => { resizePending = false; placeLauncher(); refreshLook(); });
  }, { passive: true });

  // Light/dark switches (AI Studio's own setting or the system's) recolor our UI.
  let themeKey = '', appRoot = null;
  function checkTheme() {
    if (!appRoot || !appRoot.isConnected) appRoot = document.querySelector('app-root');
    const html = document.documentElement, body = document.body;
    const key = [
      html.className, html.getAttribute('data-theme'), html.style.colorScheme,
      body && body.className, body && body.getAttribute('data-theme'),
      appRoot && appRoot.className, darkMQ.matches,
    ].join('|');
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
  on(window, 'scroll', (e) => {
    if (!panelOpen()) return;
    const t = e.target;
    if (t === document || t === document.documentElement || t === document.body || (box && t.contains && t.contains(box))) scheduleMeasure(false);
  }, { capture: true, passive: true });

  // After the extension is updated, disabled or removed, this copy keeps running
  // in open tabs but can no longer use extension APIs. Hand back AI Studio's
  // page as it was, with any unsent text in AI Studio's own box.
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch (_) { return false; } };
  function teardown() {
    ac.abort();
    timers.forEach(clearInterval);
    if (boxRO) boxRO.disconnect();
    safe(() => {
      if (ta && ta.value.trim()) {
        const p = getPrompt(true);
        if (p) writeNative(p, join(readNative(p), ta.value));
      }
    });
    setCovered(null);
    unGrow();
    for (const n of [root, menu, toast, catcher, launcher, pill, chipTab]) if (n) n.remove();
    const html = document.documentElement;
    html.removeAttribute('data-asf-hide');
    html.removeAttribute('data-asf-cv-off');
    html.removeAttribute('data-asf-find');
    for (const t of document.querySelectorAll('[data-asf-old], [data-asf-turn], [data-asf-jump]')) { setOld(t, false); t.removeAttribute('data-asf-turn'); t.removeAttribute('data-asf-jump'); }
    window.__asfLoaded = false;
  }

  timers.push(setInterval(() => {
    if (!alive()) { teardown(); return; }
    checkRoute();
    if (!nativeTurns.length && S.skipOffscreen) getTurns(); // keep layout-found turns marked
    markTurns(false);
    if (S.composer && onChatPage()) ensureLauncher();
    if (launcher) launcher.hidden = !S.composer || !onChatPage();
    if (++tick % 3 === 1) placeLauncher(); // AI Studio's panels open and close; every 3 s is plenty
    checkTheme();
    if (panelOpen()) {
      // AI Studio may re-render its box (new chat, layout change). Re-attach if so.
      if (!look || !look.p || !look.p.isConnected || !box || !box.isConnected) { syncLook(); layout(); }
      else scheduleMeasure(!!grown && grown.seq === measureSeq); // still waiting for the card to grow: look again
      absorbNative(false);
      if (runBtn && runBtn.isConnected) noteRunButton(runBtn);
      updateCatcher(); // Run may have turned into Stop, or back
    }
  }, 1000));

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

  // Shown turns whose rendering the browser skips right now because they're off-screen
  // (content-visibility: auto). Asked only when the popup opens, never kept up to date.
  // A child of a skipped turn is "not visible" to checkVisibility({ contentVisibilityAuto }),
  // so a turn with none of its first few children visible is skipped. Only that form
  // is used: a plain checkVisibility() makes Chrome style the skipped contents
  // (over 100 ms for 500 turns).
  function countSkipped(turns) {
    if (!S.skipOffscreen || typeof Element.prototype.checkVisibility !== 'function') return null;
    let skipped = 0;
    for (const t of turns) {
      if (t.hasAttribute('data-asf-old') || !t.firstElementChild) continue;
      let drawn = false;
      for (let c = t.firstElementChild, i = 0; c && i < 4 && !drawn; c = c.nextElementSibling, i++) {
        drawn = c.checkVisibility({ contentVisibilityAuto: true });
      }
      if (!drawn) skipped++;
    }
    return skipped;
  }

  safe(() => chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!msg || msg.type !== 'asf-diag') return;
    const p = getPrompt(true);
    const rb = p ? findRunButton(p) : null;
    const bx = p ? findBox(p) : null;
    fbProbeAt = -Infinity; // look again now
    const turns = getTurns();
    markTurns(false); // the hidden count, up to date
    reply({
      chatPage: onChatPage(),
      newChat: isNewChatPath(location.pathname),
      turns: turns.length,
      hideOld: !!S.hideOld,
      hidden: turns.length ? markedCount : 0,
      skipped: countSkipped(turns),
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
  setTimeout(pruneDrafts, 5000);
})();
