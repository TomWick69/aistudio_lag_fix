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
const check = (name, ok, detail = '') => results.push({ ok: !!ok, name, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;
function report() {
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok || !r.detail ? '' : '   ' + String(r.detail).slice(0, 300)}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed (${BROWSER})`);
  return failed;
}
const watchdog = setTimeout(() => { console.log('TIMEOUT'); report(); process.exit(2); }, 180000);

// ---------------------------------------------------------------- browser
const launchOptions = BROWSER === 'firefox'
  ? {
      browser: 'firefox',
      executablePath: process.env.FIREFOX_PATH || undefined,
      extraPrefsFirefox: { 'extensions.webextensions.uuids': JSON.stringify({ 'aistudio-lag-fix@local': FIREFOX_UUID }) },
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
const shot = (page, name, clip) => page.screenshot({ path: path.join(SHOTS, `${BROWSER}-${name}.png`), ...(clip ? { clip } : {}) });

// ---------------------------------------------------------------- tests
let exitCode = 0;
try {
  const extId = BROWSER === 'firefox' ? await browser.installExtension(EXT) : await chromeExtensionId();
  check('extension loads', !!extId, extId);

  // A tab that serves the mock AI Studio and records errors.
  const mockTab = async () => {
    const t = await browser.newPage();
    t.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
    t.on('pageerror', (e) => errors.push(String(e)));
    await t.setRequestInterception(true);
    t.on('request', (req) => {
      const url = req.url();
      if (!url.startsWith('https://aistudio.google.com/')) return req.continue();
      const variant = ['side', 'chips', 'renamed', 'tinted', 'oklch', 'centered', 'minimap', 'compare', 'library'].find((v) => url.includes(v)) || 'real';
      req.respond({ status: 200, contentType: 'text/html', headers: { 'content-security-policy': CSP }, body: mockPage(variant) });
    });
    return t;
  };
  const page = await mockTab();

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
  const tabTo = await page.evaluate(() => document.activeElement && document.activeElement.id);
  check('Tab moves on to AI Studio\'s toolbar', tabTo === 'plus', tabTo);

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
    // (Firefox gives made-up paste events an empty clipboard, so this part only runs for real in Chrome.)
    fta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: withFile('b.png'), bubbles: true, cancelable: true }));
    return { through, after: root.hasAttribute('data-drag-through'), prevented: drop.defaultPrevented, dropped: stats.dropped, pasted: stats.pasted, value: fta.value };
  });
  check('a file dragged over the box: the box lets it through to AI Studio', files.through && !files.after, JSON.stringify(files));
  check('a file dropped on the box goes to AI Studio; the editor and its text survive', files.prevented && JSON.stringify(files.dropped) === '["a.png"]' && files.value === 'dictated words', JSON.stringify(files));
  if (BROWSER === 'chrome') check('a file pasted into the box goes to AI Studio', JSON.stringify(files.pasted) === '["b.png"]', JSON.stringify(files.pasted));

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
  await sleep(6300); // 4 s waiting for Run, the shortcut, then 1.5 s to see whether it sent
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
    const hidden = await page.evaluate(() => {
      const all = [...document.querySelectorAll('ms-chat-turn')];
      const pill = document.querySelector('#asf-pill');
      return { shown: all.filter((t) => getComputedStyle(t).display !== 'none').length, total: all.length, pill: pill && !pill.hidden ? pill.textContent : null };
    });
    check('popup: Hide older turns keeps the last 12', hidden.shown === 12 && !!hidden.pill, JSON.stringify(hidden));
    await popup.bringToFront();
    await toggle('hideOld');
    await sleep(300);
    await page.bringToFront();
    await sleep(1500);
    const unhidden = await page.evaluate(() => [...document.querySelectorAll('ms-chat-turn')].filter((t) => getComputedStyle(t).display !== 'none').length);
    check('popup: turning it off shows all turns again', unhidden === 40, unhidden);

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

  // __bidi_args errors come from Puppeteer's own WebDriver BiDi plumbing in Firefox, not from the extension.
  // ERR_BLOCKED_BY_CLIENT: the CountTokens request the blocking test blocks on purpose.
  const relevant = errors.filter((e) => !/favicon|__bidi_args|ERR_BLOCKED_BY_CLIENT/i.test(e));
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
