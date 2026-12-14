// AI Studio Lag Fix: background script.
//
// 1. Keeps "Block live token counting" as you set it. Chrome turns static
//    rulesets back to their manifest default (off) whenever the extension
//    updates, so the setting is kept in storage and applied again here.
// 2. Tells the content script its tab's id, and which tabs are open, so a new
//    chat's draft left by a closed tab can go to the next new chat. Only tab
//    ids are used: no URLs or titles, which would need the "tabs" permission.

const RULESET = 'block_counttokens';

function applyBlocking() {
  chrome.storage.sync.get({ blockCount: false }, (s) => {
    const change = s.blockCount ? { enableRulesetIds: [RULESET] } : { disableRulesetIds: [RULESET] };
    chrome.declarativeNetRequest.updateEnabledRulesets(change, () => void chrome.runtime.lastError);
  });
}

chrome.runtime.onInstalled.addListener(applyBlocking);
chrome.runtime.onStartup.addListener(applyBlocking);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg.asf !== 'string') return undefined;
  if (msg.asf === 'tabId') { reply({ tabId: sender.tab ? sender.tab.id : null }); return undefined; }
  if (msg.asf === 'openTabs') {
    chrome.tabs.query({}, (tabs) => reply({ ids: chrome.runtime.lastError || !tabs ? null : tabs.map((t) => t.id) }));
    return true; // replies later
  }
  return undefined;
});
