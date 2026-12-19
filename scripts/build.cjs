const fs = require('node:fs/promises');
const path = require('node:path');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { replaceExeIcon } = require('./set-exe-icon.cjs');

async function checksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function needsCopy(source, destination) {
  try {
    const [sourceInfo, destinationInfo] = await Promise.all([fs.stat(source), fs.stat(destination)]);
    if (sourceInfo.size !== destinationInfo.size) return true;
    const [sourceHash, destinationHash] = await Promise.all([checksum(source), checksum(destination)]);
    return sourceHash !== destinationHash;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
}

async function build() {
  const root = path.resolve(__dirname, '..');
  const executable = require('electron');
  const target = path.join(root, 'release', 'Calender');
  await fs.mkdir(target, { recursive: true });
  await fs.cp(path.dirname(executable), target, {
    recursive: true,
    filter: async (source, destination) => {
      if (source === executable) return false;
      if ((await fs.stat(source)).isDirectory()) return true;
      return needsCopy(source, destination);
    },
  });
  const appExecutable = path.join(target, 'Calender.exe');
  const iconPath = path.join(root, 'app', 'assets', 'icon.ico');
  const stampPath = path.join(target, '.icon-stamp');
  // 以 Electron 原文件与图标内容作为构建戳：首次构建或两者变化时重新复制并写入图标资源。
  const stamp = `${await checksum(executable)}:${await checksum(iconPath)}`;
  let currentStamp = '';
  try { currentStamp = await fs.readFile(stampPath, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let hasExecutable = true;
  try { await fs.access(appExecutable); } catch { hasExecutable = false; }
  if (!hasExecutable || currentStamp !== stamp) {
    await fs.copyFile(executable, appExecutable);
    replaceExeIcon(appExecutable, iconPath);
    await fs.writeFile(stampPath, stamp);
  }
  const appDirectory = path.join(target, 'resources', 'app');
  await fs.mkdir(appDirectory, { recursive: true });
  await fs.cp(path.join(root, 'app'), path.join(appDirectory, 'app'), { recursive: true });
  const { name, productName, version, main, description } = require('../package.json');
  await fs.writeFile(path.join(appDirectory, 'package.json'), JSON.stringify({ name, productName, version, main, description }, null, 2));
  await fs.copyFile(path.join(root, 'README.md'), path.join(target, '使用说明.md'));
  console.log(`Built: ${path.join(target, 'Calender.exe')}`);
}
build().catch(error => { console.error(error); process.exitCode = 1; });
