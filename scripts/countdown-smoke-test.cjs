const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { CountdownStore } = require('../app/countdown-store.cjs');
const dates = require('../app/calendar.js');

async function main() {
  const root = path.resolve(__dirname, '..');
  const testRoot = path.join(root, '.test-data');
  await fs.mkdir(testRoot, { recursive: true });
  const dataDirectory = await fs.mkdtemp(path.join(testRoot, 'countdown-ui-'));
  const today = dates.dateKey(new Date());
  const target = dates.shiftDay(today, 5);
  const futureStart = dates.shiftDay(today, 3);
  const store = new CountdownStore(dataDirectory);
  async function seed(title, date, extra = {}) {
    await store.mutate({ type: 'create', title, date, kind: 'countdown', repeat: 'none', pinned: false, color: null, notes: '', ...extra });
  }
  await seed('期末考试', target, { pinned: true });
  await seed('阅读计划', dates.shiftDay(today, 9));
  await seed('开始健身', dates.shiftDay(today, -18), { kind: 'countup', color: '#9871bf' });
  await seed('开始阅读', futureStart, { kind: 'countup' });
  await seed('已完成旅行', dates.shiftDay(today, -1));
  const env = { ...process.env, CALENDER_DATA_DIR: dataDirectory, CALENDER_TEST_MODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  const errors = [];
  async function launch() {
    app = await electron.launch({ cwd: root, env, args: ['.'], timeout: 30000 });
    const page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#add-countdown:not([disabled])').waitFor();
    await page.locator('#add-event:not([disabled])').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    return page;
  }
  async function screenshot(page, name) {
    await page.evaluate(() => document.getAnimations().forEach(animation => animation.finish()));
    await page.waitForTimeout(300);
    await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    await fs.writeFile(path.join(root, 'test-results', name), Buffer.from(png, 'base64'));
  }
  try {
    let page = await launch();
    assert.equal(await page.locator('#countdown-title').innerText(), '特殊日');
    assert.equal(await page.locator('#add-countdown').getAttribute('aria-label'), '添加特殊日');
    const firstRow = page.locator('#countdown-list > .countdown-row').first();
    const examRow = page.locator('.countdown-row').filter({ hasText: '期末考试' });
    const examNumber = examRow.locator('.countdown-number');
    const futureCountup = page.locator('.countdown-row').filter({ hasText: '开始阅读' });
    assert.equal(await firstRow.locator('.countdown-entry-title').textContent(), '期末考试');
    assert.equal(await examNumber.textContent(), '5');
    assert.equal(await futureCountup.count(), 0);
    assert.equal(await page.locator('.countdown-row').filter({ hasText: '已完成旅行' }).count(), 0);
    await page.locator('#month-title').hover();
    const rowStyle = row => row.evaluate(element => ({
      background: getComputedStyle(element).backgroundColor,
      titleSize: getComputedStyle(element.querySelector('.countdown-entry-title')).fontSize,
      numberSize: getComputedStyle(element.querySelector('.countdown-number')).fontSize,
      height: element.offsetHeight,
    }));
    assert.deepEqual(await rowStyle(firstRow), await rowStyle(page.locator('#countdown-list > .countdown-row').nth(1)));
    await page.locator(`.calendar-day[data-date="${target}"].has-countdown`).waitFor();
    await screenshot(page, 'countdown-month.png');
    const panel = page.locator('#countdown-panel');
    const initial = (await panel.boundingBox()).height;
    const selectDay = date => page.locator(`.calendar-day[data-date="${date}"]`).click();
    await selectDay(dates.shiftDay(today, 2));
    assert.equal(await examNumber.textContent(), '3');
    assert.equal(await page.locator('.countdown-row').filter({ hasText: '开始健身' }).locator('.countdown-number').textContent(), '20');
    assert.equal(await futureCountup.count(), 0);
    await selectDay(futureStart);
    assert.equal(await futureCountup.locator('.countdown-number').textContent(), '当天');
    await selectDay(target);
    assert.equal(await examNumber.textContent(), '当天');
    assert.equal(await futureCountup.locator('.countdown-number').textContent(), '2');
    await selectDay(dates.shiftDay(target, 1));
    assert.equal(await examRow.count(), 0);
    assert.equal(await page.locator('.countdown-past').count(), 0);
    await page.locator('#go-today').click();
    assert.equal(await examNumber.textContent(), '5');
    assert.equal(await futureCountup.count(), 0);
    await page.locator('#countdown-collapse').click();
    assert.equal(await page.locator('#countdown-content').isVisible(), false);
    assert.ok((await panel.boundingBox()).height < initial);
    await selectDay(dates.shiftDay(today, 2));
    assert.equal(await page.locator('.countdown-header').innerText(), '特殊日');
    await page.locator('#countdown-collapse').click();
    assert.equal(await examNumber.textContent(), '3');
    await page.locator('#go-today').click();
    const divider = await page.locator('#countdown-divider').boundingBox();
    await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
    await page.mouse.down();
    await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2 + 75, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(height => document.querySelector('#countdown-panel').getBoundingClientRect().height > height + 40, initial);
    const resized = (await panel.boundingBox()).height;
    await page.locator('#countdown-expand').click();
    assert.ok((await panel.boundingBox()).height > resized);
    await page.locator('#countdown-expand').click();
    assert.ok(Math.abs((await panel.boundingBox()).height - resized) < 3);
    await examRow.locator('.countdown-entry').click();
    await page.locator(`.calendar-day[data-date="${target}"].selected`).waitFor();
    await page.locator('#agenda-countdowns').getByText('期末考试').waitFor();
    await page.locator('#add-countdown').click();
    assert.equal(await page.locator('#countdown-dialog-title').innerText(), '新建特殊日');
    assert.equal(await page.locator('#countdown-kind option[value="countdown"]').textContent(), '倒数日');
    assert.equal(await page.locator('#countdown-date').inputValue(), target);
    const leadDays = page.locator('#countdown-lead-days');
    assert.equal(await leadDays.inputValue(), '');
    await page.locator('#countdown-kind').selectOption('countup');
    assert.equal(await page.locator('#countdown-repeat-field').isVisible(), false);
    assert.equal(await leadDays.isVisible(), false);
    assert.equal(await leadDays.isDisabled(), true);
    await page.locator('#countdown-kind').selectOption('countdown');
    assert.equal(await page.locator('#countdown-repeat-field').isVisible(), true);
    await leadDays.fill('2');
    await page.locator('#countdown-name').fill('每年纪念日');
    await page.locator('#countdown-repeat').selectOption('yearly');
    await page.locator('#countdown-pinned').check();
    await page.locator('#save-countdown').click();
    await page.locator('#countdown-dialog').waitFor({ state: 'hidden' });
    const newCard = page.locator('.countdown-row').filter({ hasText: '每年纪念日' });
    await newCard.waitFor();
    await newCard.hover();
    await newCard.locator('[data-action="edit"]').click();
    assert.equal(await page.locator('#countdown-dialog-title').innerText(), '编辑特殊日');
    assert.equal(await page.locator('#countdown-repeat').inputValue(), 'yearly');
    assert.equal(await leadDays.inputValue(), '2');
    await page.locator('#delete-countdown').click();
    await newCard.waitFor({ state: 'detached' });
    await page.locator('#undo-delete').click();
    await newCard.waitFor();
    await selectDay(dates.shiftDay(target, 1));
    assert.equal(await newCard.count(), 0);
    await selectDay(dates.shiftDay(target, -3));
    assert.equal(await newCard.count(), 0);
    await selectDay(dates.shiftDay(target, -2));
    assert.equal(await newCard.locator('.countdown-number').textContent(), '2');
    await selectDay(target);
    assert.equal(await newCard.locator('.countdown-number').textContent(), '当天');
    await page.locator('[data-calendar-view="day"]').click();
    await page.locator('#day-countdown-slot #countdown-panel').waitFor();
    await page.locator('#previous-month').click();
    assert.equal(await examNumber.textContent(), '1');
    await page.locator('#next-month').click();
    assert.equal(await examNumber.textContent(), '当天');
    await screenshot(page, 'countdown-day.png');
    await page.locator('[data-page="plan"]').click();
    assert.equal(await page.locator('#day-countdown-slot').isVisible(), false);
    await page.locator('[data-page="calendar"]').click();
    await page.locator('[data-calendar-view="week"]').click();
    assert.equal(await page.locator('#countdown-toolbar').getAttribute('aria-label'), '特殊日');
    await page.locator('#countdown-toolbar').click();
    await page.locator('#countdown-popover #countdown-panel').waitFor();
    await screenshot(page, 'countdown-week.png');
    await examRow.locator('.countdown-entry').click();
    await page.locator(`.week-day-heading[data-week-date="${target}"].has-countdown`).waitFor();
    await page.locator('[data-calendar-view="year"]').click();
    await page.locator(`#year-view [data-year-date="${target}"].has-countdown`).waitFor();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => {
      const popover = document.querySelector('#countdown-popover');
      return getComputedStyle(popover).display === 'none' && !popover.getAnimations().length && !document.querySelector('.motion-region');
    });
    const togglePopover = () => page.evaluate(() => {
      const popover = document.querySelector('#countdown-popover');
      const toolbar = document.querySelector('#countdown-toolbar');
      toolbar.click();
      const style = getComputedStyle(popover);
      return {
        hidden: popover.hidden, inert: popover.inert, display: style.display, opacity: Number(style.opacity),
        transitions: popover.getAnimations().map(animation => animation.transitionProperty),
      };
    });
    const opening = await togglePopover();
    assert.equal(opening.hidden, false);
    assert.ok(opening.transitions.includes('opacity') && opening.opacity < 1);
    await page.waitForFunction(() => {
      const popover = document.querySelector('#countdown-popover');
      return getComputedStyle(popover).opacity === '1' && !popover.getAnimations().length;
    });
    const closing = await togglePopover();
    assert.equal(closing.hidden, true);
    assert.equal(closing.inert, true);
    assert.notEqual(closing.display, 'none');
    assert.ok(closing.transitions.includes('opacity'));
    await page.locator('#countdown-popover').waitFor({ state: 'hidden' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const immediateOpen = await togglePopover();
    assert.equal(immediateOpen.opacity, 1);
    assert.equal(immediateOpen.transitions.length, 0);
    const immediateClose = await togglePopover();
    assert.equal(immediateClose.display, 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('[data-calendar-view="month"]').click();
    await page.locator('#calendar-sidebar #countdown-panel').waitFor();
    await page.evaluate(() => window.CalenderTheme.saveMode('dark'));
    await screenshot(page, 'countdown-dark.png');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(850, 640));
    await screenshot(page, 'countdown-compact.png');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 820));
    await page.waitForFunction(height => Math.abs(document.querySelector('#countdown-panel').getBoundingClientRect().height - height) < 3, resized);
    await page.locator('#countdown-collapse').click();
    await app.close();
    page = await launch();
    assert.equal(await page.locator('#countdown-content').isVisible(), false);
    await page.locator('#countdown-collapse').click();
    assert.ok(Math.abs((await page.locator('#countdown-panel').boundingBox()).height - resized) < 3);
    assert.equal(await page.locator('.countdown-row').filter({ hasText: '每年纪念日' }).count(), 0);
    await page.locator(`.calendar-day[data-date="${dates.shiftDay(target, -2)}"]`).click();
    assert.equal(await page.locator('.countdown-row').filter({ hasText: '每年纪念日' }).locator('.countdown-number').textContent(), '2');
    assert.deepEqual(errors, []);
    console.log('Countdown desktop smoke test passed.');
  } finally { if (app) await app.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
