#!/usr/bin/env node
// End-to-end tests: loads the built extension into a real browser and drives a
// mock AI Studio page (test/mock-page.mjs) served at https://aistudio.google.com/.
//
//   npm run build
//   node test/e2e.mjs chrome     # Chrome for Testing (CHROME_PATH, or Puppeteer's own)
//   node test/e2e.mjs firefox    # Firefox or a fork like Zen (FIREFOX_PATH, or Puppeteer's own)
//
// Screenshots go to test/shots/.

import puppeteer from 'puppeteer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CSP, NATIVE_PLACEHOLDER, mockPage } from './mock-page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BROWSER = process.argv[2] === 'firefox' ? 'firefox' : 'chrome';
const EXT = path.join(ROOT, 'dist', BROWSER);
const SHOTS = path.join(ROOT, 'test', 'shots');
const FIREFOX_UUID = '1d6a1f6e-0000-4000-8000-000000000001';

if (!fs.existsSync(path.join(EXT, 'manifest.json'))) {
  console.error(`No build found at ${EXT}. Run "npm run build" first.`);
  process.exit(1);
}
fs.mkdirSync(SHOTS, { recursive: true });

// ---------------------------------------------------------------- tiny harness
const results = [];
const errors = [];
const check = (name, ok, detail = '') => { results.push({ ok: !!ok, name, detail }); if (process.env.VERBOSE) console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${ok ? '' : '   ' + String(detail).slice(0, 300)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;
function report() {
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok || !r.detail ? '' : '   ' + String(r.detail).slice(0, 300)}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed (${BROWSER})`);
  return failed;
}
// A group of checks that shouldn't stop the run if it throws: the error fails a check instead.
async function step(fn) {
  try { await fn(); } catch (e) { check('test step finished', false, e.stack); }
}
// ONLY=fixes runs just the checks for the fixes from the 1.4.0 audit, ONLY=bughunt those from the 1.6.0 bug hunt (to try them on older code).
const ONLY = process.env.ONLY || '';
const watchdog = setTimeout(() => { console.log('TIMEOUT'); report(); process.exit(2); }, 600000);

// ---------------------------------------------------------------- browser
const launchOptions = BROWSER === 'firefox'
  ? {
      browser: 'firefox',
      executablePath: process.env.FIREFOX_PATH || undefined,
      extraPrefsFirefox: { 'extensions.webextensions.uuids': JSON.stringify({ 'aistudio-lag-fix@tomwick69': FIREFOX_UUID }) },
    }
  : {
      executablePath: process.env.CHROME_PATH || undefined,
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run'],
    };
const browser = await puppeteer.launch({ ...launchOptions, headless: true, defaultViewport: { width: 1280, height: 860 } });

async function chromeExtensionId() {
  const p = await browser.newPage();
  await p.goto('chrome://extensions');
  await sleep(500);
  const id = await p.evaluate(() => document.querySelector('extensions-manager').shadowRoot
    .querySelector('extensions-item-list').shadowRoot.querySelector('extensions-item').id);
  await p.close();
  return id;
}

// ---------------------------------------------------------------- page helpers
async function open(page, variant) {
  await page.goto(`https://aistudio.google.com/prompts/${variant}`, { waitUntil: 'load' });
  await page.waitForSelector('#asf-launch', { timeout: 6000 });
}
const isOpen = (page) => page.evaluate(() => { const r = document.querySelector('#asf-root'); return !!r && !r.hidden; });
const setFast = (page, v) => page.evaluate((v) => { const t = document.querySelector('#asf-frame').contentDocument.querySelector('textarea'); t.value = v; t.dispatchEvent(new Event('input')); }, v);

const geom = (page) => page.evaluate(() => {
  const R = (e) => {
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.bottom, right: r.right, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  };
  const root = document.querySelector('#asf-root');
  const card = document.querySelector('ms-prompt-input-wrapper');
  const nat = card.querySelector('textarea');
  const frame = document.querySelector('#asf-frame');
  const fta = frame.contentDocument.querySelector('textarea');
  const fr = frame.getBoundingClientRect();
  const fcs = getComputedStyle(fta), ncs = getComputedStyle(nat);
  const rcs = getComputedStyle(root), ccs = getComputedStyle(card);
  const hit = (sel) => {
    const t = document.querySelector(sel);
    if (!t) return null;
    const r = t.getBoundingClientRect();
    const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return e === t || t.contains(e) ? 'native' : (e && e.id) || (e && e.tagName);
  };
  return {
    open: !root.hidden,
    root: R(root), card: R(card), nat: R(nat), run: R(document.querySelector('ms-run-button button')), chip: R(document.querySelector('.chip')),
    textLeft: [fr.left + parseFloat(fcs.paddingLeft), nat.getBoundingClientRect().left + parseFloat(ncs.paddingLeft)],
    textTop: [fr.top + parseFloat(fcs.paddingTop), nat.getBoundingClientRect().top + parseFloat(ncs.paddingTop)],
    font: [`${fcs.fontSize} ${fcs.lineHeight} ${fcs.fontFamily}`, `${ncs.fontSize} ${ncs.lineHeight} ${ncs.fontFamily}`],
    color: [fcs.color, ncs.color],
    bg: [rcs.backgroundColor, ccs.backgroundColor],
    radius: [rcs.borderTopLeftRadius, ccs.borderTopLeftRadius],
    borderTop: [`${rcs.borderTopWidth} ${rcs.borderTopColor}`, `${ccs.borderTopWidth} ${ccs.borderTopColor}`],
    borderBottom: rcs.borderBottomStyle,
    placeholder: fta.placeholder,
    hit: { plus: hit('#plus'), tools: hit('#tools'), mic: hit('#mic'), run: hit('ms-run-button button') },
    vh: innerHeight,
  };
});
const fast = (page) => page.evaluate(() => document.querySelector('#asf-frame').contentDocument.querySelector('textarea').value);
const native = (page) => page.evaluate(() => document.querySelector('ms-prompt-input-wrapper textarea').value);
const stats = (page) => page.evaluate(() => window.stats);
const toast = (page) => page.evaluate(() => { const t = document.querySelector('#asf-toast'); return t && !t.hidden ? t.textContent : null; });
const ctrlEnter = async (page) => { await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control'); };
const shiftEnter = async (page) => { await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift'); };
const nav = (page, p) => page.evaluate((p) => history.pushState({}, '', p), p); // in-app navigation, like AI Studio's sidebar
const altQ = async (page) => { await page.keyboard.down('Alt'); await page.keyboard.press('KeyQ'); await page.keyboard.up('Alt'); };
const setNative = (page, v) => page.evaluate((v) => { document.querySelector('ms-prompt-input-wrapper textarea').value = v; }, v);
// Turns that take space in the chat; turns marked hidden (and given hidden="until-found").
const turnState = (page) => page.evaluate(() => {
  const all = [...document.querySelectorAll('ms-chat-turn')];
  return {
    shown: all.filter((t) => t.getBoundingClientRect().height > 0).length,
    marked: all.filter((t) => t.hasAttribute('data-asf-old')).length,
    untilFound: all.filter((t) => t.getAttribute('hidden') === 'until-found').length,
    boxes: all.filter((t) => t.hasAttribute('data-asf-old') && getComputedStyle(t).display !== 'none').length, // hidden, but findable
    firstShown: all.findIndex((t) => t.getBoundingClientRect().height > 0),
    total: all.length,
  };
});
const pillText = (page) => page.evaluate(() => { const p = document.querySelector('#asf-pill'); return p && !p.hidden ? p.textContent : null; });
// Where turn i sits relative to the top of the chat's scroll area (0: at the top).
const turnTop = (page, i) => page.evaluate((i) => {
  const t = document.querySelectorAll('ms-chat-turn')[i], sc = document.querySelector('ms-autoscroll-container');
  return Math.round(t.getBoundingClientRect().top - sc.getBoundingClientRect().top);
}, i);
const shot = (page, name, clip) => page.screenshot({ path: path.join(SHOTS, `${BROWSER}-${name}.png`), ...(clip ? { clip } : {}) });

// ---------------------------------------------------------------- hidden older turns
// "Hide older turns" on, 40 turns, the last 12 kept. `ext` is an extension page
// (Chrome), for the popup's counts and to turn the setting off at the end; null in
// Firefox, where automation can't open extension pages.
async function hiddenTurnsSuite(page, ext) {
  await page.bringToFront(); // a background tab doesn't render, so IntersectionObserver never reports
  await open(page, 'minimap');
  await sleep(300);
  const ctrlF = async () => { await page.keyboard.down('Control'); await page.keyboard.press('KeyF'); await page.keyboard.up('Control'); };
  const rehide = async () => { // back to the start: 28 hidden
    for (let i = 0; i < 3 && !((await pillText(page)) || '').startsWith('28 older'); i++) { await page.click('#asf-pill'); await sleep(150); }
  };
  const at = async (i) => Math.abs(await turnTop(page, i)) <= 2;

  let st = await turnState(page);
  check('hidden turns: the 28 older take no space and get hidden="until-found"; the last 12 stay',
    st.shown === 12 && st.marked === 28 && st.untilFound === 28 && st.firstShown === 28 && st.boxes === 0 && ((await pillText(page)) || '').startsWith('28 older'),
    JSON.stringify(st));

  // Ctrl+F: hidden turns get a box find can search, still taking no space. A click ends it.
  await ctrlF();
  await sleep(100);
  const finding = await turnState(page);
  const ioSeen = () => page.evaluate(async () => {
    const sc = document.querySelector('ms-autoscroll-container');
    sc.scrollTop = 0;
    const hidden = [...document.querySelectorAll('ms-chat-turn[data-asf-old]')];
    return Promise.all([null, sc].map((root) => new Promise((r) => {
      const o = new IntersectionObserver((es) => { o.disconnect(); r(es.filter((e) => e.isIntersecting).length); }, { root });
      hidden.forEach((t) => o.observe(t));
    })));
  });
  const seenFinding = await ioSeen();
  await page.mouse.click(5, 5);
  await sleep(100);
  const after = await turnState(page);
  check('hidden turns: Ctrl+F gives them a box find can search, still no space; a click takes it away',
    finding.boxes === 28 && finding.shown === 12 && after.boxes === 0, JSON.stringify([finding, after]));
  const seen = await ioSeen();
  check('hidden turns: no IntersectionObserver sees them, even at the top of the chat (also while finding)',
    seen[0] === 0 && seen[1] === 0 && seenFinding[0] === 0 && seenFinding[1] === 0, JSON.stringify([seen, seenFinding]));

  // Find mode, started from the fast box, ends with a click in the box (the page never sees that click).
  const findOn = () => page.evaluate(() => document.documentElement.hasAttribute('data-asf-find'));
  await altQ(page);
  await sleep(300);
  await ctrlF();
  await sleep(100);
  const fromBox = await findOn();
  await page.click('#asf-root');
  await sleep(100);
  const afterBoxClick = await findOn();
  await page.keyboard.press('Escape');
  await sleep(100);
  // Closing the find bar with its ✕ gives the page its focus back.
  await ctrlF();
  await page.evaluate(() => window.dispatchEvent(new FocusEvent('focus')));
  const afterFocus = await findOn();
  // Ctrl+U on a Dvorak keyboard is on the F key: not find.
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', code: 'KeyF', ctrlKey: true, bubbles: true })));
  const dvorak = await findOn();
  check('find mode ends on a click in the fast box, or when the find bar closes; Ctrl+U on Dvorak isn\'t find',
    fromBox && !afterBoxClick && !afterFocus && !dvorak, JSON.stringify({ fromBox, afterBoxClick, afterFocus, dvorak }));

  // AI Studio re-renders an early turn (a new element, without our marks): it's hidden again.
  await page.evaluate(() => { const t = document.querySelectorAll('ms-chat-turn')[0]; const n = t.cloneNode(true); n.removeAttribute('data-asf-old'); n.removeAttribute('hidden'); t.replaceWith(n); });
  await sleep(1300); // the 1 s upkeep
  st = await turnState(page);
  check('hidden turns: an early turn AI Studio re-renders is hidden again', st.marked === 28 && st.firstShown === 28, JSON.stringify(st));

  // A right-click on the navigation opens a menu; it doesn't jump.
  await page.click('ms-prompt-scrollbar button:nth-child(5)', { button: 'right' });
  await sleep(200);
  st = await turnState(page);
  check('hidden turns: a right-click on AI Studio\'s navigation shows nothing', st.marked === 28, JSON.stringify(st));

  if (ext) {
    await page.bringToFront();
    await ext.reload(); // the popup asks the active tab
    await sleep(800);
    const diag = await ext.$eval('#diag', (e) => e.textContent);
    check('popup: This tab counts the hidden turns', /Turns hidden: +28 /.test(diag), diag);
    await page.bringToFront();
  }

  // Something scrolls to an element inside a hidden turn (a table of contents, a link
  // handler): page.js shows that turn and every later one first.
  // From the bottom of the chat, so a scroll has to happen. The turn is the first one
  // shown, so it lands at the top of the chat: the scroll area's top, or up to its
  // padding below it (browsers differ by a few pixels).
  await page.evaluate(() => { const sc = document.querySelector('ms-autoscroll-container'); sc.scrollTop = sc.scrollHeight; });
  await page.evaluate(() => document.querySelectorAll('ms-chat-turn')[20].querySelector('.turn').scrollIntoView({ block: 'start' }));
  await sleep(200);
  st = await turnState(page);
  const top20 = await turnTop(page, 20);
  check('hidden turns: scrollIntoView on one shows it and every later turn, and lands on it',
    st.firstShown === 20 && st.shown === 20 && st.untilFound === 20 && top20 >= -10 && top20 <= 20 && ((await pillText(page)) || '').startsWith('20 older'),
    JSON.stringify({ ...st, top: top20, pill: await pillText(page) }));

  // A new turn arrives: the jump's turns stay shown.
  await page.evaluate(() => {
    const t = document.createElement('ms-chat-turn');
    t.textContent = 'a new reply';
    document.querySelector('ms-autoscroll-container').appendChild(t);
  });
  await sleep(1300); // the 1 s upkeep
  st = await turnState(page);
  check('hidden turns: after a jump, a new reply keeps the shown turns shown', st.total === 41 && st.firstShown === 20 && st.marked === 20, JSON.stringify(st));
  await page.evaluate(() => { const ts = document.querySelectorAll('ms-chat-turn'); ts[ts.length - 1].remove(); });

  // Switching chats hides them again.
  await nav(page, '/prompts/minimap-b');
  await sleep(500);
  st = await turnState(page);
  check('hidden turns: switching chats hides them again', st.marked === 28 && st.firstShown === 28, JSON.stringify(st));

  // A link to an element in a hidden turn (fragment navigation): the browser fires
  // "beforematch", as it does for Ctrl+F.
  await page.evaluate(() => { location.hash = 'turn-15'; });
  await sleep(300);
  st = await turnState(page);
  check('hidden turns: a link into one shows it ("beforematch", as with Ctrl+F) and lands on it',
    st.firstShown === 15 && st.untilFound === 15 && (await at(15)), JSON.stringify({ ...st, top: await turnTop(page, 15) }));

  // A link to a piece of text in a hidden turn (#:~:text=), opened as a page: the turn is shown.
  if (BROWSER === 'chrome') {
    await page.goto('https://aistudio.google.com/prompts/minimap-text#:~:text=turn17marker', { waitUntil: 'load' });
    await page.waitForSelector('#asf-launch');
    await sleep(1500);
    st = await turnState(page);
    check('hidden turns: a link to text in one (#:~:text=) shows it', st.firstShown === 17, JSON.stringify(st));
    await open(page, 'minimap');
    await sleep(300);
  }

  // Find in page. Firefox's window.find works like Ctrl+F; Chrome's doesn't reveal
  // hidden="until-found" (only real Ctrl+F does), so the link test above stands in for it.
  if (BROWSER === 'firefox') {
    await rehide();
    await ctrlF();
    const found = await page.evaluate(() => { getSelection().removeAllRanges(); return window.find('turn9marker', false, false, true); }); // wrap around
    await sleep(300);
    st = await turnState(page);
    check('hidden turns: find in page finds text in one and shows it', found && st.firstShown === 9, JSON.stringify({ found, ...st }));
  }

  // AI Studio's navigation, one item per turn, scrolling some other way than
  // scrollIntoView: the click shows the turn before the navigation's own handler runs.
  await rehide();
  await page.evaluate(() => navSetup(1, 'offset'));
  await page.click('ms-prompt-scrollbar button:nth-child(8)'); // turn 7
  await sleep(300);
  st = await turnState(page);
  check('hidden turns: AI Studio\'s navigation (one item per turn) jumps to one, shown',
    st.firstShown === 7 && (await at(7)) && (await stats(page)).navTargetShown === true, JSON.stringify({ ...st, top: await turnTop(page, 7), nav: (await stats(page)).navTargetShown }));

  // One item per two turns: shown from a little before the likely turn.
  await rehide();
  await page.evaluate(() => navSetup(2, 'offset'));
  await page.click('ms-prompt-scrollbar button:nth-child(6)'); // turn 10
  await sleep(300);
  st = await turnState(page);
  check('hidden turns: navigation with fewer items than turns still lands on the turn',
    st.firstShown >= 6 && st.firstShown < 10 && (await at(10)) && (await stats(page)).navTargetShown === true, JSON.stringify({ ...st, top: await turnTop(page, 10) }));

  // The usual case: navigation that scrolls with scrollIntoView.
  await rehide();
  await page.evaluate(() => navSetup(1));
  await page.click('ms-prompt-scrollbar button:nth-child(4)'); // turn 3
  await sleep(300);
  st = await turnState(page);
  check('hidden turns: AI Studio\'s navigation (scrollIntoView) jumps to one, shown', st.firstShown === 3 && (await at(3)), JSON.stringify({ ...st, top: await turnTop(page, 3) }));

  // The same with the click fallback out of the way (a click that isn't trusted is
  // ignored by it): page.js alone shows the turn, before the scroll.
  await rehide();
  await page.evaluate(() => document.querySelectorAll('ms-prompt-scrollbar button')[12].click()); // turn 12
  await sleep(300);
  st = await turnState(page);
  check('hidden turns: navigation by scrollIntoView works through page.js alone', st.firstShown === 12 && (await at(12)) && (await stats(page)).navTargetShown === false, JSON.stringify({ ...st, top: await turnTop(page, 12) }));

  // The pill: Show all, then hide again.
  await rehide();
  await page.click('#asf-pill');
  await sleep(200);
  const all = await turnState(page);
  await page.click('#asf-pill');
  await sleep(200);
  st = await turnState(page);
  check('hidden turns: the pill shows all, then hides them again', all.shown === 40 && all.untilFound === 0 && st.marked === 28, JSON.stringify([all, st]));

  if (ext) {
    await ext.evaluate(() => chrome.storage.sync.set({ hideOld: false }));
    await sleep(400);
    st = await turnState(page);
    check('hidden turns: turning the setting off leaves no hidden or until-found turns', st.shown === 40 && st.marked === 0 && st.untilFound === 0, JSON.stringify(st));

    // All 40 shown, at the top of the chat. The browser draws turns some way past the
    // screen (how far is up to it), so: every turn 3+ screens away must count as
    // skipped, and no turn on screen may.
    await page.evaluate(() => { document.querySelector('ms-autoscroll-container').scrollTop = 0; });
    await sleep(300);
    await ext.reload();
    await sleep(800);
    const diag = await ext.$eval('#diag', (e) => e.textContent);
    const skipped = +((diag.match(/Turns skipped: +(\d+)/) || [])[1] ?? -1);
    const bounds = await page.evaluate(() => {
      const v = document.querySelector('ms-autoscroll-container').getBoundingClientRect();
      const rs = [...document.querySelectorAll('ms-chat-turn')].map((t) => t.getBoundingClientRect());
      return { far: rs.filter((r) => r.top > v.bottom + 3 * v.height).length, offscreen: rs.filter((r) => r.top > v.bottom || r.bottom < v.top).length };
    });
    check('popup: This tab counts the off-screen turns that skip rendering',
      bounds.far > 0 && skipped >= bounds.far && skipped <= bounds.offscreen, JSON.stringify({ skipped, ...bounds }));
    await page.bringToFront();
  }
}

// ---------------------------------------------------------------- touchscreens (Firefox for Android, tablets)
// A phone-sized page driven by touch: tapping AI Studio's box opens the fast box with
// the keyboard's focus in it, ⋯ shows without hover, and tapping Run sends.
async function touchSuite(mockTab) {
  const page = await mockTab();
  await page.setViewport({ width: 412, height: 860, isMobile: true, hasTouch: true }).catch(() => page.setViewport({ width: 412, height: 860 }));
  await page.bringToFront();
  await open(page, 'phone');
  const ta = await page.$eval('ms-prompt-input-wrapper textarea', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.touchscreen.tap(ta.x, ta.y);
  await sleep(400);
  const st = await page.evaluate(() => {
    const f = document.querySelector('#asf-frame');
    return { open: !!document.querySelector('#asf-root:not([hidden])'), frameFocused: document.activeElement === f, editorFocused: !!f && f.contentDocument.activeElement === f.contentDocument.querySelector('textarea'),
      nativeFocused: document.activeElement === document.querySelector('ms-prompt-input-wrapper textarea'),
      noHover: matchMedia('(hover: none)').matches, coarse: matchMedia('(pointer: coarse)').matches,
      more: (() => { const m = document.querySelector('#asf-root .asf-more'); const r = m.getBoundingClientRect(); return { opacity: getComputedStyle(m).opacity, w: r.width, h: r.height }; })() };
  });
  check('touchscreen: tapping AI Studio\'s box opens the fast box, with the focus (and keyboard) in it', st.open && st.frameFocused && st.editorFocused && !st.nativeFocused, JSON.stringify(st));
  if (st.noHover) check('touchscreen: ⋯ shows without hover, big enough to tap', st.more.opacity === '1' && st.more.w >= 36 && st.more.h >= 32, JSON.stringify(st.more));
  else console.log(`NOTE  touchscreen: this browser's emulation doesn't report (hover: none); ⋯ check skipped`);
  await page.keyboard.type('from a phone');
  await sleep(200);
  const typed = { fast: await fast(page), native: await native(page) };
  const run = await page.evaluate(() => { const r = document.querySelector('ms-run-button button').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.touchscreen.tap(run.x, run.y);
  await sleep(900);
  const sent = (await stats(page)).sent;
  check('touchscreen: typing goes to the fast box, and tapping Run sends it', typed.fast === 'from a phone' && typed.native === '' && sent[0] === 'from a phone' && (await fast(page)) === '', JSON.stringify({ typed, sent }));
  await page.close();
}

// ---------------------------------------------------------------- Firefox: off-screen turns frozen
// Firefox restyles off-screen content-visibility: auto turns anyway, so there turns far
// off-screen keep their height and have their contents taken out. Chrome doesn't need it.
async function freezeSuite(page) {
  await page.bringToFront();
  await open(page, 'freeze');
  await page.evaluate(() => { const sc = document.querySelector('ms-autoscroll-container'); sc.scrollTop = sc.scrollHeight; });
  await sleep(1600); // the upkeep starts it, then the observer reports
  const frozenState = () => page.evaluate(() => {
    const turns = [...document.querySelectorAll('ms-chat-turn')];
    const off = turns.filter((t) => t.hasAttribute('data-asf-off'));
    return {
      total: turns.length,
      off: off.length,
      lastTwoOff: turns.slice(-2).some((t) => t.hasAttribute('data-asf-off')),
      // a frozen turn is exactly as tall as it was, and its contents aren't styled or drawn
      heightsKept: off.every((t) => Math.abs(t.getBoundingClientRect().height - parseFloat(t.style.getPropertyValue('--asf-h'))) < 0.5),
      contentsOut: off.every((t) => getComputedStyle(t.firstElementChild).display === 'none'),
      firstOff: turns[0].hasAttribute('data-asf-off'),
    };
  });
  let st = await frozenState();
  if (BROWSER === 'chrome') {
    check('Chrome: no turn is frozen (it skips styling off-screen turns by itself)', st.off === 0, JSON.stringify(st));
    return;
  }
  check('Firefox: turns far off-screen are frozen, keeping their height; the last two never are',
    st.off >= 10 && st.off < st.total - 2 && !st.lastTwoOff && st.heightsKept && st.contentsOut && st.firstOff, JSON.stringify(st));

  // Scrolling up gives them back before they're on screen.
  await page.evaluate(() => { document.querySelector('ms-autoscroll-container').scrollTop = 0; });
  await sleep(400);
  const top = await page.evaluate(() => {
    const t = document.querySelector('#turn-0');
    return { off: t.hasAttribute('data-asf-off'), shown: getComputedStyle(t.firstElementChild).display !== 'none', last: document.querySelector('ms-chat-turn:last-of-type').hasAttribute('data-asf-off') };
  });
  check('Firefox: scrolling up gives frozen turns back (and freezes the ones now far below, except the last two)', !top.off && top.shown && !top.last, JSON.stringify(top));

  // Something scrolls straight to text inside a frozen turn (AI Studio's navigation, a link).
  await page.evaluate(() => { const sc = document.querySelector('ms-autoscroll-container'); sc.scrollTop = sc.scrollHeight; });
  await sleep(600);
  const jump = await page.evaluate(() => {
    const t = document.querySelector('#turn-3');
    const wasOff = t.hasAttribute('data-asf-off');
    t.firstElementChild.scrollIntoView({ block: 'start' });
    const sc = document.querySelector('ms-autoscroll-container').getBoundingClientRect();
    const r = t.firstElementChild.getBoundingClientRect();
    return { wasOff, off: t.hasAttribute('data-asf-off'), top: Math.round(r.top - sc.top), h: Math.round(r.height) };
  });
  check('Firefox: scrollIntoView to text in a frozen turn lands on it', jump.wasOff && !jump.off && Math.abs(jump.top) < 30 && jump.h > 20, JSON.stringify(jump));

  // Find in page searches every turn: frozen ones get their contents back while find may be open.
  await page.evaluate(() => { const sc = document.querySelector('ms-autoscroll-container'); sc.scrollTop = sc.scrollHeight; });
  await sleep(600);
  await page.mouse.click(5, 5);
  await page.keyboard.down('Control'); await page.keyboard.press('KeyF'); await page.keyboard.up('Control');
  await sleep(100);
  const find = await page.evaluate(() => {
    const off = [...document.querySelectorAll('ms-chat-turn[data-asf-off]')];
    return { off: off.length, finding: document.documentElement.hasAttribute('data-asf-find'), shown: off.every((t) => getComputedStyle(t.firstElementChild).display !== 'none'), found: (getSelection().removeAllRanges(), window.find('turn2marker', false, false, true)), found30: window.find('turn30marker', false, false, true) };
  });
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);
  check('Firefox: with find open (Ctrl+F), frozen turns can be searched', find.off > 0 && find.finding && find.shown && find.found, JSON.stringify(find));
}

// ---------------------------------------------------------------- fixes from the 1.4.0 audit
// `ext`: an extension page (Chrome) for storage and settings; null in Firefox.
// `mockTab`: opens another tab serving the mock.
async function fixesSuite(page, ext, mockTab) {
  await page.bringToFront();
  const openAt = (p, path) => open(p, path);
  const selectAll = async (p) => { await p.keyboard.down('Control'); await p.keyboard.press('KeyA'); await p.keyboard.up('Control'); };
  let g, st;

  // Angular swaps Run and Stop as separate <button> elements: the box keeps working with the new one.
  await step(async () => {
    await openAt(page, 'swap-run');
    await page.evaluate(() => { window.replaceRun = true; });
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    await page.keyboard.type('swap test');
    await page.evaluate(() => setBusy(true));
    await sleep(1300);
    g = await geom(page);
    await page.mouse.click(g.run.cx, g.run.cy);
    await sleep(300);
    const stopped = (await stats(page)).stopped === true && (await fast(page)) === 'swap test';
    await page.evaluate(() => { setBusy(false); delete window.stats.stopped; });
    await sleep(1300);
    g = await geom(page);
    await page.mouse.click(g.run.cx, g.run.cy);
    await sleep(900);
    st = await stats(page);
    check('Run and Stop swapped as new buttons: Stop can be clicked, and Run sends the box\'s text', stopped && st.sent[0] === 'swap test' && (await fast(page)) === '', JSON.stringify({ stopped, sent: st.sent }));
  });

  // Another language, a file already attached: Run is enabled though AI Studio's box is empty.
  await step(async () => {
    await openAt(page, 'renamed-attached');
    await page.evaluate(() => { document.querySelector('ms-run-button button').disabled = false; });
    await sleep(1500); // the upkeep finds the turns by layout
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    await page.keyboard.type('mit Anhang');
    await ctrlEnter(page);
    await sleep(900);
    st = await stats(page);
    check('non-English UI with a file attached first: Run is still recognized, and the text is sent', st.sent[0] === 'mit Anhang' && !st.stopped, JSON.stringify({ sent: st.sent, toast: await toast(page) }));
  });

  // A System Instructions box made of the same <ms-autosize-textarea> as the prompt.
  await step(async () => {
    await openAt(page, 'sysinstr');
    await page.click('.sysinstr textarea');
    await sleep(250);
    const siOpen = await isOpen(page);
    await page.keyboard.type('be brief');
    const siVal = await page.$eval('.sysinstr textarea', (e) => e.value);
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    g = await geom(page);
    check('a System Instructions box is left alone, and the prompt box still opens the fast box over itself',
      !siOpen && siVal === 'be brief' && g.open && near(g.root.left, g.card.left) && near(g.root.bottom, g.nat.bottom), JSON.stringify({ siOpen, siVal, root: g.root, card: g.card }));
    await page.keyboard.press('Escape');
  });

  // Dictation and sending.
  await step(async () => {
    await openAt(page, 'tinted-dictation');
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    await setNative(page, 'hello');
    await sleep(2300);
    const d0 = await fast(page);
    await page.click('#asf-root');
    await ctrlEnter(page);
    await sleep(900);
    await setNative(page, 'hello world');
    await sleep(2300);
    const d1 = await fast(page);
    await setNative(page, 'Hello world, how are you');
    await sleep(2300);
    const d2 = await fast(page);
    check('dictation: after a send, a new utterance starting like the last one is taken whole; a revision replaces it',
      d0 === 'hello' && d1 === 'hello world' && d2 === 'Hello world, how are you', JSON.stringify([d0, d1, d2]));
    await page.click('#asf-root');
    await setNative(page, 'just dictated');
    await ctrlEnter(page);
    await sleep(900);
    st = await stats(page);
    const lastSent = st.sent[st.sent.length - 1] || '';
    check('sending takes along text that had only just landed in AI Studio\'s box', lastSent.includes('Hello world, how are you') && lastSent.includes('just dictated') && (await native(page)) === '', JSON.stringify(st.sent));
  });

  // Closed and opened again quickly, with new text in AI Studio's box each time.
  await step(async () => {
    await page.keyboard.press('Escape');
    await sleep(100);
    await setNative(page, 'one');
    await altQ(page);
    await sleep(100);
    await page.keyboard.press('Escape');
    await setNative(page, 'two');
    await altQ(page);
    await sleep(200);
    const quick = await fast(page);
    check('reopened right away: text in AI Studio\'s box is taken each time', /one\s+two$/.test(quick) && (await native(page)) === '', JSON.stringify(quick));
  });

  // Typing over a selection in AI Studio's auto-focused box replaces it.
  await step(async () => {
    await setFast(page, '');
    await page.keyboard.press('Escape');
    await sleep(100);
    await page.evaluate(() => { const n = document.querySelector('ms-prompt-input-wrapper textarea'); n.value = 'hello world'; n.focus(); n.setSelectionRange(6, 11); });
    await page.keyboard.type('X');
    await sleep(200);
    check('typing over a selection in AI Studio\'s auto-focused box replaces it', (await fast(page)) === 'hello X', JSON.stringify(await fast(page)));
  });

  // A new chat sends, and you go to an existing chat within 30 s: its draft is safe.
  await step(async () => {
    await openAt(page, 'existing-chat');
    await altQ(page);
    await sleep(300);
    await setFast(page, '');
    await page.keyboard.type('existing draft');
    await sleep(700);
    await nav(page, '/prompts/new_chat');
    await sleep(800);
    await page.click('#asf-root');
    await selectAll(page);
    await page.keyboard.press('Backspace');
    await page.keyboard.type('first');
    await ctrlEnter(page);
    await sleep(900);
    await page.keyboard.type('scratch');
    await sleep(200);
    await nav(page, '/prompts/existing-chat');
    await sleep(1000);
    const there = await fast(page);
    await nav(page, '/prompts/new_chat');
    await sleep(1000);
    const back = await fast(page);
    check('after a new chat sends, going to an existing chat keeps that chat\'s draft, and the new chat keeps its text',
      there === 'existing draft' && back === 'scratch', JSON.stringify({ there, back }));
  });

  // Run can't be pressed, AI Studio's Ctrl+Enter sends, and the new chat gets its URL meanwhile.
  await step(async () => {
    await selectAll(page);
    await page.keyboard.press('Backspace');
    await page.evaluate(() => { window.keySends = true; window.lockRun = true; });
    await page.keyboard.type('by key');
    await ctrlEnter(page);
    await sleep(500);
    await page.keyboard.type('next one');
    await sleep(5500);
    st = await stats(page);
    const keyPath = await page.evaluate(() => location.pathname);
    const afterKey = await fast(page);
    await page.evaluate(() => { window.keySends = false; window.lockRun = false; });
    await nav(page, '/prompts/new_chat');
    await sleep(1000);
    const newAgain = await fast(page);
    check('sent with AI Studio\'s shortcut as the new chat gets its URL: text typed meanwhile stays, the sent text doesn\'t come back',
      st.sent.includes('by key') && keyPath === '/prompts/keysent' && afterKey === 'next one' && !newAgain.includes('by key'), JSON.stringify({ sent: st.sent, keyPath, afterKey, newAgain }));
  });

  // Compare mode: each prompt box keeps its own text.
  await step(async () => {
    await openAt(page, 'compare-drafts');
    const side = async (s) => { await page.click(`[data-side="${s}"] textarea`); await sleep(300); };
    await side('left');
    await page.keyboard.type('left text');
    await side('right');
    const r1 = await fast(page);
    await page.keyboard.type('right text');
    await side('left');
    const l2 = await fast(page);
    await sleep(600);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#asf-launch');
    await side('right');
    const r2 = await fast(page);
    await side('left');
    const l3 = await fast(page);
    check('compare mode: each prompt box keeps its own text and draft, and nothing is sent',
      r1 === '' && l2 === 'left text' && r2 === 'right text' && l3 === 'left text' && (await stats(page)).sent.length === 0, JSON.stringify({ r1, l2, r2, l3 }));
  });

  // A card with a max-height clips its text area rather than grow.
  await step(async () => {
    await openAt(page, 'clipcard');
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    await page.keyboard.type('line\n'.repeat(9) + 'line');
    await sleep(2200);
    g = await geom(page);
    const minH = await page.evaluate(() => document.querySelector('ms-prompt-input-wrapper textarea').style.minHeight);
    const tab = await page.evaluate(() => !!document.querySelector('#asf-chiptab:not([hidden])'));
    check('a card that can\'t grow (max-height): AI Studio\'s box is put back, Run stays in view, the box says it covers the chip',
      minH === '' && g.run.bottom <= g.card.bottom + 0.5 && g.root.height > 150 && tab, JSON.stringify({ minH, run: g.run.bottom, card: g.card.bottom, h: g.root.height, tab }));
  });

  // An empty slot above the text area isn't an attachment.
  await step(async () => {
    await openAt(page, 'spacer');
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    g = await geom(page);
    const flush = near(g.root.top, g.card.top) && g.radius[0] === g.radius[1];
    await page.keyboard.type('line\n'.repeat(7) + 'line');
    await sleep(600);
    g = await geom(page);
    const minH = await page.evaluate(() => document.querySelector('ms-prompt-input-wrapper textarea').style.minHeight);
    check('an empty slot above the text: the box covers the card from its top edge, and grows over it as usual',
      flush && minH === '' && g.root.top < g.card.top - 80, JSON.stringify({ flush, minH, top: g.root.top, card: g.card.top }));
  });

  // A content-box text area: AI Studio's card grows by just what the text needs.
  await step(async () => {
    await openAt(page, 'contentbox');
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    await page.keyboard.type('line\n'.repeat(7) + 'line');
    await sleep(900);
    g = await geom(page);
    check('a content-box text area: the card grows just enough, the chip sits right above the box',
      g.root.top >= g.chip.bottom - 0.5 && g.root.top - g.chip.bottom < 4, JSON.stringify({ top: g.root.top, chip: g.chip.bottom }));
    await page.keyboard.press('Escape');
  });

  // No prompt box on the page: the box floats, with its own send button.
  await step(async () => {
    await openAt(page, 'noprompt');
    await altQ(page);
    await sleep(300);
    const fl = await page.evaluate(() => { const r = document.querySelector('#asf-root'); return { floating: r.hasAttribute('data-floating'), send: getComputedStyle(r.querySelector('.asf-send')).display }; });
    await page.keyboard.type('afloat');
    await page.click('#asf-root .asf-send');
    await sleep(300);
    check('no prompt box found: the box floats with its own ↑ button, and a send keeps the text', fl.floating && fl.send === 'flex' && (await fast(page)) === 'afloat' && /Couldn't find/.test((await toast(page)) || ''), JSON.stringify({ ...fl, toast: await toast(page) }));
    await page.keyboard.press('Escape');
  });

  if (!ext) return;

  // ---- Chrome only: these need an extension page ----

  // A transparent card border: a narrower box draws a border you can see.
  await step(async () => {
    await ext.evaluate(() => chrome.storage.sync.set({ boxWidth: 80 }));
    await openAt(page, 'clearborder');
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(300);
    const border = await page.evaluate(() => getComputedStyle(document.querySelector('#asf-root')).borderTopColor);
    await ext.evaluate(() => chrome.storage.sync.set({ boxWidth: 100 }));
    check('a card with a transparent border: a narrower box still draws a visible border', border !== 'rgba(0, 0, 0, 0)', border);
    await page.keyboard.press('Escape');
  });

  // Two new-chat tabs open at once, with one draft a closed tab left behind: only one takes it.
  await step(async () => {
    await ext.evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('draft:/prompts/new_chat')));
      await chrome.storage.local.set({ 'draft:/prompts/new_chat#closed1': { text: 'left behind', at: Date.now(), tab: 987654, sess: 'an-earlier-run' } });
    });
    const pair = [await mockTab(), await mockTab()];
    await Promise.all(pair.map((t) => t.goto('https://aistudio.google.com/prompts/new_chat', { waitUntil: 'load' })));
    await sleep(1200);
    const got = [];
    for (const t of pair) { await t.bringToFront(); await altQ(t); await sleep(300); got.push(await fast(t)); }
    check('two new chats opened together: a left-behind draft goes to one of them, not both', got.filter((v) => v === 'left behind').length === 1 && got.includes(''), JSON.stringify(got));

    // A duplicated tab (same sessionStorage) keeps its own new-chat draft.
    const [a] = pair;
    await a.bringToFront();
    await setFast(a, '');
    await a.click('#asf-root');
    await a.keyboard.type('dup A');
    await sleep(700);
    const ids = await a.evaluate(() => ({ tab: sessionStorage.getItem('asfTab'), of: sessionStorage.getItem('asfTabOf') }));
    const dup = await mockTab();
    await dup.evaluateOnNewDocument((ids) => { if (!sessionStorage.getItem('asfTabOf')) { sessionStorage.setItem('asfTab', ids.tab); sessionStorage.setItem('asfTabOf', ids.of); } }, ids);
    await dup.goto('https://aistudio.google.com/prompts/new_chat', { waitUntil: 'load' });
    await dup.waitForSelector('#asf-launch');
    await sleep(500);
    await altQ(dup);
    await sleep(300);
    const dupStart = await fast(dup);
    await dup.keyboard.type('dup B');
    await sleep(700);
    await a.bringToFront();
    await a.reload({ waitUntil: 'load' });
    await a.waitForSelector('#asf-launch');
    await sleep(500);
    await altQ(a);
    await sleep(300);
    const aAfter = await fast(a);
    check('a duplicated tab gets its own new-chat draft; the original keeps its own', dupStart === '' && aAfter === 'dup A', JSON.stringify({ ids, dupStart, aAfter }));
    for (const t of [...pair, dup]) await t.close();
    await page.bringToFront();
  });

  // Storage nearly full of huge drafts: the oldest go.
  await step(async () => {
    await ext.evaluate(async () => {
      const big = 'x'.repeat(1024 * 1024), o = {};
      for (let i = 0; i < 8; i++) o['draft:/prompts/big' + i] = { text: big, at: Date.now() - (i + 1) * 60000 };
      await chrome.storage.local.set(o);
    });
    await openAt(page, 'prune');
    await sleep(5600); // drafts are pruned 5 s after a page loads
    const bytes = await ext.evaluate(() => chrome.storage.local.getBytesInUse(null));
    check('drafts are kept under 6 MB in all, the oldest dropped first', bytes <= 6.3 * 1024 * 1024 && bytes > 4 * 1024 * 1024, bytes);
    await ext.evaluate(async () => { const all = await chrome.storage.local.get(null); await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('draft:/prompts/big'))); });
  });

  // Popup: 0 typed into a number box means its lowest value, not the default.
  await step(async () => {
    const popup = await browser.newPage();
    await popup.goto(ext.url());
    await popup.evaluate(() => { const e = document.getElementById('longTurns'); e.value = '0'; e.dispatchEvent(new Event('change')); });
    await sleep(200);
    const lt = await popup.evaluate(() => new Promise((r) => chrome.storage.sync.get('longTurns', (s) => r(s.longTurns))));
    await popup.evaluate(() => chrome.storage.sync.set({ longTurns: 16 }));
    await popup.close();
    check('popup: 0 in a number box is taken as its lowest value', lt === 1, lt);
    await page.bringToFront();
  });
}

