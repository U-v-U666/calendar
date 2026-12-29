const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventStore } = require('../app/event-store.cjs');
const { TaskStore } = require('../app/store.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  const dataDirectory = path.join(await fs.mkdtemp(path.join(root, '.test-data', 'swipe-')), 'data');
  const store = new EventStore(dataDirectory);
  for (const date of ['2026-12-16', '2026-12-17', '2026-12-23', '2027-01-16', '2027-12-16']) {
    await store.mutate({ type: 'create', title: `日程 ${date}`, date, allDay: false,
      startTime: '09:00', endTime: '10:00', location: '', notes: '' });
  }
  const tasks = new TaskStore(dataDirectory);
  for (let index = 0; index < 24; index++) await tasks.mutate({ type: 'create', title: `待安排任务 ${index}` });
  const env = { ...process.env, CALENDER_DATA_DIR: dataDirectory, CALENDER_TEST_MODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    ...(process.env.CALENDER_EXECUTABLE ? { executablePath: process.env.CALENDER_EXECUTABLE, args: [] } : { args: ['.'] }),
    cwd: root, env, timeout: 30000,
  });
  try {
    if (process.env.CALENDER_EXECUTABLE) assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.waitForFunction(() => calendar.ready && state.ready);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    const settled = async () => {
      await page.evaluate(() => { clearInterval(window.swipeTestHold); window.swipeTestHold = null; });
      await page.waitForFunction(() => (!calendarSwipe.wheel || calendarSwipe.wheel.ended) && !calendarSwipe.touch &&
        (!planSwipe.wheel || planSwipe.wheel.ended) && !planSwipe.touch &&
        !document.querySelector('.motion-region') && !yearView.animation && !calendarScroller.revealFrame);
    };
    const select = async (view, date = '2026-12-16') => {
      await page.evaluate(view => setCalendarView(view), view);
      await settled();
      await page.evaluate(date => { calendarSwipe.reset(); selectDate(date, false, 'month'); }, date);
      await settled();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const date = () => page.evaluate(() => calendar.date);
    const heading = () => page.locator('#month-title').innerText();
    const wheel = (selector, deltas, options = {}) => page.evaluate(({ selector, deltas, options }) => {
      const result = deltas.map(([deltaX, deltaY = 0]) => {
        const event = new WheelEvent('wheel', { deltaX, deltaY, bubbles: true, cancelable: true, ...options });
        document.querySelector(selector).dispatchEvent(event);
        return event.defaultPrevented;
      });
      // Keep the drag alive while measuring it, without adding X movement.
      // settled() ends this stream and exercises the actual release timer.
      clearInterval(window.swipeTestHold);
      const activeSwipe = currentPage === 'plan' ? planSwipe : calendarSwipe;
      if (activeSwipe.wheel?.axis === 'x' && !activeSwipe.wheel.ended) {
        const bounds = activeSwipe.viewport.getBoundingClientRect();
        window.swipeTestHold = setInterval(() => document.body.dispatchEvent(new WheelEvent('wheel', {
          deltaY: .001, clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2,
          bubbles: true, cancelable: true,
        })), 40);
      }
      return result;
    }, { selector, deltas, options });
    const tracking = async () => { try { await page.waitForFunction(() => {
      const slides = document.getAnimations().filter(animation => animation.animationName?.startsWith('region-slide-'));
      return slides.length === 2 && slides.every(animation => animation.playState === 'paused');
    }); } catch (error) {
      console.error(await page.evaluate(() => ({ view: calendar.view, date: calendar.date, hidden: document.hidden,
        wheel: calendarSwipe.wheel && { dx: calendarSwipe.wheel.dx, axis: calendarSwipe.wheel.axis,
          ended: calendarSwipe.wheel.ended, context: calendarSwipe.wheel.context },
        region: document.querySelector('.motion-region')?.className,
        preview: calendarPreview,
        animations: document.getAnimations().map(animation => ({ name: animation.animationName, state: animation.playState, time: animation.currentTime })) })));
      console.error(errors);
      throw error;
    } };
    const geometry = (region = 'calendar-content') => page.evaluate(region => {
      const transform = name => new DOMMatrixReadOnly(getComputedStyle(document.documentElement, `::view-transition-${name}(content-switch)`).transform).m41;
      return { old: transform('old'), next: transform('new'), width: document.getElementById(region).clientWidth };
    }, region);
    const checkPosition = async (pixels, direction = 1, region) => {
      const value = await geometry(region);
      assert.ok(Math.abs(value.old + pixels * direction) < 1, `Page follows ${pixels}px of movement: ${JSON.stringify(value)}`);
      assert.ok(Math.abs(value.next - direction * (value.width - pixels)) < 1, 'Adjacent pages remain exactly one page apart.');
    };
    const cases = [
      ['day', '#day-timeline .week-scroll', '2026-12-17'],
      ['week', '#week-view .week-scroll', '2026-12-23'],
      ['month', '#calendar-scroll', '2027-01-16'],
      ['year', '#year-view', '2027-12-16'],
    ];
    // Exercise the same IPC channel as the Windows contact monitor, including
    // a deliberate pause with fingers still down and momentum after release.
    const contact = async (phase, pixels = 0, axis = 'x', selector = '#calendar-content') => {
      const point = await page.locator(selector).evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: element.clientWidth };
      });
      await app.evaluate(({ BrowserWindow }, value) => {
        BrowserWindow.getAllWindows()[0].webContents.send('touchpad:phase', value);
      }, { phase, x: point.x, y: point.y, dx: axis === 'x' ? pixels / (point.width * 1.25) : 0,
        dy: axis === 'y' ? pixels / (point.width * 1.25) : 0, pinch: 0 });
    };
    for (const [view, selector, next] of cases) {
      await select(view);
      const title = await heading();
      await contact('begin');
      await page.waitForFunction(() => calendarSwipe.touchpadPhase === 'begin');
      await contact('move', 240);
      await tracking();
      await page.evaluate(() => { clearInterval(window.swipeTestHold); window.swipeTestHold = null; });
      await page.waitForTimeout(700);
      await checkPosition(240);
      assert.equal(await heading(), title, 'Pausing with fingers down must not snap.');
      await contact('release');
      await page.waitForFunction(() => calendarSwipe.touchpadPhase === 'release' && calendarSwipe.nativeGesture?.ended);
      const release = await page.evaluate(() => ({ dx: calendarSwipe.nativeGesture.dx, playing: document.getAnimations().some(animation =>
        animation.animationName?.startsWith('region-slide-') && animation.playState === 'running') }));
      assert.ok(Math.abs(release.dx - 240) < 0.01);
      assert.equal(release.playing, true, 'The release signal starts the snap animation right away.');
      const prevented = await wheel(selector, [[150], [80], [30], [5]]);
      assert.ok(prevented.every(Boolean), 'Wheel momentum after physical release is consumed.');
      assert.ok(Math.abs(await page.evaluate(() => calendarSwipe.nativeGesture.dx) - 240) < 0.01);
      await settled();
      assert.equal(await date(), next);
      await page.waitForTimeout(200);
      await wheel(selector, [[240]]);
      assert.equal(await date(), next, 'Even late inertia cannot start another page.');
      await contact('begin');
      await page.waitForFunction(() => calendarSwipe.touchpadPhase === 'begin');
      await contact('move', -240);
      await tracking();
      await contact('release');
      await page.waitForFunction(() => calendarSwipe.touchpadPhase === 'release');
      await settled();
      assert.equal(await date(), '2026-12-16');
      // Input continues even while the preceding page's transition is running.
      for (const direction of [1, -1, 1, -1]) {
        await contact('begin');
        await contact('move', direction * 50);
        await wheel(selector, [[direction * 300]]);
        await contact('move', direction * 240);
        await contact('release');
        await page.waitForFunction(() => calendarSwipe.touchpadPhase === 'release' && calendarSwipe.nativeGesture?.ended);
        await wheel(selector, [[-direction * 200]]);
      }
      await settled();
      assert.equal(await date(), '2026-12-16', 'Rapid alternating gestures settle on the correct page.');
      await contact('cancel');
      await page.waitForFunction(() => calendarSwipe.touchpadPhase === null);
      console.log(`PASS: ${view} native release starts snap, physical pause stays put, post-release inertia is ignored.`);
    }
    await select('year');
    await contact('begin');
    await contact('move', 150, 'y');
    await tracking();
    const checkVertical = async distance => {
      const data = await page.evaluate(() => {
        const matrix = name => new DOMMatrixReadOnly(getComputedStyle(document.documentElement, `::view-transition-${name}(content-switch)`).transform);
        return { oldX: matrix('old').m41, oldY: matrix('old').m42, nextY: matrix('new').m42, height: document.getElementById('calendar-content').clientHeight };
      });
      assert.ok(Math.abs(data.oldX) < 1 && Math.abs(data.oldY + distance) < 1, 'Year follows vertical finger distance.');
      assert.ok(Math.abs(data.nextY - Math.sign(distance) * data.height + distance) < 1, 'Adjacent years stay one page apart vertically.');
    };
    await checkVertical(150);
    await page.waitForTimeout(700);
    await checkVertical(150);
    assert.deepEqual(await wheel('#year-view', [[0, 500]]), [true]);
    await checkVertical(150);
    await contact('release');
    await page.waitForFunction(() => calendarSwipe.nativeGesture?.ended);
    await settled();
    assert.equal(await date(), '2027-12-16');
    for (const direction of [-1, 1, -1, 1, -1]) {
      await contact('begin');
      await contact('move', direction * 220, 'y');
      await contact('release');
      await page.waitForFunction(() => calendarSwipe.nativeGesture?.ended);
      assert.deepEqual(await wheel('#year-view', [[0, direction * 400]]), [true]);
    }
    await settled();
    assert.equal(await date(), '2026-12-16');
    await contact('cancel');
    await page.waitForFunction(() => calendarSwipe.touchpadPhase === null);
    console.log('PASS: vertical year gesture follows the finger, waits for release, and handles rapid consecutive swipes.');
    for (const [view, selector, next] of cases) {
      await select(view);
      const title = await heading();
      assert.equal(title, { day: '2026年12月16日', week: '2026年12月14日–20日', month: '2026年12月', year: '2026年' }[view]);
      const scrollPosition = element => {
        if (element.id !== 'calendar-scroll') return element.scrollTop;
        return element.querySelector('.calendar-day.selected').getBoundingClientRect().top - element.getBoundingClientRect().top;
      };
      const scrollBefore = await page.locator(selector).evaluate(scrollPosition);
      await wheel(selector, [[20]]);
      await tracking();
      await checkPosition(20);
      await wheel(selector, [[40]]);
      await checkPosition(60);
      await wheel(selector, [[-25]]);
      await checkPosition(35);
      assert.equal(await heading(), title, 'Heading stays on the current page during the drag.');
      await settled();
      assert.equal(await date(), '2026-12-16', 'A short drag snaps back.');
      assert.ok(Math.abs(await page.locator(selector).evaluate(scrollPosition) - scrollBefore) < 1.5, 'Snap-back preserves the visible vertical position.');

      await wheel(selector, [[240]]);
      await tracking();
      await checkPosition(240);
      assert.equal(await heading(), title);
      if (process.env.CALENDER_SCREENSHOTS === '1') {
        await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
        const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(
          undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
        await fs.writeFile(path.join(root, 'test-results', `swipe-${view}-drag.png`), Buffer.from(png, 'base64'));
      }
      // Large and fluctuating deltas belong to this one drag, not more pages.
      await wheel(selector, [[120], [50], [20], [3], [1], [8], [24], [120], [80]]);
      assert.equal(await heading(), title);
      await settled();
      assert.equal(await date(), next, `${view}: a long fluctuating swipe commits one page after release.`);
      if (view === 'year') assert.equal(await page.locator(`#year-view [data-year-date="${next}"]`).getAttribute('data-minutes'), '60');
      else if (view === 'month') assert.ok((await page.locator('#event-list').innerText()).includes(next));
      else assert.ok((await page.locator(`${view === 'day' ? '#day-timeline' : '#week-view'} [data-week-event]`).innerText()).includes(next));
      const point = await page.locator('#calendar-content').evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      });
      await wheel('body', [[-240]], point);
      await tracking();
      await checkPosition(240, -1);
      await settled();
      assert.equal(await date(), '2026-12-16');
      assert.deepEqual(await wheel('body', [[240]], { clientX: 0, clientY: 0 }), [false]);

      await wheel(selector, [[240]]);
      await tracking();
      await wheel('body', [[-210]], point);
      await checkPosition(30);
      await settled();
      assert.equal(await date(), '2026-12-16', 'Pulling back before release cancels the switch.');
      await wheel(selector, [[240]]);
      await tracking();
      await wheel('body', [[-480]], point);
      await tracking();
      await checkPosition(240, -1);
      await settled();
      const previous = await page.evaluate(view => view === 'day' ? dates.shiftDay('2026-12-16', -1)
        : view === 'week' ? dates.shiftDay('2026-12-16', -7)
        : view === 'month' ? dates.shiftMonth('2026-12-16', -1) : dates.shiftYear('2026-12-16', -1), view);
      assert.equal(await date(), previous, 'Crossing the origin changes the preview direction, without an extra page turn.');
      await wheel('body', [[240]], point);
      await settled();
      assert.equal(await date(), '2026-12-16');
      await wheel(selector, [[240]]);
      await tracking();
      await page.keyboard.press('Escape');
      await settled();
      assert.equal(await date(), '2026-12-16', 'Escape cancels an active preview.');
      // Native wheel input, pointer fixed, no clicks between any of the turns.
      await page.locator(selector).hover({ position: { x: 120, y: 200 } });
      for (const direction of [1, -1, 1, -1]) {
        await page.mouse.wheel(direction * 240, 0);
        await page.locator('.motion-slide').waitFor();
        await settled();
        assert.equal(await date(), direction > 0 ? next : '2026-12-16');
      }
      assert.equal(await page.locator('#event-dialog').isVisible(), false);
      console.log(`PASS: ${view} distance tracking, release snap, pull-back, one-page limit and native consecutive swipes without clicking.`);
    }

    const touch = await page.context().newCDPSession(page);
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.waitForTimeout(150);
    const swipe = async (selector, dx, { dy = 0, fingers = 2, cancel = false, beforeRelease } = {}) => {
      const box = await page.locator(selector).boundingBox();
      const points = progress => Array.from({ length: fingers }, (_, index) => ({ x: Math.round(box.x + box.width / 2 + (index - (fingers - 1) / 2) * 64 + dx * progress),
        y: Math.round(box.y + box.height / 3 + dy * progress), id: index + 1 }));
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(0) });
      for (let step = 1; step <= 8; step++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(step / 8) });
      await beforeRelease?.();
      await touch.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] });
      await settled();
    };
    for (const [view, selector, next] of cases) {
      await select(view);
      await swipe(selector, -240);
      assert.equal(await date(), next);
      await swipe(selector, 240);
      assert.equal(await date(), '2026-12-16');
      await swipe(selector, -30);
      assert.equal(await date(), '2026-12-16');
    }

    const selectPlan = async (view, date = '2026-12-16') => {
      await page.evaluate(() => showPage('plan'));
      await settled();
      await page.evaluate(view => { planSwipe.reset(); planView.setView(view); }, view);
      await settled();
      await page.evaluate(date => planView.selectDate(date), date);
      await settled();
    };
    const planDate = () => page.evaluate(() => planView.date);
    const planCases = [
      ['day', '#day-timeline .week-scroll', '2026-12-17'],
      ['week', '#plan-main', '2026-12-23'],
      ['month', '#plan-main', '2027-01-16'],
    ];
    for (const [view, selector, next] of planCases) {
      await selectPlan(view);
      const title = await page.locator('#plan-title').innerText();
      await swipe(selector, -240, { beforeRelease: async () => {
        await tracking();
        await checkPosition(240, 1, 'plan-content');
        assert.equal(await page.locator('#plan-title').innerText(), title, `${view}: the header waits for release.`);
      } });
      assert.equal(await planDate(), next, `${view}: two fingers move to the next period.`);
      assert.notEqual(await page.locator('#plan-title').innerText(), title);
      await swipe(selector, 240);
      assert.equal(await planDate(), '2026-12-16');
      const scroller = page.locator(view === 'day' ? '#day-timeline .week-scroll' : '#plan-pool-list');
      const top = await scroller.evaluate(element => { element.scrollTop = 180; return element.scrollTop; });
      assert.ok(top > 0);
      await swipe(selector, -30);
      assert.equal(await planDate(), '2026-12-16', `${view}: a short drag springs back.`);
      assert.equal(await scroller.evaluate(element => element.scrollTop), top, `${view}: snap-back restores scrolling.`);
      await swipe(selector, -240, { cancel: true });
      assert.equal(await planDate(), '2026-12-16', `${view}: touch cancellation restores the original date.`);
      await swipe(selector, -140, { fingers: 1 });
      await swipe(selector, 0, { dy: 100 });
      await swipe(selector, -100, { dy: 120 });
      assert.equal(await planDate(), '2026-12-16', `${view}: one finger, vertical and diagonal drags do not turn pages.`);
      assert.equal(await page.locator('dialog[open]').count(), 0, 'Swiping must not edit or create a task/event.');

      await contact('begin', 0, 'x', '#plan-content');
      await contact('move', 240, 'x', '#plan-content');
      await tracking();
      await checkPosition(240, 1, 'plan-content');
      await contact('release', 0, 'x', '#plan-content');
      await settled();
      assert.equal(await planDate(), next, `${view}: native touchpad phases use the same paging.`);
      await contact('cancel', 0, 'x', '#plan-content');
      await wheel(selector, [[-240]]);
      await settled();
      assert.equal(await planDate(), '2026-12-16', `${view}: horizontal wheel fallback also works.`);
      if (view === 'day') assert.equal(await date(), await planDate(), 'The shared daily calendar date stays in sync.');
    }
    await selectPlan('week');
    await swipe('#plan-sidebar', -240);
    assert.equal(await planDate(), '2026-12-23', 'The task sidebar also accepts two-finger paging.');
    for (const [view, selector] of planCases) for (const [key, dx] of [['1900-01-01', 240], ['9999-12-31', -240]]) {
      await selectPlan(view, key);
      await swipe(selector, dx);
      assert.equal(await planDate(), key, `${view}: swiping respects the supported date range.`);
    }
    await selectPlan('week');
    await wheel('#plan-main', [[240]]);
    await tracking();
    await page.locator('[data-plan-view="month"]').click();
    await settled();
    assert.equal(await planDate(), '2026-12-16', 'Changing the plan view cancels a pending drag.');
    assert.equal(await page.evaluate(() => planView.pagePreview), null);
    await wheel('#plan-main', [[240]]);
    await tracking();
    await page.locator('[data-page="calendar"]').click();
    await settled();
    assert.equal(await planDate(), '2026-12-16', 'Leaving the plan page cancels a pending drag.');
    assert.equal(await page.evaluate(() => planView.pagePreview), null);
    console.log('PASS: plan day/week/month touch tracking, release, snap-back, scroll restoration, cancellation, input isolation, touchpad paging and date limits.');
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await touch.detach();
    console.log('PASS: two-finger touch release and short-drag snap-back in all views.');

    await select('month');
    await wheel('#calendar-scroll', [[240]]);
    await tracking();
    await page.locator('[data-calendar-view="day"]').click();
    await settled();
    assert.equal(await date(), '2026-12-16');
    assert.equal(await page.evaluate(() => calendarPreview), null);
    assert.equal(await page.locator('#day-panel').isVisible(), true);

    for (const [view, selector] of cases.slice(0, 3)) {
      await select(view);
      const scroller = page.locator(selector);
      await scroller.hover({ position: { x: 120, y: 200 } });
      const { top, direction } = await scroller.evaluate(element => ({ top: element.scrollTop,
        direction: element.scrollTop + element.clientHeight + 40 < element.scrollHeight ? 1 : -1 }));
      await page.mouse.wheel(0, direction * 30);
      await page.waitForFunction(({ selector, top, direction }) => (document.querySelector(selector).scrollTop - top) * direction > 1,
        { selector, top, direction });
      assert.equal(await date(), '2026-12-16');
      await page.waitForTimeout(160);
      await wheel(selector, [[0, 30], [240, 0]]);
      await settled();
      assert.equal(await date(), '2026-12-16');
      if (view !== 'month') {
        const height = () => page.evaluate(view => (view === 'day' ? dayTimeline : weekView).hourHeight, view);
        const before = await height();
        await wheel(selector, [[90, -20]], { ctrlKey: true, clientY: 350 });
        assert.ok(await height() > before);
        assert.equal(await date(), '2026-12-16');
      }
    }
    for (const [view, selector] of cases) for (const [key, direction] of [['1900-01-01', -1], ['9999-12-31', 1]]) {
      await select(view, key);
      await wheel(selector, [[direction * 240]]);
      await settled();
      assert.equal(await date(), key);
    }
    for (const size of [{ width: 850, height: 640 }, { width: 1180, height: 820 }]) {
      await page.setViewportSize(size);
      for (const [view] of cases) {
        await select(view);
        const layout = await page.evaluate(() => {
          const outer = [document.documentElement, document.body, document.querySelector('.workspace'),
            document.querySelector('.workspace-content'), document.getElementById('calendar-page'), document.getElementById('calendar-content')];
          const result = outer.map(element => {
            element.scrollTop = 1000;
            return { name: element.id || element.className || element.tagName, scroll: element.scrollTop, overflow: getComputedStyle(element).overflowY };
          });
          if (calendar.view === 'year') {
            const year = document.getElementById('year-view'), bounds = year.getBoundingClientRect();
            year.scrollTop = 1000;
            result.push({ name: 'year', scroll: year.scrollTop, overflow: getComputedStyle(year).overflowY,
              fits: [...year.querySelectorAll('.year-month')].every(month => month.getBoundingClientRect().bottom <= bounds.bottom + 1) });
          }
          return result;
        });
        assert.ok(layout.every(value => value.scroll === 0 && value.overflow === 'clip' && value.fits !== false),
          `${view} at ${size.width}×${size.height}: outer page cannot scroll: ${JSON.stringify(layout)}`);
      }
    }
    console.log('PASS: four fixed-height calendar views at normal and minimum window sizes.');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await selectPlan('month');
    await wheel('#plan-main', [[240]]);
    await settled();
    assert.equal(await planDate(), '2027-01-16');
    await page.evaluate(() => showPage('calendar'));
    await settled();
    await select('month');
    await wheel('#calendar-scroll', [[240]]);
    await settled();
    assert.equal(await date(), '2027-01-16');
    assert.equal(await page.locator('.motion-region').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS: view-change cancellation, vertical scrolling, pinch zoom, date limits and reduced motion.');
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
