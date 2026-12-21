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
    await page.locator('#quick-title:not([disabled])').waitFor({ state: 'attached' });
    await page.locator('#add-event:not([disabled])').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    return page;
  };
  const screenshot = async (page, name) => {
    if (process.env.CALENDER_SCREENSHOTS !== '1') return;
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
    await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
    const selectedDate = await page.locator('.calendar-day.selected').getAttribute('data-date');
    await page.locator('#events-empty').getByText('暂无日程').waitFor();
    assert.ok(await page.locator('.calendar-day').count() >= 42);
    const selectionStyles = await page.evaluate(() => ({
      body: getComputedStyle(document.body).userSelect,
      titlebar: getComputedStyle(document.querySelector('.titlebar-name')).userSelect,
      input: getComputedStyle(document.getElementById('event-title')).userSelect,
      textarea: getComputedStyle(document.getElementById('event-notes')).userSelect,
      select: getComputedStyle(document.getElementById('sort')).userSelect,
    }));
    assert.deepEqual(selectionStyles, { body: 'none', titlebar: 'none', input: 'text', textarea: 'text', select: 'text' });
    const settingsButton = page.locator('#open-settings');
    assert.equal(await settingsButton.isVisible(), true);
    assert.equal(await page.locator('#settings-panel').count(), 0);
    assert.equal(await page.locator('#nju-dialog').count(), 0);
    assert.equal(await page.locator('.month-header #import-nju').count(), 0);
    assert.equal(await page.locator('#import-nju').count(), 0);
    const settingsBox = await settingsButton.boundingBox();
    const windowSize = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert.ok(settingsBox.x < 32 && settingsBox.y > windowSize.height * 0.7, 'Settings icon sits in the bottom-left corner.');
    assert.equal(await page.locator('#settings-page').isVisible(), false);
    await settingsButton.click();
    await page.locator('#settings-page').waitFor({ state: 'visible' });
    await page.locator('#calendar-page').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.getElementById('nju-status').textContent !== '正在读取登录状态…');
    assert.equal(await settingsButton.getAttribute('aria-current'), 'page');
    assert.equal(await settingsButton.evaluate(element => element.classList.contains('active')), true);
    assert.equal(await page.locator('#settings-back').isVisible(), true);
    assert.equal(await page.locator('#nju-cancel').isVisible(), true);
    assert.equal(await page.locator('#nju-commit').isVisible(), true);
    assert.equal(await page.locator('#nju-commit').isDisabled(), true);
    assert.equal(await page.locator('.settings-footer').count(), 0);
    assert.equal(await page.locator('#nju-commit').evaluate(el => el.closest('.settings-section')?.getAttribute('aria-labelledby')), 'nju-settings-title');
    await screenshot(page, 'settings-page.png');
    await page.locator('#settings-back').click();
    await page.locator('#settings-page').waitFor({ state: 'hidden' });
    await page.locator('#calendar-page').waitFor({ state: 'visible' });
    assert.equal(await settingsButton.getAttribute('aria-current'), null);
    await screenshot(page, 'calendar-empty.png');
    const viewport = page.locator('#calendar-scroll');
    const agendaBeforeScroll = await page.locator('#agenda-title').innerText();
    const monthBeforeScroll = await page.locator('#month-title').innerText();
    const initialTop = await viewport.evaluate(element => element.scrollTop);
    const rowHeight = await page.locator('.calendar-week').first().evaluate(element => element.getBoundingClientRect().height);
    await viewport.hover();
    await page.mouse.wheel(0, 18);
    await page.waitForFunction(before => document.getElementById('calendar-scroll').scrollTop > before + 1, initialTop);
    const smallMovement = await viewport.evaluate(element => element.scrollTop) - initialTop;
    assert.ok(smallMovement > 0 && smallMovement < rowHeight, 'Precision scrolling should move within a week.');
    const viewportHeight = await viewport.evaluate(element => element.clientHeight);
    await page.mouse.wheel(0, viewportHeight * 1.5);
    await page.waitForFunction(before => document.getElementById('month-title').textContent !== before, monthBeforeScroll);
    assert.equal(await page.locator('#agenda-title').innerText(), agendaBeforeScroll);
    const scrolledMonth = await page.locator('#month-title').innerText();
    // Buffer trimming changes scrollTop without moving the date visible to the user.
    const visiblePosition = element => {
      const rows = Array.from(element.querySelectorAll('.calendar-week'));
      const height = rows[0].getBoundingClientRect().height;
      const index = Math.floor(element.scrollTop / height);
      return { week: rows[index].dataset.week, offset: element.scrollTop - index * height };
    };
    const calendarPosition = await viewport.evaluate(visiblePosition);
    await page.locator('.agenda-panel').hover();
    await page.mouse.wheel(0, 450);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const positionAfterAgendaWheel = await viewport.evaluate(visiblePosition);
    assert.equal(positionAfterAgendaWheel.week, calendarPosition.week);
    assert.ok(Math.abs(positionAfterAgendaWheel.offset - calendarPosition.offset) < 1);
    await viewport.hover();
    await page.mouse.wheel(0, -viewportHeight * 1.5);
    await page.waitForFunction(before => document.getElementById('month-title').textContent !== before, scrolledMonth);
    for (let gesture = 0; gesture < 8; gesture++) {
      await page.mouse.wheel(0, viewportHeight * 1.2);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    const scrollAnchor = element => {
      const rows = Array.from(element.querySelectorAll('.calendar-week'));
      const height = rows[0].getBoundingClientRect().height;
      const index = Math.floor(element.scrollTop / height);
      return { week: rows[index].dataset.week, offset: element.scrollTop - index * height };
    };
    const anchorBeforeTrim = await viewport.evaluate(scrollAnchor);
    await page.waitForFunction(() => document.querySelectorAll('.calendar-week').length <= 44);
    const anchorAfterTrim = await viewport.evaluate(scrollAnchor);
    assert.equal(anchorAfterTrim.week, anchorBeforeTrim.week);
    assert.ok(Math.abs(anchorAfterTrim.offset - anchorBeforeTrim.offset) < 2, 'Pruning distant weeks should preserve the visible position.');
    const renderedDates = await page.locator('.calendar-day').evaluateAll(buttons => buttons.map(button => button.dataset.date));
    assert.equal(new Set(renderedDates).size, renderedDates.length);
    assert.equal(await page.evaluate(days => days.every((date, index) => !index || window.CalenderDates.shiftDay(days[index - 1], 1) === date), renderedDates), true);
    assert.equal(await page.locator('#agenda-title').innerText(), agendaBeforeScroll);
    await screenshot(page, 'calendar-scroll-forward.png');
    for (let gesture = 0; gesture < 8; gesture++) {
      await page.mouse.wheel(0, -viewportHeight * 1.2);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    const reverseAnchor = await viewport.evaluate(scrollAnchor);
    assert.ok(reverseAnchor.week < anchorAfterTrim.week, 'Reverse scrolling should load earlier weeks.');
    await page.waitForFunction(() => document.querySelectorAll('.calendar-week').length <= 44);
    const reverseAfterTrim = await viewport.evaluate(scrollAnchor);
    assert.equal(reverseAfterTrim.week, reverseAnchor.week);
    assert.ok(Math.abs(reverseAfterTrim.offset - reverseAnchor.offset) < 2);
    const reverseDates = await page.locator('.calendar-day').evaluateAll(buttons => buttons.map(button => button.dataset.date));
    assert.equal(new Set(reverseDates).size, reverseDates.length);
    assert.equal(await page.evaluate(days => days.every((date, index) => !index || window.CalenderDates.shiftDay(days[index - 1], 1) === date), reverseDates), true);
    const visibleDate = await viewport.evaluate(element => {
      const rows = Array.from(element.querySelectorAll('.calendar-week'));
      const height = rows[0].getBoundingClientRect().height;
      return rows[Math.ceil(element.scrollTop / height) + 1].querySelector('[data-date]').dataset.date;
    });
    await page.locator(`[data-date="${visibleDate}"]`).click();
    assert.equal(await page.locator('.calendar-day.selected').getAttribute('data-date'), visibleDate);
    await screenshot(page, 'calendar-scroll.png');
    for (const [boundary, delta, monthLabel] of [
      ['1900-01-01', -2000, '1900年1月'], ['9999-12-31', 2000, '9999年12月'],
    ]) {
      await page.evaluate(date => selectDate(date, false, 'month'), boundary);
      await viewport.hover();
      await page.mouse.wheel(0, delta);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.locator('#month-title').innerText(), monthLabel);
      assert.equal(await page.locator('.calendar-day').evaluateAll(buttons => buttons.every(button => button.dataset.date >= '1900-01-01' && button.dataset.date <= '9999-12-31')), true);
    }
    await page.locator('#go-today').click();
    assert.equal(await page.locator('.calendar-day.selected').getAttribute('data-date'), selectedDate);
    const todayStyle = await page.locator('.calendar-day.selected.is-today').evaluate(element => ({
      cell: getComputedStyle(element).backgroundColor,
      number: getComputedStyle(element.querySelector('.day-number')).backgroundColor,
      weight: getComputedStyle(element.querySelector('.day-number')).fontWeight,
    }));
    assert.deepEqual(todayStyle, { cell: 'rgb(243, 250, 246)', number: 'rgb(39, 116, 87)', weight: '600' });
    await page.locator('#add-event').click();
    assert.equal(await page.locator('#event-date').inputValue(), selectedDate);
    assert.equal((await page.locator('#event-dialog').innerText()).includes('可选'), false);
    assert.equal(await page.locator('#delete-event').isVisible(), false);
    await page.evaluate(() => {
      window.pickerCalls = [];
      const showPicker = HTMLInputElement.prototype.showPicker;
      HTMLInputElement.prototype.showPicker = function () {
        const result = showPicker.call(this);
        window.pickerCalls.push(this.id);
        return result;
      };
    });
    await page.locator('[data-time-picker="event-start"]').click();
    assert.deepEqual(await page.evaluate(() => window.pickerCalls), ['event-start-picker']);
    await page.keyboard.press('Escape');
    await page.locator('#event-start-picker').fill('13:45');
    assert.equal(await page.locator('#event-start').inputValue(), '13:45');
    await page.locator('[data-time-picker="event-end"]').click();
    assert.deepEqual(await page.evaluate(() => window.pickerCalls), ['event-start-picker', 'event-end-picker']);
    await page.keyboard.press('Escape');
    await page.locator('#event-end-picker').fill('15:15');
    assert.equal(await page.locator('#event-end').inputValue(), '15:15');
    await page.locator('#event-title').fill('项目讨论');
    await page.locator('#event-important').check();
    await page.locator('#event-location').fill('会议室 A');
    await page.locator('#event-start').fill('25:00');
    await page.locator('#save-event').click();
    await page.locator('#event-form-error').getByText('开始时间格式不正确，请输入 09:30 或 0930。').waitFor();
    assert.equal(await page.locator('.event-row').count(), 0);
    await page.locator('#event-start').fill('');
    await page.locator('#event-start').pressSequentially('1400');
    await page.locator('#event-end').fill('13:00');
    assert.equal(await page.locator('#event-start').inputValue(), '14:00');
    await page.locator('#save-event').click();
    await page.locator('#event-form-error').getByText('结束时间必须晚于开始时间。').waitFor();
    assert.equal(await page.locator('.event-row').count(), 0);
    await page.locator('#event-end').fill('15:00');
    await page.locator('#event-notes').fill('带上设计草稿\n确认下一步安排');
    await screenshot(page, 'time-input.png');
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    await page.locator('.event-title').getByText('项目讨论').waitFor();
    const initialEventFold = page.locator('.event-row').filter({ hasText: '项目讨论' }).locator('.note-fold');
    assert.equal(await initialEventFold.locator('.note-content').isVisible(), false);
    assert.equal(await initialEventFold.locator('.note-toggle').innerText(), '备注');
    await initialEventFold.locator('.note-toggle').click();
    await initialEventFold.locator('.note-content').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.event-notes').innerText(), '带上设计草稿\n确认下一步安排');
    await initialEventFold.locator('.note-toggle').click();
    await initialEventFold.locator('.note-content').waitFor({ state: 'hidden' });
    await page.locator('#add-event').click();
    await page.locator('#event-title').fill('家庭聚会');
    await page.locator('#event-start').fill('08:30');
    await page.locator('#event-all-day').check();
    await page.locator('#event-time-fields').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#event-time-fields').isVisible(), false);
    assert.equal(await page.locator('#event-start').isDisabled(), true);
    await page.locator('#event-all-day').uncheck();
    assert.equal(await page.locator('#event-start').inputValue(), '08:30');
    await page.locator('#event-all-day').check();
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.event-title').first().innerText(), '家庭聚会');
    assert.equal(await page.locator('.event-row').first().locator('.event-time').innerText(), '全天');
    assert.equal(await page.locator('.event-row').first().locator('.event-notes').count(), 0);
    const selectedDay = page.locator('.calendar-day.selected');
    const occupiedSlots = selectedDay.locator('.day-slot.has-event');
    assert.equal(await selectedDay.locator('.day-slot').count(), 8);
    assert.equal(await occupiedSlots.count(), 1);
    assert.equal(await occupiedSlots.first().getAttribute('class'), 'day-slot has-event kind-important');
    assert.equal(await occupiedSlots.first().getAttribute('title'), '14:00–16:00 · 重要：项目讨论');
    assert.equal(
      await occupiedSlots.first().evaluate(slot => getComputedStyle(slot, '::after').opacity),
      '0.5',
      'Marker opacity follows the event share inside the slot (1 hour of 2 hours).',
    );
    assert.equal(await selectedDay.locator('.day-slot:not(.has-event)').first().evaluate(element => {
      const marker = getComputedStyle(element, '::after');
      return marker.content === 'none' || marker.content === 'normal' || marker.opacity === '0';
    }), true);
    assert.equal(await selectedDay.locator('.day-allday').isVisible(), true);
    assert.equal(await selectedDay.locator('.day-allday').getAttribute('title'), '全天：家庭聚会');
    await screenshot(page, 'calendar-details.png');
    assert.equal(await page.locator('.event-delete').count(), 0);
    assert.equal(await page.locator('.event-row .event-edit').count(), 2);
    assert.equal(await page.locator('.event-row').filter({ hasText: '家庭聚会' }).locator('.event-edit').getAttribute('aria-label'), '编辑日程：家庭聚会');
    await page.locator('.event-title').getByText('项目讨论').click();
    assert.equal(await page.locator('#event-dialog').evaluate(dialog => dialog.open), false);
    await page.locator('.event-content').filter({ hasText: '家庭聚会' }).click();
    assert.equal(await page.locator('#event-dialog').evaluate(dialog => dialog.open), false);
    const discussionRow = page.locator('.event-row').filter({ hasText: '项目讨论' });
    const discussionEdit = discussionRow.locator('.event-edit');
    await page.mouse.move(5, 5);
    await page.waitForFunction(el => getComputedStyle(el).opacity === '0', await discussionEdit.elementHandle());
    assert.equal(await discussionEdit.evaluate(el => getComputedStyle(el).opacity), '0');
    await discussionRow.hover();
    await page.waitForFunction(el => getComputedStyle(el).opacity === '1', await discussionEdit.elementHandle());
    assert.equal(await discussionEdit.evaluate(el => getComputedStyle(el).opacity), '1');
    await screenshot(page, 'event-row-hover.png');
    await page.mouse.move(5, 5);
    await page.waitForFunction(el => getComputedStyle(el).opacity === '0', await discussionEdit.elementHandle());
    const titleBox = await discussionRow.locator('.event-title').boundingBox();
    await page.mouse.move(titleBox.x + 2, titleBox.y + titleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(titleBox.x + titleBox.width - 2, titleBox.y + titleBox.height / 2, { steps: 5 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.getSelection().toString()), '');

    const extraTitles = ['整理资料', '准备报告', '确认设计', '晚间阅读', '重要评审'];
    for (const title of extraTitles) {
      await page.locator('#add-event').click();
      await page.locator('#event-title').fill(title);
      if (title === '重要评审') {
        await page.locator('#event-important').check();
        await page.locator('#event-start').fill('20:00');
        await page.locator('#event-end').fill('21:00');
      }
      await page.locator('#save-event').click();
      await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    }
    assert.equal(await occupiedSlots.count(), 3);
    assert.deepEqual(
      await occupiedSlots.evaluateAll(nodes => nodes.map(node => node.getAttribute('class'))),
      ['day-slot has-event kind-personal', 'day-slot has-event kind-important', 'day-slot has-event kind-important'],
    );
    assert.equal(await occupiedSlots.nth(0).getAttribute('title'),
      '08:00–10:00 · 个人日程：整理资料 / 个人日程：准备报告 / 个人日程：确认设计 / 个人日程：晚间阅读');
    assert.equal(await occupiedSlots.nth(1).getAttribute('title'), '14:00–16:00 · 重要：项目讨论');
    assert.equal(await occupiedSlots.nth(2).getAttribute('title'), '20:00–22:00 · 重要：重要评审');
    assert.equal(
      await occupiedSlots.nth(0).evaluate(slot => getComputedStyle(slot, '::after').borderTopColor),
      await occupiedSlots.nth(1).evaluate(slot => getComputedStyle(slot, '::after').backgroundColor),
      'Important markers retain the category color.',
    );
    const dotsInsideCells = () => page.locator('.calendar-day').evaluateAll(days => days.every(day => {
      const box = day.getBoundingClientRect();
      return Array.from(day.querySelectorAll('.day-slot')).every(slot => {
        const mark = slot.getBoundingClientRect();
        return mark.left >= box.left - 0.5 && mark.right <= box.right + 0.5 && mark.bottom <= box.bottom + 0.5;
      });
    }));
    assert.equal(await dotsInsideCells(), true, 'Time-slot dots must stay inside every day cell.');
    assert.ok(await page.locator('.event-title').first().evaluate(element => parseFloat(getComputedStyle(element).fontSize)) >= 16);
    assert.ok((await page.locator('.event-row').filter({ hasText: '家庭聚会' }).boundingBox()).height < 62);
    await screenshot(page, 'calendar-preview.png');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(850, 640));
    await page.locator('.calendar-day.selected').waitFor();
    assert.equal(await dotsInsideCells(), true, 'Time-slot dots must stay inside every day cell in the compact window.');
    await screenshot(page, 'calendar-preview-compact.png');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 820));
    for (const title of extraTitles) {
      const extra = page.locator('.event-row').filter({ has: page.locator('.event-title').getByText(title, { exact: true }) });
      await extra.locator('.event-edit').click();
      await page.locator('#event-dialog').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#delete-event').getAttribute('aria-label'), `删除日程：${title}`);
      assert.equal(await page.locator('#delete-event').isVisible(), true);
      await page.locator('#delete-event').click();
      await page.locator('#event-dialog').waitFor({ state: 'hidden' });
      await extra.waitFor({ state: 'detached' });
    }
    assert.equal(await page.locator('.event-row').count(), 2);

    const discussion = page.locator('.event-row').filter({ hasText: '项目讨论' });
    await discussion.locator('.event-edit').click();
    await page.locator('#event-dialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#delete-event').isVisible(), true);
    assert.equal(await page.locator('#event-important').isChecked(), true);
    const titleInputBox = await page.locator('#event-title').boundingBox();
    await page.mouse.move(titleInputBox.x + 14, titleInputBox.y + titleInputBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(titleInputBox.x + titleInputBox.width - 10, titleInputBox.y + titleInputBox.height / 2, { steps: 5 });
    await page.mouse.up();
    assert.ok(await page.locator('#event-title').evaluate(input => input.selectionEnd > input.selectionStart), 'Input text should remain selectable.');
    await page.locator('#event-notes').fill('第一行备注用于测试收起状态下的一行摘要显示，内容需要足够长以便换行。\n第二行继续补充说明。\n第三行展示更多细节。\n第四行完整内容。');
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    const eventNoteFold = discussion.locator('.note-fold');
    const eventNoteToggle = eventNoteFold.locator('.note-toggle');
    assert.equal(await eventNoteToggle.isVisible(), true);
    assert.equal(await eventNoteToggle.innerText(), '备注');
    assert.equal(await eventNoteToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await eventNoteFold.locator('.note-content').isVisible(), false);
    await eventNoteToggle.click();
    await eventNoteFold.locator('.note-content').waitFor({ state: 'visible' });
    assert.equal(await eventNoteToggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await eventNoteToggle.getAttribute('aria-label'), '收起备注：项目讨论');
    assert.equal(await eventNoteFold.locator('.note-content').isVisible(), true);
    assert.equal(await eventNoteFold.locator('.event-notes').innerText(), '第一行备注用于测试收起状态下的一行摘要显示，内容需要足够长以便换行。\n第二行继续补充说明。\n第三行展示更多细节。\n第四行完整内容。');
    await eventNoteToggle.click();
    await eventNoteFold.locator('.note-content').waitFor({ state: 'hidden' });
    assert.equal(await eventNoteToggle.getAttribute('aria-expanded'), 'false');
    await discussion.locator('.event-edit').click();
    await page.locator('#event-dialog').waitFor({ state: 'visible' });
    await page.locator('#event-notes').fill('');
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.event-notes').count(), 0);
    const otherDate = await page.evaluate(date => window.CalenderDates.shiftDay(date, 1), selectedDate);
    await page.locator('.event-row').filter({ hasText: '项目讨论' }).locator('.event-edit').click();
    await page.locator('#event-date').fill(otherDate);
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.calendar-day.selected').getAttribute('data-date'), otherDate);
    assert.equal(await page.locator('.event-row').count(), 1);
    await page.locator('.event-edit').click();
    await page.locator('#event-date').fill(selectedDate);
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    await page.locator('#next-month').click();
    await page.locator('#events-empty').getByText('暂无日程').waitFor();
    await page.locator('#go-today').click();
    assert.equal(await page.locator('.event-row').count(), 2);
    await page.locator('.calendar-day.selected').focus();
    await page.keyboard.press('ArrowRight');
    assert.notEqual(await page.locator('.calendar-day.selected').getAttribute('data-date'), selectedDate);
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('.calendar-day.selected').getAttribute('data-date'), selectedDate);
    const gathering = page.locator('.event-row').filter({ hasText: '家庭聚会' });
    await gathering.locator('.event-edit').click();
    await page.locator('#event-dialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#delete-event').getAttribute('aria-label'), '删除日程：家庭聚会');
    assert.equal(await page.locator('#delete-event').evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
    await screenshot(page, 'event-edit-dialog.png');
    await page.locator('#delete-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    await page.locator('#undo-delete').waitFor();
    assert.equal(await page.locator('.event-row').count(), 1);
    await page.locator('#undo-delete').click();
    await page.locator('.event-title').getByText('家庭聚会').waitFor();
    await screenshot(page, 'calendar-events.png');

    await page.locator('[data-page="tasks"]').click();
    await page.locator('#empty-state').getByText('暂无任务').waitFor();
    assert.equal(await settingsButton.isVisible(), true);
    await settingsButton.click();
    await page.locator('#settings-page').waitFor({ state: 'visible' });
    await page.locator('#tasks-page').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.getElementById('nju-status').textContent !== '正在读取登录状态…');
    await page.locator('#settings-back').click();
    await page.locator('#tasks-page').waitFor({ state: 'visible' });
    await page.locator('#settings-page').waitFor({ state: 'hidden' });
    await screenshot(page, 'empty.png');

    const holdPress = async (locator, left = false) => {
      // Settle prior FLIP/curtain transitions before measuring a held press target.
      await page.evaluate(() => document.getAnimations().forEach(animation => animation.finish()));
      await locator.scrollIntoViewIfNeeded();
      const bounds = await locator.boundingBox();
      await locator.hover({ position: { x: left ? 2 : bounds.width / 2, y: bounds.height / 2 } });
      await page.mouse.down();
      await page.waitForTimeout(180);
      await page.mouse.up();
    };
    await page.locator('#quick-title').fill('整理本周的工作计划');
    await page.locator('#quick-title').press('Enter');
    await page.locator('.task-title').getByText('整理本周的工作计划', { exact: true }).waitFor();
    const undated = page.locator('#task-list .task-row').filter({ hasText: '整理本周的工作计划' }).locator('.task-meta');
    await undated.hover();
    assert.equal(await undated.evaluate(element => getComputedStyle(element).textDecorationLine), 'none');
    await page.keyboard.press('Control+n');
    assert.equal(await page.locator('#delete-task').isVisible(), false);
    await page.locator('#task-title').fill('读完《小王子》的最后一章');
    await page.locator('#task-notes').fill('先读封面和目录');
    await page.locator('#task-important').check();
    const today = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    assert.equal(await page.locator('#task-date').inputValue(), '');
    assert.equal(await page.locator('#task-date').getAttribute('type'), 'text');
    assert.equal(await page.locator('#task-date').getAttribute('placeholder'), null);
    await page.locator('#task-date').fill(today.replaceAll('-', ''));
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.task-row').count(), 2);

    await page.locator('[data-view="upcoming"]').click();
    assert.equal(await page.locator('.task-row').count(), 1);
    await page.locator('[data-view="important"]').click();
    assert.equal(await page.locator('.task-row').count(), 1);
    await holdPress(page.locator('.task-text'), true);
    assert.equal(await page.locator('#task-dialog').isVisible(), false);
    await holdPress(page.locator('.task-meta'), true);
    assert.equal(await page.locator('#task-dialog').isVisible(), false);
    await holdPress(page.locator('.task-edit svg'));
    assert.equal(await page.locator('#delete-task').isVisible(), true);
    await page.locator('#task-title').fill('读书 20 分钟，留一点时间给自己');
    assert.equal(await page.locator('#task-notes').inputValue(), '先读封面和目录');
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    await page.locator('.task-title').getByText('读书 20 分钟，留一点时间给自己').waitFor();
    const renamedTask = page.locator('.task-row').filter({ hasText: '读书 20 分钟，留一点时间给自己' });
    assert.equal(await renamedTask.locator('.note-content').isVisible(), false);
    await renamedTask.locator('.note-toggle').click();
    await renamedTask.locator('.note-content').waitFor({ state: 'visible' });
    assert.equal(await renamedTask.locator('.task-notes').innerText(), '先读封面和目录');
    await renamedTask.locator('.note-toggle').click();
    await renamedTask.locator('.note-content').waitFor({ state: 'hidden' });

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
    await row.locator('[data-action="edit"]').click();
    await page.locator('#delete-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    await page.locator('#undo-delete').waitFor();
    assert.equal(await page.locator('#task-list .task-row').count(), 2);
    await page.locator('#undo-delete').click();
    await page.locator('.task-title').getByText('整理本周的工作计划').waitFor();

    await page.locator('#quick-title').fill('<img src=x onerror=alert(1)>');
    await page.locator('#quick-title').press('Enter');
    await page.locator('.task-title').getByText('<img src=x onerror=alert(1)>', { exact: true }).waitFor();
    assert.equal(await page.locator('.task-list img').count(), 0);
    await app.close();
    page = await launch();
    assert.equal(await page.locator('.event-row').count(), 2);
    await page.locator('.event-title').getByText('项目讨论').waitFor();
    assert.equal(await page.locator('.event-row.important').count(), 1);
    assert.equal(await page.locator('.event-notes').count(), 0);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(850, 640));
    await screenshot(page, 'calendar-compact.png');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page.locator('[data-page="tasks"]').click();
    assert.equal(await page.locator('.task-row').count(), 4);
    await page.locator('.task-title').getByText('读书 20 分钟，留一点时间给自己').waitFor();
    const notedTask = page.locator('.task-row').filter({ hasText: '读书 20 分钟，留一点时间给自己' });
    assert.equal(await notedTask.locator('.note-toggle').isVisible(), true);
    assert.equal(await notedTask.locator('.note-toggle').innerText(), '备注');
    assert.equal(await notedTask.locator('.note-content').isVisible(), false);
    await notedTask.locator('.note-toggle').click();
    await notedTask.locator('.note-content').waitFor({ state: 'visible' });
    assert.equal(await notedTask.locator('.task-notes').innerText(), '先读封面和目录');
    await notedTask.locator('[data-action="edit"]').click();
    await page.locator('#task-dialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#task-notes').inputValue(), '先读封面和目录');
    await page.locator('#task-notes').fill('');
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    assert.equal(await notedTask.locator('.task-notes').isVisible(), false);
    assert.equal(await page.locator('.starred').count(), 1);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(850, 640));
    await screenshot(page, 'compact.png');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);

    // The task list groups deadlines by calendar date, including the seven-day boundary.
    const quickCases = [
      ['DDL 八天后', 8], ['DDL 七天后', 7], ['DDL 明天', 1], ['DDL 已逾期', -2], ['DDL 明天重要', 1],
    ];
    const taskRow = title => page.locator('#task-list .task-row').filter({ has: page.locator('.task-title').getByText(title, { exact: true }) });
    assert.equal(await page.locator('#quick-date').getAttribute('type'), 'text');
    assert.equal(await page.locator('#quick-date').getAttribute('placeholder'), null);
    await page.locator('#quick-title').fill('DDL 八天后');
    await page.locator('#quick-date').fill('2026-02-30');
    await page.locator('#quick-submit').click();
    await page.locator('#toast-message').getByText('请输入有效的截止日期', { exact: false }).waitFor();
    assert.equal(await taskRow('DDL 八天后').count(), 0);
    assert.equal(await page.locator('#quick-date').evaluate(input => input === document.activeElement), true);
    for (const [title, offset] of quickCases) {
      const date = await page.evaluate(([today, offset]) => window.CalenderDates.shiftDay(today, offset), [today, offset]);
      await page.locator('#quick-title').fill(title);
      await page.locator('#quick-date').fill(date.replaceAll('-', '/'));
      await page.locator('#quick-submit').click();
      await taskRow(title).waitFor();
      assert.equal(await page.locator('#quick-date').inputValue(), '');
    }
    const starButton = taskRow('DDL 明天重要').locator('[data-action="star"]');
    await starButton.evaluate(button => { button.dataset.testMarker = 'same-button'; });
    await holdPress(starButton.locator('svg'));
    await taskRow('DDL 明天重要').locator('.starred').waitFor();
    assert.equal(await starButton.getAttribute('data-test-marker'), 'same-button');
    assert.equal(await starButton.getAttribute('aria-pressed'), 'true');
    await page.waitForFunction(() => {
      const star = document.querySelector('.star-button[data-test-marker="same-button"] svg');
      const style = getComputedStyle(star);
      return style.fill === style.stroke && style.fill !== getComputedStyle(star.closest('.task-row')).backgroundColor;
    });
    await page.locator('[data-view="important"]').click();
    assert.equal(await taskRow('DDL 明天重要').count(), 1);
    await page.locator('[data-view="all"]').click();
    assert.deepEqual(await page.locator('#task-list .task-group-heading').evaluateAll(nodes => nodes.map(node => node.dataset.group)), ['overdue', 'today', 'upcoming', 'later', 'undated']);
    assert.equal(await taskRow('DDL 已逾期').locator('.task-remaining').innerText(), '逾期 2 天');
    assert.equal(await taskRow('读书 20 分钟，留一点时间给自己').locator('.task-remaining').innerText(), '今天到期');
    assert.equal(await taskRow('DDL 明天').locator('.task-remaining').innerText(), '剩 1 天');
    assert.equal(await taskRow('DDL 七天后').locator('.task-remaining').innerText(), '剩 7 天');
    assert.equal(await taskRow('DDL 八天后').locator('.task-remaining').innerText(), '剩 8 天');
    assert.deepEqual(await page.locator('#task-list .task-title').allTextContents().then(titles => titles.slice(0, 6)), ['DDL 已逾期', '读书 20 分钟，留一点时间给自己', 'DDL 明天重要', 'DDL 明天', 'DDL 七天后', 'DDL 八天后']);

    await page.locator('[data-view="upcoming"]').click();
    assert.equal(await page.locator('#task-list .task-row').count(), 4);
    const upcomingGroup = page.locator('#task-list [data-group="upcoming"] button');
    const upcomingArrow = upcomingGroup.locator('.task-group-chevron');
    await upcomingGroup.evaluate(button => { button.dataset.testMarker = 'same-button'; });
    await holdPress(upcomingArrow);
    assert.equal(await upcomingGroup.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#task-list .task-row').count(), 1);
    assert.equal(await upcomingGroup.getAttribute('data-test-marker'), 'same-button');
    assert.equal(await upcomingGroup.evaluate(button => getComputedStyle(button).outlineStyle), 'none');
    await page.keyboard.press('Space');
    assert.equal(await upcomingGroup.getAttribute('aria-expanded'), 'true');
    assert.equal(await upcomingGroup.evaluate(button => button === document.activeElement && getComputedStyle(button).outlineStyle === 'solid'), true);
    await holdPress(upcomingArrow);
    assert.equal(await upcomingGroup.getAttribute('aria-expanded'), 'false');
    assert.equal(await upcomingGroup.evaluate(button => getComputedStyle(button).outlineStyle), 'none');
    await page.locator('#search').fill('DDL 明天');
    assert.equal(await page.locator('#task-list .task-row').count(), 2);
    await page.locator('#search').fill('');
    await page.locator('[data-view="undated"]').click();
    assert.equal(await page.locator('#task-list .task-row').count(), 3);
    await page.locator('[data-view="all"]').click();

    await holdPress(taskRow('DDL 八天后').locator('.task-edit svg'));
    await page.locator('#task-dialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#task-title').evaluate(element => document.activeElement === element), true);
    await page.locator('#task-date').fill('2026-02-30');
    await page.locator('#save-task').click();
    await page.locator('#form-error').getByText('请输入有效的截止日期', { exact: false }).waitFor();
    assert.equal(await page.locator('#task-dialog').isVisible(), true);
    await page.locator('#task-date').fill(today);
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    assert.equal(await taskRow('DDL 八天后').locator('.task-remaining').innerText(), '今天到期');
    assert.equal(await page.locator('#task-list [data-group="later"]').count(), 0);
    await page.keyboard.press('Control+z');
    await taskRow('DDL 八天后').locator('.task-remaining').getByText('剩 8 天').waitFor();

    await taskRow('DDL 已逾期').locator('[data-action="toggle"]').click();
    await taskRow('DDL 已逾期').waitFor({ state: 'detached' });
    await page.locator('[data-view="completed"]').click();
    assert.equal(await taskRow('DDL 已逾期').locator('.task-remaining').innerText(), '—');
    await taskRow('DDL 已逾期').locator('[data-action="toggle"]').click();
    await taskRow('DDL 已逾期').waitFor({ state: 'detached' });
    await page.locator('[data-view="all"]').click();
    await taskRow('DDL 已逾期').locator('.task-remaining').getByText('逾期 2 天').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 820));
    await screenshot(page, 'tasks-ddl.png');

    // Task categories share the color controls with events and have their own names and assignments.
    await page.locator('#new-sidebar-task-category').click();
    await page.locator('#category-name').fill('课程');
    await page.locator('#category-palette button[value="#d78141"]').click();
    await page.locator('#save-category').click();
    await page.locator('#category-dialog').waitFor({ state: 'hidden' });
    await page.locator('#view-title').getByText('课程', { exact: true }).waitFor();
    const courseTaskCategory = await page.locator('#quick-category').inputValue();
    assert.ok(courseTaskCategory && courseTaskCategory !== 'course');
    await page.locator('#quick-title').fill('整理课程材料');
    await page.locator('#quick-title').press('Enter');
    await taskRow('整理课程材料').waitFor();
    assert.equal(await taskRow('整理课程材料').locator('.task-category-tag').innerText(), '课程');
    assert.equal(await taskRow('整理课程材料').evaluate(row => row.style.getPropertyValue('--stripe')), '#d78141');
    assert.equal(await page.locator('#quick-category').inputValue(), courseTaskCategory);
    assert.equal(await page.locator('#task-list .task-row').count(), 1);

    await taskRow('整理课程材料').locator('.task-edit').click();
    await page.locator('#edit-task-category').click();
    await page.locator('#category-name').fill('科研');
    await page.locator('#category-palette button[value="#39999d"]').click();
    await page.locator('#save-category').click();
    await page.locator('#category-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#task-dialog').isVisible(), true);
    await page.locator('#cancel-dialog').click();
    assert.equal(await taskRow('整理课程材料').locator('.task-category-tag').innerText(), '科研');
    assert.equal(await taskRow('整理课程材料').evaluate(row => row.style.getPropertyValue('--stripe')), '#39999d');

    await page.keyboard.press('Control+n');
    assert.equal(await page.locator('#task-category').inputValue(), courseTaskCategory);
    await page.locator('#new-task-category').click();
    await page.locator('#category-name').fill('阅读');
    await page.locator('#category-palette button[value="#ce6d8e"]').click();
    await page.locator('#save-category').click();
    await page.locator('#category-dialog').waitFor({ state: 'hidden' });
    const readingTaskCategory = await page.locator('#task-category').inputValue();
    assert.ok(readingTaskCategory && readingTaskCategory !== courseTaskCategory);
    await page.locator('#task-title').fill('阅读论文');
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    await taskRow('阅读论文').waitFor();
    assert.equal(await taskRow('阅读论文').locator('.task-category-tag').innerText(), '阅读');
    await page.locator(`[data-task-category="${readingTaskCategory}"]`).click();
    assert.equal(await page.locator('#task-list .task-row').count(), 1);
    await page.locator('[data-task-category=""]').click();
    assert.equal(await taskRow('阅读论文').count(), 0);

    await page.locator('#open-settings').click();
    const eventCourse = page.locator('#category-list [data-id="course"]');
    assert.equal(await eventCourse.locator('.category-label').innerText(), '课程');
    assert.equal(await eventCourse.evaluate(row => row.style.getPropertyValue('--stripe')), '#5387c4');
    const taskCategoryRow = page.locator(`#task-category-list [data-id="${courseTaskCategory}"]`);
    await taskCategoryRow.locator('.remove-kind').click();
    await page.locator('#transfer-category').selectOption(readingTaskCategory);
    await page.locator('#confirm-remove').click();
    await page.locator('#remove-category').waitFor({ state: 'hidden' });
    assert.equal(await taskCategoryRow.count(), 0);
    await page.locator('#settings-back').click();
    await page.locator(`[data-task-category="${readingTaskCategory}"]`).click();
    await taskRow('整理课程材料').waitFor();
    assert.equal(await taskRow('整理课程材料').locator('.task-category-tag').innerText(), '阅读');
    assert.equal(await page.locator('#task-list .task-row').count(), 2);
    await page.keyboard.press('Control+z');
    await taskRow('整理课程材料').waitFor({ state: 'detached' });
    await page.locator(`[data-task-category="${courseTaskCategory}"]`).click();
    assert.equal(await taskRow('整理课程材料').locator('.task-category-tag').innerText(), '科研');
    await screenshot(page, 'task-categories.png');
    await app.close();
    page = await launch();
    await page.locator('[data-page="tasks"]').click();
    await page.locator(`[data-task-category="${courseTaskCategory}"]`).click();
    assert.equal(await taskRow('整理课程材料').locator('.task-category-tag').innerText(), '科研');
    assert.equal(await taskRow('整理课程材料').evaluate(row => row.style.getPropertyValue('--stripe')), '#39999d');
    await page.locator(`[data-task-category="${readingTaskCategory}"]`).click();
    assert.equal(await taskRow('阅读论文').locator('.task-category-tag').innerText(), '阅读');
    await taskRow('阅读论文').locator('[data-action="edit"]').click();
    await page.locator('#task-dialog').waitFor({ state: 'visible' });
    await page.locator('#task-notes').fill('第一条长备注用于测试收起时的一行摘要显示，内容需要足够长以便换行。\n第二条补充说明。\n第三条展示更多细节。\n第四条完整内容。');
    await page.locator('#save-task').click();
    await page.locator('#task-dialog').waitFor({ state: 'hidden' });
    const taskNoteFold = taskRow('阅读论文').locator('.note-fold');
    const taskNoteToggle = taskNoteFold.locator('.note-toggle');
    assert.equal(await taskNoteToggle.isVisible(), true);
    assert.equal(await taskNoteToggle.innerText(), '备注');
    assert.equal(await taskNoteToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await taskNoteFold.locator('.note-content').isVisible(), false);
    await taskNoteToggle.click();
    await taskNoteFold.locator('.note-content').waitFor({ state: 'visible' });
    assert.equal(await taskNoteToggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await taskNoteToggle.getAttribute('aria-label'), '收起备注：阅读论文');
    assert.equal(await taskNoteFold.locator('.note-content').isVisible(), true);
    assert.equal(await taskNoteFold.locator('.task-notes').innerText(), '第一条长备注用于测试收起时的一行摘要显示，内容需要足够长以便换行。\n第二条补充说明。\n第三条展示更多细节。\n第四条完整内容。');
    await taskNoteToggle.click();
    await taskNoteFold.locator('.note-content').waitFor({ state: 'hidden' });
    assert.equal(await taskNoteToggle.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(errors, []);
    console.log('PASS: continuous wheel/precision scrolling, month/year transitions, date limits, daily events, time input, edit/delete/undo, tasks, restart persistence, compact layout.');
  } finally {
    if (app) await app.close().catch(() => {});
  }
}
fs.mkdir(path.join(__dirname, '..', '.test-data'), { recursive: true })
  .then(main).catch(error => { console.error(error); process.exitCode = 1; });
