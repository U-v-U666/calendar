const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { parseBackupFiles } = require('../app/core/backup.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, '.test-data', 'export-ui-'));
  const output = path.join(directory, 'Calender.json');
  const env = { ...process.env, CALENDER_DATA_DIR: directory, CALENDER_TEST_MODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    ...(process.env.CALENDER_EXECUTABLE ? { executablePath: process.env.CALENDER_EXECUTABLE, args: [] } : { args: ['.'] }),
    cwd: root, env,
  });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#quick-title:not([disabled])').waitFor({ state: 'attached' });
    await page.evaluate(async () => {
      const task = await window.calender.mutate({ type: 'create', title: '电脑导出任务', categoryId: 'task-study' });
      const event = await window.calender.mutateEvent({ type: 'create', title: '电脑导出日程', date: '2026-12-21', allDay: true, categoryId: 'personal' });
      if (!task.ok || !event.ok) throw new Error('Fixture creation failed');
    });
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await page.locator('#open-settings').click();
    await page.locator('#export-mobile-backup').click();
    await page.locator('#backup-export-status').getByText('备份已导出', { exact: false }).waitFor();
    const text = await fs.readFile(output, 'utf8');
    const backup = await parseBackupFiles([{ text }]);
    assert.equal(backup.tasks.tasks[0].title, '电脑导出任务');
    assert.equal(backup.events.events[0].title, '电脑导出日程');
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true }); });
    await page.locator('#export-mobile-backup').click();
    await page.waitForFunction(() => !document.getElementById('export-mobile-backup').disabled);
    assert.equal(await fs.readFile(output, 'utf8'), text);
    const taskFile = path.join(directory, 'tasks.json');
    const originalTasks = await fs.readFile(taskFile, 'utf8');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, taskFile);
    await page.locator('#export-mobile-backup').click();
    await page.locator('#backup-export-status').getByText('避免覆盖正在使用的记录', { exact: false }).waitFor();
    assert.equal(await fs.readFile(taskFile, 'utf8'), originalTasks);
    assert.deepEqual(errors, []);
    console.log('Windows backup export, cancellation and active-data overwrite protection passed; Android parser accepted the exported file.');
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
