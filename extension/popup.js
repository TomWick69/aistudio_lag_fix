// AI Studio Lag Fix: settings popup

// Keep in sync with DEFAULTS in content.js.
const DEFAULTS = {
  composer: true,
  redirect: 'long',
  longTurns: 16,
  longNodes: 40000,
  enterSends: false,
  skipOffscreen: true,
  hideOld: false,
  keepTurns: 12,
  boxWidth: 100,
  boxHeight: 0,
  boxMaxHeight: 45,
  boxFont: 0,
};
const RULESET = 'block_counttokens';
const SITE = 'https://aistudio.google.com/*';
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const CHECKBOXES = ['composer', 'enterSends', 'skipOffscreen', 'hideOld'];
const NUMBERS = { longTurns: [1, 500], longNodes: [1000, 5000000], keepTurns: [1, 500] };

// Size sliders. The lowest position of Height and Text size means "match AI Studio" (stored as 0).
const SLIDERS = {
  boxWidth:     { toStore: (v) => v, toSlider: (s) => s, label: (s) => `${s}%` },
  // Heights under 40 px (the box's own minimum) also mean "match AI Studio".
  boxHeight:    { toStore: (v) => (v < 40 ? 0 : v), toSlider: (s) => (s >= 40 ? s : 30), label: (s) => (s >= 40 ? `${s}px` : 'Match AI Studio') },
  boxMaxHeight: { toStore: (v) => v, toSlider: (s) => s, label: (s) => `${s}% of window` },
  boxFont:      { toStore: (v) => (v <= 10 ? 0 : v), toSlider: (s) => s || 10, label: (s) => (s ? `${s}px` : 'Match AI Studio') },
};

const $ = (id) => document.getElementById(id);
const save = (obj) => chrome.storage.sync.set(obj);

function showSlider(k, stored) {
  $(k).value = SLIDERS[k].toSlider(stored);
  $(k + 'Out').textContent = SLIDERS[k].label(stored);
}

// Show one setting's value in its control.
function show(k, v) {
  if (v === undefined) v = DEFAULTS[k];
  if (CHECKBOXES.includes(k)) $(k).checked = !!v;
  else if (k in NUMBERS) $(k).value = v;
  else if (k in SLIDERS) showSlider(k, v);
  else if (k === 'redirect') $(k).value = v;
  else if (k === 'blockCount') $(k).checked = !!v;
  updateEnabled();
}

// Options that belong to a switched-off feature are greyed out and disabled.
function updateEnabled() {
  for (const row of document.querySelectorAll('[data-parent]')) {
    const off = !$(row.dataset.parent).checked;
    row.classList.toggle('off', off);
    for (const input of row.querySelectorAll('input, select, button')) input.disabled = off;
  }
}

$('version').textContent = 'v' + chrome.runtime.getManifest().version;
// Firefox for Android shows the popup as a page: as wide as the screen (also see popup.html).
if (/Android/i.test(navigator.userAgent)) document.documentElement.classList.add('phone');

// Shortcuts as this computer's keyboard has them. On a Mac, Option+Q types "œ".
if (IS_MAC) {
  const KEYS = { send: ['Cmd', 'Enter'], toggle: ['Ctrl', 'Option', 'Q'] };
  for (const span of document.querySelectorAll('[data-keys]')) {
    span.replaceChildren();
    KEYS[span.dataset.keys].forEach((k, i) => {
      if (i) span.append('+');
      const kbd = document.createElement('kbd');
      kbd.textContent = k;
      span.append(kbd);
    });
  }
}

// ---- Load ----
chrome.storage.sync.get(DEFAULTS, (s) => { for (const k in DEFAULTS) show(k, s[k]); });

// Reflect changes made elsewhere (dragging the box, another window or computer) while the popup is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  for (const k in changes) if (k in DEFAULTS || k === 'blockCount') show(k, changes[k].newValue);
});

// ---- Save ----
for (const k of CHECKBOXES) $(k).addEventListener('change', () => { save({ [k]: $(k).checked }); updateEnabled(); });
$('redirect').addEventListener('change', () => save({ redirect: $('redirect').value }));

for (const [k, [lo, hi]] of Object.entries(NUMBERS)) {
  $(k).addEventListener('change', () => {
    const n = parseInt($(k).value, 10);
    const v = Math.max(lo, Math.min(hi, Number.isNaN(n) ? DEFAULTS[k] : n)); // 0 is "as low as it goes", not "default"
    $(k).value = v;
    save({ [k]: v });
  });
}

for (const k in SLIDERS) {
  const read = () => SLIDERS[k].toStore(parseInt($(k).value, 10));
  $(k).addEventListener('input', () => { $(k + 'Out').textContent = SLIDERS[k].label(read()); }); // live label
  $(k).addEventListener('change', () => save({ [k]: read() }));                                   // save on release
}

$('resetSize').addEventListener('click', () => {
  const reset = { boxWidth: DEFAULTS.boxWidth, boxHeight: 0, boxMaxHeight: DEFAULTS.boxMaxHeight, boxFont: 0 };
  save(reset);
  for (const k in reset) showSlider(k, reset[k]);
});

// ---- Token-count blocking (a static declarativeNetRequest ruleset) ----
// The choice is kept in storage too: Chrome turns the ruleset off when the
// extension updates, and background.js turns it back on from storage.
function setBlocking(want, done) {
  const change = want ? { enableRulesetIds: [RULESET] } : { disableRulesetIds: [RULESET] };
  chrome.declarativeNetRequest.updateEnabledRulesets(change, () => {
    const err = chrome.runtime.lastError;
    $('blockErr').hidden = !err;
    if (err) { $('blockErr').textContent = `Couldn't change this: ${err.message}`; done(false); return; }
    save({ blockCount: want });
    done(true);
  });
}

