'use strict';

// Draws the app icon files from build/icon.svg (and build/icon-small.svg for
// 32 pixels and under). Run after changing either one: npm run build:icons
//   build/icon.ico         Windows app, installer and shortcuts
//   build/icon.icns        Mac app
//   src/admin/favicon.png  browser tab of the network admin page
// Runs in Electron, which can already draw SVG, so it needs nothing extra.

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const svg = (name) => `data:image/svg+xml;base64,${fs.readFileSync(path.join(ROOT, 'build', name)).toString('base64')}`;
const ART = { full: svg('icon.svg'), small: svg('icon-small.svg') };

// Returns { png, rgba } at size x size. `scale` leaves a clear margin around the art.
async function draw(win, size, scale = 1) {
  const src = size <= 32 ? ART.small : ART.full;
  const out = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = ${JSON.stringify(src)};
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = ${size};
    const g = c.getContext('2d');
    const w = ${size * scale};
    g.drawImage(img, (${size} - w) / 2, (${size} - w) / 2, w, w);
    return { png: c.toDataURL('image/png').split(',')[1], rgba: Array.from(g.getImageData(0, 0, ${size}, ${size}).data) };
  })()`);
  return { png: Buffer.from(out.png, 'base64'), rgba: Buffer.from(out.rgba) };
}

// An uncompressed icon image: the form every part of Windows reads at small sizes.
function bitmap(size, rgba) {
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0);
  head.writeInt32LE(size, 4);
  head.writeInt32LE(size * 2, 8); // colour rows plus mask rows
  head.writeUInt16LE(1, 12);
  head.writeUInt16LE(32, 14);
  const px = Buffer.alloc(size * size * 4);
  const maskRow = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskRow * size);
  for (let y = 0; y < size; y++) { // rows go bottom to top
    for (let x = 0; x < size; x++) {
      const from = ((size - 1 - y) * size + x) * 4;
      const to = (y * size + x) * 4;
      px[to] = rgba[from + 2]; px[to + 1] = rgba[from + 1]; px[to + 2] = rgba[from]; px[to + 3] = rgba[from + 3];
      if (!rgba[from + 3]) mask[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([head, px, mask]);
}

function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    head[at] = head[at + 1] = size % 256; // 0 means 256
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(data.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.data)]);
}

function icns(images) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  };
  return chunk('icns', Buffer.concat(images.map((i) => chunk(i.type, i.data))));
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('data:text/html,<title>icons</title>');

  const windows = [];
  for (const size of [16, 20, 24, 32, 40, 48, 64, 128, 256]) {
    const { png, rgba } = await draw(win, size);
    windows.push({ size, data: size === 256 ? png : bitmap(size, rgba) });
  }
  fs.writeFileSync(path.join(ROOT, 'build', 'icon.ico'), ico(windows));

  // Mac icons sit inside a clear margin (824 of 1024), so ours matches its neighbours in the Dock.
  const mac = [];
  for (const [type, size] of [['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]]) {
    mac.push({ type, data: (await draw(win, size, 824 / 1024)).png });
  }
  fs.writeFileSync(path.join(ROOT, 'build', 'icon.icns'), icns(mac));

  fs.writeFileSync(path.join(ROOT, 'src', 'admin', 'favicon.png'), (await draw(win, 32)).png);
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
