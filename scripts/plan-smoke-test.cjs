const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { TaskStore } = require('../app/store.cjs');
const { EventStore } = require('../app/event-store.cjs');
const dates = require('../app/calendar.js');

async function main() {
  const root = path.resolve(__dirname, '..');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  const dataDirectory = await fs.mkdtemp(path.join(root, '.test-data', 'plan-'));
  const today = dates.dateKey(new Date());
  const target = dates.weekDays(today).find(date => date && date !== today);
  const dueDate = dates.shiftDay(today, 8);
  const store = new TaskStore(dataDirectory);
  const [unplanned] = await store.mutate({ type: 'create', title: '学习强化学习', dueDate, categoryId: 'task-study' });
  const [backlog] = await store.mutate({ type: 'create', title: '准备汇报', dueDate, categoryId: 'task-work' });
  const poolDueDate = dates.shiftDay(target, 2);
  const [poolDue] = await store.mutate({ type: 'create', title: '准备答辩', dueDate: poolDueDate, categoryId: 'task-study' });
  await store.mutate({ type: 'create', title: '阅读论文', categoryId: 'task-study' });
  await store.mutate({ type: 'create', title: '整理笔记', plannedDate: today, categoryId: 'task-work' });
  await store.mutate({ type: 'create', title: '收拾书桌', plannedDate: today, categoryId: 'task-life' });
  await new EventStore(dataDirectory).mutate({ type: 'create', title: '小组讨论', date: target, allDay: true });
  const env = { ...process.env, CALENDER_DATA_DIR: dataDirectory, CALENDER_TEST_MODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const errors = [];
  let app;
  async function launch() {
    app = await electron.launch({
      ...(process.env.CALENDER_EXECUTABLE ? { executablePath: process.env.CALENDER_EXECUTABLE, args: [] } : { args: ['.'] }),
      cwd: root, env, timeout: 30000,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#quick-title:not([disabled])').waitFor({ state: 'attached' });
    await page.locator('#add-event:not([disabled])').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    return page;
  }
  async function screenshot(name) {
    if (process.env.CALENDER_SCREENSHOTS !== '1') return;
    await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
    const page = await app.firstWindow();
    await page.evaluate(() => document.getAnimations().forEach(animation => animation.finish()));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64');
    });
    await fs.writeFile(path.join(root, 'test-results', name), Buffer.from(png, 'base64'));
  }
  try {
    let page = await launch();
    await page.locator('[data-page="plan"]').click();
    await page.locator('.plan-week-grid').waitFor();
    assert.equal(await page.locator('.plan-week-day').count(), 7);
    assert.equal(await page.locator('#plan-day-list .plan-task-row').count(), 2);
    const dayTask = () => page.locator(`#plan-day-list [data-id="${unplanned.id}"]`);
    const poolTask = () => page.locator(`#plan-pool-list [data-id="${unplanned.id}"]`);
    await poolTask().locator('[data-action="assign"]').click();
    await dayTask().waitFor();
    assert.equal(await dayTask().evaluate(row => row.style.getPropertyValue('--stripe')), '#5387c4');
    await screenshot('plan-week.png');
    await page.locator(`.plan-week-task[data-plan-task="${unplanned.id}"]`).dragTo(page.locator(`.plan-week-day[data-plan-drop="${target}"] .plan-week-heading`));
    await page.waitForFunction(date => document.querySelector('#plan-day-detail').dataset.planDrop === date, target);
    await dayTask().waitFor();
    await page.locator('[data-plan-view="month"]').click();
    assert.equal(await page.locator(`.plan-month-day[data-plan-select="${target}"] [data-plan-task="${unplanned.id}"]`).count(), 1);
    await page.locator(`#plan-pool-list [data-id="${backlog.id}"]`).dragTo(page.locator(`.plan-month-day[data-plan-select="${target}"]`));
    await page.locator(`#plan-day-list [data-id="${backlog.id}"]`).waitFor();
    await screenshot('plan-month.png');
    await page.locator('[data-plan-view="day"]').click();
    assert.equal(await page.locator('#plan-page #day-panel #plan-day-detail').count(), 1);
    await page.locator('#day-timeline .week-event-name').getByText('小组讨论', { exact: true }).waitFor();
    const remainingAt = (due, base) => {
      const days = (Date.parse(due) - Date.parse(base)) / 86400000;
      return days < 0 ? `逾期 ${-days} 天` : days === 0 ? '今天到期' : `剩 ${days} 天`;
    };
    const poolDueRow = () => page.locator(`#plan-pool-list [data-id="${poolDue.id}"]`);
    const poolDueRemaining = () => poolDueRow().locator('.task-remaining').textContent();
    assert.equal(await dayTask().locator('.task-remaining').textContent(), remainingAt(dueDate, target));
    assert.equal(await poolDueRemaining(), remainingAt(poolDueDate, target));
    for (let offset = 1; offset <= 3; offset++) {
      await page.locator('#plan-next').click();
      assert.equal(await poolDueRemaining(), remainingAt(poolDueDate, dates.shiftDay(target, offset)));
    }
    for (let offset = 0; offset < 3; offset++) await page.locator('#plan-previous').click();
    assert.equal(await poolDueRemaining(), remainingAt(poolDueDate, target));
    await page.locator('[data-page="calendar"]').click();
    await page.locator('#calendar-page #day-panel').waitFor();
    assert.equal(await page.locator('#plan-day-detail').getAttribute('data-plan-drop'), target);
    await page.locator('[data-page="plan"]').click();
    await page.locator('#plan-page #day-panel').waitFor();
    assert.equal(await page.locator('#plan-day-detail').getAttribute('data-plan-drop'), target);
    await dayTask().locator('.task-edit:not(.plan-task-action)').click();
    assert.equal(await page.locator('#task-plan-date').inputValue(), target);
    assert.equal(await page.locator('#task-date').inputValue(), dueDate);
    await page.locator('#task-plan-date').fill(today.replaceAll('-', '/'));
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#plan-day-detail').getAttribute('data-plan-drop'), today);
    await dayTask().locator('[data-action="toggle"]').click();
    await dayTask().locator('.task-check[aria-pressed="true"]').waitFor();
    await page.locator('[data-page="tasks"]').click();
    await page.locator('[data-view="completed"]').click();
    await page.locator(`#task-list [data-id="${unplanned.id}"]`).waitFor();
    await page.locator('[data-page="plan"]').click();
    await page.keyboard.press('Control+z');
    await dayTask().locator('.task-check[aria-pressed="false"]').waitFor();
    await page.locator('#toggle-plan-pool').click();
    await dayTask().locator('[data-action="unplan"]').click();
    await poolTask().waitFor();
    await page.keyboard.press('Control+z');
    await dayTask().waitFor();
    await page.locator('#add-plan-task').click();
    assert.equal(await page.locator('#task-plan-date').inputValue(), today);
    await page.locator('#task-title').fill('今日阅读');
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    await page.locator('#plan-day-list .task-title').getByText('今日阅读', { exact: true }).waitFor();
    await screenshot('plan-day.png');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(850, 640));
    await page.locator('[data-plan-view="week"]').click();
    assert.equal(await page.locator('#plan-main').evaluate(el => el.scrollWidth > el.clientWidth), false);
    await app.close();
    page = await launch();
    await page.locator('[data-page="plan"]').click();
    await dayTask().waitFor();
    assert.equal(await page.locator('#plan-day-list .task-title').getByText('今日阅读', { exact: true }).count(), 1);
    const saved = (await new TaskStore(dataDirectory).read()).find(task => task.id === unplanned.id);
    assert.equal(saved.dueDate, dueDate);
    assert.equal(saved.plannedDate, today);
    assert.equal(saved.completed, false);
    assert.deepEqual(errors, []);
    console.log('PASS: plan day/week/month, assignment, drag, rescheduling, task and event display, undo, compact layout and persistence.');
  } finally { if (app) await app.close().catch(() => {}); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
