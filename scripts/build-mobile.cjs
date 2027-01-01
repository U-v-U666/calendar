const fs = require('node:fs/promises');
const path = require('node:path');
const esbuild = require('esbuild');

async function readVersionName(root) {
  const candidates = [
    path.join(root, 'android', 'version.properties'),
    path.resolve(__dirname, '..', 'android', 'version.properties'),
  ];
  for (const file of candidates) {
    try {
      const text = await fs.readFile(file, 'utf8');
      const match = /^\s*versionName=(.+?)\s*$/m.exec(text);
      if (match) return match[1];
    } catch {}
  }
  throw new Error('无法读取 Android version.properties 中的 versionName。');
}

async function build({ root = path.resolve(__dirname, '..'), preview = false } = {}) {
  const output = path.join(root, 'mobile', preview ? '.preview' : 'dist');
  await fs.mkdir(output, { recursive: true });
  await esbuild.build({
    entryPoints: {
      app: path.join(root, 'mobile', 'src', 'main.js'),
      'theme-boot': path.join(root, 'mobile', 'src', 'theme-boot.js'),
    },
    outdir: output, bundle: true,
    platform: 'browser', target: 'chrome100', minify: true,
    define: { __CALENDER_PREVIEW__: String(preview) },
    legalComments: 'none',
  });
  await fs.copyFile(path.join(root, 'app', 'assets', 'icon.png'), path.join(output, 'icon.png'));
  const [versionName, html, tokens, styles, syncStyles] = await Promise.all([
    readVersionName(root),
    fs.readFile(path.join(root, 'mobile', 'src', 'index.html'), 'utf8'),
    fs.readFile(path.join(root, 'app', 'ui', 'tokens.css'), 'utf8'),
    fs.readFile(path.join(root, 'mobile', 'src', 'styles.css'), 'utf8'),
    fs.readFile(path.join(__dirname, '..', 'app', 'ui', 'sync.css'), 'utf8'),
  ]);
  await Promise.all([
    fs.writeFile(path.join(output, 'index.html'), html.replaceAll('__ANDROID_VERSION__', versionName)),
    fs.writeFile(path.join(output, 'styles.css'), `${tokens}\n${styles}\n${syncStyles}`),
  ]);
  console.log(`Built ${preview ? 'preview' : 'offline mobile'} assets: ${output}`);
  return output;
}
module.exports = { buildMobile: build };
if (require.main === module) build().catch(error => { console.error(error); process.exitCode = 1; });