// ---------------------------------------------------------------- fixes from the 1.6.0 bug hunt
// `ext`: an extension page (Chrome) for storage and messages; null in Firefox.
async function bugHuntSuite(page, ext, mockTab) {
  await page.bringToFront();
  const rectOf = (p, sel) => p.evaluate((sel) => { const e = document.querySelector(sel); const r = e.getBoundingClientRect(); return { hidden: e.hidden, top: r.top, bottom: r.bottom, text: e.textContent }; }, sel);

  // A hidden Run button before the visible one (a copy for another screen size).
  await step(async () => {
    await open(page, 'hidden-run');
    await page.evaluate(() => { const b = document.querySelector('ms-run-button button'); const c = b.cloneNode(true); c.hidden = true; b.before(c); });
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    await page.keyboard.type('past the hidden one');
    await sleep(400);
    const st = await page.evaluate(() => ({ nosend: document.querySelector('#asf-root').hasAttribute('data-nosend'), catcher: !!document.querySelector('#asf-catch:not([hidden])') }));
    await ctrlEnter(page);
    await sleep(900);
    const sent = (await stats(page)).sent;
    check('a hidden Run button before the visible one: the visible one is used', !st.nosend && st.catcher && sent[0] === 'past the hidden one', JSON.stringify({ ...st, sent }));
  });

  // The same short prompt typed into AI Studio's box right after sending it.
  await step(async () => {
    await open(page, 'repeat-send');
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    await page.keyboard.type('yes');
    await ctrlEnter(page);
    await sleep(700);
    await page.keyboard.press('Escape');
    await sleep(100);
    await setNative(page, 'yes');
    await altQ(page);
    await sleep(250);
    const r = { sent: (await stats(page)).sent, fast: await fast(page), native: await native(page) };
    check('the same prompt typed into AI Studio\'s box right after sending it is taken in, not ignored', r.sent.length === 1 && r.fast === 'yes' && r.native === '', JSON.stringify(r));
    await setFast(page, '');
    await page.keyboard.press('Escape');
  });

  // No Run button: ⋯ and ↑ sit side by side at the bottom right, clear of the text.
  await step(async () => {
    await open(page, 'noprompt');
    await altQ(page);
    await sleep(300);
    const o = await page.evaluate(() => {
      const root = document.querySelector('#asf-root'), f = document.querySelector('#asf-frame'), ta = f.contentDocument.querySelector('textarea');
      return { nosend: root.hasAttribute('data-nosend'), moreLeft: root.querySelector('.asf-more').getBoundingClientRect().left,
        textRight: f.getBoundingClientRect().left + ta.clientWidth - parseFloat(getComputedStyle(ta).paddingRight) };
    });
    check('no Run button (the box floats with ↑): ⋯ doesn\'t cover the text', o.nosend && o.moreLeft >= o.textRight - 0.5, JSON.stringify(o));
    await page.keyboard.press('Escape');
  });

  // A box dragged up to the top of the window: the menu and the status message stay on
  // screen; a click in the box closes the menu.
  await step(async () => {
    await open(page, 'tall-box');
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(300);
    let g = await geom(page);
    await page.mouse.move(g.root.cx, g.root.top + 3);
    await page.mouse.down();
    await page.mouse.move(g.root.cx, 300, { steps: 4 });
    await page.mouse.move(g.root.cx, 20, { steps: 4 });
    await page.mouse.up();
    await sleep(300);
    g = await geom(page);
    await page.mouse.click(g.root.left + 60, g.root.bottom - 20); // into the editor
    await sleep(100);
    await setFast(page, '');
    await ctrlEnter(page); // "Nothing to send"
    await sleep(150);
    const toastR = await rectOf(page, '#asf-toast');
    await page.click('#asf-root .asf-more');
    await sleep(150);
    const menuR = await rectOf(page, '#asf-menu');
    check('a box reaching the top of the window: the ⋯ menu and the status message stay on screen',
      g.root.top < 60 && !toastR.hidden && toastR.top >= 0 && !menuR.hidden && menuR.top >= 0 && menuR.bottom <= g.vh, JSON.stringify({ rootTop: g.root.top, toastR, menuR }));
    await page.mouse.click(g.root.left + 60, g.root.bottom - 20);
    await sleep(150);
    check('a click in the fast box closes the ⋯ menu', (await rectOf(page, '#asf-menu')).hidden);
    // Back to AI Studio's size.
    await page.click('#asf-root .asf-more');
    await sleep(150);
    await page.evaluate(() => [...document.querySelectorAll('#asf-menu .asf-item')].find((b) => /Reset box size/.test(b.textContent)).click());
    await sleep(300);
  });

  // Compare mode: moving to the other box while a send is in flight.
  await step(async () => {
    await open(page, 'compare-midsend');
    await page.evaluate(() => { window.runDelay = 600; });
    await page.click('[data-side="right"] textarea');
    await sleep(250);
    await page.keyboard.type('Right Draft');
    await sleep(500);
    await page.click('[data-side="left"] textarea');
    await sleep(250);
    await page.keyboard.type('Left Prompt');
    await ctrlEnter(page);
    await sleep(150);
    await page.click('[data-side="right"] textarea');
    await sleep(1200);
    const sent = (await stats(page)).sent, right = await fast(page);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#asf-launch');
    await sleep(500);
    await page.click('[data-side="left"] textarea');
    await sleep(400);
    const leftAfter = await fast(page);
    check('compare mode, switching boxes while a send goes out: the sent text isn\'t kept as a draft', sent.length === 1 && sent[0] === 'left: Left Prompt' && right === 'Right Draft' && leftAfter === '', JSON.stringify({ sent, right, leftAfter }));
    await page.click('[data-side="right"] textarea');
    await sleep(300);
    await setFast(page, '');
    await sleep(600);
  });
  await step(async () => {
    await open(page, 'compare-fail');
    await page.evaluate(() => { window.blockSide = 'left'; });
    await page.click('[data-side="right"] textarea');
    await sleep(250);
    await page.keyboard.type('Right Draft');
    await sleep(500);
    await page.click('[data-side="left"] textarea');
    await sleep(250);
    await page.keyboard.type('Left Failed');
    await ctrlEnter(page);
    await sleep(200);
    await page.click('[data-side="right"] textarea');
    await sleep(6200); // Run never enables: 4 s, then the shortcut, then 1.5 s
    const right = await fast(page);
    await page.click('[data-side="left"] textarea');
    await sleep(300);
    const left = await fast(page);
    check('compare mode, a send that fails after you switched boxes: the text goes back to its own box', right === 'Right Draft' && left === 'Left Failed' && !(await stats(page)).sent.length, JSON.stringify({ right, left }));
    await setFast(page, '');
    await page.click('[data-side="right"] textarea');
    await sleep(300);
    await setFast(page, '');
    await sleep(600);
  });

  if (BROWSER === 'firefox') {
    // A flex column chat, and page.js from before 1.5.0 still in the page (the extension was updated in an open tab).
    await step(async () => {
      const t = await mockTab();
      await t.bringToFront();
      await t.evaluateOnNewDocument(() => { window[Symbol.for('aistudio-lag-fix.page')] = true; });
      await open(t, 'freeze-flex');
      await t.evaluate(() => { const sc = document.querySelector('ms-autoscroll-container'); sc.style.display = 'flex'; sc.style.flexDirection = 'column'; sc.scrollTop = sc.scrollHeight; });
      await sleep(1600);
      const st = await t.evaluate(() => {
        const off = [...document.querySelectorAll('ms-chat-turn[data-asf-off]')];
        return { off: off.length, kept: off.every((x) => Math.abs(x.getBoundingClientRect().height - parseFloat(x.style.getPropertyValue('--asf-h'))) < 0.5) };
      });
      check('Firefox: frozen turns keep their height in a flex column', st.off >= 10 && st.kept, JSON.stringify(st));
      const jump = await t.evaluate(() => {
        const x = document.querySelector('#turn-3');
        const wasOff = x.hasAttribute('data-asf-off');
        x.firstElementChild.scrollIntoView({ block: 'start' });
        return { wasOff, off: x.hasAttribute('data-asf-off'), h: Math.round(x.firstElementChild.getBoundingClientRect().height) };
      });
      check('Firefox: scrolling to a frozen turn thaws it, also with an older page.js in the page', jump.wasOff && !jump.off && jump.h > 20, JSON.stringify(jump));
      await t.close();
      await page.bringToFront();
    });
  }

  if (!ext) return;

  // ---- Chrome only: these need an extension page ----

  // Tabs that load together as the browser starts all get the same session id.
  await step(async () => {
    const ids = await ext.evaluate(async () => {
      await chrome.storage.session.remove('sess');
      return Promise.all([1, 2, 3].map(() => new Promise((r) => chrome.runtime.sendMessage({ asf: 'tabId' }, (x) => r(x && x.sess)))));
    });
    check('tabs asking together get one session id', ids.every((s) => s && s === ids[0]), JSON.stringify(ids));
  });

  // A new-chat tab closed and reopened (Ctrl+Shift+T) keeps its own id and draft.
  await step(async () => {
    const sess = await ext.evaluate(() => new Promise((r) => chrome.runtime.sendMessage({ asf: 'tabId' }, (x) => r(x.sess))));
    const clear = () => ext.evaluate(async () => { const all = await chrome.storage.local.get(null); await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('draft:/prompts/new_chat'))); });
    await clear();
    await ext.evaluate((sess) => chrome.storage.local.set({
      'draft:/prompts/new_chat#reopen1': { text: 'my own draft', at: Date.now() - 60000, tab: 999991, sess },
      'draft:/prompts/new_chat#closed2': { text: 'another tab\'s', at: Date.now(), tab: 999992, sess },
    }), sess);
    const t = await mockTab();
    await t.evaluateOnNewDocument((sess) => {
      if (!sessionStorage.getItem('asfTab')) { sessionStorage.setItem('asfTab', 'reopen1'); sessionStorage.setItem('asfTabOf', '999991'); sessionStorage.setItem('asfSessOf', sess); }
    }, sess);
    await t.goto('https://aistudio.google.com/prompts/new_chat', { waitUntil: 'load' });
    await t.waitForSelector('#asf-launch');
    await sleep(600);
    await altQ(t);
    await sleep(300);
    const r = { text: await fast(t), tab: await t.evaluate(() => sessionStorage.getItem('asfTab')) };
    check('a new-chat tab closed and reopened keeps its own id and draft', r.text === 'my own draft' && r.tab === 'reopen1', JSON.stringify(r));
    await t.close();
    await clear();
    await page.bringToFront();
  });

  // Text typed in AI Studio's box that happens to end the saved draft, just after the page loads.
  await step(async () => {
    await ext.evaluate(() => chrome.storage.local.set({ 'draft:/prompts/suffix': { text: 'Please summarize', at: Date.now() } }));
    await open(page, 'suffix');
    await setNative(page, 'summarize');
    await altQ(page);
    await sleep(300);
    const r = { fast: await fast(page), native: await native(page) };
    check('text typed in AI Studio\'s box that ends the saved draft is kept', r.fast === 'Please summarize\nsummarize' && r.native === '', JSON.stringify(r));
    await setFast(page, '');
    await sleep(600);
    await page.keyboard.press('Escape');
  });

  // The popup on a phone's screen.
  await step(async () => {
    const popup = await browser.newPage();
    await popup.setViewport({ width: 360, height: 740, isMobile: true, hasTouch: true });
    await popup.goto(ext.url());
    await sleep(300);
    const w = await popup.evaluate(() => ({ inner: innerWidth, scroll: document.documentElement.scrollWidth, meta: !!document.querySelector('meta[name="viewport"]') }));
    await popup.close();
    check('popup: fits a phone\'s screen', w.meta && w.inner === 360 && w.scroll <= 360, JSON.stringify(w));
    await page.bringToFront();
  });

  await ext.evaluate(async () => { const all = await chrome.storage.local.get(null); await chrome.storage.local.remove(Object.keys(all).filter((k) => /^draft:\/prompts\/(compare|suffix|repeat|hidden-run|tall-box)/.test(k))); });
}

