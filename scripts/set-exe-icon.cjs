const fs = require('node:fs');
const ResEdit = require('resedit');

// 将应用图标（与任务栏窗口图标同源的 ico）写入 Windows 可执行文件的图标资源。
function replaceExeIcon(exePath, icoPath) {
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const resources = ResEdit.NtExecutableResource.from(exe);
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
  if (!groups.length) throw new Error('可执行文件中未找到图标资源组。');
  const icons = iconFile.icons.map(item => item.data);
  for (const group of groups) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icons);
  }
  resources.outputResource(exe);
  // 附加少量覆盖数据，使文件大小与原始 electron.exe 不同，避免资源管理器沿用旧图标缓存。
  const overlay = Buffer.from('\nCalender icon resource\n');
  fs.writeFileSync(exePath, Buffer.concat([Buffer.from(exe.generate()), overlay]));
}

module.exports = { replaceExeIcon };

if (require.main === module) {
  const [exePath, icoPath] = process.argv.slice(2);
  if (!exePath || !icoPath) {
    console.error('用法：node scripts/set-exe-icon.cjs <exe> <ico>');
    process.exit(1);
  }
  replaceExeIcon(exePath, icoPath);
  console.log(`Icon updated: ${exePath}`);
}
