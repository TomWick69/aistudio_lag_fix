#!/usr/bin/env node
// Streaming benchmark: how smoothly a reply streams into a long chat, without the
// extension and with it. Not a pass/fail test: it prints numbers to compare.
//
//   npm run build
//   node test/bench.mjs [chrome|firefox] [turns=500] [seconds=5] [runs=3]
//
// The mock chat (test/mock-page.mjs, "heavy") has replies with paragraphs and
// highlighted code, ~100 elements per turn. A reply streams in: a chunk every 30 ms,
// and the chat scrolls to it each time, as AI Studio's does. Two cases:
//   append    each chunk only adds text to the newest turn
//   restyle   each chunk also changes a class on the chat that a style rule depends
//             on, so every turn has to be restyled (as when a page toggles a state
//             class high up while a reply streams)
// Measured while it streams:
//   layout/chunk   style + layout forced by each chunk's scroll (median, 95th percentile)
//   frames >50ms   frames that took longer than 50 ms (a visible stutter)
//   worst frame    the longest gap between frames
//   long tasks     tasks over 50 ms, and their total time (Chrome only)
// Each setup runs `runs` times in a fresh tab; the median run is shown.
//
// It doesn't model AI Studio's own JavaScript (Angular change detection), which the
// extension can't change; only the browser's rendering work, which it can.

import puppeteer from 'puppeteer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CSP, mockPage } from './mock-page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BROWSER = process.argv[2] === 'firefox' ? 'firefox' : 'chrome';
const TURNS = +process.argv[3] || 500;
const SECONDS = +process.argv[4] || 5;
const RUNS = +process.argv[5] || 3;
const EXT = path.join(ROOT, 'dist', BROWSER);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(path.join(EXT, 'manifest.json'))) {
  console.error(`No build found at ${EXT}. Run "npm run build" first.`);
  process.exit(1);
}

const html = mockPage('heavy', TURNS);

async function launch(withExtension) {
  const opts = { headless: true, defaultViewport: { width: 1280, height: 860 } };
  if (BROWSER === 'firefox') {
    const b = await puppeteer.launch({ ...opts, browser: 'firefox', executablePath: process.env.FIREFOX_PATH || undefined });
    if (withExtension) await b.installExtension(withExtension);
    return b;
  }
  const args = withExtension ? [`--disable-extensions-except=${withExtension}`, `--load-extension=${withExtension}`] : [];
  return puppeteer.launch({ ...opts, executablePath: process.env.CHROME_PATH || undefined, args });
}

// A copy of the build with other defaults (Firefox automation can't open the popup to change them).
function buildWith(defaults) {
  const dir = fs.mkdtempSync(path.join(ROOT, 'dist', 'bench-'));
  fs.cpSync(EXT, dir, { recursive: true });
  const js = path.join(dir, 'content.js');
  let src = fs.readFileSync(js, 'utf8');
  for (const [k, v] of Object.entries(defaults)) {
    const re = new RegExp(`(\\n\\s+${k}: )[^,]+,`);
    if (!re.test(src)) throw new Error(`content.js DEFAULTS has no ${k}`);
    src = src.replace(re, `$1${JSON.stringify(v)},`);
  }
  fs.writeFileSync(js, src);
  return dir;
}

async function runOnce(browser, restyle) {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', (req) => (req.url().startsWith('https://aistudio.google.com/')
    ? req.respond({ status: 200, contentType: 'text/html', headers: { 'content-security-policy': CSP }, body: html })
    : req.continue()));
  await page.goto('https://aistudio.google.com/prompts/bench', { waitUntil: 'load' });
  await page.evaluate(() => { const sc = document.querySelector('ms-autoscroll-container'); sc.scrollTop = sc.scrollHeight; });
  await sleep(1500); // let the page settle, and the extension's first pass run
  const r = await page.evaluate(async (ms, restyle) => {
    const frames = [];
    let last = performance.now(), on = true;
    const loop = (t) => { frames.push(t - last); last = t; if (on) requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    const long = [];
    let po = null;
    if ((PerformanceObserver.supportedEntryTypes || []).includes('longtask')) { // not in Firefox
      po = new PerformanceObserver((l) => long.push(...l.getEntries().map((e) => e.duration)));
      po.observe({ type: 'longtask' });
    }
    const layoutMs = await window.stream(ms, 30, restyle);
    on = false;
    if (po) po.disconnect();
    const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] || 0; };
    return {
      elements: document.getElementsByTagName('*').length,
      chunks: layoutMs.length,
      layoutMed: q(layoutMs, 0.5), layoutP95: q(layoutMs, 0.95),
      slowFrames: frames.filter((f) => f > 50).length, worstFrame: Math.max(...frames),
      longTasks: po ? long.length : null, longTotal: po ? long.reduce((a, b) => a + b, 0) : null,
    };
  }, SECONDS * 1000, restyle);
  await page.close();
  return r;
}

const SETUPS = [
  { name: 'no extension', ext: null },
  { name: 'extension, defaults', ext: EXT },
  { name: 'extension, hide older turns', ext: () => buildWith({ hideOld: true }) },
];

const rows = [];
for (const s of SETUPS) {
  const dir = typeof s.ext === 'function' ? s.ext() : s.ext;
  for (const restyle of [false, true]) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      const browser = await launch(dir);
      runs.push(await runOnce(browser, restyle));
      await browser.close();
    }
    runs.sort((a, b) => a.layoutMed - b.layoutMed);
    rows.push({ name: s.name, kind: restyle ? 'restyle' : 'append', ...runs[Math.floor(runs.length / 2)] });
  }
  if (typeof s.ext === 'function') fs.rmSync(dir, { recursive: true, force: true });
}

const f = (v, d = 1) => (v == null ? '—' : v.toFixed(d));
console.log(`\n${BROWSER}, ${TURNS} turns (${rows[0].elements.toLocaleString()} elements), ${SECONDS} s stream, median of ${RUNS} runs\n`);
console.log('setup                         case      layout/chunk med   p95     frames >50ms  worst frame  long tasks (total)');
for (const r of rows) {
  console.log(`${r.name.padEnd(29)} ${r.kind.padEnd(8)} ${f(r.layoutMed, 2).padStart(9)} ms ${f(r.layoutP95, 2).padStart(7)} ms ${String(r.slowFrames).padStart(8)}      ${f(r.worstFrame, 0).padStart(5)} ms   ${r.longTasks == null ? '—' : `${r.longTasks} (${f(r.longTotal, 0)} ms)`}`);
}
