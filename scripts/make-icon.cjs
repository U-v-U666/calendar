const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, checksum]);
}
function distance(px, py, ax, ay, bx, by) {
  const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay));
}
function sampleIcon(px, py) {
  const cx = Math.max(65, Math.min(191, px));
  const cy = Math.max(65, Math.min(191, py));
  if (Math.hypot(px - cx, py - cy) > 48) return null;
  const check = Math.min(distance(px, py, 70, 130, 110, 166), distance(px, py, 110, 166, 186, 87)) < 11;
  return check ? [43, 81, 56] : [174, 217, 185];
}
const size = 256;
const pixels = Buffer.alloc((size * 4 + 1) * size);
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, alpha = 0;
    for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
      const color = sampleIcon(x + sx / 3, y + sy / 3);
      if (!color) continue;
      r += color[0]; g += color[1]; b += color[2]; alpha++;
    }
    const offset = y * (size * 4 + 1) + 1 + x * 4;
    if (alpha) {
      pixels[offset] = Math.round(r / alpha); pixels[offset + 1] = Math.round(g / alpha); pixels[offset + 2] = Math.round(b / alpha); pixels[offset + 3] = Math.round(alpha / 9 * 255);
    }
  }
}
const header = Buffer.alloc(13);
header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
const directory = path.join(__dirname, '..', 'app', 'assets');
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'icon.png'), png);

// 生成多尺寸 ICO：小尺寸用 32 位 DIB（Windows Shell 兼容性最好），256 使用 PNG 压缩帧。
function renderRgba(iconSize) {
  const rgba = Buffer.alloc(iconSize * iconSize * 4);
  const samples = iconSize <= 24 ? 5 : iconSize <= 48 ? 4 : 3;
  const scale = 256 / iconSize;
  for (let y = 0; y < iconSize; y++) {
    for (let x = 0; x < iconSize; x++) {
      let r = 0, g = 0, b = 0, alpha = 0;
      for (let sy = 0; sy < samples; sy++) for (let sx = 0; sx < samples; sx++) {
        const px = (x + (sx + 0.5) / samples) * scale;
        const py = (y + (sy + 0.5) / samples) * scale;
        const color = sampleIcon(px, py);
        if (!color) continue;
        r += color[0]; g += color[1]; b += color[2]; alpha++;
      }
      const offset = (y * iconSize + x) * 4;
      if (alpha) {
        rgba[offset] = Math.round(r / alpha);
        rgba[offset + 1] = Math.round(g / alpha);
        rgba[offset + 2] = Math.round(b / alpha);
        rgba[offset + 3] = Math.round(alpha / (samples * samples) * 255);
      }
    }
  }
  return rgba;
}

function dibFrame(iconSize) {
  const rgba = renderRgba(iconSize);
  const info = Buffer.alloc(40);
  info.writeUInt32LE(40, 0);
  info.writeInt32LE(iconSize, 4);
  info.writeInt32LE(iconSize * 2, 8);
  info.writeUInt16LE(1, 12);
  info.writeUInt16LE(32, 14);
  info.writeUInt32LE(0, 16);
  info.writeUInt32LE(iconSize * iconSize * 4, 20);
  const xor = Buffer.alloc(iconSize * iconSize * 4);
  for (let y = 0; y < iconSize; y++) {
    const sourceRow = (iconSize - 1 - y) * iconSize * 4;
    const targetRow = y * iconSize * 4;
    for (let x = 0; x < iconSize; x++) {
      const source = sourceRow + x * 4;
      const target = targetRow + x * 4;
      xor[target] = rgba[source + 2];
      xor[target + 1] = rgba[source + 1];
      xor[target + 2] = rgba[source];
      xor[target + 3] = rgba[source + 3];
    }
  }
  const maskRow = Math.ceil(iconSize / 32) * 4;
  const mask = Buffer.alloc(maskRow * iconSize);
  return Buffer.concat([info, xor, mask]);
}

const frames = [
  { size: 16, data: dibFrame(16) },
  { size: 24, data: dibFrame(24) },
  { size: 32, data: dibFrame(32) },
  { size: 48, data: dibFrame(48) },
  { size: 64, data: dibFrame(64) },
  { size: 128, data: dibFrame(128) },
  { size: 256, data: png },
];
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(frames.length, 4);
let offset = 6 + frames.length * 16;
const entries = [];
for (const frame of frames) {
  const entry = Buffer.alloc(16);
  entry[0] = frame.size >= 256 ? 0 : frame.size;
  entry[1] = frame.size >= 256 ? 0 : frame.size;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(frame.data.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += frame.data.length;
  entries.push(entry);
}
const ico = Buffer.concat([icoHeader, ...entries, ...frames.map(frame => frame.data)]);
fs.writeFileSync(path.join(directory, 'icon.ico'), ico);
console.log('App icons generated.');