// ---------------------------------------------------------------- restored tabs & multi-account URLs
// Simulates a restored / un-snoozed tab whose manifest content script was missed on
// browser restart, plus multi-account chat URLs (/u/<n>/prompts/...).
async function restoreSuite(page, ext, mockTab) {
  await page.bringToFront();

  // A tab where the content script isn't running (missed injection on browser restore /
  // tab wake-up): switching to it starts the extension automatically.
  await step(async () => {
    const t = await mockTab();
    await t.bringToFront();
    await open(t, 'restore-activate');
    // Cleanly tear down the running copy so the tab matches one that missed manifest injection.
    await t.evaluate(() => {
      document.documentElement.setAttribute('data-asf-gen', 'external-teardown');
      document.dispatchEvent(new Event('asf-takeover'));
      document.documentElement.removeAttribute('data-asf-gen');
    });
    await sleep(200);
    const gone = await t.evaluate(() => !document.querySelector('#asf-launch'));
    await page.bringToFront();
    await sleep(150);
    await t.bringToFront();
    const back = !!(await t.waitForSelector('#asf-launch', { timeout: 2500 }).catch(() => null));
    let opened = false, launchers = 0;
    if (back) {
      await t.click('ms-prompt-input-wrapper textarea');
      await sleep(250);
      opened = await isOpen(t);
      launchers = await t.evaluate(() => document.querySelectorAll('#asf-launch').length);
    }
    check('restored tab missing the content script: switching to it starts the extension and the box opens',
      gone && back && opened && launchers === 1, JSON.stringify({ gone, back, opened, launchers }));
    await t.close();
    await page.bringToFront();
  });

  // Multi-account URL (/u/1/prompts/<id>): treated as a chat page.
  await step(async () => {
    await page.goto('https://aistudio.google.com/u/1/prompts/multi-acct', { waitUntil: 'load' });
    const hasLauncher = !!(await page.waitForSelector('#asf-launch:not([hidden])', { timeout: 2000 }).catch(() => null));
    await page.click('ms-prompt-input-wrapper textarea');
    await sleep(250);
    const opened = await isOpen(page);
    check('multi-account chat URL (/u/1/prompts/...): ✎ appears and clicking the prompt opens the fast box',
      hasLauncher && opened, JSON.stringify({ hasLauncher, opened }));
    if (opened) await page.keyboard.press('Escape');
  });

  if (!ext) return;

  // Concurrent startIn calls on the same tab (e.g. startup + activation + popup) share one run.
  await step(async () => {
    const t = await mockTab();
    await t.goto('https://aistudio.google.com/prompts/concurrent-start', { waitUntil: 'load' });
    await t.waitForSelector('#asf-launch', { timeout: 6000 });
    await t.evaluate(() => {
      document.documentElement.setAttribute('data-asf-gen', 'external-teardown');
      document.dispatchEvent(new Event('asf-takeover'));
      document.documentElement.removeAttribute('data-asf-gen');
    });
    await sleep(150);
    const res = await ext.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'https://aistudio.google.com/prompts/concurrent-start' });
      const id = tabs[0] && tabs[0].id;
      if (!id) return null;
      return Promise.all([1, 2, 3].map(() => new Promise((r) => chrome.runtime.sendMessage({ asf: 'start', tabId: id }, (x) => r(x && x.result)))));
    });
    await sleep(300);
    const launchers = await t.evaluate(() => document.querySelectorAll('#asf-launch').length);
    check('concurrent start requests on one tab start a single copy',
      Array.isArray(res) && res.every((x) => x === 'started' || x === 'running') && launchers === 1, JSON.stringify({ res, launchers }));
    await t.close();
    await page.bringToFront();
  });
}

