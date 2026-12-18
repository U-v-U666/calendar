const fs = require('node:fs/promises');
const path = require('node:path');

async function build() {
  const root = path.resolve(__dirname, '..');
  const executable = require('electron');
  const target = path.join(root, 'release', 'Calender');
  await fs.mkdir(target, { recursive: true });
  await fs.cp(path.dirname(executable), target, { recursive: true });
  await fs.copyFile(path.join(target, 'electron.exe'), path.join(target, 'Calender.exe'));
  await fs.unlink(path.join(target, 'electron.exe'));
  const appDirectory = path.join(target, 'resources', 'app');
  await fs.mkdir(appDirectory, { recursive: true });
  await fs.cp(path.join(root, 'app'), path.join(appDirectory, 'app'), { recursive: true });
  const { name, productName, version, main, description } = require('../package.json');
  await fs.writeFile(path.join(appDirectory, 'package.json'), JSON.stringify({ name, productName, version, main, description }, null, 2));
  await fs.copyFile(path.join(root, 'README.md'), path.join(target, '使用说明.md'));
  console.log(`Built: ${path.join(target, 'Calender.exe')}`);
}
build().catch(error => { console.error(error); process.exitCode = 1; });
