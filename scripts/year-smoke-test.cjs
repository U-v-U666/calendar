const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventStore } = require('../app/event-store.cjs');
const { coverageShade } = require('../app/calendar.js');

async function main() {
  const root = path.resolve(__dirname, '..');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
  const dataDirectory = path.join(await fs.mkdtemp(path.join(root, '.test-data', 'year-')), 'data');
  const store = new EventStore(dataDirectory);
  const create = (title, date, startTime, endTime, extra = {}) => store.mutate({
    type: 'create', title, date, startTime, endTime, allDay: false, location: '', notes: '', ...extra,
  });
  await create('早会', '2026-01-05', '09:00', '11:00');
  await create('项目讨论', '2026-01-05', '10:00', '12:30');
  await create('跨边界', '2026-02-03', '05:00', '08:00');
  await create('晚间', '2026-02-03', '21:00', '23:30');
  await create('满课', '2026-03-10', '06:00', '22:00');
  await create('全天活动', '2026-04-15', null, null, { allDay: true });
  await create('深夜', '2026-04-15', '23:00', '23:30');
  await create('下午', '2026-05-20', '10:00', '16:00');
  await create('夜晚', '2026-06-01', '22:30', '23:30');
  await create('晨读', '2026-07-07', '08:00', '10:00');
  await create('重叠', '2026-07-07', '08:30', '09:30');
  await create('整日', '2026-09-09', '00:00', '23:59');
  await create('团队分享', '2026-12-18', '13:00', '15:30', { important: true });
  await create('全天', '2026-12-18', null, null, { allDay: true });

  const env = { ...process.env, CALENDER_DATA_DIR: dataDirectory, CALENDER_TEST_MODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const errors = [];
  const app = await electron.launch({
    ...(process.env.CALENDER_EXECUTABLE ? { executablePath: process.env.CALENDER_EXECUTABLE, args: [] } : { args: ['.'] }),
    cwd: root, env, timeout: 30000,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1180, height: 820 });
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => document.querySelector('#calendar-page').getAttribute('aria-busy') === 'false');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());

    await page.locator('[data-calendar-view="year"]').click();
    await page.locator('#month-content').waitFor({ state: 'hidden' });
    await page.locator('#year-panel').waitFor({ state: 'visible' });
    const todayKey = await page.evaluate(() => today);
    assert.equal(todayKey.startsWith('2026-'), true, 'fixtures target the current year');
    assert.equal(await page.locator('#year-panel').isVisible(), true);
    assert.equal(await page.locator('#month-content').isVisible(), false);
    assert.equal(await page.locator('.agenda-panel').isVisible(), false);
    assert.equal(await page.locator('#month-title').innerText(), '2026年');
    assert.equal(await page.locator('[data-calendar-view="year"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#year-view .year-month').count(), 12);
    assert.equal(await page.locator('#year-view .year-day').count(), 365);
    assert.equal(await page.locator('#year-view .year-month').first().locator('h2').innerText(), '1月');
    assert.equal(await page.locator('#year-view .year-weekdays').first().locator('span').allInnerTexts().then(v => v.join('')), '一二三四五六日');
    assert.equal(await page.locator('#year-view .year-month.is-current').getAttribute('data-year-month'), todayKey.slice(0, 7));
    assert.equal(await page.locator('#previous-month').getAttribute('aria-label'), '上一年');
    assert.equal(await page.locator('#next-month').getAttribute('aria-label'), '下一年');

    const day = date => page.locator(`#year-view [data-year-date="${date}"]`);
    const waitRollDone = () => page.waitForFunction(() => !yearView.animation && yearView.offset === 0);
    const waitGestureDone = () => page.waitForFunction(() => !yearView.gesture);
    const rollByButton = id => page.evaluate(id => {
      document.getElementById(id).click();
      return { offset: yearView.offset, moving: Boolean(yearView.animation) };
    }, id);
    const wheel = deltas => page.evaluate(deltas => {
      const prevented = [];
      for (const deltaY of deltas) {
        const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
        document.querySelector('#year-view').dispatchEvent(event);
        prevented.push(event.defaultPrevented);
      }
      return { year: yearView.rendered.year, offset: yearView.offset, prevented };
    }, deltas);
    const info = date => day(date).evaluate(el => ({
      minutes: el.dataset.minutes, ratio: el.dataset.ratio, bg: getComputedStyle(el).backgroundColor,
      inlineBg: el.style.backgroundColor, color: getComputedStyle(el).color, shadow: getComputedStyle(el).boxShadow,
      label: el.getAttribute('aria-label'), title: el.getAttribute('title'),
      inverse: el.classList.contains('is-inverse'), hasCoverage: el.classList.contains('has-coverage'),
      today: el.classList.contains('is-today'), text: el.textContent,
    }));
    const rgbOf = ratio => `rgb(${coverageShade(ratio).rgb.join(', ')})`;
    const expectDay = async (date, minutes, ratio) => {
      const row = await info(date);
      assert.equal(row.minutes, String(minutes), date);
      assert.ok(Math.abs(Number(row.ratio) - ratio) < 1e-9, `${date} ratio`);
      if (minutes > 0) {
        assert.equal(row.hasCoverage, true, `${date} has coverage`);
        assert.equal(row.bg, rgbOf(ratio), `${date} background`);
      } else {
        assert.equal(row.hasCoverage, false, `${date} has no coverage`);
        assert.equal(row.inlineBg, '', `${date} has no inline fill`);
        assert.equal(row.bg, 'rgba(0, 0, 0, 0)', `${date} is unfilled`);
      }
      return row;
    };

    // 页面不再显示提示/图例文字。
    assert.equal(await page.locator('.year-toolbar, .year-summary, .year-legend').count(), 0);
    assert.equal(await page.locator('#year-view').innerText().then(text => /06:00|22:00|重叠时段|最深|少|多/.test(text)), false);

    // 全天时长合并去重、占 16 小时比例上限 100%、无日程的日期不填充。
    await expectDay('2026-01-05', 210, 210 / 960);
    await expectDay('2026-02-03', 330, 330 / 960);
    const full = await expectDay('2026-03-10', 960, 1);
    assert.equal(full.inverse, true);
    assert.equal(full.color, 'rgb(255, 255, 255)');
    await expectDay('2026-04-15', 30, 30 / 960);
    await expectDay('2026-05-20', 360, 0.375);
    await expectDay('2026-06-01', 60, 60 / 960);
    await expectDay('2026-07-07', 120, 0.125);
    const unbounded = await expectDay('2026-08-08', 0, 0);
    assert.equal(unbounded.inverse, false);
    const capped = await expectDay('2026-09-09', 1439, 1);
    assert.equal(capped.inverse, true);
    await expectDay('2026-12-18', 150, 150 / 960);
    assert.equal(await day(todayKey).getAttribute('aria-current'), 'date');
    assert.equal(await day(todayKey).evaluate(el => el.classList.contains('is-today')), true);
    assert.equal(await page.locator('.year-day.is-today').count(), 1);

    assert.match(full.label, /2026-03-10 周二 · 当天日程时长 16 小时，占 16 小时的 100%/);
    assert.match(capped.label, /当天日程时长 23 小时 59 分钟，占 16 小时的 100%/);
    assert.match((await info('2026-01-05')).label, /当天日程时长 3 小时 30 分钟，占 16 小时的 22%/);
    assert.match((await info('2026-08-08')).label, /2026-08-08 周六 · 当天无日程/);

    // 年视图日期方格不响应悬停：无 title 提示，悬停前后背景与阴影不变。
    assert.equal((await info('2026-08-08')).title, null);
    await day('2026-08-08').hover();
    const hoveredEmpty = await day('2026-08-08').evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow }));
    assert.deepEqual(hoveredEmpty, { bg: 'rgba(0, 0, 0, 0)', shadow: 'none' });
    await day('2026-05-20').hover();
    const hoveredFilled = await info('2026-05-20');
    assert.equal(hoveredFilled.bg, rgbOf(0.375));
    assert.equal(hoveredFilled.shadow, 'none');
    await page.mouse.move(0, 0);

    // 占用比例越高，方格背景越深。
    const tones = [0, 0.125, 0.375, 0.75, 1].map(ratio => coverageShade(ratio).rgb.reduce((a, b) => a + b, 0));
    for (let index = 1; index < tones.length; index++) assert.ok(tones[index] < tones[index - 1]);

    if (process.env.CALENDER_SCREENSHOTS === '1') {
      const png = await app.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        const image = await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
        return image.toPNG().toString('base64');
      });
      await fs.writeFile(path.join(root, 'test-results', 'year-view.png'), Buffer.from(png, 'base64'));
    }

    await page.locator('[data-calendar-view="year"]').click();
    assert.equal(await page.locator('#month-title').innerText(), '2026年');
    assert.equal(await day(todayKey).getAttribute('aria-pressed'), 'true');
    // 双击进入月视图后，缩放动效和相邻日期的点击保持月历位置。
    await day('2026-12-19').dblclick();
    await page.locator('#year-panel').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#year-panel').isVisible(), false);
    assert.equal(await page.locator('#month-title').innerText(), '2026年12月');
    assert.equal(await page.locator('.calendar-day.selected').getAttribute('data-date'), '2026-12-19');
    await page.waitForFunction(() => !document.getElementById('calendar-scroll').getAnimations().some(animation => animation.playState === 'running'));
    const scaled = await page.evaluate(() => {
      const viewport = document.getElementById('calendar-scroll');
      const row = viewport.querySelector('.calendar-week');
      const original = viewport.style.transform;
      const initialTop = viewport.scrollTop;
      viewport.style.transform = 'scale(.985)';
      calendarScroller.resize();
      const layoutHeight = Number.parseFloat(getComputedStyle(row).height);
      const measuredHeight = calendarScroller.rowHeight;
      viewport.querySelector('[data-date="2026-12-20"]').click();
      const finalTop = viewport.scrollTop;
      viewport.style.transform = original;
      return { initialTop, finalTop, layoutHeight, measuredHeight };
    });
    assert.ok(Math.abs(scaled.measuredHeight - scaled.layoutHeight) < .1, 'Animated scale must not change the cached row height.');
    assert.ok(Math.abs(scaled.finalTop - scaled.initialTop) < 1, 'Clicking an adjacent date during scaling must preserve the viewport.');
    const adjacent = page.locator('#calendar-scroll [data-date="2026-12-19"]');
    await adjacent.click();
    const monthPosition = () => adjacent.evaluate(button => button.getBoundingClientRect().top - document.getElementById('calendar-scroll').getBoundingClientRect().top);
    const beforeClick = await monthPosition();
    await page.locator('#calendar-scroll [data-date="2026-12-20"]').click();
    assert.equal(await page.locator('.calendar-day.selected').getAttribute('data-date'), '2026-12-20');
    assert.ok(Math.abs(await monthPosition() - beforeClick) < 1, 'Clicking the 20th must keep the 19th at the same position.');
    await page.locator('[data-calendar-view="year"]').click();
    await page.locator('#month-content').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#month-title').innerText(), '2026年');
    assert.equal(await page.locator('#year-panel').isVisible(), true);

    // 点击日期只选中该日，不切换视图。
    await day('2026-05-20').click();
    assert.equal(await page.locator('#year-panel').isVisible(), true);
    assert.equal(await page.locator('[data-calendar-view="year"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.year-day.is-selected').count(), 1);
    assert.equal(await day('2026-05-20').evaluate(el => el.classList.contains('is-selected')), true);
    assert.equal(await day('2026-05-20').getAttribute('aria-pressed'), 'true');
    assert.equal(await day(todayKey).getAttribute('aria-pressed'), 'false');
    assert.equal(await day('2026-05-20').evaluate(el => el.tabIndex), 0);
    assert.equal(await page.evaluate(() => calendar.date), '2026-05-20');
    assert.equal(await page.locator('#month-title').innerText(), '2026年');
    await day('2026-08-08').click();
    assert.equal(await page.locator('.year-day.is-selected').count(), 1);
    assert.equal(await day('2026-08-08').getAttribute('aria-pressed'), 'true');
    assert.equal(await day('2026-05-20').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => calendar.date), '2026-08-08');
    await day('2026-05-20').click();

    // 之后切换到月视图时定位到所选日期。
    await page.locator('[data-calendar-view="month"]').click();
    await page.locator('#year-panel').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#month-title').innerText(), '2026年5月');
    assert.equal(await page.locator('#year-panel').isVisible(), false);
    assert.equal(await page.locator('[data-calendar-view="month"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.calendar-day.selected').getAttribute('data-date'), '2026-05-20');

    // 年度切换、回到今天以及数据保留。
    await page.locator('[data-calendar-view="year"]').click();
    await page.locator('#month-content').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#month-title').innerText(), '2026年');
    assert.equal(await day('2026-05-20').evaluate(el => el.classList.contains('is-selected')), true);
    const forward = await rollByButton('next-month');
    assert.equal(await page.locator('#month-title').innerText(), '2027年');
    assert.deepEqual(forward, { offset: 1, moving: true });
    await waitRollDone();
    assert.equal(await page.locator('#year-view .year-day').count(), 365);
    assert.equal(await page.locator('#year-view [data-year-date="2026-05-20"]').count(), 0);
    assert.equal(await page.locator('.year-track > .year-view').count(), 3);
    assert.equal(await day('2027-05-20').getAttribute('data-minutes'), '0');
    assert.equal(await day('2027-05-20').evaluate(el => el.classList.contains('is-selected')), true);
    assert.equal((await info('2027-05-20')).bg, 'rgba(0, 0, 0, 0)');
    const backward = await rollByButton('previous-month');
    assert.equal(await page.locator('#month-title').innerText(), '2026年');
    assert.deepEqual(backward, { offset: -1, moving: true });
    await waitRollDone();
    assert.equal((await info('2026-03-10')).minutes, '960');
    assert.equal(await day('2026-05-20').evaluate(el => el.classList.contains('is-selected')), true);
    await page.locator('#next-month').click();
    await page.locator('#go-today').click();
    assert.equal(await page.locator('#month-title').innerText(), '2026年');
    assert.equal((await info(todayKey)).today, true);
    assert.equal(await day(todayKey).evaluate(el => el.classList.contains('is-selected')), true);
    assert.equal(await day(todayKey).getAttribute('aria-pressed'), 'true');
    await waitRollDone();

    // 键盘方向键在年度网格内移动焦点。
    await day('2026-12-31').focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.yearDate), '2026-12-30');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.yearDate), '2026-12-23');

    // 小幅输入立即移动轨道，手势结束后归位。
    const preview = await wheel([20]);
    assert.equal(preview.year, 2026);
    assert.ok(preview.offset < 0);
    await waitRollDone();
    assert.equal(await page.locator('#month-title').innerText(), '2026年');

    // 同一轮连续输入最多触发一次，结束后不能补翻。
    const burst = await wheel([120, 120, 120]);
    assert.equal(burst.year, 2027);
    assert.equal(await day(`2027${todayKey.slice(4)}`).evaluate(el => el.classList.contains('is-selected')), true);
    assert.equal(await page.locator('#year-view [data-year-date^="2026-"]').count(), 0);
    await waitRollDone();
    await waitGestureDone();
    assert.equal(await page.locator('#month-title').innerText(), '2027年');

    // 新刻度继续翻页，动画中反向输入立即改变目标。
    assert.equal((await wheel([120, -120])).year, 2027);
    await waitRollDone();
    await waitGestureDone();
    assert.equal(await page.locator('#month-title').innerText(), '2027年');

    // 连续细小增量越过阈值后只切换一页，后续惯性不能多翻。
    assert.equal((await wheel([25, 25, 25, 25, 25, 25, 25])).year, 2028);
    await waitRollDone();
    assert.equal(await page.locator('#month-title').innerText(), '2028年');
    await waitGestureDone();
    assert.equal((await wheel([-120])).year, 2027);
    await waitRollDone();
    assert.equal((await wheel([-120])).year, 2026);
    await waitRollDone();
    await waitGestureDone();
    assert.equal((await info('2026-03-10')).minutes, '960');
    assert.equal(await day(todayKey).evaluate(el => el.classList.contains('is-selected')), true);

    // 窄窗口仍应显示完整的十二个月，不出现整页滚动条。
    await page.setViewportSize({ width: 850, height: 640 });
    const narrow = await page.evaluate(() => {
      const view = document.querySelector('.year-view');
      const active = document.querySelector('#year-view');
      active.scrollTop = 0;
      const columns = getComputedStyle(active.querySelector('.year-months')).gridTemplateColumns.split(' ').length;
      const bounds = active.getBoundingClientRect();
      return { columns, overflowX: view.scrollWidth > view.clientWidth + 1,
        overflowY: active.scrollHeight > active.clientHeight + 1,
        complete: [...active.querySelectorAll('.year-month')].every(month => month.getBoundingClientRect().bottom <= bounds.bottom) };
    });
    assert.equal(narrow.columns, 4);
    assert.equal(narrow.overflowX, false);
    assert.equal(narrow.overflowY, false);
    assert.equal(narrow.complete, true);
    assert.equal((await wheel([120])).year, 2027);
    await waitRollDone();
    assert.equal(await page.locator('#year-view').evaluate(view => view.scrollTop), 0);
    await waitGestureDone();
    assert.equal((await wheel([-120])).year, 2026);
    await waitRollDone();
    assert.ok(await page.locator('#year-view').evaluate(view => view.scrollTop + view.clientHeight >= view.scrollHeight - 1), 'Previous year enters at the bottom.');

    assert.deepEqual(errors, []);
    console.log('Year smoke test passed.');
  } finally {
    await app.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