// The extension reloaded or updated while AI Studio is open (Chrome only: it needs an
// extension page). Chrome doesn't start content scripts in open tabs by itself.
async function reloadSuite(page, extId) {
  await page.bringToFront();
  await open(page, 'reload-me');
  await altQ(page);
  await sleep(300);
  await page.keyboard.type('typed before');
  await sleep(700); // saved as the draft
  await page.keyboard.type(' the reload'); // not saved yet
  const gen0 = await page.evaluate(() => document.documentElement.getAttribute('data-asf-gen'));
  // As the Reload button on the extensions page does. (chrome.runtime.reload() doesn't
  // bring back an extension loaded from the command line, and without developer mode
  // Chrome for Testing turns a reloaded unpacked extension off.)
  const mgr = await browser.newPage();
  await mgr.goto('chrome://extensions');
  await sleep(300);
  await mgr.evaluate(() => new Promise((r) => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, r)));
  await mgr.evaluate((id) => new Promise((r) => chrome.developerPrivate.reload(id, { failQuietly: true }, r)), extId);
  await mgr.close();
  await sleep(3000);
  await page.bringToFront();
  const st = await page.evaluate(() => ({
    gen: document.documentElement.getAttribute('data-asf-gen'),
    launchers: document.querySelectorAll('#asf-launch').length,
    cv: getComputedStyle(document.querySelector('ms-chat-turn')).contentVisibility,
  }));
  await altQ(page);
  await sleep(400);
  const text = await isOpen(page) ? await fast(page) : null;
  const roots = await page.evaluate(() => document.querySelectorAll('#asf-root').length);
  check('the extension reloaded with AI Studio open: it starts again in the tab at once, with the unsent text, once',
    st.gen && st.gen !== gen0 && st.launchers === 1 && roots === 1 && st.cv === 'auto' && text === 'typed before the reload', JSON.stringify({ gen0, ...st, roots, text }));
}

