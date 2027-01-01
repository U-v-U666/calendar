const fs = require('node:fs/promises');
const path = require('node:path');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { replaceExeIcon } = require('./set-exe-icon.cjs');
const { generateIcons } = require('./make-icon.cjs');
const { buildTouchpad } = require('./build-touchpad.cjs');
const runFile = promisify(execFile);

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
  await buildTouchpad();
  await generateIcons();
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
    const stagedExecutable = path.join(target, 'Calender.build.exe');
    try {
      await fs.copyFile(executable, stagedExecutable);
      replaceExeIcon(stagedExecutable, iconPath);
      for (let attempt = 0; ; attempt++) {
        try {
          await fs.rename(stagedExecutable, appExecutable);
          break;
        } catch (error) {
          // 正常退出后，Electron 的子进程可能稍晚才释放 exe。
          if (!['EBUSY', 'EPERM'].includes(error.code) || attempt >= 10) throw error;
          await delay(200);
        }
      }
    } finally {
      await fs.rm(stagedExecutable, { force: true });
    }
    await fs.writeFile(stampPath, stamp);
    if (process.platform === 'win32') {
      try {
        const refreshScript = await fs.readFile(path.join(__dirname, 'refresh-exe-icon.ps1'), 'utf8');
        await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `& {\n${refreshScript}\n} -IconPath $env:CALENDER_ICON_PATH -InvalidateIconCache`], {
          windowsHide: true, env: { ...process.env, CALENDER_ICON_PATH: appExecutable },
        });
      } catch (error) {
        console.warn(`Exe icon updated; refresh its Explorer folder with F5 (${error.message}).`);
      }
    }
  }
  const appDirectory = path.join(target, 'resources', 'app');
  await fs.mkdir(appDirectory, { recursive: true });
  await fs.cp(path.join(root, 'app'), path.join(appDirectory, 'app'), {
    recursive: true,
    filter: async (source, destination) => {
      if (path.basename(source) === 'touchpad-contact.exe') return false;
      if ((await fs.stat(source)).isDirectory()) return true;
      return needsCopy(source, destination);
    },
  });
  const { name, productName, version, main, description } = require('../package.json');
  await fs.writeFile(path.join(appDirectory, 'package.json'), JSON.stringify({ name, productName, version, main, description }, null, 2));
  await fs.copyFile(path.join(root, 'README.md'), path.join(target, '使用说明.md'));
  await fs.copyFile(path.join(root, '坚果云同步配置.md'), path.join(target, '坚果云同步配置.md'));
  console.log(`Built: ${path.join(target, 'Calender.exe')}`);
}
build().catch(error => { console.error(error); process.exitCode = 1; });
