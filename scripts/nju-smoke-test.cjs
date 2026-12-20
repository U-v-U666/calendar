const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

async function main() {
  const root = path.resolve(__dirname, '..');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  const dataDirectory = path.join(await fs.mkdtemp(path.join(root, '.test-data', 'nju-ui-')), 'data');
  const env = { ...process.env, CALENDER_DATA_DIR: dataDirectory, CALENDER_TEST_MODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    ...(process.env.CALENDER_EXECUTABLE ? { executablePath: process.env.CALENDER_EXECUTABLE, args: [] } : { args: ['.'] }),
    cwd: root, env,
  });
  const errors = [];
  try {
    // This isolated session serves fixtures: no real school login or credentials.
    await app.evaluate(async ({ session }) => {
      globalThis.njuFixture = {
        authenticated: false,
        catalogNotReady: 2,
        catalogError: false,
        rows: [
          { KCM: '高等数学', JXBMC: '数学 A 班', JSHS: '教师甲', KSJC: '1', JSJC: '2', SKXQ: '2', SKZC: '111', JASMC: '仙Ⅰ-106', XXXQDM_DISPLAY: '仙林校区' },
          { KCM: '程序设计', JXBMC: '程序设计 A 班', JSHS: '教师乙', KSJC: '3', JSJC: '4', SKXQ: '4', SKZC: '111', JASMC: '计算机楼 201', XXXQDM_DISPLAY: '仙林校区' },
        ],
      };
      await session.fromPartition('nju-course-import').protocol.handle('https', async request => {
        const url = new URL(request.url);
        const entry = 'https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/*default/index.do';
        const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
        if (url.hostname === 'authserver.nju.edu.cn') return new Response(`<!doctype html><html><head><meta charset="utf-8"><title>学校登录测试页</title></head><body><h1>仅供测试的学校响应</h1><button id="test-login" onclick="location.href='${entry}?test-login=done#/xskcb'">测试登录</button></body></html>`, { headers: { 'Content-Type': 'text/html' } });
        if (url.searchParams.get('test-login') === 'done') globalThis.njuFixture.authenticated = true;
        if (!globalThis.njuFixture.authenticated) return new Response('', { status: 302, headers: { Location: 'https://authserver.nju.edu.cn/authserver/login' } });
        if (/\/(dqxnxq|cxjcs)\.do$/.test(url.pathname) && globalThis.njuFixture.catalogError) return new Response('', { status: 503 });
        if (/\/(dqxnxq|cxjcs)\.do$/.test(url.pathname) && globalThis.njuFixture.catalogNotReady-- > 0) return new Response('', { status: 403 });
        if (url.pathname.endsWith('/dqxnxq.do')) return json({ datas: { dqxnxq: { rows: [{ DM: '2026-2027-1', MC: '2026-2027学年 第1学期' }] } } });
        if (url.pathname.endsWith('/cxjcs.do')) return json({ datas: { cxjcs: { rows: [
          { XN: '2026-2027', XQ: '1', XQKSRQ: '2026-08-24 00:00:00' },
          { XN: '2025-2026', XQ: '2', XQKSRQ: '2026-02-23 00:00:00' },
        ] } } });
        if (url.pathname.endsWith('/cxxszhxqkb.do')) {
          const form = new URLSearchParams(await request.text());
          if (form.get('XNXQDM') !== '2026-2027-1') return json({ datas: { cxxszhxqkb: { totalSize: 0, rows: [] } } });
          return json({ datas: { cxxszhxqkb: { totalSize: globalThis.njuFixture.rows.length, rows: globalThis.njuFixture.rows } } });
        }
        return new Response('<!doctype html><html><head><meta charset="utf-8"><title>测试课表</title></head><body>测试课表页面</body></html>', { headers: { 'Content-Type': 'text/html' } });
      });
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#add-event:not([disabled])').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    const openSettings = async () => {
      if (!(await page.locator('#settings-page').isVisible())) await page.locator('#open-settings').click();
      await page.locator('#settings-page').waitFor({ state: 'visible' });
      await page.waitForFunction(() => document.getElementById('nju-status').textContent !== '正在读取登录状态…');
    };
    await page.locator('#add-event').click();
    await page.locator('#event-title').fill('保留我的安排');
    await page.locator('#event-all-day').check();
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });

    const schoolPromise = app.waitForEvent('window');
    await openSettings();
    assert.equal(await page.locator('#nju-dialog').count(), 0);
    assert.equal(await page.locator('#nju-login').count(), 0);
    assert.equal(app.windows().length, 1, 'Entering settings alone must not open a school window.');
    await page.locator('#nju-refresh').click();
    let school = await schoolPromise;
    await school.locator('#test-login').waitFor();
    assert.equal(await page.locator('#nju-error').innerText(), '');
    await school.close();
    await page.waitForFunction(() => document.getElementById('nju-status').textContent === '');
    const reopenedSchool = app.waitForEvent('window');
    await page.locator('#nju-refresh').click();
    school = await reopenedSchool;
    await school.locator('#test-login').waitFor();
    assert.equal(app.windows().length, 2, 'Closing login allows another read without leaving extra windows.');
    assert.equal(await school.evaluate(() => typeof window.calender), 'undefined');
    assert.equal(await school.evaluate(() => typeof require), 'undefined');
    await school.locator('#test-login').click();
    await page.locator('#nju-preview:not([disabled])').waitFor();
    await page.locator('#nju-refresh').click();
    await page.locator('#nju-refresh:not([disabled])').waitFor();
    assert.equal(app.windows().length, 2, 'Reading while signed in reuses the existing session.');
    assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('https:')).isVisible()), false);
    assert.equal(await page.locator('#nju-semester').inputValue(), '2026-2027-1');
    assert.equal(await page.locator('#nju-start').inputValue(), '2026-08-24');
    await page.locator('#nju-semester').selectOption('2025-2026-2');
    assert.equal(await page.locator('#nju-start').inputValue(), '2026-02-23');
    await page.locator('#nju-semester').selectOption('2026-2027-1');
    const firstMonday = require('../app/lunar.js').getLunar('2026-08-24');
    await page.locator('#nju-start-calendar').selectOption('lunar');
    await page.locator('#nju-start-lunar-button').click();
    assert.equal(await page.locator('#lunar-picker-year').inputValue(), String(firstMonday.year));
    assert.equal(await page.locator('#lunar-picker-month').inputValue(), `${firstMonday.month}${firstMonday.isLeapMonth ? 'L' : ''}`);
    assert.equal(await page.locator('#lunar-picker-day').inputValue(), String(firstMonday.day));
    await page.locator('#lunar-picker-save').click();
    assert.equal(await page.locator('#nju-start').inputValue(), '2026-08-24');
    await page.locator('#nju-preview').click();
    await page.locator('#nju-counts').getByText('新增 6 · 更新 0 · 移除 0 · 未变 0').waitFor();
    assert.equal(await page.locator('#nju-preview-rows tr').count(), 6);
    assert.equal((await page.evaluate(() => window.calender.readEvents())).events.length, 1);
    if (process.env.CALENDER_SCREENSHOTS === '1') {
      await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
      const png = await app.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('file:'));
        const image = await window.webContents.capturePage();
        return image.resize({ width: window.getContentBounds().width }).toPNG().toString('base64');
      });
      await fs.writeFile(path.join(root, 'test-results', 'nju-import-preview.png'), Buffer.from(png, 'base64'));
    }
    await page.locator('#nju-commit').click();
    await page.locator('#settings-page').waitFor({ state: 'hidden' });
    await page.locator('#calendar-page').waitFor({ state: 'visible' });
    let stored = (await page.evaluate(() => window.calender.readEvents())).events;
    assert.equal(stored.length, 7);
    const imported = stored.find(event => event.origin);
    await page.evaluate(date => selectDate(date, false, 'month'), imported.date);
    const importedRow = page.locator(`.event-row[data-id="${imported.id}"]`);
    assert.equal(await importedRow.locator('.event-extra').getAttribute('open'), null);
    assert.equal(await importedRow.locator('.event-notes').isVisible(), false);
    await importedRow.locator('.event-extra summary').click();
    await importedRow.locator('.event-notes').waitFor({ state: 'visible' });
    assert.match(await importedRow.locator('.event-notes').innerText(), /教师甲/);
    await importedRow.locator('.event-edit').click();
    assert.equal(await page.locator('#event-notes').inputValue(), imported.notes);
    assert.equal(await page.locator('#delete-event').isVisible(), true);
    await page.locator('#cancel-event').click();
    await page.evaluate(async event => window.calender.mutateEvent({ ...event, type: 'update', important: true, notes: '自己补充的备注' }), imported);

    await openSettings();
    await page.locator('#nju-preview').click();
    await page.locator('#nju-counts').getByText('新增 0 · 更新 0 · 移除 0 · 未变 6').waitFor();
    assert.equal(await page.locator('#nju-commit').isDisabled(), true);
    await app.evaluate(() => {
      globalThis.njuFixture.rows = [{ ...globalThis.njuFixture.rows[0], JASMC: '新教室', SKZC: '110' }];
    });
    await page.locator('#nju-preview').click();
    await page.locator('#nju-counts').getByText('新增 0 · 更新 2 · 移除 4 · 未变 0').waitFor();
    await page.locator('#nju-commit').click();
    await page.locator('#settings-page').waitFor({ state: 'hidden' });
    await page.locator('#calendar-page').waitFor({ state: 'visible' });
    stored = (await page.evaluate(() => window.calender.readEvents())).events;
    assert.equal(stored.length, 3);
    assert.equal(stored.find(event => event.id === imported.id).notes, '自己补充的备注');
    assert.equal(stored.find(event => event.id === imported.id).important, true);
    assert.equal(await importedRow.locator('.event-extra').count(), 0);
    assert.equal(await importedRow.locator('.event-notes').isVisible(), true);
    assert.ok(stored.some(event => event.title === '保留我的安排'));
    await page.locator('#undo-delete').click();
    await page.waitForFunction(async () => (await window.calender.readEvents()).events.length === 7);

    await app.evaluate(() => globalThis.njuFixture.rows.push({ KCM: '自由安排课程', KSJC: '0', JSJC: '0' }));
    await openSettings();
    await page.locator('#nju-preview').click();
    await page.locator('#nju-warning-title').getByText('1 条安排未导入').waitFor();
    assert.equal(await page.locator('#nju-replace').isChecked(), false);
    assert.match(await page.locator('#nju-counts').innerText(), /移除 0/);
    await page.locator('#nju-cancel').click();
    assert.equal(await page.locator('#nju-replace').isChecked(), true);
    assert.equal(await page.locator('#nju-preview-panel').isVisible(), false);
    assert.equal((await page.evaluate(() => window.calender.readEvents())).events.length, 7);
    await app.evaluate(() => { globalThis.njuFixture.authenticated = false; });
    await openSettings();
    await page.locator('#nju-preview').click();
    const loginError = '登录已过期，请点击“读取学期”重新登录。';
    await page.locator('#nju-error').getByText(loginError, { exact: true }).waitFor();
    assert.equal(await page.locator('#nju-status').isVisible(), false);
    assert.equal(await page.locator('#settings-page').getByText(loginError, { exact: true }).count(), 1);
    await page.locator('#nju-refresh').click();
    await school.locator('#test-login').waitFor();
    assert.equal(app.windows().length, 2, 'Expired login reopens the school window instead of creating duplicates.');
    assert.equal(await page.locator('#nju-error').innerText(), '');
    await school.locator('#test-login').click();
    await page.waitForFunction(() => document.getElementById('nju-status').textContent.startsWith('已读取学期'));
    assert.equal((await page.evaluate(() => window.calender.readEvents())).events.length, 7);
    await app.evaluate(() => { globalThis.njuFixture.catalogError = true; });
    await page.locator('#nju-refresh').click();
    await page.locator('#nju-error').getByText('学校接口暂时不可用（503），请稍后重试。').waitFor();
    assert.equal(await page.locator('#nju-status').isVisible(), false);
    assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('https:')).isVisible()), false, 'A school outage should not reopen login.');
    await page.locator('#nju-cancel').click();
    assert.deepEqual(errors, []);
    console.log('PASS (mock school responses): automatic login, signed-in refresh, expired-session recovery, service errors, semester selection, preview, import, deduplication, updates, undo, personal edits, partial-data protection.');
  } catch (error) {
    const pages = app.windows();
    for (const window of pages) {
      console.error('Test window:', window.url(), await window.locator('#nju-dialog').innerText().catch(() => 'School fixture window'));
    }
    throw error;
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