chrome.declarativeNetRequest.getEnabledRulesets((ids) => {
  const active = ids.includes(RULESET);
  chrome.storage.sync.get({ blockCount: null }, (s) => {
    const want = s.blockCount === null ? active : !!s.blockCount; // older versions kept no setting
    $('blockCount').checked = want;
    if (want !== active || s.blockCount === null) setBlocking(want, () => {});
  });
});
$('blockCount').addEventListener('change', () => {
  const want = $('blockCount').checked;
  setBlocking(want, (ok) => { if (!ok) $('blockCount').checked = !want; });
});

// ---- Access to AI Studio ----
// Firefox and its forks may install the extension without access to the site.
// Then nothing runs there until it's allowed. Asking needs a click, so it's a button.
const hasAccess = (done) => {
  try { chrome.permissions.contains({ origins: [SITE] }, (ok) => { void chrome.runtime.lastError; done(!!ok); }); } catch (_) { done(true); }
};
function checkAccess() {
  hasAccess((ok) => { $('access').hidden = ok; });
}
checkAccess();
$('allow').addEventListener('click', () => {
  chrome.permissions.request({ origins: [SITE] }, (ok) => {
    const err = chrome.runtime.lastError;
    $('allowMsg').hidden = false;
    $('allowMsg').textContent = ok ? 'Allowed. Open AI Studio tabs start it now.' : `Not allowed${err ? `: ${err.message}` : ''}. You can also allow it in the browser's extension settings.`;
    if (ok) {
      // The message shows for a moment before the warning goes.
      $('allow').hidden = true;
      setTimeout(checkAccess, 2500);
      setTimeout(showDiag, 600);
    }
  });
});

// ---- Diagnostics for the current tab ----
const onAIStudio = (tab) => !!tab && typeof tab.url === 'string' && tab.url.startsWith('https://aistudio.google.com/');

function showDiag() {
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (!tab) return;
    chrome.tabs.sendMessage(tab.id, { type: 'asf-diag' }, (r) => {
      if (chrome.runtime.lastError || !r) {
        // Without access to the site, the browser doesn't say which site a tab shows.
        hasAccess((ok) => {
          $('startHere').hidden = true;
          if (!ok) {
            $('diag').textContent = 'Not running: allow access to aistudio.google.com above first.';
          } else if (onAIStudio(tab)) {
            $('diag').textContent = "The extension isn't running in this AI Studio tab yet.";
            $('startHere').hidden = false;
            $('startHere').dataset.tab = String(tab.id);
          } else {
            $('diag').textContent = 'Open an AI Studio chat in this tab.';
          }
        });
        return;
      }
      $('startHere').hidden = true;
      let turnNote = '';
      if (r.turns === 0) turnNote = !r.chatPage ? '  (not a chat page)' : r.newChat ? '  (new chat)' : '  (turn selector may be outdated)';
      else if (r.turnSource && r.turnSource !== 'ms-chat-turn') turnNote = `  (${r.turnSource})`;
      const hidden = !r.turns ? '0' : r.hideOld ? `${r.hidden}  (older ones)` : '0  (Hide older turns is off)';
      const skipped = !r.turns ? '0' : r.skipped == null ? '—  (skipping is off)' : `${r.skipped}  (off-screen, not drawn)`;
      const toggle = IS_MAC ? 'Ctrl+Option+Q' : 'Alt+Q';
      // When does clicking AI Studio's box open the fast one? Not in a short chat, by default.
      const opens = !r.composer ? 'never (Fast compose box is off)'
        : r.redirect === 'off' ? `only with ✎ or ${toggle}`
        : r.redirect === 'always' || r.long ? 'yes, when you click AI Studio\'s box'
        : `only with ✎ or ${toggle} (short chat)`;
      $('diag').textContent = [
        `Chat turns found: ${r.turns}${turnNote}`,
        `Turns hidden:     ${hidden}`,
        `Turns skipped:    ${skipped}`,
        `Page elements:    ${r.nodes.toLocaleString()}`,
        `Long chat:        ${r.long ? 'yes' : 'no'}`,
        `Fast box opens:   ${opens}`,
        `Prompt box:       ${r.prompt || 'NOT FOUND'}`,
        `Box outline:      ${r.box || '(using the text area itself)'}`,
        `Run button:       ${r.run || 'NOT FOUND'}`,
      ].join('\n');
    });
  });
}
showDiag();

// The extension isn't running in an open AI Studio tab (it was open before the
// extension was installed, or the browser didn't start it there): start it now.
$('startHere').addEventListener('click', () => {
  const tabId = +$('startHere').dataset.tab;
  chrome.runtime.sendMessage({ asf: 'start', tabId }, (res) => {
    const err = chrome.runtime.lastError;
    const result = err ? err.message : res && res.result;
    $('startMsg').hidden = false;
    if (result === 'started' || result === 'running') {
      $('startMsg').textContent = 'Started.';
      setTimeout(showDiag, 400);
      return;
    }
    // Opera keeps extensions off Google's sites unless you allow it.
    const opera = /\bOPR\//.test(navigator.userAgent)
      ? ' In Opera, open the extensions page and turn on "Allow access to search page results" for Lag Fix for Google AI Studio™.' : '';
    $('startMsg').textContent = `Couldn't start it here (${result || 'no answer'}). Refresh the page.${opera}`;
  });
});
