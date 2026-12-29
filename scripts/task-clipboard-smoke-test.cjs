const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { TaskStore } = require('../app/store.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  const dataDirectory = await fs.mkdtemp(path.join(root, '.test-data', 'task-clipboard-'));
  const store = new TaskStore(dataDirectory);
  const [source] = await store.mutate({ type: 'create', title: '原始事项', notes: '原始备注', categoryId: 'task-work',
    dueDate: '2026-12-25', plannedDate: '2026-12-24', plannedStartTime: '08:00', plannedEndTime: '09:00' });
  const [target] = await store.mutate({ type: 'create', title: '目标事项', categoryId: 'task-life',
    dueDate: '2027-02-20', dueCalendar: 'lunar', plannedDate: '2027-02-18', plannedCalendar: 'lunar' });
  await store.mutate({ type: 'toggle', id: target.id });
  const originalTasks = await store.read();
  const originalTarget = originalTasks.find(task => task.id === target.id);
  const draft = { title: '尚未保存的事项', categoryId: 'task-study', notes: '尚未保存的备注\n第二行', important: true,
    plannedStartTime: '09:30', plannedEndTime: '10:30' };
  const env = { ...process.env, CALENDER_DATA_DIR: dataDirectory, CALENDER_TEST_MODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const errors = [];
  let app, page;
  async function launch() {
    app = await electron.launch({
      ...(process.env.CALENDER_EXECUTABLE ? { executablePath: process.env.CALENDER_EXECUTABLE, args: [] } : { args: ['.'] }),
      cwd: root, env, timeout: 30000,
    });
    page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await ready();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
  }
  async function ready() {
    await page.locator('#quick-title:not([disabled])').waitFor({ state: 'attached' });
    await page.locator('#add-event:not([disabled])').waitFor();
    await page.locator('[data-page="tasks"]').click();
    await page.locator('#tasks-page').waitFor();
    await page.locator('#calendar-page').waitFor({ state: 'hidden' });
  }
  const readTasks = async () => (await page.evaluate(() => window.calender.read())).tasks;
  const edit = async id => {
    await page.locator(`#task-list [data-id="${id}"] [data-action="edit"]`).click();
    await page.locator('#task-dialog').waitFor();
  };
  const create = async () => {
    await page.locator('#tasks-page').waitFor();
    await page.locator('#settings-page').waitFor({ state: 'hidden' });
    await page.keyboard.press('Control+n');
    await page.locator('#task-dialog').waitFor();
  };
  const cancel = async () => {
    await page.locator('#cancel-dialog').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
  };
  const save = async () => {
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
  };
  const formFields = () => page.evaluate(() => {
    const value = id => document.getElementById(id).value;
    return { title: value('task-title'), categoryId: value('task-category'), notes: value('task-notes'),
      important: document.getElementById('task-important').checked,
      plannedStartTime: value('task-plan-start'), plannedEndTime: value('task-plan-end') };
  });
  const eventClipboards = () => page.evaluate(() => ['calender-event-clipboard', 'calender-day-clipboard'].map(key => localStorage.getItem(key)));
  try {
    await launch();
    // Seed independent clipboard contents so accidental overwrites are observable.
    await page.evaluate(() => {
      const event = { title: '日程粘贴板', categoryId: '', color: null, location: '', notes: '',
        allDay: false, important: false, startTime: '11:00', endTime: '12:00' };
      localStorage.setItem('calender-event-clipboard', JSON.stringify(event));
      localStorage.setItem('calender-day-clipboard', JSON.stringify({ version: 1, events: [event] }));
    });
    const independentClipboards = await eventClipboards();
    await edit(source.id);
    assert.equal(await page.locator('#paste-task').isDisabled(), true);
    await page.locator('#task-title').fill(draft.title);
    await page.locator('#task-category').selectOption(draft.categoryId);
    await page.locator('#task-notes').fill(draft.notes);
    await page.locator('#task-important').check();
    await page.locator('#task-plan-start').fill('0930');
    await page.locator('#task-plan-end').fill('1030');
    await page.locator('#copy-task').click();
    assert.equal(await page.locator('#toast-message').textContent(), '已复制');
    await cancel();
    assert.deepEqual(await readTasks(), originalTasks, 'Copying unsaved fields and canceling must not write tasks.');

    await create();
    await page.locator('#paste-task').click();
    assert.deepEqual(await formFields(), draft);
    assert.equal(await page.locator('#task-date').inputValue(), '');
    assert.equal(await page.locator('#task-plan-date').inputValue(), '');
    assert.equal(await page.locator('#task-plan-start-picker').inputValue(), '09:30');
    assert.equal(await page.locator('#task-plan-end-picker').inputValue(), '10:30');
    await page.locator('#save-task').click();
    await page.locator('#form-error').getByText('填写时间段前，请先选择计划日期。', { exact: true }).waitFor();
    assert.equal(await page.locator('#copy-task').isEnabled(), true);
    assert.equal(await page.locator('#paste-task').isEnabled(), true);
    assert.deepEqual(await readTasks(), originalTasks);
    await page.locator('#task-date').fill('2027-01-10');
    await page.locator('#task-plan-date').fill('2027-01-05');
    await page.locator('#paste-task').click();
    assert.equal(await page.locator('#task-date').inputValue(), '2027-01-10');
    assert.equal(await page.locator('#task-plan-date').inputValue(), '2027-01-05');
    await page.evaluate(() => document.getElementById('task-form').addEventListener('submit', () => {
      window.clipboardBusyState = ['copy-task', 'paste-task'].map(id => document.getElementById(id).disabled);
    }, { once: true }));
    await save();
    assert.deepEqual(await page.evaluate(() => window.clipboardBusyState), [true, true]);
    const created = (await readTasks()).find(task => !originalTasks.some(original => original.id === task.id));
    assert.ok(created);
    assert.equal(created.title, draft.title);
    assert.equal(created.notes, draft.notes);
    assert.equal(created.dueDate, '2027-01-10');
    assert.equal(created.plannedDate, '2027-01-05');
    assert.equal(created.completed, false);
    assert.equal(created.completedAt, null);
    await page.locator('[data-page="tasks"]').click();
    await page.keyboard.press('Control+z');
    await page.waitForFunction(async count => (await window.calender.read()).tasks.length === count, originalTasks.length);
    assert.deepEqual(await readTasks(), originalTasks, 'Saving pasted fields must use the existing undo flow.');

    await page.locator('[data-view="completed"]').click();
    await edit(target.id);
    await page.locator('#paste-task').click();
    assert.deepEqual(await formFields(), draft);
    for (const [id, expected] of [['task-date', target.dueDate], ['task-plan-date', target.plannedDate],
      ['task-date-calendar', 'lunar'], ['task-plan-date-calendar', 'lunar']]) {
      assert.equal(await page.locator(`#${id}`).inputValue(), expected);
    }
    await cancel();
    assert.deepEqual(await readTasks(), originalTasks, 'Canceling a paste into an existing task must discard it.');
    await edit(target.id);
    await page.locator('#paste-task').click();
    await save();
    const saved = (await readTasks()).find(task => task.id === target.id);
    assert.deepEqual(saved, { ...originalTarget, ...draft });
    assert.deepEqual((await readTasks()).find(task => task.id === source.id), source);
    assert.deepEqual(await eventClipboards(), independentClipboards);
    console.log('PASS: unsaved copy, date/calendar preservation, time pickers, validation, create/update, cancel, busy state, undo and clipboard isolation.');

    await app.close();
    await launch();
    await create();
    assert.equal(await page.locator('#paste-task').isEnabled(), true);
    await page.locator('#paste-task').click();
    assert.deepEqual(await formFields(), draft, 'Clipboard must survive an app restart.');
    await cancel();
    await page.locator('#open-settings').click();
    await page.locator('#task-category-list [data-id="task-study"] .remove-kind').click();
    await page.locator('#transfer-category').selectOption('');
    await page.locator('#confirm-remove').click();
    await page.locator('#remove-category').waitFor({ state: 'hidden' });
    await page.locator('#settings-back').click();
    await create();
    await page.locator('#paste-task').click();
    assert.equal(await page.locator('#task-category').inputValue(), '');
    assert.equal(await page.locator('#edit-task-category').isDisabled(), true);
    await page.locator('#task-notes').fill('');
    await page.locator('#task-important').uncheck();
    await page.locator('#task-plan-start').fill('');
    await page.locator('#task-plan-end').fill('');
    await page.locator('#copy-task').click();
    await page.locator('#task-notes').fill('待覆盖备注');
    await page.locator('#task-important').check();
    await page.locator('#task-plan-start').fill('13:00');
    await page.locator('#task-plan-end').fill('14:00');
    await page.locator('#paste-task').click();
    assert.deepEqual(await formFields(), { ...draft, categoryId: '', notes: '', important: false, plannedStartTime: '', plannedEndTime: '' });
    assert.equal(await page.locator('#task-plan-start-picker').inputValue(), '');
    assert.equal(await page.locator('#task-plan-end-picker').inputValue(), '');
    await cancel();
    assert.deepEqual(await eventClipboards(), independentClipboards);
    for (const invalid of ['{invalid', JSON.stringify({ ...draft, important: 'true' })]) {
      await page.evaluate(value => localStorage.setItem('calender-task-clipboard', value), invalid);
      await page.reload();
      await ready();
      await create();
      assert.equal(await page.locator('#paste-task').isDisabled(), true);
      assert.equal(await page.locator('#copy-task').isEnabled(), true);
      await cancel();
    }
    assert.deepEqual(errors, []);
    console.log('PASS: restart persistence, deleted-category fallback, empty-field overwrite and corrupt clipboard recovery.');
  } finally { if (app) await app.close().catch(() => {}); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
