'use strict';
document.getElementById('export-mobile-backup').addEventListener('click', async () => {
  const button = document.getElementById('export-mobile-backup');
  const status = document.getElementById('backup-export-status');
  button.disabled = true;
  status.hidden = true;
  try {
    const result = await window.calender.exportBackup();
    if (!result.ok) throw new Error(result.error);
    if (!result.canceled) {
      status.textContent = '备份已导出。请将 JSON 文件传到手机，再在安卓应用的设置中导入。';
      status.hidden = false;
    }
  } catch (error) {
    status.textContent = error.message;
    status.hidden = false;
  } finally { button.disabled = false; }
});
