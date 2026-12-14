// AI Studio Lag Fix: background script.
//
// Its only job: keep "Block live token counting" as you set it. Chrome turns
// static rulesets back to their manifest default (off) whenever the extension
// updates, so the setting is kept in storage and applied again here.

const RULESET = 'block_counttokens';

function applyBlocking() {
  chrome.storage.sync.get({ blockCount: false }, (s) => {
    const change = s.blockCount ? { enableRulesetIds: [RULESET] } : { disableRulesetIds: [RULESET] };
    chrome.declarativeNetRequest.updateEnabledRulesets(change, () => void chrome.runtime.lastError);
  });
}

chrome.runtime.onInstalled.addListener(applyBlocking);
chrome.runtime.onStartup.addListener(applyBlocking);
