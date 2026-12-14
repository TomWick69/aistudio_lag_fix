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
const CHECKBOXES = ['composer', 'enterSends', 'skipOffscreen', 'hideOld'];
const NUMBERS = { longTurns: [1, 500], longNodes: [1000, 5000000], keepTurns: [1, 500] };

// Size sliders. The lowest position of Height and Text size means "match AI Studio" (stored as 0).
const SLIDERS = {
  boxWidth:     { toStore: (v) => v, toSlider: (s) => s, label: (s) => `${s}%` },
  boxHeight:    { toStore: (v) => (v <= 30 ? 0 : v), toSlider: (s) => s || 30, label: (s) => (s ? `${s}px` : 'Match AI Studio') },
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
  updateEnabled();
}

// Options that belong to a switched-off feature are greyed out and disabled.
function updateEnabled() {
  for (const row of document.querySelectorAll('[data-parent]')) {
    const off = !$(row.dataset.parent).checked;
    row.classList.toggle('off', off);
    for (const input of row.querySelectorAll('input, select')) input.disabled = off;
  }
}

$('version').textContent = 'v' + chrome.runtime.getManifest().version;

// ---- Load ----
chrome.storage.sync.get(DEFAULTS, (s) => { for (const k in DEFAULTS) show(k, s[k]); });

// Reflect changes made elsewhere (dragging the box, another window) while the popup is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  for (const k in changes) if (k in DEFAULTS) show(k, changes[k].newValue);
});

// ---- Save ----
for (const k of CHECKBOXES) $(k).addEventListener('change', () => { save({ [k]: $(k).checked }); updateEnabled(); });
$('redirect').addEventListener('change', () => save({ redirect: $('redirect').value }));

for (const [k, [lo, hi]] of Object.entries(NUMBERS)) {
  $(k).addEventListener('change', () => {
    const v = Math.max(lo, Math.min(hi, parseInt($(k).value, 10) || DEFAULTS[k]));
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

// ---- Diagnostics for the current tab ----
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab) return;
  chrome.tabs.sendMessage(tab.id, { type: 'asf-diag' }, (r) => {
    if (chrome.runtime.lastError || !r) {
      $('diag').textContent = 'Open an AI Studio chat in this tab. If the extension was just installed or updated, refresh the page first.';
      return;
    }
    let turnNote = '';
    if (r.turns === 0) turnNote = !r.chatPage ? '  (not a chat page)' : r.newChat ? '  (new chat)' : '  (turn selector may be outdated)';
    else if (r.turnSource && r.turnSource !== 'ms-chat-turn') turnNote = `  (${r.turnSource})`;
    const hidden = !r.turns ? '0' : r.hideOld ? `${r.hidden}  (older ones)` : '0  (Hide older turns is off)';
    const skipped = !r.turns ? '0' : r.skipped == null ? '—  (skipping is off)' : `${r.skipped}  (off-screen, not drawn)`;
    $('diag').textContent = [
      `Chat turns found: ${r.turns}${turnNote}`,
      `Turns hidden:     ${hidden}`,
      `Turns skipped:    ${skipped}`,
      `Page elements:    ${r.nodes.toLocaleString()}`,
      `Long chat:        ${r.long ? 'yes' : 'no'}`,
      `Prompt box:       ${r.prompt || 'NOT FOUND'}`,
      `Box outline:      ${r.box || '(using the text area itself)'}`,
      `Run button:       ${r.run || 'NOT FOUND'}`,
    ].join('\n');
  });
});
