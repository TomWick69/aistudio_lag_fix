// AI Studio Lag Fix: settings popup

// Keep in sync with DEFAULTS in content.js.
const DEFAULTS = {
  composer: true,
  redirect: 'long',
  longTurns: 16,
  longNodes: 40000,
  skipOffscreen: true,
  hideOld: false,
  keepTurns: 12,
  boxWidth: 100,
  boxHeight: 0,
  boxMaxHeight: 45,
  boxFont: 0,
};
const RULESET = 'block_counttokens';
const CHECKBOXES = ['composer', 'skipOffscreen', 'hideOld'];
const NUMBERS = ['longTurns', 'keepTurns'];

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

$('version').textContent = 'v' + chrome.runtime.getManifest().version;

// ---- Load ----
chrome.storage.sync.get(DEFAULTS, (s) => {
  for (const k of CHECKBOXES) $(k).checked = !!s[k];
  for (const k of NUMBERS) $(k).value = s[k];
  for (const k in SLIDERS) showSlider(k, s[k]);
  $('redirect').value = s.redirect;
});

// Reflect resizes made by dragging the box while the popup is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  for (const k in SLIDERS) if (changes[k]) showSlider(k, changes[k].newValue);
});

// ---- Save ----
for (const k of CHECKBOXES) $(k).addEventListener('change', () => save({ [k]: $(k).checked }));
$('redirect').addEventListener('change', () => save({ redirect: $('redirect').value }));

for (const k of NUMBERS) {
  $(k).addEventListener('change', () => {
    const v = Math.max(1, Math.min(500, parseInt($(k).value, 10) || DEFAULTS[k]));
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
chrome.declarativeNetRequest.getEnabledRulesets((ids) => { $('blockCount').checked = ids.includes(RULESET); });
$('blockCount').addEventListener('change', () => {
  chrome.declarativeNetRequest.updateEnabledRulesets($('blockCount').checked ? { enableRulesetIds: [RULESET] } : { disableRulesetIds: [RULESET] });
});

// ---- Diagnostics for the current tab ----
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab) return;
  chrome.tabs.sendMessage(tab.id, { type: 'asf-diag' }, (r) => {
    if (chrome.runtime.lastError || !r) {
      $('diag').textContent = 'Open an AI Studio chat in this tab. If the extension was just installed or updated, refresh the page first.';
      return;
    }
    $('diag').textContent = [
      `Chat turns found: ${r.turns}${r.turns === 0 ? '  (turn selector may be outdated)' : r.turnSource && r.turnSource !== 'ms-chat-turn' ? `  (${r.turnSource})` : ''}`,
      `DOM nodes:        ${r.nodes.toLocaleString()}`,
      `Long chat:        ${r.long ? 'yes' : 'no'}`,
      `Prompt box:       ${r.prompt || 'NOT FOUND'}`,
      `Box outline:      ${r.box || '(using the text area itself)'}`,
      `Run button:       ${r.run || 'NOT FOUND'}`,
    ].join('\n');
  });
});
