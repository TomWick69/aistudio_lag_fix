#!/usr/bin/env node
// Builds the extension for Chromium browsers and for Firefox-based browsers.
// No dependencies: only Node's built-in zlib (Node 22.2 or newer).
//
//   node scripts/build.mjs
//
// Output (in dist/):
//   chrome/                                   unpacked, for "Load unpacked"
//   firefox/                                  unpacked, for about:debugging
//   aistudio-lag-fix-chrome-v<version>.zip    for the Chrome Web Store / sharing
//   aistudio-lag-fix-firefox-v<version>.xpi   for Firefox, Zen, LibreWolf…

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'extension');
const DIST = path.join(ROOT, 'dist');

if (typeof zlib.crc32 !== 'function') {
  console.error('Node 22.2 or newer is required (zlib.crc32).');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
const version = manifest.version;

// Every file under extension/, as forward-slash relative paths.
function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.name.startsWith('.') || d.name.startsWith('_')) return []; // dotfiles; "_" names are reserved by Chrome
    if (d.name.endsWith('.svg')) return []; // icon source; the extension uses the PNGs
    return d.isDirectory() ? listFiles(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  }).sort();
}

// Each browser gets only the manifest keys it uses, so neither shows warnings.
const targets = {
  // Chromium: no browser_specific_settings; the background runs as a service worker.
  chrome: (m) => {
    const { browser_specific_settings, ...rest } = m;
    return { ...rest, background: { service_worker: m.background.service_worker } };
  },
  // Firefox: the background runs as an event page from `scripts`.
  firefox: (m) => ({ ...m, background: { scripts: m.background.scripts } }),
};

// Minimal ZIP writer (deflate, no zip64): enough for a small extension package.
function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  const dosTime = 0, dosDate = (1 << 5) | 1; // 1980-01-01, fixed for reproducible builds
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const crc = zlib.crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);                 // version needed
    header.writeUInt16LE(0x0800, 6);             // UTF-8 names
    header.writeUInt16LE(useDeflate ? 8 : 0, 8); // method
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);
    local.push(header, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);                     // version made by
    cd.writeUInt16LE(20, 6);                     // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(useDeflate ? 8 : 0, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);                // local header offset
    central.push(cd, nameBuf);
    offset += header.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBuf, end]);
}

// Empty dist/ for a fresh build, but keep each unpacked folder itself and its
// _metadata: a browser that has dist/chrome loaded ("Load unpacked") holds files
// in _metadata open, and on Windows deleting them fails (EBUSY/EPERM). The
// browser also loses track of an unpacked extension whose folder is deleted.
function clean(dir) {
  if (!fs.existsSync(dir)) return;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name === '_metadata') continue;
    const full = path.join(dir, d.name);
    if (d.isDirectory() && (d.name === 'chrome' || d.name === 'firefox') && dir === DIST) { clean(full); continue; }
    try {
      fs.rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (err) {
      console.warn(`Couldn't remove ${path.relative(ROOT, full)} (${err.code}); it's in use. Close the browser that has it open if the build fails.`);
    }
  }
}
clean(DIST);
const files = listFiles(SRC);

for (const [target, transform] of Object.entries(targets)) {
  const outDir = path.join(DIST, target);
  const entries = files.map((name) => {
    let data = fs.readFileSync(path.join(SRC, name));
    if (name === 'manifest.json') data = Buffer.from(JSON.stringify(transform(manifest), null, 2) + '\n');
    fs.mkdirSync(path.dirname(path.join(outDir, name)), { recursive: true });
    fs.writeFileSync(path.join(outDir, name), data);
    return { name, data };
  });
  const ext = target === 'firefox' ? 'xpi' : 'zip';
  const pkg = path.join(DIST, `aistudio-lag-fix-${target}-v${version}.${ext}`);
  fs.writeFileSync(pkg, zip(entries));
  console.log(`${target.padEnd(8)} ${path.relative(ROOT, outDir)}/  +  ${path.relative(ROOT, pkg)}  (${files.length} files)`);
}
