// A stand-in for an AI Studio chat page, served at https://aistudio.google.com/
// by request interception so the extension's content script runs on it.
//
// Layouts:
//   real  — like AI Studio today: text area on top, toolbar (+, Tools, mic, Run) below
//   side  — Run button beside the text area
//   chips — an attachment chip above the text area
//   renamed — AI Studio after a redesign, in German: turns are <ms-chat-message>,
//             Run has no class and reads "Ausführen", Stop reads "Anhalten"
//   tinted — the input card has a semi-transparent background
//   oklch — the input card's background is an oklch() color
//   centered — the input card has a fixed width, centered in its column
//   minimap — AI Studio's chat navigation at the right edge (<ms-prompt-scrollbar>):
//             one button per turn that jumps to it (see window.navSetup)
//   compare — compare mode: two prompt boxes side by side, each with its own Run
//   library — not a chat: a list of saved prompts, no prompt box
//   heavy — replies with paragraphs and highlighted code (~200 elements each), for test/bench.mjs
//   sysinstr — a System Instructions box above the chat, an <ms-autosize-textarea> with
//             AI Studio's real placeholder (no word "system" in it)
//   clipcard — like chips, but the card has a max-height and clips what's inside
//   spacer — an empty 4px slot above the text area (where attachments would go)
//   contentbox — like chips, with a content-box text area (min-height sets its content height)
//   clearborder — the card's border is transparent
//   noprompt — a chat page with no prompt box at all
//
// Test hooks besides those below: window.replaceRun (Run and Stop are separate
// <button> elements, swapped as AI Studio's @if does), window.keySends (Ctrl+Enter
// in the box sends, and a new chat then moves to its own URL).
//
// The page uses a strict CSP with Trusted Types, like the real site, and records
// what it sees in window.stats.

export const CSP = "script-src 'nonce-n0nce'; style-src 'nonce-n0nce'; require-trusted-types-for 'script'; object-src 'none'";

export const NATIVE_PLACEHOLDER = 'Start typing a prompt to see what our models can do';

export const RUN_LABEL = { idle: 'Run Ctrl ↵', busy: 'Stop' };
export const RUN_LABEL_DE = { idle: 'Ausführen Strg ↵', busy: 'Anhalten' };