// ---------------------------------------------------------------- tests
let exitCode = 0;
try {
  const extId = BROWSER === 'firefox' ? await browser.installExtension(EXT) : await chromeExtensionId();
  check('extension loads', !!extId, extId);

  // A tab that serves the mock AI Studio and records errors.
  const mockTab = async () => {
    const t = await browser.newPage();
    const noteError = (e) => { errors.push(e); if (process.env.VERBOSE && !/__bidi_args/.test(e)) console.log(`      (page error: ${e.slice(0, 200)})`); };
    t.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') noteError(m.text()); });
    t.on('pageerror', (e) => noteError(String(e)));
    await t.setRequestInterception(true);
    t.on('request', (req) => {
      const url = req.url();
      if (!url.startsWith('https://aistudio.google.com/')) return req.continue();
      const variant = ['side', 'chips', 'renamed', 'tinted', 'oklch', 'centered', 'minimap', 'compare', 'library',
        'sysinstr', 'clipcard', 'spacer', 'contentbox', 'clearborder', 'noprompt'].find((v) => url.includes(v)) || 'real';
      req.respond({ status: 200, contentType: 'text/html', headers: { 'content-security-policy': CSP }, body: mockPage(variant) });
    });
    return t;
  };
  const page = await mockTab();

  if (!ONLY) { // the whole run; ONLY=fixes skips to the checks for the 1.4.0 audit's fixes
  // ---- Page performance CSS ----
  await open(page, 'real');
  const cv = await page.evaluate(() => [document.documentElement.hasAttribute('data-asf-cv-off'), getComputedStyle(document.querySelector('ms-chat-turn')).contentVisibility]);
  check('off-screen turns skip rendering by default', !cv[0] && cv[1] === 'auto', JSON.stringify(cv));
  await shot(page, '1-native', { x: 0, y: 600, width: 1280, height: 260 });

  // ---- Opening and matching AI Studio's box ----
  await page.click('ms-prompt-input-wrapper textarea');
  await sleep(250);
  let g = await geom(page);
  await shot(page, '2-fast-box');
  check('clicking AI Studio\'s box opens the fast box', g.open);
  check('covers exactly the text area', near(g.root.left, g.card.left) && near(g.root.width, g.card.width) && near(g.root.top, g.card.top) && near(g.root.bottom, g.nat.bottom), JSON.stringify({ root: g.root, card: g.card }));
  check('AI Studio\'s toolbar stays visible', g.hit.plus === 'native' && g.hit.tools === 'native' && g.hit.mic === 'native' && ['native', 'asf-catch'].includes(g.hit.run), JSON.stringify(g.hit));
  check('text starts where AI Studio\'s text starts', near(g.textLeft[0], g.textLeft[1], 2) && near(g.textTop[0], g.textTop[1], 2), JSON.stringify([g.textLeft, g.textTop]));
  check('same font, color and background', g.font[0] === g.font[1] && g.color[0] === g.color[1] && g.bg[0] === g.bg[1], JSON.stringify([g.font, g.color, g.bg]));
  check('same top corners and border, no bottom border', g.radius[0] === g.radius[1] && g.borderTop[0] === g.borderTop[1] && g.borderBottom === 'none', JSON.stringify([g.radius, g.borderTop, g.borderBottom]));
  check('placeholder says it is the fast compose box, without emoji', g.placeholder.startsWith('Fast compose') && g.placeholder.includes(NATIVE_PLACEHOLDER) && !/\p{Extended_Pictographic}/u.test(g.placeholder), g.placeholder);

  if (BROWSER === 'chrome') {
    const ph = await page.evaluate(() => getComputedStyle(document.querySelector('ms-prompt-input-wrapper textarea'), '::placeholder').color);
    check('AI Studio\'s own placeholder is hidden under the fast box', ph === 'rgba(0, 0, 0, 0)', ph);
  }

  await page.click('#plus');
  await page.click('#tools');
  const tb = await stats(page);
  check('+ and Tools still work while it\'s open', tb.plus === 1 && tb.tools === 1, JSON.stringify([tb.plus, tb.tools]));

  // ---- Typing ----
  await page.click('#asf-root');
  await page.keyboard.type('Hello from the fast box', { delay: 5 });
  let st = await stats(page);
  check('AI Studio sees no key or input events while typing', st.pageKeydowns === 0 && st.inputEvents === 0, JSON.stringify(st));
  for (let i = 2; i <= 11; i++) { await shiftEnter(page); await page.keyboard.type(`line ${i}`); }
  await sleep(250);
  g = await geom(page);
  await shot(page, '3-grown', { x: 0, y: 380, width: 1280, height: 480 });
  check('grows upward; bottom stays on the text area', near(g.root.bottom, g.nat.bottom) && g.root.top < g.card.top - 100 && near(g.root.width, g.card.width), JSON.stringify({ top: g.root.top, cardTop: g.card.top }));
  check('toolbar still visible while grown', g.hit.plus === 'native' && g.hit.tools === 'native', JSON.stringify(g.hit));
  check('AI Studio\'s Run is wired to the fast box', g.hit.run === 'asf-catch', g.hit.run);

  // Deleting text shrinks the box again (full re-measure after non-insert edits).
  const grownH = g.root.height;
  for (let i = 0; i < 25; i++) await page.keyboard.press('Backspace');
  await sleep(250);
  g = await geom(page);
  check('deleting lines shrinks the box', g.root.height < grownH - 50, JSON.stringify({ before: grownH, after: g.root.height }));
  for (let i = 9; i <= 11; i++) { await shiftEnter(page); await page.keyboard.type(`line ${i}`); }

  // ---- Sending ----
  await sleep(150);
  g = await geom(page);
  await page.mouse.click(g.run.cx, g.run.cy);
  await sleep(900);
  st = await stats(page);
  g = await geom(page);
  check('AI Studio\'s Run button sends the fast box\'s text', st.sent.length === 1 && st.sent[0].startsWith('Hello from the fast box\nline 2') && st.sent[0].endsWith('line 11'), JSON.stringify(st.sent).slice(0, 120));
  check('box shrinks back and clears after sending', near(g.root.top, g.card.top) && (await fast(page)) === '', JSON.stringify({ top: g.root.top, cardTop: g.card.top }));

  await page.click('#asf-root');
  await page.keyboard.type('via ctrl enter');
  await ctrlEnter(page);
  await sleep(900);
  check('Ctrl+Enter sends', (await stats(page)).sent[1] === 'via ctrl enter');

  // ---- Keyboard ----
  // AltGr is Ctrl+Alt on Windows; AltGr+Q types "@" on German keyboards.
  await page.click('#asf-root');
  await page.keyboard.down('Control'); await page.keyboard.down('Alt'); await page.keyboard.press('KeyQ');
  await page.keyboard.up('Alt'); await page.keyboard.up('Control');
  await sleep(100);
  check('AltGr+Q ("@" on German keyboards) leaves the box open', (await geom(page)).open);
  await altQ(page);
  await sleep(150);
  const closedByAltQ = !(await geom(page)).open;
  await altQ(page);
  await sleep(300);
  check('Alt+Q in the box closes it, and Alt+Q opens it again', closedByAltQ && (await geom(page)).open, JSON.stringify({ closedByAltQ }));
  await page.click('#asf-root');
  await page.keyboard.press('Tab');
  const tab1 = await page.evaluate(() => document.activeElement && document.activeElement.className);
  await page.keyboard.press('Tab');
  const tabTo = await page.evaluate(() => document.activeElement && document.activeElement.id);
  check('Tab moves on to the box\'s ⋯ button, then AI Studio\'s toolbar', tab1 === 'asf-more' && tabTo === 'plus', JSON.stringify([tab1, tabTo]));

  // ---- Select-all + replace shrinks too ----
  await page.click('#asf-root');
  for (let i = 0; i < 8; i++) { await page.keyboard.type(`row ${i}`); await shiftEnter(page); }
  await sleep(200);
  const tallH = (await geom(page)).root.height;
  await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
  await page.keyboard.type('x');
  await sleep(250);
  g = await geom(page);
  check('replacing a selection shrinks the box', g.root.height < tallH - 50 && near(g.root.top, g.card.top), JSON.stringify({ before: tallH, after: g.root.height }));
  await page.keyboard.press('Backspace');

  // ---- Text AI Studio puts in its own box (e.g. dictation) ----
  await page.evaluate(() => { document.querySelector('ms-prompt-input-wrapper textarea').value = 'dictated words'; });
  await sleep(2300); // taken once it has stopped changing for a moment (upkeep runs every second)
  check('text put in AI Studio\'s box moves into the fast box', (await fast(page)) === 'dictated words' && (await native(page)) === '', JSON.stringify([await fast(page), await native(page)]));

  // ---- Files dragged or pasted onto the box go to AI Studio ----
  const files = await page.evaluate(() => {
    const fta = document.querySelector('#asf-frame').contentDocument.querySelector('textarea');
    const root = document.querySelector('#asf-root');
    const withFile = (name) => { const dt = new DataTransfer(); dt.items.add(new File(['x'], name, { type: 'image/png' })); return dt; };
    fta.dispatchEvent(new DragEvent('dragover', { dataTransfer: withFile('a.png'), bubbles: true, cancelable: true }));
    const through = root.hasAttribute('data-drag-through');
    const drop = new DragEvent('drop', { dataTransfer: withFile('a.png'), bubbles: true, cancelable: true });
    fta.dispatchEvent(drop);
    const after = root.hasAttribute('data-drag-through');
    // A drag cancelled with Esc: the box takes the pointer back at once, not 1.5 s later.
    fta.dispatchEvent(new DragEvent('dragover', { dataTransfer: withFile('c.png'), bubbles: true, cancelable: true }));
    const again = root.hasAttribute('data-drag-through');
    window.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
    const cancelled = root.hasAttribute('data-drag-through');
    // (Firefox gives made-up paste events an empty clipboard, so this part only runs for real in Chrome.)
    const paste = new ClipboardEvent('paste', { clipboardData: withFile('b.png'), bubbles: true, cancelable: true });
    fta.dispatchEvent(paste);
    const pasted = stats.pasted;
    stats.pasted = undefined;
    // Cells copied from a spreadsheet: text, plus a picture of the cells. The text is what's meant.
    const cells = withFile('cells.png');
    cells.setData('text/plain', 'a\tb\nc\td');
    cells.setData('text/html', '<table><tr><td>a</td><td>b</td></tr></table>');
    const cellPaste = new ClipboardEvent('paste', { clipboardData: cells, bubbles: true, cancelable: true });
    fta.dispatchEvent(cellPaste);
    return { through, after, again, cancelled, prevented: drop.defaultPrevented, dropped: stats.dropped, pasted, pastePrevented: paste.defaultPrevented,
      cellsPrevented: cellPaste.defaultPrevented, cellsForwarded: stats.pasted, value: fta.value };
  });
  check('a file dragged over the box: the box lets it through to AI Studio', files.through && !files.after, JSON.stringify(files));
  check('a file dropped on the box goes to AI Studio; the editor and its text survive', files.prevented && JSON.stringify(files.dropped) === '["a.png"]' && files.value === 'dictated words', JSON.stringify(files));
  check('a cancelled file drag gives the box the pointer back at once', files.again && !files.cancelled, JSON.stringify(files));
  if (BROWSER === 'chrome') {
    check('a file pasted into the box goes to AI Studio, and nothing is pasted in the box', JSON.stringify(files.pasted) === '["b.png"]' && files.pastePrevented, JSON.stringify(files));
    check('spreadsheet cells pasted (text plus a picture of them): the text is pasted, the picture isn\'t attached', !files.cellsPrevented && files.cellsForwarded === undefined, JSON.stringify(files));
  }

  // ---- Model still responding ----
  await page.evaluate(() => setBusy(true));
  await page.click('#asf-root');
  await ctrlEnter(page);
  await sleep(500);
  st = await stats(page);
  check('while the model responds: keeps text, never presses Stop', !st.stopped && (await native(page)) === '' && (await fast(page)) === 'dictated words' && /still responding/.test(await toast(page)), JSON.stringify({ stopped: st.stopped, toast: await toast(page) }));
  g = await geom(page);
  await page.mouse.click(g.run.cx, g.run.cy);
  await sleep(300);
  check('clicking Stop stops the model while the fast box has text', (await stats(page)).stopped && (await fast(page)) === 'dictated words', JSON.stringify({ stopped: (await stats(page)).stopped, fast: await fast(page) }));
  await page.evaluate(() => { setBusy(false); delete window.stats.stopped; });

  // ---- Run never becomes clickable: the text must not vanish ----
  await page.evaluate(() => { window.lockRun = true; });
  await page.click('#asf-root');
  await ctrlEnter(page);
  await sleep(1000);
  // Mid-send, "Switch to AI Studio's box" would add to the text being sent: it waits.
  await page.evaluate(() => { document.querySelector('#asf-root .asf-more').click(); document.querySelector('#asf-menu .asf-item').click(); });
  const midSend = { toast: await toast(page), native: await native(page), open: await isOpen(page) };
  check('"Switch to AI Studio\'s box" while sending: refused, AI Studio\'s box holds only the text being sent', /Sending/.test(midSend.toast || '') && midSend.native === 'dictated words' && midSend.open, JSON.stringify(midSend));
  await sleep(5300); // 4 s waiting for Run, the shortcut, then 1.5 s to see whether it sent
  check('if Run can\'t be pressed, the text comes back to the box', (await fast(page)) === 'dictated words' && (await native(page)) === '' && /Couldn't press Run/.test(await toast(page) || ''), JSON.stringify({ fast: await fast(page), native: await native(page), toast: await toast(page) }));
  await page.evaluate(() => { window.lockRun = false; });

  // ---- ⋯ menu ----
  g = await geom(page);
  await page.mouse.move(g.root.cx, g.root.cy);
  await sleep(250);
  await page.click('#asf-root .asf-more');
  await sleep(150);
  await shot(page, '4-menu', { x: 0, y: 560, width: 1280, height: 300 });
  const items = await page.$$eval('#asf-menu .asf-item', (b) => b.map((x) => x.textContent));
  check('⋯ menu opens', items.length === 3, JSON.stringify(items));
  await page.keyboard.press('Escape');

  // ---- Resize by dragging; persists; double-click resets ----
  g = await geom(page);
  const gx = g.root.cx, gy = g.root.top + 2;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(gx, gy - i * 20);
  await page.mouse.up();
  await sleep(400);
  const dragged = await geom(page);
  check('dragging the top edge resizes', near(dragged.root.height, g.root.height + 120, 3) && near(dragged.root.bottom, g.root.bottom), JSON.stringify([g.root.height, dragged.root.height]));

  // Esc, reload, Alt+Q: draft and size are restored.
  await page.click('#asf-root');
  await page.keyboard.press('Escape');
  await sleep(700);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#asf-launch');
  await altQ(page);
  await sleep(300);
  g = await geom(page);
  check('Alt+Q opens it; draft survives a reload', g.open && (await fast(page)) === 'dictated words', JSON.stringify(await fast(page)));
  check('dragged size survives a reload', near(g.root.height, dragged.root.height, 3), JSON.stringify([dragged.root.height, g.root.height]));
  await page.mouse.click(g.root.cx, g.root.top + 2, { count: 2, delay: 30 });
  await sleep(400);
  g = await geom(page);
  check('double-clicking the edge resets the size', near(g.root.top, g.card.top) && near(g.root.bottom, g.nat.bottom), JSON.stringify([g.root.top, g.card.top]));

  // ---- AI Studio auto-focuses its own box, then you type ----
  await page.keyboard.press('Escape');
  await sleep(150);
  await page.evaluate(() => { window.stats.pageKeydowns = 0; document.querySelector('ms-prompt-input-wrapper textarea').focus(); });
  await page.keyboard.type(' and more', { delay: 10 });
  await sleep(150);
  check('typing in an auto-focused AI Studio box goes to the fast box', (await fast(page)) === 'dictated words and more' && (await native(page)) === '' && (await stats(page)).pageKeydowns === 0, JSON.stringify([await fast(page), await native(page), (await stats(page)).pageKeydowns]));

  // ---- Pasting into an auto-focused AI Studio box (Chrome: see the note on made-up pastes above) ----
  await page.keyboard.press('Escape');
  await sleep(150);
  if (BROWSER === 'chrome') {
  const pasted = await page.evaluate(() => {
    const nat = document.querySelector('ms-prompt-input-wrapper textarea');
    nat.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', ' pasted');
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    nat.dispatchEvent(ev);
    return { prevented: ev.defaultPrevented, native: nat.value };
  });
  await sleep(150);
  check('pasting into an auto-focused AI Studio box goes to the fast box', pasted.prevented && pasted.native === '' && (await fast(page)) === 'dictated words and more pasted', JSON.stringify({ ...pasted, fast: await fast(page) }));
  }

  // ---- "Switch to AI Studio's box" when that box already has text ----
  const beforeSwitch = await page.evaluate(() => document.querySelector('#asf-frame').contentDocument.querySelector('textarea').value);
  await setNative(page, 'native first');
  await page.evaluate(() => { document.querySelector('#asf-root .asf-more').click(); document.querySelector('#asf-menu .asf-item').click(); });
  await sleep(200);
  check('"Switch to AI Studio\'s box" adds to text already there', (await native(page)) === 'native first\n' + beforeSwitch && (await fast(page)) === '', JSON.stringify([await native(page), await fast(page)]));
  await altQ(page); // back to the fast box, taking the text along
  await sleep(300);
  check('Alt+Q brings it back, with the text', (await geom(page)).open && (await fast(page)) === 'native first\n' + beforeSwitch, JSON.stringify(await fast(page)));

  // ---- Settings popup (Chrome only: Firefox automation can't open extension pages) ----
  if (BROWSER === 'chrome') {
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await sleep(300);
    await shot(popup, '5-popup');
    const set = (id, v) => popup.evaluate((id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }, id, v);
    const toggle = (id) => popup.evaluate((id) => { const e = document.getElementById(id); e.click(); }, id);

    // A long line, so a narrower box has to wrap it onto more lines.
    await page.bringToFront();
    await page.click('#asf-root');
    await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
    await page.keyboard.type('wrap '.repeat(90));
    await sleep(250);
    const wideH = (await geom(page)).root.height;
    await popup.bringToFront();
    await set('boxWidth', 60);
    await sleep(300);
    await page.bringToFront();
    await sleep(400);
    g = await geom(page);
    check('popup: a narrower box re-wraps and grows at once', g.root.height > wideH + 10, JSON.stringify([wideH, g.root.height]));
    await popup.bringToFront();
    await set('boxWidth', 80);
    await set('boxFont', 20);
    await sleep(300);
    await page.bringToFront();
    await sleep(400);
    g = await geom(page);
    check('popup: width 80%, centered; text 20px', near(g.root.width, g.card.width * 0.8, 2) && near(g.root.cx, g.card.cx, 2) && g.font[0].startsWith('20px'), JSON.stringify([g.root.width, g.card.width, g.font[0]]));
    await popup.bringToFront();
    await popup.click('#resetSize');
    await sleep(300);
    await page.bringToFront();
    await sleep(400);
    g = await geom(page);
    check('popup: Reset size', near(g.root.width, g.card.width) && g.font[0] === g.font[1], JSON.stringify([g.root.width, g.font]));

    await popup.bringToFront();
    await toggle('enterSends');
    await sleep(300);
    await page.bringToFront();
    await page.click('#asf-root');
    await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
    await page.keyboard.type('enter sends');
    await page.keyboard.press('Enter');
    await sleep(900);
    const sentNow = (await stats(page)).sent;
    check('popup: "Enter sends"', sentNow[sentNow.length - 1] === 'enter sends', JSON.stringify(sentNow));
    await popup.bringToFront();
    await toggle('enterSends');

    await popup.bringToFront();
    await toggle('hideOld');
    await sleep(300);
    await page.bringToFront();
    await sleep(1500);
    const hidden = { ...(await turnState(page)), pill: await pillText(page) };
    check('popup: Hide older turns keeps the last 12', hidden.shown === 12 && !!hidden.pill, JSON.stringify(hidden));
    await popup.bringToFront();
    await toggle('hideOld');
    await sleep(300);
    await page.bringToFront();
    await sleep(1500);
    const unhidden = await turnState(page);
    check('popup: turning it off shows all turns again', unhidden.shown === 40 && unhidden.marked === 0, JSON.stringify(unhidden));

    await popup.bringToFront();
    await toggle('skipOffscreen');
    await sleep(300);
    const cvOff = await page.evaluate(() => [document.documentElement.hasAttribute('data-asf-cv-off'), getComputedStyle(document.querySelector('ms-chat-turn')).contentVisibility]);
    check('popup: off-screen skipping can be turned off', cvOff[0] && cvOff[1] === 'visible', JSON.stringify(cvOff));
    await toggle('skipOffscreen');

    const countTokens = () => page.evaluate(() => fetch('/$rpc/MakerSuiteService/CountTokens', { method: 'POST' }).then(() => 'sent', () => 'blocked'));
    await toggle('blockCount');
    await sleep(300);
    const rulesets = await popup.evaluate(() => new Promise((r) => chrome.declarativeNetRequest.getEnabledRulesets(r)));
    const kept = await popup.evaluate(() => new Promise((r) => chrome.storage.sync.get('blockCount', (s) => r(s.blockCount))));
    const blocked = await countTokens();
    check('popup: token-count blocking blocks CountTokens, and the choice is kept', rulesets.includes('block_counttokens') && kept === true && blocked === 'blocked', JSON.stringify({ rulesets, kept, blocked }));
    await toggle('blockCount');
    await sleep(300);
    check('popup: turning blocking off lets CountTokens through', (await countTokens()) === 'sent');
    await popup.close();
    await page.bringToFront();
  }

  if (BROWSER === 'chrome') {
    const ext = await browser.newPage();
    await ext.goto(`chrome-extension://${extId}/popup.html`);
    await ext.evaluate(() => chrome.storage.sync.set({ hideOld: true }));
    await hiddenTurnsSuite(page, ext);
    await ext.close();
    await page.bringToFront();
  }

  // ---- Run beside the text ----
  await open(page, 'side');
  await page.click('ms-prompt-input-wrapper textarea');
  await sleep(250);
  g = await geom(page);
  await shot(page, '6-side', { x: 0, y: 660, width: 1280, height: 200 });
  check('side layout: stops before the Run button', g.root.right <= g.run.left + 0.5 && g.hit.run === 'native', JSON.stringify([g.root.right, g.run.left, g.hit.run]));
  const corner = await page.evaluate(() => { const r = getComputedStyle(document.querySelector('#asf-root')), c = getComputedStyle(document.querySelector('ms-prompt-input-wrapper')); return [r.borderBottomLeftRadius, c.borderBottomLeftRadius, r.borderBottomStyle]; });
  check('side layout: reaches the card\'s rounded bottom corner, no notch', near(g.root.bottom, g.card.bottom) && corner[0] === corner[1] && corner[2] === 'solid', JSON.stringify([g.root.bottom, g.card.bottom, corner]));
  await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
  await page.keyboard.type('side run');
  await sleep(200);
  g = await geom(page);
  await page.mouse.click(g.run.cx, g.run.cy);
  await sleep(900);
  check('side layout: Run sends', (await stats(page)).sent[0] === 'side run', JSON.stringify((await stats(page)).sent));

  // ---- Attachment chip above the text ----
  await open(page, 'chips');
  await page.click('ms-prompt-input-wrapper textarea');
  await sleep(250);
  g = await geom(page);
  await shot(page, '7-chips', { x: 0, y: 600, width: 1280, height: 260 });
  check('chip layout: the attachment chip stays visible', g.root.top >= g.chip.bottom - 0.5, JSON.stringify([g.root.top, g.chip.bottom]));
  const chipH0 = g.root.height, cardH0 = g.card.height;
  await page.keyboard.type('line\n'.repeat(7) + 'line');
  await sleep(600);
  g = await geom(page);
  const tabShown = await page.evaluate(() => !!document.querySelector('#asf-chiptab:not([hidden])'));
  check('chip layout: as the text grows, AI Studio\'s card grows and the chip moves up, still visible', g.root.height > chipH0 + 100 && g.card.height > cardH0 + 100 && g.root.top >= g.chip.bottom - 0.5 && !tabShown,
    JSON.stringify({ h: [chipH0, g.root.height], card: [cardH0, g.card.height], top: g.root.top, chip: g.chip.bottom, tabShown }));
  await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await sleep(600);
  g = await geom(page);
  const minH = await page.evaluate(() => document.querySelector('ms-prompt-input-wrapper textarea').style.minHeight);
  check('chip layout: with the text gone, the card is back to its own size', near(g.card.height, cardH0) && minH === '', JSON.stringify([cardH0, g.card.height, minH]));

  await page.keyboard.press('Escape');
  await sleep(150);
  check('Esc hides the fast box', !(await geom(page)).open);

  // ---- ✎ stays clear of clickable things at the right edge ----
  const launcherAt = () => page.evaluate(() => {
    const l = document.querySelector('#asf-launch').getBoundingClientRect(), m = document.querySelector('.minimap');
    const mr = m && m.getBoundingClientRect();
    const top = document.elementFromPoint(l.left + l.width / 2, l.top + l.height / 2);
    return { right: innerWidth - l.right, onTop: top && top.id === 'asf-launch',
      overlaps: !!mr && l.left < mr.right && l.right > mr.left && l.top < mr.bottom && l.bottom > mr.top };
  });
  await open(page, 'real');
  await sleep(1200);
  let la = await launcherAt();
  check('✎ sits at the right edge when nothing is there', near(la.right, 10) && la.onTop, JSON.stringify(la));
  await open(page, 'minimap');
  await sleep(1200);
  la = await launcherAt();
  check('✎ moves out of the way of a minimap at the right edge', !la.overlaps && la.onTop, JSON.stringify(la));

  // ---- Compare mode: two prompt boxes; the fast box covers the one you click ----
  await open(page, 'compare');
  const cmp = (side) => page.evaluate((side) => {
    const r = document.querySelector('#asf-root').getBoundingClientRect(), c = document.querySelector(`[data-side="${side}"]`).getBoundingClientRect();
    return { open: !document.querySelector('#asf-root').hidden, root: [r.left, r.right], card: [c.left, c.right] };
  }, side);
  await page.click('[data-side="right"] textarea');
  await sleep(300);
  const onRight = await cmp('right');
  await page.keyboard.type('to the right');
  await ctrlEnter(page);
  await sleep(900);
  check('compare mode: clicking the right box covers the right box, and sends there', onRight.open && near(onRight.root[0], onRight.card[0]) && near(onRight.root[1], onRight.card[1])
    && JSON.stringify((await stats(page)).sent) === '["right: to the right"]', JSON.stringify({ onRight, sent: (await stats(page)).sent }));
  await page.click('[data-side="left"] textarea');
  await sleep(300);
  const onLeft = await cmp('left');
  check('compare mode: clicking the left box moves the fast box there', onLeft.open && near(onLeft.root[0], onLeft.card[0]) && near(onLeft.root[1], onLeft.card[1]), JSON.stringify(onLeft));

  // ---- Semi-transparent input card: the box must still be opaque ----
  await open(page, 'tinted');
  await page.click('ms-prompt-input-wrapper textarea');
  await sleep(250);
  g = await geom(page);
  // rgba(255,255,255,.06) over the body's rgb(27,27,27) looks like rgb(41,41,41).
  check('semi-transparent card: the fast box is opaque, in the color you see', g.open && g.bg[0] === 'rgb(41, 41, 41)', g.bg[0]);

  // Dictation writes in bursts and may rewrite the whole utterance.
  await setNative(page, 'hello'); await sleep(300);
  await setNative(page, 'hello world'); await sleep(300);
  await setNative(page, 'hello world how'); await sleep(2300);
  const d1 = await fast(page);
  await setNative(page, 'hello world how are you'); await sleep(2300);
  const d2 = await fast(page);
  check('dictation: taken once it pauses, never split or repeated', d1 === 'hello world how' && d2 === 'hello world how are you' && (await native(page)) === '', JSON.stringify([d1, d2]));

  // Light/dark switch while the box is open.
  await page.evaluate(() => document.body.classList.add('light'));
  await sleep(1300);
  const lit = await page.evaluate(() => [getComputedStyle(document.querySelector('#asf-root')).backgroundColor,
    getComputedStyle(document.querySelector('#asf-frame').contentDocument.querySelector('textarea')).color]);
  check('switching to a light theme recolors the open box', lit[0] === 'rgb(244, 244, 244)' && lit[1] === 'rgb(17, 17, 17)', JSON.stringify(lit));

  // ---- oklch() colors ----
  await open(page, 'oklch');
  await page.click('ms-prompt-input-wrapper textarea');
  await sleep(250);
  g = await geom(page);
  // oklch(0.3 0 0) is rgb(46, 46, 46).
  check('oklch() card: the fast box gets the same color', g.open && g.bg[0] === 'rgb(46, 46, 46)', g.bg[0]);

  // ---- The card moves sideways without changing size (a sidebar opens) ----
  await open(page, 'centered');
  await page.click('ms-prompt-input-wrapper textarea');
  await sleep(250);
  await page.evaluate(() => { document.querySelector('app-root').style.paddingLeft = '200px'; });
  await sleep(200); // well under the 1 s upkeep
  g = await geom(page);
  check('the box follows the card when a sidebar moves it', near(g.root.left, g.card.left) && near(g.root.width, g.card.width), JSON.stringify([g.root.left, g.card.left]));

  // ---- AI Studio after a redesign, in another language ----
  await open(page, 'renamed');
  await sleep(1500); // the 1 s upkeep finds the turns by layout
  const fb = await page.evaluate(() => {
    const all = [...document.querySelectorAll('ms-chat-message')];
    return { marked: all.filter((t) => t.hasAttribute('data-asf-turn')).length, cv: getComputedStyle(all[0]).contentVisibility, stray: document.querySelectorAll('[data-asf-turn]:not(ms-chat-message)').length };
  });
  check('renamed turns: found by layout and skip rendering', fb.marked === 40 && fb.cv === 'auto' && fb.stray === 0, JSON.stringify(fb));
  await page.click('ms-prompt-input-wrapper textarea');
  await sleep(250);
  g = await geom(page);
  check('renamed page: counts as a long chat; clicking the box opens the fast box', g.open);
  await page.keyboard.type('hallo');
  await sleep(200);
  await page.mouse.click(g.run.cx, g.run.cy);
  await sleep(900);
  check('renamed page: Run found without English labels, and sends', (await stats(page)).sent[0] === 'hallo', JSON.stringify((await stats(page)).sent));
  await page.click('#asf-root');
  await page.keyboard.type('zweite');
  await page.evaluate(() => setBusy(true));
  await ctrlEnter(page);
  await sleep(500);
  st = await stats(page);
  check('renamed page: "Anhalten" is recognized as Stop; text kept, Stop not pressed', !st.stopped && (await fast(page)) === 'zweite' && (await native(page)) === '' && /still responding/.test(await toast(page)), JSON.stringify({ stopped: st.stopped, fast: await fast(page), toast: await toast(page) }));
  await page.evaluate(() => setBusy(false));
  await page.keyboard.press('Escape');

  // ---- Drafts stay with their own chat ----
  await open(page, 'chatA');
  await altQ(page);
  await sleep(300);
  await page.keyboard.type('draft A');
  await sleep(700);
  await nav(page, '/prompts/chatB');
  await sleep(1400);
  const b1 = await fast(page);
  await page.click('#asf-root');
  await page.keyboard.type('draft B');
  await sleep(700);
  await nav(page, '/prompts/chatA');
  await sleep(1400);
  const a2 = await fast(page);
  await nav(page, '/prompts/chatB');
  await sleep(1400);
  const b2 = await fast(page);
  check('switching chats: each chat keeps its own draft', b1 === '' && a2 === 'draft A' && b2 === 'draft B', JSON.stringify([b1, a2, b2]));
  await nav(page, '/prompts/chatA');
  await page.keyboard.type('x'); // at once, before the switch could have been noticed
  await sleep(800);
  const a3 = await fast(page);
  await nav(page, '/prompts/chatB');
  await sleep(800);
  const b3 = await fast(page);
  // "draft Ax" if the switch was seen before the key (Navigation API), "draft A\nx" if the key came first.
  check('typing right after switching chats: lands in the new chat, keeps both drafts', /^draft A\n?x$/.test(a3) && b3 === 'draft B', JSON.stringify([a3, b3]));

  // Leaving the chats for another AI Studio page closes the box.
  await nav(page, '/library');
  await sleep(400);
  const away = await page.evaluate(() => ({ open: !document.querySelector('#asf-root').hidden, launcher: !document.querySelector('#asf-launch').hidden }));
  check('going to a page that isn\'t a chat closes the box and hides ✎', !away.open && !away.launcher, JSON.stringify(away));

  // ---- A new chat gets its URL after the first send: text typed meanwhile stays ----
  await open(page, 'new_chat');
  await altQ(page);
  await sleep(300);
  await page.keyboard.type('first');
  await ctrlEnter(page);
  await sleep(900);
  await page.keyboard.type('follow-up');
  await sleep(200);
  await nav(page, '/prompts/created1');
  await sleep(1400);
  check('new chat: text typed after the first send stays when the chat gets its URL', (await fast(page)) === 'follow-up', JSON.stringify(await fast(page)));

  // ---- Two tabs on a new chat each keep their own draft ----
  const typeIn = async (t, text) => { await t.bringToFront(); await altQ(t); await sleep(300); await t.keyboard.type(text); await sleep(700); };
  const tabA = await mockTab(), tabB = await mockTab();
  for (const t of [tabA, tabB]) { await t.goto('https://aistudio.google.com/prompts/new_chat', { waitUntil: 'load' }); await t.waitForSelector('#asf-launch'); }
  await typeIn(tabA, 'tab A text');
  await typeIn(tabB, 'tab B text');
  await tabA.bringToFront();
  await tabA.reload({ waitUntil: 'load' });
  await tabA.waitForSelector('#asf-launch');
  await altQ(tabA);
  await sleep(400);
  const afterReload = await fast(tabA);
  await tabB.close();
  await sleep(500);
  const tabC = await mockTab();
  await tabC.goto('https://aistudio.google.com/prompts/new_chat', { waitUntil: 'load' });
  await tabC.waitForSelector('#asf-launch');
  await altQ(tabC);
  await sleep(500);
  const adopted = await fast(tabC);
  check('two tabs on a new chat: each keeps its own draft, and a closed tab\'s draft goes to the next new chat', afterReload === 'tab A text' && adopted === 'tab B text', JSON.stringify([afterReload, adopted]));
  await tabA.close();
  await tabC.close();
  await page.bringToFront();

  // ---- A page that isn't a chat is left alone ----
  await page.goto('https://aistudio.google.com/library', { waitUntil: 'load' });
  await sleep(4000); // past the layout probe's 3 s interval
  const lib = await page.evaluate(() => ({ marked: document.querySelectorAll('[data-asf-turn]').length, launcher: !!document.querySelector('#asf-launch:not([hidden])') }));
  await altQ(page);
  await sleep(200);
  const libBox = await page.evaluate(() => !!document.querySelector('#asf-root:not([hidden])'));
  check('library page: no rows taken for chat turns, no ✎, no Alt+Q box', lib.marked === 0 && !lib.launcher && !libBox, JSON.stringify({ ...lib, libBox }));

  await freezeSuite(page);
  await touchSuite(mockTab);
  await page.bringToFront();
  if (BROWSER === 'firefox') await fixesSuite(page, null, mockTab); // before the copy that hides older turns
  } // !ONLY
  if (ONLY === 'fixes' && BROWSER === 'firefox') await fixesSuite(page, null, mockTab);

  // The fixes from the 1.6.0 bug hunt (both browsers; storage checks in Chrome).
  // Before the Firefox copy that hides older turns. ONLY=bughunt runs just these.
  if (!ONLY || ONLY === 'bughunt') {
    const ext = BROWSER === 'chrome' ? await browser.newPage() : null;
    if (ext) {
      await ext.goto(`chrome-extension://${extId}/popup.html`);
      await ext.evaluate(() => chrome.storage.sync.set({ hideOld: false }));
    }
    await bugHuntSuite(page, ext, mockTab);
    if (ext) await ext.close();
  }

  // Restored tabs and multi-account URLs (both browsers; concurrent start check in Chrome).
  if (!ONLY || ONLY === 'restore') {
    const ext = BROWSER === 'chrome' ? await browser.newPage() : null;
    if (ext) {
      await ext.goto(`chrome-extension://${extId}/popup.html`);
      await ext.evaluate(() => chrome.storage.sync.set({ hideOld: false }));
    }
    await restoreSuite(page, ext, mockTab);
    if (ext) await ext.close();
  }

  if (!ONLY) {

  // Firefox automation can't open extension pages to change a setting, so the
  // hidden-turns tests run on a copy of the build that hides older turns by default.
  if (BROWSER === 'firefox') {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'asf-test-'));
    fs.cpSync(EXT, copy, { recursive: true });
    const js = path.join(copy, 'content.js');
    const src = fs.readFileSync(js, 'utf8');
    if (!src.includes('hideOld: false,')) throw new Error('content.js DEFAULTS changed: update the Firefox hidden-turns setup');
    fs.writeFileSync(js, src.replace('hideOld: false,', 'hideOld: true,'));
    await browser.uninstallExtension(extId);
    await browser.installExtension(copy);
    await hiddenTurnsSuite(page, null);
    fs.rmSync(copy, { recursive: true, force: true });
  }

  } // !ONLY

  // The fixes from the 1.4.0 audit (Chrome; Firefox runs them above). Last, as they leave drafts behind.
  if (BROWSER === 'chrome' && (!ONLY || ONLY === 'fixes')) {
    const ext = await browser.newPage();
    await ext.goto(`chrome-extension://${extId}/popup.html`);
    await ext.evaluate(() => chrome.storage.sync.set({ hideOld: false }));
    await fixesSuite(page, ext, mockTab);
    await ext.close();
  }

  // Last: the extension reloads under the open tab.
  if (BROWSER === 'chrome' && (!ONLY || ONLY === 'fixes')) await reloadSuite(page, extId);

  // __bidi_args errors come from Puppeteer's own WebDriver BiDi plumbing in Firefox, not from the extension.
  // ERR_BLOCKED_BY_CLIENT: the CountTokens request the blocking test blocks on purpose.
  // In Firefox, any page.evaluateOnNewDocument logs 'Permission denied to access property "length"',
  // with or without the extension (Puppeteer's preload script).
  const relevant = errors.filter((e) => !/favicon|__bidi_args|ERR_BLOCKED_BY_CLIENT/i.test(e)
    && !(BROWSER === 'firefox' && /Permission denied to access property "length"/.test(e)));
  check('no console errors or CSP / Trusted Types violations', relevant.length === 0, relevant.join(' | '));
} catch (e) {
  check('test run finished', false, e.stack);
  if (errors.length) console.log('Console errors:', errors);
} finally {
  clearTimeout(watchdog);
  exitCode = report() ? 1 : 0;
  await browser.close().catch(() => {});
  process.exit(exitCode);
}
