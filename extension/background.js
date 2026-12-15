// Lag Fix for Google AI Studio: background script.
//
// 1. Starts the extension in AI Studio tabs that were already open when it was
//    installed, updated, reloaded or given access to the site. Chrome, Opera and
//    other Chromium browsers don't do that on their own, so until the page was
//    refreshed, the box and ✎ didn't appear (and an updated copy's old one went away).
// 2. Says when the extension can't run on AI Studio: Firefox and its forks may
//    install it without access to the site. The toolbar button then shows "!", and
//    the popup has a button to allow it.
// 3. Keeps "Block live token counting" as you set it. Chrome turns static
//    rulesets back to their manifest default (off) whenever the extension
//    updates, so the setting is kept in storage and applied again here, and when
//    it changes (also from another computer, through sync).
// 4. Tells the content script its tab's id and an id for this run of the browser,
//    and hands a new chat the draft a closed tab left behind (see adopt). Only tab
//    ids are used: no URLs or titles of other tabs.

const RULESET = 'block_counttokens';
const SITE = 'https://aistudio.google.com/*';

function applyBlocking() {
  chrome.storage.sync.get({ blockCount: false }, (s) => {
    const change = s.blockCount ? { enableRulesetIds: [RULESET] } : { disableRulesetIds: [RULESET] };
    chrome.declarativeNetRequest.updateEnabledRulesets(change, () => void chrome.runtime.lastError);
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && 'blockCount' in changes) applyBlocking();
});

// ---- Access to AI Studio ----

const hasAccess = () => new Promise((done) => {
  try { chrome.permissions.contains({ origins: [SITE] }, (ok) => { void chrome.runtime.lastError; done(!!ok); }); } catch (_) { done(true); }
});

async function showAccess() {
  const ok = await hasAccess();
  try {
    chrome.action.setBadgeText({ text: ok ? '' : '!' });
    if (!ok) chrome.action.setBadgeBackgroundColor({ color: '#d93025' });
    chrome.action.setTitle({ title: ok ? 'Lag Fix for Google AI Studio™' : 'Lag Fix for Google AI Studio™: needs access to aistudio.google.com (click to allow)' });
  } catch (_) { /* no action API */ }
  return ok;
}

// Starts the extension in one tab, unless it already runs there. Resolves with
// 'running', 'started', or an error message (no access, or the browser refused).
async function startIn(tabId) {
  const target = { tabId };
  try {
    const [probe] = await chrome.scripting.executeScript({
      target,
      func: () => { const c = window.__asfLoaded; try { return !!(c && typeof c === 'object' && c.alive()); } catch (_) { return false; } },
    });
    if (probe && probe.result) return 'running';
    await chrome.scripting.insertCSS({ target, files: ['content.css'] });
    await chrome.scripting.executeScript({ target, files: ['page.js'], world: 'MAIN' });
    await chrome.scripting.executeScript({ target, files: ['content.js'] });
    return 'started';
  } catch (err) {
    return String((err && err.message) || err);
  }
}

async function startInOpenTabs() {
  if (!(await showAccess())) return;
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: SITE }); } catch (_) { return; }
  for (const t of tabs) if (t.id != null && !t.discarded) await startIn(t.id);
}

chrome.runtime.onInstalled.addListener(() => { applyBlocking(); startInOpenTabs(); });
chrome.runtime.onStartup.addListener(() => { applyBlocking(); showAccess(); });
if (chrome.permissions && chrome.permissions.onAdded) {
  chrome.permissions.onAdded.addListener(() => startInOpenTabs());
  chrome.permissions.onRemoved.addListener(() => showAccess());
}

// ---- New-chat drafts ----