export function mockPage(variant = 'real', turnCount = 40) {
  if (variant === 'library') return libraryPage();
  if (variant === 'compare') return comparePage(turnCount);
  const de = variant === 'renamed';
  const chipped = ['chips', 'clipcard', 'contentbox'].includes(variant);
  const turnTag = de ? 'ms-chat-message' : 'ms-chat-turn';
  const L = de ? RUN_LABEL_DE : RUN_LABEL;
  const heavyReply = () => '<b>Model</b>'
    + `<p>${'An answer with <em>emphasis</em> and <code>inline code</code> in it. '.repeat(6)}</p>`.repeat(6)
    + `<pre>${Array.from({ length: 30 }, (_, l) => `<span class="ln"><span class="k">const</span> <span class="v">value${l}</span> = <span class="n">${l}</span>;</span>`).join('\n')}</pre>`;
  const turns = Array.from({ length: turnCount }, (_, i) =>
    `<${turnTag} id="turn-${i}"><div class="turn">${variant === 'heavy' && i % 2
      ? heavyReply()
      : `<b>${i % 2 ? 'Model' : 'User'}</b> turn${i}marker ${'lorem ipsum dolor sit amet '.repeat(30)}`}</div></${turnTag}>`).join('');
  const run = `<ms-run-button><button aria-label="${L.idle.split(' ')[0]}"${de ? '' : ' class="run-button"'} disabled>${L.idle}</button></ms-run-button>`;
  const cardBg = variant === 'tinted' ? 'rgba(255,255,255,0.06)' : variant === 'oklch' ? 'oklch(0.3 0 0)' : '#262626';
  const extraCss = {
    clipcard: 'ms-prompt-input-wrapper{max-height:170px;overflow:hidden;box-sizing:border-box}',
    contentbox: 'ms-prompt-input-wrapper textarea{box-sizing:content-box;padding:6px 4px;height:36px}',
    clearborder: 'ms-prompt-input-wrapper{border:1px solid transparent}',
    spacer: '.slot{height:4px}',
  }[variant] || '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>Mock AI Studio</title>
<style nonce="n0nce">
  body{background:#1b1b1b;color:#e3e3e3;margin:0;font-family:Inter,Arial,sans-serif}
  app-root{display:flex;flex-direction:column;height:100vh}
  ms-autoscroll-container{flex:1;overflow:auto;padding:16px 20%}
  ${turnTag}{display:block;padding:8px 0}
  footer{padding:10px 20% 18px}
  ms-prompt-input-wrapper{display:block;background:${cardBg};border:1px solid #333;border-radius:16px;padding:12px 10px 8px 12px}
  .row{display:flex;align-items:flex-end;gap:8px}
  textarea{flex:1;width:100%;display:block;background:transparent;border:0;outline:0;color:#e3e3e3;font:15px/22px Inter,Arial,sans-serif;resize:none;padding:2px 4px;height:48px;box-sizing:border-box}
  textarea::placeholder{color:#8a8a8a}
  .toolbar{display:flex;align-items:center;gap:8px;margin-top:8px}
  .toolbar .sp{flex:1}
  .ib{width:34px;height:34px;border-radius:50%;border:1px solid #3a3a3a;background:#2c2c2c;color:#ddd;font:16px Arial}
  .tools{height:34px;border-radius:17px;border:0;background:#333;color:#eee;padding:0 14px;font:600 14px Arial}
  ms-run-button button{height:34px;border-radius:17px;border:1px solid #3a3a3a;background:#2c2c2c;color:#ddd;padding:0 14px;font:14px Arial}
  ms-run-button button[disabled]{color:#777}
  .chip{display:inline-block;background:#333;border-radius:8px;padding:4px 10px;margin:0 0 8px 4px;font:13px Arial}
  ${variant === 'centered' ? 'ms-prompt-input-wrapper{max-width:600px;margin:0 auto}' : ''}
  ${extraCss}
  .sysinstr{display:block;padding:8px 20%}
  .sysinstr textarea{border:1px solid #444;height:40px}
  ms-autoscroll-container.restyled *{--restyled:1}
  .minimap{position:fixed;right:4px;top:60px;bottom:60px;width:36px;display:flex;flex-direction:column;gap:2px;background:#222}
  .minimap button{flex:1;border:0;background:#2e2e2e;min-height:4px}
  body.light{background:#fff;color:#111}
  body.light ms-prompt-input-wrapper{background:#f4f4f4}
  body.light textarea{color:#111}
</style></head>
<body><app-root>${variant === 'sysinstr' ? '<ms-autosize-textarea class="sysinstr"><textarea placeholder="Optional tone and style instructions for the model"></textarea></ms-autosize-textarea>' : ''}<ms-autoscroll-container>${turns}</ms-autoscroll-container>
<footer>${variant === 'noprompt' ? '' : `<ms-prompt-input-wrapper>
  ${chipped ? '<div class="chip">report.pdf ✕</div>' : ''}${variant === 'spacer' ? '<div class="slot"></div>' : ''}
  <div class="row"><textarea aria-label="${de ? 'Etwas eingeben' : 'Type something'}" placeholder="${NATIVE_PLACEHOLDER}"></textarea>${variant === 'side' ? run : ''}</div>
  ${variant === 'side' ? '' : `<div class="toolbar"><button class="ib" id="plus" aria-label="Insert assets">+</button><button class="ib" aria-label="Toggle">◌</button>
    <button class="tools" id="tools">Tools</button><span class="sp"></span><button class="ib" id="mic" aria-label="Dictate">🎤</button>${run}</div>`}
</ms-prompt-input-wrapper>`}</footer></app-root>
${variant === 'minimap' ? '<ms-prompt-scrollbar class="minimap"></ms-prompt-scrollbar>' : ''}
<script nonce="n0nce">
  // Test hook: switch Run to its Stop state and back, like AI Studio while a reply streams in.
  // With window.replaceRun, Run and Stop are different <button> elements, swapped as
  // AI Studio's @if (isGenerating()) { Stop } @else { Run } does.
  window.setBusy = (on) => {
    let b = document.querySelector('ms-run-button button:not([hidden])');
    if (!b) return;
    if (window.replaceRun) { const nb = b.cloneNode(false); b.replaceWith(nb); b = nb; }
    const label = on ? ${JSON.stringify(L.busy)} : ${JSON.stringify(L.idle)};
    b.textContent = label; b.setAttribute('aria-label', label.split(' ')[0]);
    if (on) { b.dataset.busy = '1'; b.disabled = false; } else { delete b.dataset.busy; b.disabled = !document.querySelector('ms-prompt-input-wrapper textarea').value.trim(); }
  };
  window.stats = { pageKeydowns: 0, inputEvents: 0, sent: [], plus: 0, tools: 0 };
  // Test hook: a reply streams in for "ms" milliseconds, a chunk every "every" ms,
  // and the chat keeps scrolling to its newest text as AI Studio's does. With
  // "restyle", each chunk also changes a class on the chat that a style rule depends
  // on, so every turn has to be restyled. Resolves with the time each chunk's scroll
  // took (the style and layout it forces).
  window.stream = (ms = 4000, every = 30, restyle = false) => new Promise((done) => {
    const sc = document.querySelector('ms-autoscroll-container');
    const t = document.createElement('${turnTag}'), d = document.createElement('div');
    d.className = 'turn';
    t.appendChild(d);
    sc.appendChild(t);
    const layoutMs = [], end = performance.now() + ms;
    let p = null, n = 0;
    const tick = () => {
      if (n++ % 20 === 0) { p = document.createElement('p'); d.appendChild(p); }
      const s = document.createElement('span');
      s.textContent = 'streamed words keep arriving here ';
      p.appendChild(s);
      if (restyle) sc.classList.toggle('restyled');
      const a = performance.now();
      sc.scrollTop = sc.scrollHeight;
      layoutMs.push(performance.now() - a);
      if (performance.now() < end) setTimeout(tick, every); else done(layoutMs);
    };
    tick();
  });
  document.addEventListener('keydown', () => stats.pageKeydowns++, true);
  const ta = document.querySelector('ms-prompt-input-wrapper textarea') || document.createElement('textarea');
  const runEl = () => document.querySelector('ms-run-button button:not([hidden])') || document.createElement('button');
  // window.lockRun: Run never becomes clickable (to test the fallback when it can't be pressed).
  ta.addEventListener('input', () => { stats.inputEvents++; setTimeout(() => { const run = runEl(); if (!run.dataset.busy) run.disabled = !!window.lockRun || !ta.value.trim(); }, 50); });
  // window.keySends: AI Studio's Ctrl+Enter shortcut sends; a new chat then gets its own URL.
  ta.addEventListener('keydown', (e) => {
    if (!window.keySends || e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || !ta.value.trim()) return;
    stats.sent.push(ta.value);
    ta.value = '';
    if (location.pathname.includes('new_chat')) setTimeout(() => history.replaceState({}, '', '/prompts/keysent'), 200);
  });
  // Files: AI Studio attaches files dropped on its input card or pasted into its box.
  const wrap = document.querySelector('ms-prompt-input-wrapper');
  wrap?.addEventListener('dragover', (e) => e.preventDefault());
  wrap?.addEventListener('drop', (e) => { e.preventDefault(); stats.dropped = [...e.dataTransfer.files].map((f) => f.name); });
  ta.addEventListener('paste', (e) => { const f = [...((e.clipboardData && e.clipboardData.files) || [])]; if (f.length) stats.pasted = f.map((x) => x.name); });
  document.getElementById('plus')?.addEventListener('click', () => stats.plus++);
  document.getElementById('tools')?.addEventListener('click', () => stats.tools++);
  // Test hook: rebuild the chat navigation with one button per "every" turns. Each
  // jumps to its turn with scrollIntoView, or (mode 'offset') by setting the chat's
  // scrollTop from the turn's position.
  window.navSetup = (every = 1, mode = 'scrollIntoView') => {
    const nav = document.querySelector('ms-prompt-scrollbar');
    if (!nav) return;
    nav.replaceChildren();
    const turns = [...document.querySelectorAll('${turnTag}')];
    for (let i = 0; i < turns.length; i += every) {
      const b = document.createElement('button');
      b.setAttribute('aria-label', 'Go to turn ' + (i + 1));
      b.addEventListener('click', () => {
        const t = turns[i], sc = document.querySelector('ms-autoscroll-container');
        stats.navTargetShown = t.getBoundingClientRect().height > 0; // was the turn there to jump to?
        if (mode === 'offset') sc.scrollTop += t.getBoundingClientRect().top - sc.getBoundingClientRect().top;
        else t.scrollIntoView({ block: 'start' });
        stats.jumped = i;
      });
      nav.appendChild(b);
    }
  };
  navSetup();
  // Delegated, so it works for a Run button that was swapped for a new one.
  document.querySelector('ms-run-button')?.addEventListener('click', (e) => {
    const run = e.target.closest('button');
    if (!run || run.disabled) return;
    if (run.dataset.busy) { stats.stopped = true; return; }
    stats.sent.push(ta.value);
    ta.value = ''; run.disabled = true;
  });
</script></body></html>`;
}

// Compare mode: two panes side by side, each with its own prompt box and Run button.
// stats.sent records "left: text" or "right: text". Hooks: window.runDelay (ms until Run
// is enabled after typing), window.blockSide ('left' or 'right': that Run never enables).
function comparePage(turnCount) {
  const turns = Array.from({ length: turnCount }, (_, i) => `<ms-chat-turn><div class="turn">${'lorem ipsum dolor sit amet '.repeat(12)}</div></ms-chat-turn>`).join('');
  const pane = (side) => `<div class="pane"><ms-autoscroll-container>${turns}</ms-autoscroll-container>
    <ms-prompt-input-wrapper data-side="${side}"><textarea aria-label="Type something" placeholder="${NATIVE_PLACEHOLDER}"></textarea>
    <div class="toolbar"><span class="sp"></span><ms-run-button><button aria-label="Run" class="run-button" disabled>Run Ctrl ↵</button></ms-run-button></div></ms-prompt-input-wrapper></div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Mock AI Studio compare</title>
<style nonce="n0nce">
  body{background:#1b1b1b;color:#e3e3e3;margin:0;font-family:Inter,Arial,sans-serif}
  app-root{display:flex;height:100vh;gap:16px;padding:0 16px;box-sizing:border-box}
  .pane{flex:1;display:flex;flex-direction:column;min-width:0}
  ms-autoscroll-container{flex:1;overflow:auto}
  ms-chat-turn{display:block;padding:8px 0}
  ms-prompt-input-wrapper{display:block;background:#262626;border:1px solid #333;border-radius:16px;padding:12px 10px 8px 12px;margin:10px 0 18px}
  textarea{width:100%;display:block;background:transparent;border:0;outline:0;color:#e3e3e3;font:15px/22px Inter,Arial,sans-serif;resize:none;padding:2px 4px;height:48px;box-sizing:border-box}
  .toolbar{display:flex;align-items:center;margin-top:8px}
  .toolbar .sp{flex:1}
  ms-run-button button{height:34px;border-radius:17px;border:1px solid #3a3a3a;background:#2c2c2c;color:#ddd;padding:0 14px;font:14px Arial}
</style></head>
<body><app-root>${pane('left')}${pane('right')}</app-root>
<script nonce="n0nce">
  window.stats = { sent: [] };
  for (const w of document.querySelectorAll('ms-prompt-input-wrapper')) {
    const ta = w.querySelector('textarea'), run = w.querySelector('button');
    ta.addEventListener('input', () => setTimeout(() => { if (window.blockSide !== w.dataset.side) run.disabled = !ta.value.trim(); }, window.runDelay || 50));
    run.addEventListener('click', () => { stats.sent.push(w.dataset.side + ': ' + ta.value); ta.value = ''; run.disabled = true; });
  }
</script></body></html>`;
}

// Not a chat page: AI Studio's prompt library, a list of rows.
function libraryPage() {
  const rows = Array.from({ length: 30 }, (_, i) => `<div class="item">Saved prompt ${i + 1}</div>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Mock AI Studio library</title>
<style nonce="n0nce">
  body{background:#1b1b1b;color:#e3e3e3;margin:0;font:14px Arial}
  .list{padding:16px 20%}
  .item{padding:12px;border-bottom:1px solid #333}
</style></head>
<body><app-root><div class="list">${rows}</div></app-root>
<script nonce="n0nce">window.stats = {};</script></body></html>`;
}
