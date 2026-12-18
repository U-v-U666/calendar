const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

async function main() {
  const root = path.resolve(__dirname, '..');
  const dataDirectory = path.join(await fs.mkdtemp(path.join(root, '.test-data', 'ui-')), 'data');
  const env = { ...process.env, CALENDER_DATA_DIR: dataDirectory, CALENDER_TEST_MODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const errors = [];
  let app;
  const launch = async () => {
    app = await electron.launch({
      ...(process.env.CALENDER_EXECUTABLE ? { executablePath: process.env.CALENDER_EXECUTABLE, args: [] } : { args: ['.'] }),
      cwd: root, env, timeout: 30000,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#quick-title:not([disabled])').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    return page;
  };
  const screenshot = async (page, name) => {
    await page.evaluate(() => document.getAnimations().forEach(animation => animation.finish()));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const image = await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      return image.resize({ width: window.getContentBounds().width }).toPNG().toString('base64');
    });
    await fs.writeFile(path.join(root, 'test-results', name), Buffer.from(png, 'base64'));
  };
  try {
    let page = await launch();
    console.log('Launched desktop app.');
    await page.locator('#empty-state').getByText('暂无任务').waitFor();
    await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
    await screenshot(page, 'empty.png');

    await page.locator('#quick-title').fill('整理本周的工作计划');
    await page.locator('#quick-title').press('Enter');
    await page.locator('.task-title').getByText('整理本周的工作计划', { exact: true }).waitFor();
    await page.keyboard.press('Control+n');
    await page.locator('#task-title').fill('读完《小王子》的最后一章');
    await page.locator('#task-important').check();
    const today = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    await page.locator('#task-date').fill(today);
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.task-row').count(), 2);

    await page.locator('[data-view="today"]').click();
    assert.equal(await page.locator('.task-row').count(), 1);
    await page.locator('[data-view="important"]').click();
    assert.equal(await page.locator('.task-row').count(), 1);
    await page.locator('.task-text').click();
    await page.locator('#task-title').fill('读书 20 分钟，留一点时间给自己');
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    await page.locator('.task-title').getByText('读书 20 分钟，留一点时间给自己').waitFor();

    await page.locator('[data-view="all"]').click();
    await page.locator('#search').fill('工作');
    assert.equal(await page.locator('.task-row').count(), 1);
    await page.locator('#search').fill('没有的任务');
    await page.locator('#empty-state').getByText('无匹配任务').waitFor();
    await page.locator('#search').fill('');

    await page.locator('#quick-title').fill('出门散步，看看傍晚的天空');
    await page.locator('#quick-title').press('Enter');
    await page.locator('.task-title').getByText('出门散步，看看傍晚的天空').waitFor();
    await page.locator('.task-row').filter({ hasText: '工作计划' }).locator('[data-action="toggle"]').click();
    await page.locator('.task-row').filter({ hasText: '工作计划' }).waitFor({ state: 'detached' });
    await screenshot(page, 'tasks.png');
    await page.locator('[data-view="completed"]').click();
    assert.equal(await page.locator('.task-row').count(), 1);
    await page.locator('.task-check').click();
    await page.locator('#empty-state').getByText('暂无任务').waitFor();
    await page.locator('[data-view="all"]').click();

    const row = page.locator('.task-row').filter({ hasText: '工作计划' });
    await row.hover();
    await row.locator('[data-action="delete"]').click();
    await page.locator('#undo-delete').waitFor();
    assert.equal(await page.locator('.task-row').count(), 2);
    await page.locator('#undo-delete').click();
    await page.locator('.task-title').getByText('整理本周的工作计划').waitFor();

    await page.locator('#quick-title').fill('<img src=x onerror=alert(1)>');
    await page.locator('#quick-title').press('Enter');
    await page.locator('.task-title').getByText('<img src=x onerror=alert(1)>', { exact: true }).waitFor();
    assert.equal(await page.locator('.task-list img').count(), 0);
    await app.close();
    page = await launch();
    assert.equal(await page.locator('.task-row').count(), 4);
    await page.locator('.task-title').getByText('读书 20 分钟，留一点时间给自己').waitFor();
    assert.equal(await page.locator('.starred').count(), 1);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(850, 640));
    await screenshot(page, 'compact.png');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    assert.deepEqual(errors, []);
    console.log('PASS: create, edit, today/important filters, search, completion/restore, delete/undo, safe text, restart persistence, compact layout.');
  } finally {
    if (app) await app.close().catch(() => {});
  }
}
fs.mkdir(path.join(__dirname, '..', '.test-data'), { recursive: true })
  .then(main).catch(error => { console.error(error); process.exitCode = 1; });