// An id for this run of the browser. storage.session lasts until the browser closes,
// across restarts of this background script. Tab ids start over when the browser
// restarts, so a draft saved in an earlier run can't be matched to an open tab.
// One read (and, the first time, one write) shared by every caller: tabs that load
// together as the browser starts must all get the same id, or a draft saved by an
// open tab would look like one from an earlier run, free for any new chat to take.
let sessionId = null;
function session() {
  if (!sessionId) {
    sessionId = (async () => {
      const s = await chrome.storage.session.get('sess');
      if (s && s.sess) return s.sess;
      const sess = Math.random().toString(36).slice(2, 12);
      await chrome.storage.session.set({ sess });
      return sess;
    })().catch(() => {
      sessionId = null; // asked again next time
      return ''; // no storage.session: only open tabs tell
    });
  }
  return sessionId;
}

const draftText = (v) => (typeof v === 'string' ? v : v && typeof v.text === 'string' ? v.text : '');

// A new chat with no draft of its own takes the newest one left on a new chat by a
// tab that's closed (or by a tab of an earlier run of the browser, or a draft saved
// before drafts were kept per tab). One request at a time, so two new chats opened
// together can't both take the same draft.
let adopting = Promise.resolve();
function adopt(msg, tabId, incognito) {
  // Private windows keep no drafts in storage, and take none.
  if (incognito) return Promise.resolve({ text: '' });
  const run = async () => {
    const all = await chrome.storage.local.get(null);
    const own = draftText(all[msg.key]);
    if (own) return { text: own }; // it has one after all (saved meanwhile)
    const sess = await session();
    const tabs = await chrome.tabs.query({});
    const open = new Set(tabs.map((t) => t.id));
    const base = msg.base;
    const leftBehind = ([k, v]) => {
      if (k === base) return true; // saved before drafts were kept per tab
      if (!v || typeof v !== 'object') return false;
      // Never the draft of a tab that's open, whatever its session id says. (After a
      // restart, a closed tab's old id can match an open tab's: that draft just waits.)
      if (typeof v.tab === 'number' && open.has(v.tab)) return false;
      if (sess && v.sess !== sess) return true; // an earlier run of the browser
      return typeof v.tab === 'number'; // its tab is closed
    };
    const best = Object.entries(all)
      .filter(([k, v]) => k !== msg.key && (k === base || k.startsWith(base + '#')) && !k.includes('|pane') && draftText(v))
      .filter(leftBehind)
      .sort((a, b) => ((b[1] && b[1].at) || 0) - ((a[1] && a[1].at) || 0))[0];
    if (!best) return { text: '' };
    const text = draftText(best[1]);
    await chrome.storage.local.remove(best[0]);
    const entry = { text, at: Date.now() };
    if (typeof tabId === 'number') entry.tab = tabId;
    if (sess) entry.sess = sess;
    await chrome.storage.local.set({ [msg.key]: entry });
    return { text };
  };
  const result = adopting.then(run, run);
  adopting = result.catch(() => {});
  return result.catch(() => ({ text: '' }));
}

// Messages from this extension's own pages (the popup, also when a browser shows it
// in a tab, as Firefox for Android does), not from content scripts.
const fromOwnPage = (sender) => sender.id === chrome.runtime.id
  && (!sender.tab || (typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''))));

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg.asf !== 'string') return undefined;
  const tabId = sender.tab ? sender.tab.id : null;
  if (msg.asf === 'tabId') {
    session().then((sess) => reply({ tabId, sess }));
    return true; // replies later
  }
  // Is the tab with this id still open? A tab's copy of sessionStorage names the tab it
  // came from: open means a duplicated tab, closed means the same tab, reopened.
  if (msg.asf === 'tabOpen' && Number.isInteger(msg.tabId)) {
    Promise.resolve().then(() => chrome.tabs.get(msg.tabId)).then((t) => reply({ open: !!t }), () => reply({ open: false }));
    return true;
  }
  if (msg.asf === 'adopt' && typeof msg.key === 'string' && typeof msg.base === 'string' && msg.key.startsWith('draft:')) {
    adopt(msg, tabId, !!(sender.tab && sender.tab.incognito)).then(reply);
    return true;
  }
  if (msg.asf === 'start' && typeof msg.tabId === 'number' && fromOwnPage(sender)) {
    startIn(msg.tabId).then((r) => reply({ result: r }));
    return true;
  }
  return undefined;
});
