const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { EventStore } = require('../app/event-store.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
  const dataDirectory = path.join(await fs.mkdtemp(path.join(root, '.test-data', 'week-')), 'data');
  const store = new EventStore(dataDirectory);
  const create = (title, date, startTime, endTime, extra = {}) => store.mutate({
    type: 'create', title, date, startTime, endTime, allDay: false, location: '', notes: '', ...extra,
  });
  await create('项目讨论', '2026-12-14', '09:00', '11:00', { location: '会议室 A' });
  await create('方案评审', '2026-12-14', '09:30', '10:30', { important: true });
  await create('取资料', '2026-12-14', '12:00', '12:05');
  await create('发邮件', '2026-12-14', '12:05', '12:10');
  await create('深夜记录', '2026-12-14', '23:58', '23:59');
  await create('周计划', '2026-12-14', null, null, { allDay: true });
  await create('阅读与整理', '2026-12-16', '14:00', '16:00', { location: '图书馆' });
  await create('晨跑', '2026-12-17', '08:00', '09:30', { location: '操场' });
  await create('团队分享', '2026-12-18', '13:00', '15:30', { important: true, location: '会议室 C' });
  await create('户外活动', '2026-12-19', '09:00', '12:00');
  await create('整理房间', '2026-12-20', '10:00', '11:00');
  await create('年末记录', '2026-12-29', '10:00', '11:00');
  for (let index = 1; index <= 8; index++) await create(`全天安排 ${index}`, '2026-12-21', null, null, { allDay: true });
  const hash = value => createHash('sha256').update(value).digest('hex');
  const course = {
    title: '数据结构与算法', date: '2026-12-15', startTime: '10:10', endTime: '12:00',
    allDay: false, location: '教学楼 A201', notes: '课程演示',
    origin: { kind: 'nju', semesterId: '2026-2027-1', key: hash('week-occurrence'), courseKey: hash('week-course'), sourceNotes: '课程演示' },
  };
  const preview = await store.previewCourses([course], '2026-2027-1', false);
  await store.importCourses([course], '2026-2027-1', false, preview.revision);
  const fixtures = await store.read();
  const id = title => fixtures.find(event => event.title === title).id;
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
    await page.waitForFunction(() => document.querySelector('#calendar-page').getAttribute('aria-busy') === 'false');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    return page;
  };
  const screenshot = async name => {
    if (process.env.CALENDER_SCREENSHOTS !== '1') return;
    const page = await app.firstWindow();
    await page.waitForFunction(() => !document.getAnimations().length);
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const image = await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      return image.resize({ width: window.getContentBounds().width }).toPNG().toString('base64');
    });
    await fs.writeFile(path.join(root, 'test-results', name), Buffer.from(png, 'base64'));
  };
  try {
    let page = await launch();
    const select = date => page.evaluate(date => selectDate(date, false, 'month'), date);
    const toolbarBounds = () => page.locator('#calendar-page .month-controls button:not(#countdown-toolbar)').evaluateAll(buttons =>
      buttons.map(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { id: button.id || button.dataset.calendarView, x, y, width, height };
      }));
    const block = title => page.locator(`#week-view [data-week-event="${id(title)}"]`);
    await select('2026-12-16');
    const monthBounds = await toolbarBounds();
    assert.equal(monthBounds.length, 8);
    assert.equal(await page.locator('#countdown-toolbar').isVisible(), false);
    await page.locator('[data-calendar-view="week"]').click();
    assert.deepEqual(await toolbarBounds(), monthBounds);
    assert.equal(await page.locator('#countdown-toolbar').isVisible(), true);
    assert.equal(await page.locator('#month-title').innerText(), '2026年12月14日–20日');
    assert.equal(await page.locator('#week-number').innerText(), '第 51 周');
    assert.equal(await page.locator('#week-view .week-day-heading').count(), 7);
    assert.equal(await page.locator('#week-view [data-week-column]').count(), 7);
    assert.equal(await page.locator('#month-content').isVisible(), false);
    assert.equal(await page.locator('.agenda-panel').isVisible(), false);
    assert.equal(await page.locator('#week-view .week-event-allday').count(), 1);
    const allDayRow = page.locator('#week-view .week-allday');
    assert.equal(await allDayRow.isVisible(), true);
    const appearance = locator => locator.evaluate(element => {
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor, border: style.border, radius: style.borderRadius,
        color: style.color, shadow: style.boxShadow, weight: style.fontWeight,
        text: [...element.querySelectorAll('span')].map(span => {
          const textStyle = getComputedStyle(span);
          return [textStyle.color, textStyle.fontWeight, textStyle.fontSize];
        }),
      };
    });
    const normal = await appearance(block('项目讨论'));
    const courseStyle = await appearance(block('数据结构与算法'));
    assert.notEqual(courseStyle.background, normal.background);
    assert.equal(courseStyle.radius, '6px');
    assert.equal(courseStyle.text[0][1], '600');
    assert.equal(await block('数据结构与算法').evaluate(el => getComputedStyle(el).borderLeftWidth), '0px');
    const diamond = locator => locator.locator('.week-event-name').evaluate(el => getComputedStyle(el, '::before').content);
    assert.equal(await diamond(block('团队分享')), '""');
    assert.equal(await diamond(block('项目讨论')), 'none');
    assert.equal(await block('数据结构与算法').getAttribute('title'), null);
    const heading = page.locator('#week-view [data-week-date="2026-12-17"]');
    // Playwright locator clicks scroll sticky headers into view; use the DOM click to keep the scroll offset.
    await heading.evaluate(element => element.click());
    assert.equal(await heading.evaluate(element => element.tabIndex), -1);
    assert.equal(await page.locator('#week-view .week-day-heading:is(.selected, [aria-pressed], button)').count(), 0);
    await page.locator('#add-event').click();
    assert.equal(await page.locator('#event-date').inputValue(), '2026-12-16');
    await page.locator('#cancel-event').click();
    const scroll = page.locator('#week-view .week-scroll');
    assert.equal(await scroll.evaluate(element => element.scrollTop), 7 * 40 - 12);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const target of [block('数据结构与算法'), page.locator('#previous-month'), page.locator('#go-today'), page.locator('#add-event')]) {
      await page.locator('#month-title').hover();
      const before = await appearance(target);
      await target.hover();
      const after = await appearance(target);
      assert.notEqual(after.background, before.background);
      assert.equal(after.radius, before.radius);
      assert.deepEqual(after.text, before.text);
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await scroll.evaluate(element => { element.scrollTop = 7 * 40 - 12; });
    const geometry = await page.locator('#week-view .week-event').evaluateAll(elements => elements.map(element => ({
      id: element.dataset.weekEvent, top: element.offsetTop, height: element.offsetHeight,
      left: element.offsetLeft, width: element.offsetWidth, columnHeight: element.parentElement.clientHeight,
    })));
    const discussion = geometry.find(item => item.id === id('项目讨论'));
    const review = geometry.find(item => item.id === id('方案评审'));
    assert.equal(discussion.top, 9 * 40);
    assert.equal(discussion.height, 2 * 40);
    assert.ok(discussion.left + discussion.width <= review.left, 'Overlapping events have separate horizontal lanes.');
    assert.ok(geometry.every(item => item.height >= 24 && item.top + item.height <= item.columnHeight));
    const shortA = geometry.find(item => item.id === id('取资料'));
    const shortB = geometry.find(item => item.id === id('发邮件'));
    assert.ok(shortA.left + shortA.width <= shortB.left);
    const headerBefore = await page.locator('#week-view .week-day-header').boundingBox();
    const allDayBefore = await page.locator('#week-view .week-allday').boundingBox();
    await scroll.hover({ position: { x: 180, y: 300 } });
    await page.mouse.wheel(0, 19);
    await page.waitForFunction(() => document.querySelector('#week-view .week-scroll').scrollTop > 7 * 40 - 12);
    assert.ok(Math.abs((await page.locator('#week-view .week-day-header').boundingBox()).y - headerBefore.y) < 1);
    assert.ok(Math.abs((await page.locator('#week-view .week-allday').boundingBox()).y - allDayBefore.y) < 1);
    await scroll.evaluate(element => { element.scrollTop = 7 * 40 - 12; });

    const hourHeight = () => page.locator('#week-view .week-time-cell').first().evaluate(element => element.getBoundingClientRect().height);
    assert.equal(await hourHeight(), 40);
    const zoomPoint = await scroll.boundingBox();
    const anchorY = zoomPoint.y + 300;
    await page.mouse.move(zoomPoint.x + 180, anchorY);
    const anchorHour = () => page.evaluate(y => {
      const grid = document.querySelector('#week-view .week-time-grid').getBoundingClientRect();
      return (y - grid.top) / (grid.height / 24);
    }, anchorY);
    const beforeZoom = await anchorHour();
    const pageScale = () => page.evaluate(() => [window.devicePixelRatio, window.visualViewport.scale, window.innerWidth]);
    const scaleBefore = await pageScale();
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -40);
    await page.keyboard.up('Control');
    await page.waitForFunction(() => weekView.hourHeight > 40);
    assert.ok(Math.abs(await anchorHour() - beforeZoom) < 0.05, 'The time under the pinch stays in place.');
    const enlargedHour = await hourHeight();
    assert.ok(enlargedHour > 40);
    assert.ok(Math.abs(await block('项目讨论').evaluate(element => element.offsetTop) - 9 * enlargedHour) < 1);
    assert.deepEqual(await pageScale(), scaleBefore);
    assert.ok(Math.abs((await page.locator('#week-view .week-day-header').boundingBox()).height - headerBefore.height) < 1);

    await page.keyboard.down('Control');
    await page.mouse.wheel(0, 40);
    await page.keyboard.up('Control');
    await page.waitForFunction(() => Math.abs(weekView.hourHeight - 40) < 0.001);
    assert.ok(Math.abs(await anchorHour() - beforeZoom) < 0.05);
    await scroll.evaluate(element => { element.scrollTop = 7 * 40 - 12; });

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.synthesizePinchGesture', { x: Math.round(zoomPoint.x + 180), y: Math.round(anchorY), scaleFactor: 1.5, gestureSourceType: 'mouse' });
    await page.waitForFunction(() => weekView.hourHeight > 40);
    await cdp.send('Input.synthesizePinchGesture', { x: Math.round(zoomPoint.x + 180), y: Math.round(anchorY), scaleFactor: 2 / 3, gestureSourceType: 'mouse' });
    await cdp.detach();
    assert.ok(Math.abs(await hourHeight() - 40) < 0.2);
    await scroll.evaluate(element => { element.scrollTop = 7 * 40 - 12; });

    const pinchDelta = deltaY => scroll.evaluate((element, options) => element.dispatchEvent(new WheelEvent('wheel', {
      ...options, ctrlKey: true, bubbles: true, cancelable: true,
    })), { deltaY, clientY: anchorY });
    await pinchDelta(500);
    assert.equal(await hourHeight(), 20);
    assert.equal(await page.locator('#week-view .week-time-grid').evaluate(element => element.offsetHeight), 24 * 20);
    const compressed = await page.locator('#week-view .week-event').evaluateAll(elements => elements.map(element => ({
      height: element.offsetHeight, bottom: element.offsetTop + element.offsetHeight, dayHeight: element.parentElement.clientHeight,
    })));
    assert.ok(compressed.every(event => event.height >= 24 && event.bottom <= event.dayHeight));
    await pinchDelta(-500);
    assert.ok(Math.abs(await hourHeight() - 100) < 0.05);
    assert.deepEqual(await pageScale(), scaleBefore);
    await pinchDelta(Math.log(100 / 40) * 100);
    assert.equal(await hourHeight(), 40);
    await scroll.evaluate(element => { element.scrollTop = 7 * 40 - 12; });

    await block('项目讨论').click();
    assert.equal(await page.locator('#event-title').inputValue(), '项目讨论');
    await page.locator('#new-category').click();
    await page.locator('#category-name').fill('研讨会');
    await page.locator('#category-palette [title="杏橙"]').click();
    await page.locator('#save-category').click();
    await page.locator('#category-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#event-category option:checked').innerText(), '研讨会');
    await page.locator('#event-palette [title="桃粉"]').click();
    await page.locator('#event-location').fill('会议室 B');
    await page.locator('#event-notes').fill('带上演示资料');
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    assert.equal(await block('项目讨论').locator('.week-event-location').innerText(), '会议室 B');
    const stripe = title => block(title).evaluate(el => el.style.getPropertyValue('--stripe'));
    assert.equal(await stripe('项目讨论'), '#ce6d8e');
    await block('方案评审').click();
    await page.locator('#event-category').selectOption({ label: '研讨会' });
    await page.locator('#edit-category').click();
    await page.locator('#category-color').fill('#745122');
    await page.locator('#save-category').click();
    await page.locator('#category-dialog').waitFor({ state: 'hidden' });
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    assert.equal(await stripe('方案评审'), '#745122');
    assert.equal(await stripe('项目讨论'), '#ce6d8e');
    assert.equal(await page.locator('[data-calendar-view="week"]').getAttribute('aria-pressed'), 'true');

    const tenOClock = page.locator('#week-view [data-new-date="2026-12-16"][data-hour="10"]');
    await tenOClock.click({ position: { x: 35, y: 12 } });
    assert.equal(await page.locator('#event-start').inputValue(), '10:00');
    await page.locator('#cancel-event').click();
    await tenOClock.click({ position: { x: 35, y: 32 } });
    assert.equal(await page.locator('#event-date').inputValue(), '2026-12-16');
    assert.equal(await page.locator('#event-start').inputValue(), '10:00');
    assert.equal(await page.locator('#event-end').inputValue(), '11:00');
    await page.locator('#event-title').fill('新建周日程');
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    await page.locator('#week-view .week-event-name').getByText('新建周日程', { exact: true }).waitFor();
    await page.locator('#week-view [data-new-all-day="2026-12-17"]').click();
    assert.equal(await page.locator('#event-all-day').isChecked(), true);
    assert.equal(await page.locator('#event-date').inputValue(), '2026-12-17');
    await page.locator('#event-title').fill('全天安排');
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#week-view .week-event-allday').count(), 2);
    assert.equal(await page.locator('#week-view .week-event-allday').getByText('全天安排').count(), 1);

    const slot = page.locator('#week-view [data-new-date="2026-12-16"][data-hour="9"]');
    await slot.focus();
    await slot.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.newDate), '2026-12-17');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.hour), '10');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#event-start').inputValue(), '10:00');
    await page.locator('#cancel-event').click();
    await page.locator('#week-view [data-new-date="2026-12-20"][data-hour="9"]').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.newDate), '2026-12-21');
    const crowdedAllDay = page.locator('#week-view .week-allday-cell').filter({ has: page.locator('[data-new-all-day="2026-12-21"]') });
    const allDayLayout = await crowdedAllDay.evaluate(element => ({
      height: element.clientHeight, contentHeight: element.scrollHeight,
      eventHeights: [...element.querySelectorAll('.week-event-allday')].map(event => event.offsetHeight),
    }));
    assert.ok(allDayLayout.height <= 134 && allDayLayout.contentHeight > allDayLayout.height);
    assert.ok(allDayLayout.eventHeights.every(height => height >= 28), 'Crowded all-day events retain usable hit targets.');
    await crowdedAllDay.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await crowdedAllDay.getByText('全天安排 8', { exact: true }).click();
    assert.equal(await page.locator('#event-title').inputValue(), '全天安排 8');
    await page.locator('#cancel-event').click();
    await page.locator('#previous-month').click();
    assert.equal(await page.locator('#month-title').innerText(), '2026年12月14日–20日');
    await page.locator('#next-month').click();
    assert.equal(await page.locator('#month-title').innerText(), '2026年12月21日–27日');

    assert.equal(await scroll.evaluate(element => getComputedStyle(element).touchAction), 'pan-y');
    const touch = await page.context().newCDPSession(page);
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    // The renderer drops touch input until the emulation setting reaches it.
    await page.waitForFunction(() => navigator.maxTouchPoints > 0);
    await page.waitForTimeout(150);
    const swipe = async (dx, dy = 0, fingers = 2) => {
      const box = await scroll.boundingBox();
      const start = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 3) };
      const points = progress => Array.from({ length: fingers }, (_, index) => ({
        x: Math.round(start.x + (index - (fingers - 1) / 2) * 64 + dx * progress),
        y: Math.round(start.y + dy * progress),
        id: index + 1,
      }));
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(0) });
      for (let step = 1; step <= 6; step++) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(step / 6) });
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForFunction(() => !document.querySelector('.motion-region'));
    };
    const weekTitle = () => page.locator('#month-title').innerText();
    const selectedDate = () => page.evaluate(() => calendar.date);
    await select('2026-12-23');
    await swipe(-240);
    await page.waitForFunction(() => document.querySelector('#month-title').textContent === '2026年12月28日–2027年1月3日');
    assert.equal(await selectedDate(), '2026-12-30', 'A swipe keeps the selected weekday.');
    await swipe(240);
    await page.waitForFunction(() => document.querySelector('#month-title').textContent === '2026年12月21日–27日');
    assert.equal(await selectedDate(), '2026-12-23');
    await swipe(-30);
    await swipe(0, 140);
    await swipe(-140, 0, 1);
    await swipe(-120, 140);
    assert.equal(await weekTitle(), '2026年12月21日–27日', 'Only a deliberate two-finger horizontal swipe turns the week.');
    assert.equal(await selectedDate(), '2026-12-23');
    assert.equal(await page.locator('#event-dialog').isVisible(), false, 'A swipe does not open a slot editor.');
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await touch.detach();

    // Touchpad two-finger horizontal swipes arrive as horizontal wheel deltas.
    const wheelSwipe = deltas => scroll.evaluate((element, deltas) => {
      for (const [deltaX, deltaY] of deltas) {
        element.dispatchEvent(new WheelEvent('wheel', { deltaX, deltaY, bubbles: true, cancelable: true }));
      }
    }, deltas);
    await wheelSwipe([[30, 0]]);
    assert.equal(await weekTitle(), '2026年12月21日–27日', 'A short horizontal scroll does not turn the week.');
    await page.waitForTimeout(180);
    await wheelSwipe([[80, 0], [80, 0], [80, 0], [120, 0], [80, 0]]);
    await page.waitForFunction(() => document.querySelector('#month-title').textContent === '2026年12月28日–2027年1月3日');
    assert.equal(await selectedDate(), '2026-12-30', 'Touchpad momentum does not turn past one week.');
    await page.waitForTimeout(180);
    await wheelSwipe([[-80, 0], [-80, 0], [-80, 0]]);
    await page.waitForFunction(() => document.querySelector('#month-title').textContent === '2026年12月21日–27日');
    assert.equal(await selectedDate(), '2026-12-23');
    await page.waitForTimeout(180);
    await wheelSwipe([[0, 60], [10, 40]]);
    assert.equal(await weekTitle(), '2026年12月21日–27日', 'Vertical wheel input keeps scrolling the timeline.');
    await page.waitForTimeout(180);
    await scroll.hover({ position: { x: 180, y: 300 } });
    await page.mouse.wheel(100, 0);
    await page.mouse.wheel(100, 0);
    await page.waitForFunction(() => document.querySelector('#month-title').textContent === '2026年12月28日–2027年1月3日');
    await page.waitForTimeout(180);
    await page.mouse.wheel(-100, 0);
    await page.mouse.wheel(-100, 0);
    await page.waitForFunction(() => document.querySelector('#month-title').textContent === '2026年12月21日–27日');
    await page.waitForTimeout(180);
    await select('2026-12-31');
    assert.equal(await page.locator('#month-title').innerText(), '2026年12月28日–2027年1月3日');
    assert.equal(await allDayRow.isVisible(), false, 'A week with no all-day events has no all-day row.');
    await select('1900-01-01');
    assert.equal(await page.locator('#week-view .week-now').count(), 0);
    assert.equal(await page.locator('#previous-month').isDisabled(), true);
    await select('9999-12-31');
    assert.equal(await page.locator('#next-month').isDisabled(), true);
    assert.equal(await page.locator('#week-view .week-day-heading:empty').count(), 2);
    await page.locator('#go-today').click();
    assert.equal(await page.locator('#week-view .week-day-heading.is-today[aria-current="date"]').count(), 1);
    const nowLine = page.locator('#week-view .week-day-column.is-today .week-now');
    assert.equal(await nowLine.count(), 1);
    await page.evaluate(() => weekView.updateTime(new Date(2026, 11, 18, 10, 30)));
    assert.equal(await nowLine.evaluate(el => el.offsetTop), 10.5 * 40);
    assert.equal(await nowLine.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    assert.equal(await page.locator('[data-calendar-view="week"]').getAttribute('aria-pressed'), 'true');
    await select('2026-12-16');
    await page.locator('[data-calendar-view="month"]').click();
    assert.equal(await page.locator('.calendar-day.selected').getAttribute('data-date'), '2026-12-16');
    await page.locator('.event-title').getByText('新建周日程', { exact: true }).waitFor();
    await select('2026-12-15');
    assert.equal((await appearance(page.locator('.event-row'))).background, courseStyle.background);
    assert.equal(await page.locator('.calendar-day.selected .kind-course').first().evaluate(el => el.style.getPropertyValue('--stripe')), '#5387c4');
    await select('2026-12-16');
    await page.locator('[data-calendar-view="week"]').click();
    await page.locator('[data-page="tasks"]').click();
    await page.locator('[data-page="calendar"]').click();
    assert.equal(await page.locator('#week-panel').isVisible(), true);
    await page.locator('#open-settings').click();
    await page.locator('#settings-back').click();
    assert.equal(await page.locator('#week-panel').isVisible(), true);
    await scroll.evaluate(element => { element.scrollTop = 7 * 40 - 12; });
    await screenshot('week-view.png');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(850, 640));
    await page.waitForFunction(() => innerWidth === 850);
    const fits = await page.evaluate(() => {
      const scroll = document.querySelector('#week-view .week-scroll');
      const slots = [...document.querySelectorAll('#week-view [data-week-column]')].map(element => element.getBoundingClientRect());
      return document.documentElement.scrollWidth <= innerWidth && scroll.scrollWidth <= scroll.clientWidth &&
        slots.length === 7 && slots.every(box => box.width > 75 && box.right <= innerWidth);
    });
    assert.equal(fits, true, 'All seven day columns fit the minimum window size.');
    await screenshot('week-compact.png');
    await select('2026-12-31');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'The year transition heading fits the minimum window size.');
    const compactBounds = await toolbarBounds();
    const title = await page.locator('#month-title').evaluate(element => element.scrollWidth <= element.clientWidth);
    assert.ok(title, 'The year transition title fits beside the toolbar.');
    await page.locator('[data-calendar-view="month"]').click();
    assert.deepEqual(await toolbarBounds(), compactBounds);
    await page.locator('[data-calendar-view="week"]').click();
    assert.deepEqual(await toolbarBounds(), compactBounds);
    await page.locator('#add-event').click();
    await page.locator('#event-title').fill('临时全天日程');
    await page.locator('#event-all-day').check();
    await page.locator('#event-important').check();
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    assert.equal(await allDayRow.isVisible(), true, 'Creating the first all-day event reveals the row.');
    await allDayRow.getByText('临时全天日程', { exact: true }).click();
    await page.locator('#delete-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    assert.equal(await allDayRow.isVisible(), false, 'Deleting the last all-day event hides the row.');
    await app.close();
    page = await launch();
    assert.equal(await page.locator('#week-panel').isVisible(), true, 'The selected view survives restart.');
    await select('2026-12-14');
    await block('项目讨论').click();
    assert.equal(await page.locator('#event-notes').inputValue(), '带上演示资料');
    assert.equal(await page.locator('#event-location').inputValue(), '会议室 B');
    assert.equal(await page.locator('#event-color').inputValue(), '#ce6d8e');
    await page.locator('#follow-category').click();
    await page.locator('#save-event').click();
    await page.locator('#event-dialog').waitFor({ state: 'hidden' });
    assert.equal(await stripe('项目讨论'), '#745122');
    await select('2026-12-17');
    assert.equal(await page.locator('#week-view .week-event-allday').getByText('全天安排').count(), 1);
    const saved = await new EventStore(dataDirectory).read();
    assert.equal(saved.length, fixtures.length + 2);
    assert.equal(saved.filter(event => event.origin?.kind === 'nju').length, 1);
    assert.deepEqual(errors, []);
    console.log('PASS: week/month switch, priority colors, hover appearance, time positioning, overlapping and short events, sticky headers, wheel scrolling, anchored touchpad pinch zoom and limits, create/edit, all-day row visibility, keyboard, week/year limits, compact layout and restart persistence.');
  } finally {
    if (app) await app.close().catch(() => {});
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
