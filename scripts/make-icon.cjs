const fs = require('node:fs/promises');
const path = require('node:path');
const { _electron: electron } = require('playwright');
const theme = require('../app/theme.js');

const ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const FIXED_ICON_COLOR = '#a8c3d6';

function dibFrame(size, rgba) {
  const info = Buffer.alloc(40);
  info.writeUInt32LE(40, 0);
  info.writeInt32LE(size, 4);
  info.writeInt32LE(size * 2, 8);
  info.writeUInt16LE(1, 12);
  info.writeUInt16LE(32, 14);
  info.writeUInt32LE(size * size * 4, 20);
  const pixels = Buffer.alloc(size * size * 4);
  const maskRow = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskRow * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const source = ((size - 1 - y) * size + x) * 4;
      const target = (y * size + x) * 4;
      pixels[target] = rgba[source + 2];
      pixels[target + 1] = rgba[source + 1];
      pixels[target + 2] = rgba[source];
      pixels[target + 3] = rgba[source + 3];
      if (rgba[source + 3] === 0) mask[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([info, pixels, mask]);
}

function createIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = 6 + frames.length * 16;
  const entries = frames.map(({ size, data }) => {
    const entry = Buffer.alloc(16);
    entry[0] = entry[1] = size === 256 ? 0 : size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...frames.map(frame => frame.data)]);
}

async function generateIcons() {
  const root = path.resolve(__dirname, '..');
  const temporaryRoot = path.join(root, '.test-data');
  await fs.mkdir(temporaryRoot, { recursive: true });
  const profile = await fs.mkdtemp(path.join(temporaryRoot, 'icon-build-'));
  const env = { ...process.env, CALENDER_ICON_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  let renderer;
  try {
    // 与运行时共用 Canvas 绘制代码，避免打包后的 exe 仍嵌入旧图标。
    renderer = await electron.launch({
      args: [path.join(__dirname, 'icon-renderer.cjs')], cwd: root, env, timeout: 30000,
    });
    const page = await renderer.firstWindow();
    await page.addScriptTag({ path: path.join(root, 'app', 'app-icon.js') });
    const images = await page.evaluate(({ palette, sizes }) => {
      const source = document.createElement('canvas');
      source.width = source.height = 256;
      window.CalenderIcon.draw(source.getContext('2d'), palette);
      return sizes.map(size => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const context = canvas.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(source, 0, 0, size, size);
        return {
          size,
          png: size === 256 ? canvas.toDataURL('image/png').split(',')[1] : null,
          rgba: size === 256 ? null : Array.from(context.getImageData(0, 0, size, size).data),
        };
      });
    }, { palette: theme.iconPalette(FIXED_ICON_COLOR, 'light'), sizes: ICON_SIZES });
    const frames = images.map(image => ({
      size: image.size,
      data: image.png ? Buffer.from(image.png, 'base64') : dibFrame(image.size, image.rgba),
    }));
    const directory = path.join(root, 'app', 'assets');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'icon.png'), frames.at(-1).data);
    await fs.writeFile(path.join(directory, 'icon.ico'), createIco(frames));
    console.log('Generated fixed blue sunrise icons (' + ICON_SIZES.join(', ') + ' px).');
  } finally {
    if (renderer) await renderer.close();
    // 仅清理本次在工作区创建的独立渲染配置目录。
    if (path.dirname(path.resolve(profile)) === temporaryRoot) {
      await fs.rm(profile, { recursive: true, force: true });
    }
  }
}

module.exports = { generateIcons };

if (require.main === module) {
  generateIcons().catch(error => { console.error(error); process.exitCode = 1; });
}
