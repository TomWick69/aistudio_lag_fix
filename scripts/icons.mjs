#!/usr/bin/env node
// Renders extension/icons/icon.svg into the PNGs the extension uses, and the images
// the stores ask for (in store/). Run it after changing the logo:
//
//   npm run icons
//
// Uses Puppeteer's Chrome (a dev dependency), so the PNGs look as browsers draw the SVG.

import puppeteer from 'puppeteer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SVG = fs.readFileSync(path.join(ROOT, 'extension', 'icons', 'icon.svg'), 'utf8');
const NAME = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8')).name;
const svgUrl = `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`;

const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();

async function render(file, width, height, body, css = '') {
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><html><head><style>
    html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:transparent}
    ${css}</style></head><body>${body}</body></html>`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width, height } });
  console.log(path.relative(ROOT, file), `${width}×${height}`);
}

// The extension's icons.
for (const size of [16, 32, 48, 128]) {
  await render(path.join(ROOT, 'extension', 'icons', `icon-${size}.png`), size, size,
    `<img src="${svgUrl}" width="${size}" height="${size}" style="display:block">`);
}

// Chrome Web Store icon: 96×96 artwork with 16 px of transparent space around it.
await render(path.join(ROOT, 'store', 'icon-128.png'), 128, 128,
  `<img src="${svgUrl}" width="96" height="96" style="display:block;margin:16px">`);

// Promo images (Chrome Web Store: small tile 440×280, marquee 1400×560).
const tile = (w, h, logo, title, tag) => `
  <div style="width:${w}px;height:${h}px;box-sizing:border-box;display:flex;align-items:center;gap:${Math.round(logo * 0.22)}px;
    padding:0 ${Math.round(h * 0.16)}px;background:linear-gradient(135deg,#1d2b4a 0%,#0e1424 100%);
    font-family:'Segoe UI',system-ui,-apple-system,Roboto,sans-serif;color:#f1f5f9">
    <img src="${svgUrl}" width="${logo}" height="${logo}" style="flex:none">
    <div>
      <div style="font-size:${title}px;font-weight:700;line-height:1.12;letter-spacing:-0.01em">${NAME.replace(' for ', '<br>for ')}</div>
      <div style="margin-top:${Math.round(title * 0.45)}px;font-size:${tag}px;line-height:1.3;color:#9fb6d8">Lag-free typing in long chats</div>
    </div>
  </div>`;
const [lead, rest] = NAME.split(' for ');
await render(path.join(ROOT, 'store', 'promo-small-440x280.png'), 440, 280, `
  <div style="width:440px;height:280px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;
    background:linear-gradient(135deg,#1d2b4a 0%,#0e1424 100%);font-family:'Segoe UI',system-ui,-apple-system,Roboto,sans-serif;color:#f1f5f9;text-align:center">
    <img src="${svgUrl}" width="104" height="104">
    <div style="margin-top:14px;font-size:34px;font-weight:700;line-height:1.05">${lead}</div>
    <div style="margin-top:4px;font-size:21px;font-weight:600;color:#c7d6ee">for ${rest}</div>
  </div>`);
await render(path.join(ROOT, 'store', 'promo-marquee-1400x560.png'), 1400, 560, tile(1400, 560, 300, 76, 40));

await browser.close();
