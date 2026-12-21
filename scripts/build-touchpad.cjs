const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

async function buildTouchpad() {
  if (process.platform !== 'win32') return;
  const directory = path.resolve(__dirname, '../app/native');
  const source = path.join(directory, 'touchpad-contact.cs');
  const output = path.join(directory, 'touchpad-gesture.exe');
  const compiler = path.join(process.env.SystemRoot || 'C:/Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const compiled = await fs.stat(output).catch(() => null);
  if (compiled && compiled.mtimeMs >= (await fs.stat(source)).mtimeMs) return;
  await promisify(execFile)(compiler, ['/nologo', '/target:exe', '/platform:anycpu',
    '/r:System.Windows.Forms.dll', '/optimize+', `/out:${output}`, source], { windowsHide: true });
}

module.exports = { buildTouchpad };
if (require.main === module) buildTouchpad().catch(error => { console.error(error); process.exitCode = 1; });
