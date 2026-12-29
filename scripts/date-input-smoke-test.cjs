const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const lunar = require('../app/lunar.js');

async function main() {
  const root = path.resolve(__dirname, '..');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  const dataDirectory = await fs.mkdtemp(path.join(root, '.test-data', 'date-input-'));
  const env = { ...process.env, CALENDER_DATA_DIR: dataDirectory, CALENDER_TEST_MODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    ...(process.env.CALENDER_EXECUTABLE ? { executablePath: process.env.CALENDER_EXECUTABLE, args: [] } : { args: ['.'] }),
    cwd: root, env, timeout: 30000,
  });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#add-event:not([disabled])').waitFor();
    await page.locator('#add-countdown:not([disabled])').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    await page.clock.setFixedTime(new Date(2026, 11, 19, 12));
    await page.evaluate(() => selectDate('2030-06-10', false, 'month'));

    await page.locator('#add-event').click();
    await page.locator('#event-title').fill('日期输入日程');
    await page.locator('#event-all-day').check();
    await page.locator('#event-date').fill('2026-02-30');
    await page.locator('#event-date').press('Enter');
    await page.locator('#event-form-error').getByText('2 月没有 30 日', { exact: false }).waitFor();
    assert.equal(await page.locator('#event-date').inputValue(), '2026-02-30');
    assert.equal(await page.locator('#event-date').evaluate(input => input === document.activeElement), true);
    assert.equal((await page.evaluate(() => window.calender.readEvents())).events.length, 0);

    await page.locator('#event-date').fill('２０２６ . １２ . １９');
    assert.equal(await page.locator('#event-date').inputValue(), '２０２６ . １２ . １９');
    assert.equal(await page.locator('#event-date-hint').isVisible(), true);
    await page.locator('#event-title').focus();
    assert.equal(await page.locator('#event-date').inputValue(), '2026-12-19');
    assert.equal(await page.locator('#event-date-hint').isVisible(), false);

    // Exercise the button's picker seeding without opening an OS calendar over the test.
    await page.locator('#event-date').fill('明天');
    await page.locator('#event-date-picker').evaluate(input => {
      input.showPicker = () => { input.dataset.opened = 'yes'; };
    });
    await page.locator('[data-date-picker="event-date"]').click();
    assert.equal(await page.locator('#event-date-picker').getAttribute('data-opened'), 'yes');
    assert.equal(await page.locator('#event-date-picker').inputValue(), '2026-12-20');
    await page.locator('#event-date-picker').evaluate(input => {
      delete input.showPicker;
      input.value = '2026-12-21';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(await page.locator('#event-date').inputValue(), '2026-12-21');
    await page.locator('#event-date').fill('明天');
    await page.locator('#event-date').press('Enter');
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    let event = (await page.evaluate(() => window.calender.readEvents())).events[0];
    assert.equal(event.date, '2026-12-20', 'Enter must parse before blur and use the system day, not the selected calendar day');

    const eventRow = page.locator(`.event-row[data-id="${event.id}"]`);
    await eventRow.hover();
    await eventRow.locator('.event-edit').click();
    assert.equal(await page.locator('#event-date').inputValue(), '2026-12-20');
    await page.locator('#event-date').fill('12/19');
    await page.locator('#event-date-calendar').selectOption('lunar');
    assert.equal(await page.locator('#event-date').inputValue(), '2026-12-19');
    assert.equal(await page.locator('#event-date-lunar-button').isVisible(), true);
    await page.locator('#event-date-lunar-button').click();
    await page.locator('#lunar-picker-year').selectOption('2025');
    await page.locator('#lunar-picker-month').selectOption('6L');
    await page.locator('#lunar-picker-day').selectOption('1');
    const lunarDate = lunar.getSolar({ year: 2025, month: 6, day: 1, isLeapMonth: true });
    await page.locator('#lunar-picker-save').click();
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    event = (await page.evaluate(() => window.calender.readEvents())).events[0];
    assert.equal(event.date, lunarDate);
    assert.equal(event.dateCalendar, 'lunar');
    await page.locator(`.event-row[data-id="${event.id}"]`).hover();
    await page.locator(`.event-row[data-id="${event.id}"] .event-edit`).click();
    assert.equal(await page.locator('#event-date-calendar').inputValue(), 'lunar');
    await page.locator('#event-date-calendar').selectOption('solar');
    assert.equal(await page.locator('#event-date').inputValue(), lunarDate);
    await page.locator('#cancel-event').click();

    await page.locator('#add-countdown').click();
    await page.locator('#countdown-name').fill('日期输入特殊日');
    await page.locator('#countdown-date').fill('12 月 19 号');
    await page.locator('#countdown-date').press('Enter');
    await page.locator('#countdown-dialog').waitFor({ state: 'hidden' });
    const countdown = (await page.evaluate(() => window.calender.readCountdowns())).items[0];
    assert.equal(countdown.date, '2026-12-19');
    await page.locator(`.countdown-row[data-countdown-id="${countdown.id}"] [data-action="edit"]`).click();
    assert.equal(await page.locator('#countdown-date').inputValue(), '2026-12-19');
    await page.locator('#cancel-countdown').click();

    await page.locator('[data-page="tasks"]').click();
    await page.locator('#quick-title:not([disabled])').waitFor();
    await page.locator('#quick-title').fill('日期输入任务');
    await page.locator('#quick-date').fill('下周一');
    await page.locator('#quick-date').press('Enter');
    const taskRow = page.locator('.task-row').filter({ hasText: '日期输入任务' });
    await taskRow.waitFor();
    let task = (await page.evaluate(() => window.calender.read())).tasks[0];
    assert.equal(task.dueDate, '2026-12-21');
    assert.equal(await page.locator('#quick-date').inputValue(), '');
    await taskRow.locator('[data-action="edit"]').click();
    assert.equal(await page.locator('#task-date').inputValue(), '2026-12-21');
    await page.locator('#task-date').fill('26/12/19');
    await page.locator('#save-task').click();
    await page.locator('#form-error').getByText('四位年份', { exact: false }).waitFor();
    assert.equal(await page.locator('#task-date').inputValue(), '26/12/19');
    assert.equal((await page.evaluate(() => window.calender.read())).tasks[0].dueDate, '2026-12-21');
    await page.locator('#task-date').fill('');
    await page.locator('#task-plan-date').fill('明天');
    // A single edit keeps its original system-day reference across midnight.
    await page.clock.setFixedTime(new Date(2026, 11, 20, 0, 1));
    await page.locator('#task-plan-date').press('Enter');
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    task = (await page.evaluate(() => window.calender.read())).tasks[0];
    assert.equal(task.dueDate, '');
    assert.equal(task.plannedDate, '2026-12-20');
    await taskRow.locator('[data-action="edit"]').click();
    assert.equal(await page.locator('#task-date').inputValue(), '');
    assert.equal(await page.locator('#task-plan-date').inputValue(), '2026-12-20');
    await page.locator('#cancel-dialog').click();

    // Local IPC fixtures exercise only the course date input, without school login or networking.
    await app.evaluate(({ ipcMain }) => {
      globalThis.datePreviewRequests = [];
      ipcMain.removeHandler('nju:status');
      ipcMain.handle('nju:status', () => ({ ok: true, state: {
        phase: 'ready', message: '', currentId: 'date-fixture',
        semesters: [{ id: 'date-fixture', label: '日期输入测试学期', startDate: '2026-12-14' }],
        periods: [['08:00', '08:50']],
      } }));
      ipcMain.removeHandler('nju:preview');
      ipcMain.handle('nju:preview', (_event, options) => {
        globalThis.datePreviewRequests.push(options.startDate);
        return { ok: true, courseCount: 1, token: 'date-fixture', replace: true, warnings: [],
          counts: { added: 1, updated: 0, removed: 0, unchanged: 0 },
          events: [{ title: '日期输入课程', date: options.startDate, startTime: '08:00', endTime: '08:50', location: '' }],
        };
      });
    });
    await page.locator('#open-settings').click();
    await page.locator('#nju-preview:not([disabled])').waitFor();
    await page.locator('#nju-start').fill('2026-02-30');
    await page.evaluate(() => document.getElementById('nju-form').requestSubmit());
    await page.locator('#nju-error').getByText('2 月没有 30 日', { exact: false }).waitFor();
    assert.equal(await page.locator('#nju-start').evaluate(input => input === document.activeElement), true);
    assert.deepEqual(await app.evaluate(() => globalThis.datePreviewRequests), []);
    await page.locator('#nju-start').fill('下周一');
    await page.evaluate(() => document.getElementById('nju-form').requestSubmit());
    await page.locator('#nju-preview-panel').waitFor();
    assert.equal(await page.locator('#nju-start').inputValue(), '2026-12-21');
    assert.deepEqual(await app.evaluate(() => globalThis.datePreviewRequests), ['2026-12-21']);
    await page.locator('#nju-start-picker').evaluate(input => {
      input.value = '2026-12-28';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(await page.locator('#nju-start').inputValue(), '2026-12-28');
    assert.equal(await page.locator('#nju-preview-panel').isVisible(), false);
    assert.equal(await page.locator('#nju-commit').isDisabled(), true);

    for (const id of ['event-date', 'countdown-date', 'quick-date', 'task-date', 'task-plan-date', 'nju-start']) {
      assert.equal(await page.locator(`#${id}`).getAttribute('type'), 'text', id);
      assert.equal(await page.locator(`#${id}-picker`).getAttribute('type'), 'date', id);
      assert.equal(await page.locator(`[data-date-picker="${id}"]`).count(), 1, id);
    }
    assert.deepEqual(errors, []);
    console.log('Desktop date inputs passed: all six entries, validation, Enter submission, edit persistence, midnight reference, solar picker and lunar round trip.');
  } finally {
    await app.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
