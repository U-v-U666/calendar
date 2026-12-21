const fs = require('node:fs/promises');
const path = require('node:path');
const esbuild = require('esbuild');

async function build({ root = path.resolve(__dirname, '..'), preview = false } = {}) {
  const output = path.join(root, 'mobile', preview ? '.preview' : 'dist');
  await fs.mkdir(output, { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(root, 'mobile', 'src', 'main.js')],
    outfile: path.join(output, 'app.js'), bundle: true,
    platform: 'browser', target: 'chrome100', minify: true,
    define: { __CALENDER_PREVIEW__: String(preview) },
    legalComments: 'none',
  });
  await Promise.all(['index.html', 'styles.css'].map(file => fs.copyFile(path.join(root, 'mobile', 'src', file), path.join(output, file))));
  await fs.copyFile(path.join(root, 'app', 'assets', 'icon.png'), path.join(output, 'icon.png'));
  console.log(`Built ${preview ? 'preview' : 'offline mobile'} assets: ${output}`);
  return output;
}
module.exports = { buildMobile: build };
if (require.main === module) build().catch(error => { console.error(error); process.exitCode = 1; });
