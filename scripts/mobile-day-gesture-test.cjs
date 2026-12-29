const { chromium } = require('playwright');
const { openAppMenu, tapAppMenuItem } = require('./mobile-ui-helpers.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MobileRepository } = require('../mobile/repository.cjs');
const { createMobileServer } = require('./mobile-server.cjs');
const { buildMobile } = require('./build-mobile.cjs');

function memoryStorage() {
  let state = { data: null, revision: 0 };
  return {
    async read() { return structuredClone(state); },
    async commit({ data, expectedRevision }) {
      if (expectedRevision !== state.revision) throw new Error('revision mismatch');
      state = { data, revision: state.revision + 1 };
      return { revision: state.revision };
    },
  };
}
function dateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
async function seed() {
  const today = dateKey();
  const repo = new MobileRepository(memoryStorage());
  await repo.mutate('events', {
    type: 'create', title: '全天活动', date: today, categoryId: 'activity', allDay: true,
  });
  const times = [['06:30', '07:30'], ['08:00', '09:00'], ['09:30', '10:30'], ['11:00', '12:00'], ['13:00', '14:00'], ['15:00', '16:00'], ['17:00', '18:00'], ['19:00', '20:00']];
  for (let index = 0; index < times.length; index++) {
    await repo.mutate('events', {
      type: 'create', title: `日程 ${index + 1}`, date: today, categoryId: index % 2 ? 'personal' : 'work',
      allDay: false, startTime: times[index][0], endTime: times[index][1], notes: index === 0 ? '保留备注展开与焦点' : '',
      important: index === 2,
    });
  }
  await repo.mutate('tasks', {
    type: 'create', title: '定时任务投影', dueDate: today, plannedDate: today,
    plannedStartTime: '20:30', plannedEndTime: '21:00', categoryId: 'task-study',
  });
  const saved = await repo.storage.read();
  return { data: saved.data, today };
}
async function seedPage(page, data) {
  await page.evaluate(async snapshot => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('calender-mobile', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('state');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readwrite');
      tx.objectStore('state').put({ data: snapshot, revision: 1 }, 'snapshot');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }, data);
  await page.reload();
  await page.locator('#content').waitFor({ state: 'visible' });
}
async function setLevel(page, target) {
  for (let index = 0; index < 5; index++) {
    const current = Number(await page.locator('#day-calendar').getAttribute('data-level'));
    if (current === target) { await page.waitForTimeout(250); return; }
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(250);
  }
  assert.fail(`could not reach level ${target}`);
}
async function rect(page, selector) {
  const box = await page.locator(selector).boundingBox();
  assert.ok(box, `missing geometry: ${selector}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function gotoDate(page, date) {
  await tapAppMenuItem(page, '#calendar-view-menu');
  await page.locator('#calendar-view-menu-list [data-calendar-view="year"]').tap();
  await page.locator('#year-date-input').evaluate((input, value) => {
    input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, date);
  await page.locator('#calendar-view-switch [data-calendar-view="day"]').tap();
  await page.waitForTimeout(280);
}
async function syntheticSequence(page, selector, points, { pointerId = 41, pause = 35, release = true } = {}) {
  const origin = await rect(page, selector);
  await page.evaluate(({ selector, origin, points, pointerId }) => {
    const target = document.querySelector(selector);
    const base = { pointerId, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true, composed: true };
    target.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: origin.x, clientY: origin.y }));
    window.__gestureTarget = { target, base, origin };
  }, { selector, origin, points, pointerId });
  for (const point of points) {
    await page.evaluate(({ point }) => {
      const { target, base, origin } = window.__gestureTarget;
      target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: origin.x + point[0], clientY: origin.y + point[1] }));
    }, { point });
    if (pause) await page.waitForTimeout(pause);
  }
  if (release) {
    await page.evaluate(({ point }) => {
      const { target, base, origin } = window.__gestureTarget;
      target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: origin.x + point[0], clientY: origin.y + point[1], buttons: 0 }));
      delete window.__gestureTarget;
    }, { point: points.at(-1) });
    await page.waitForTimeout(280);
  }
}
function percentile(values, ratio) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const out = path.join(root, 'test-results', 'day-view');
  await fs.mkdir(out, { recursive: true });
  await buildMobile({ root });
  const { data, today } = await seed();
  const server = createMobileServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({
      viewport: { width: 393, height: 852 }, deviceScaleFactor: 3.25,
      isMobile: true, hasTouch: true, colorScheme: 'light',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForTimeout(220);
    await seedPage(page, data);
    await page.locator('#calendar-view-switch [data-calendar-view="day"]').tap();
    await page.waitForTimeout(280);
    await openAppMenu(page);
    await page.locator('#go-today').screenshot({ path: path.join(out, 'day-view-today-icon.png') });
    await page.locator('#app-more-button').tap();

    // Dynamic row counts use the real mount/navigation path, while monthGrid stays unchanged elsewhere.
    await setLevel(page, 1);
    for (const [date, expected] of [['2026-12-24', 5], ['2021-02-03', 4], ['2026-03-18', 6]]) {
      await gotoDate(page, date);
      const actual = await page.locator('#day-calendar').getAttribute('data-row-count');
      assert.equal(Number(actual), expected, `${date.slice(0, 7)} visible weeks`);
      assert.equal(await page.locator('#day-calendar .day-cell').count(), expected * 7);
      assert.equal(await page.locator('#day-calendar .day-cell-lunar').count(), expected * 7);
      if (date.startsWith('2026-12')) {
        assert.equal(await page.locator('[data-date="2026-12-09"] .day-cell-lunar').textContent(), '冬月');
        assert.equal(await page.locator('[data-date="2027-01-01"] .day-cell-lunar').textContent(), '廿四', 'New Year retains the lunar date');
      }
      if (date.startsWith('2021-02')) {
        assert.equal(await page.locator('[data-date="2021-02-12"] .day-cell-lunar').textContent(), '正月', 'lunar month begins with its month name on the festival');
        assert.equal(await page.locator('[data-date="2021-02-13"] .day-cell-lunar').textContent(), '初二');
      }
    }
    await tapAppMenuItem(page, '#go-today');
    await setLevel(page, 0);
    console.log('✓ 浏览器挂载路径：2026-12=5 周、2021-02=4 周、2026-03=6 周，动态今天图标截图');

    // Check displayed coordinates, not just the final level. A fourth-row
    // selection previously jumped by 72px when the 68px content was prepared.
    for (const date of ['2021-02-01', '2021-02-15', '2021-02-28', '2026-12-01', '2026-12-24', '2026-12-31', '2026-03-01', '2026-03-18', '2026-03-31']) {
      await gotoDate(page, date);
      await setLevel(page, 0);
      const geometry = await page.evaluate(async () => {
        const calendar = document.querySelector('#day-calendar');
        const clip = calendar.querySelector('.day-cal-clip');
        const cell = calendar.querySelector('.day-cell.is-selected');
        const number = cell.querySelector('.day-cell-number');
        const selection = cell.querySelector('.day-cell-selection');
        const handle = calendar.querySelector('.day-cal-handle');
        const origin = handle.getBoundingClientRect();
        const x = origin.x + origin.width / 2, y = origin.y + origin.height / 2;
        const base = { pointerId: 140, pointerType: 'touch', isPrimary: true, buttons: 1, button: 0, bubbles: true, cancelable: true };
        const measure = () => ({
          top: cell.getBoundingClientRect().top - clip.getBoundingClientRect().top,
          numberHeight: number.getBoundingClientRect().height,
          selectionHeight: selection.getBoundingClientRect().height,
          agendaTop: document.querySelector('#day-panel').getBoundingClientRect().top,
        });
        const before = measure();
        handle.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x, clientY: y }));
        handle.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x, clientY: y + 12 }));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const during = measure();
        await new Promise(resolve => setTimeout(resolve, 120));
        handle.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x, clientY: y + 12, buttons: 0 }));
        const released = measure();
        await new Promise(resolve => setTimeout(resolve, 280));
        const after = measure();
        return { before, during, released, after, index: Number(cell.dataset.row), rows: Number(calendar.dataset.rowCount), moving: calendar.classList.contains('is-moving') };
      });
      const expected = geometry.index * 12 / (geometry.rows - 1);
      assert.ok(Math.abs(geometry.during.top - expected) < 0.1, `${date}: first drag uses absolute row coordinates: ${JSON.stringify(geometry)}`);
      assert.ok(Math.abs(geometry.during.agendaTop - geometry.before.agendaTop - 12) < 0.1, `${date}: agenda follows the visible height`);
      assert.ok(Math.abs(geometry.during.numberHeight - geometry.before.numberHeight) < 0.01, `${date}: date text never scales`);
      assert.ok(Math.abs(geometry.during.selectionHeight - geometry.before.selectionHeight) < 0.01, `${date}: selection uses the logical row height`);
      assert.ok(Math.abs(geometry.released.top - geometry.during.top) < 0.1, `${date}: releasing does not rebase rows`);
      assert.ok(Math.abs(geometry.after.top) < 0.1 && !geometry.moving, `${date}: bounce restores the selected week and clears the scene`);
    }
    await tapAppMenuItem(page, '#go-today');
    console.log('✓ 4/5/6 周月份首中末周：12px 起拖、松手坐标连续，文字与选中背景尺寸稳定');

    // A single pointer visits both intervals, reverses, and retraces the same
    // geometry. The calendar remains unframed through preparation and commit.
    await gotoDate(page, '2026-12-24');
    await setLevel(page, 2);
    const occupiedHeight = await page.locator('.day-cal-viewport').evaluate(node => node.clientHeight);
    await setLevel(page, 0);
    const continuous = await page.evaluate(async occupiedHeight => {
      const calendar = document.querySelector('#day-calendar');
      const viewport = calendar.querySelector('.day-cal-viewport');
      const clip = calendar.querySelector('.day-cal-clip');
      const shell = calendar.querySelector('.day-cal-motion-surface');
      const handle = calendar.querySelector('.day-cal-handle');
      const origin = handle.getBoundingClientRect();
      const x = origin.x + origin.width / 2, y = origin.y + origin.height / 2;
      const rowHeight = parseFloat(getComputedStyle(calendar).getPropertyValue('--day-row-h'));
      const compactHeight = rowHeight * Number(calendar.dataset.rowCount);
      const middle = compactHeight - rowHeight, end = occupiedHeight - rowHeight;
      const chrome = calendar.getBoundingClientRect().height - rowHeight;
      const base = { pointerId: 148, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true };
      const appearance = () => {
        const style = getComputedStyle(shell);
        return [style.display, style.backgroundColor, style.borderColor, style.borderWidth, style.borderRadius, style.boxShadow, getComputedStyle(calendar.parentElement).overflow];
      };
      const before = appearance();
      const frames = [];
      const positions = [12, middle - 1, middle, middle + 1, (middle + end) / 2, end, end + 12, end, (middle + end) / 2, middle + 1, middle, middle - 1, 12, 0];
      handle.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x, clientY: y }));
      for (const position of positions) {
        handle.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x, clientY: y + position }));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        frames.push({
          position, height: viewport.getBoundingClientRect().bottom - clip.getBoundingClientRect().top,
          markers: Number(getComputedStyle(calendar.querySelector('.day-cal-week-markers')).opacity),
          row: calendar.querySelector('.day-cal-week').style.transform,
          shellHeight: shell.getBoundingClientRect().height, appearance: appearance(),
        });
      }
      handle.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x, clientY: y, buttons: 0 }));
      await new Promise(resolve => setTimeout(resolve, 280));
      return { before, after: appearance(), sameShell: shell === calendar.querySelector('.day-cal-motion-surface'), frames, middle, end, chrome, level: Number(calendar.dataset.level) };
    }, occupiedHeight);
    assert.equal(continuous.sameShell, true);
    assert.equal(continuous.level, 0);
    assert.deepEqual(continuous.after, continuous.before, 'stable commit retains the same shell appearance');
    assert.equal(continuous.before[0], 'none', 'the date selector stays unframed throughout the gesture');
    for (const frame of continuous.frames) {
      assert.deepEqual(frame.appearance, continuous.before, 'dragging never swaps the border, shadow or clipping mode');
      assert.equal(frame.shellHeight, 0, 'dragging never introduces an enclosing card');
      if (frame.position <= continuous.middle) assert.equal(frame.markers, 0, 'markers stay hidden throughout the first interval');
      if (frame.position === continuous.end) assert.equal(frame.markers, 1);
      const matching = continuous.frames.find(other => other.position === frame.position);
      assert.equal(frame.height, matching.height, 'reverse height exactly retraces the forward path');
      assert.equal(frame.markers, matching.markers, 'reverse markers exactly retrace the forward path');
      assert.equal(frame.row, matching.row, 'reverse date rows exactly retrace the forward path');
    }
    await syntheticSequence(page, '.day-cal-handle', [[0, continuous.middle], [0, continuous.end]], { pointerId: 149, pause: 100 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 2, 'one pointer crosses week and compact to reach occupancy');
    await syntheticSequence(page, '.day-cal-handle', [[0, -(continuous.end - continuous.middle)], [0, -continuous.end]], { pointerId: 150, pause: 100, release: false });
    assert.equal(await page.locator('#day-panel .day-heading').evaluate(node => {
      const box = node.getBoundingClientRect();
      return Boolean(document.elementFromPoint(box.left + 10, box.top + 10)?.closest('#day-panel'));
    }), true, 'the original expanded calendar box cannot intercept the agenda after visual collapse');
    await page.evaluate(end => {
      const { target, base, origin } = window.__gestureTarget;
      target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: origin.x, clientY: origin.y - end, buttons: 0 }));
      delete window.__gestureTarget;
    }, continuous.end);
    await page.waitForTimeout(280);
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0, 'one reverse pointer crosses compact and reaches week');
    await setLevel(page, 1);
    await syntheticSequence(page, '.day-cal-handle', [[0, continuous.end - continuous.middle], [0, 0], [0, -continuous.middle]], { pointerId: 151, pause: 100 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0, 'compact → occupancy → compact → week works in one gesture');
    await fs.writeFile(path.join(out, 'day-view-continuous-motion.json'), JSON.stringify(continuous, null, 2));
    console.log('✓ DPR 3.25：单指连续三档、整程反向回拉、无外框日历和稳定提交一致');
    await tapAppMenuItem(page, '#go-today');
    await setLevel(page, 0);
    await page.screenshot({ path: path.join(out, 'day-view-continuous-stable.png') });

    // The permanent shell may lay out locally; content geometry stays fixed.
    // This is a structural check, not an Android frame-rate measurement.
    // Chromium keeps a tapped button :active briefly after touchend. Let the
    // unrelated today-button transform clear before measuring this gesture.
    await page.waitForFunction(() => !document.querySelector('#go-today').matches(':active'));
    const geometryCdp = await context.newCDPSession(page);
    await geometryCdp.send('Performance.enable');
    const dragTrace = [];
    geometryCdp.on('Tracing.dataCollected', event => dragTrace.push(...event.value));
    await geometryCdp.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline.invalidationTracking', transferMode: 'ReportEvents' });
    await syntheticSequence(page, '.day-cal-handle', [[0, 12]], { pointerId: 141, release: false });
    await page.screenshot({ path: path.join(out, 'day-view-continuous-drag-12.png') });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      document.querySelector('#day-panel').getBoundingClientRect();
      performance.mark('day-steady-drag-start');
      resolve();
    }))));
    const beforeDragMetrics = await geometryCdp.send('Performance.getMetrics');
    const fixedHeights = await page.evaluate(() => ({
      viewport: document.querySelector('.day-cal-viewport').style.height,
      clip: document.querySelector('.day-cal-clip').style.height,
      panel: document.querySelector('#day-panel').style.height,
    }));
    const contentGeometry = () => page.evaluate(() => ['.day-cal-track', '.day-cal-week', '#day-panel', '.day-heading', '#day-content-scroll', '#agenda .agenda-card'].map(selector => {
      const node = document.querySelector(selector);
      if (!node) return { selector, missing: true };
      const box = node.getBoundingClientRect();
      return { selector, width: box.width, height: box.height, scrollHeight: node.scrollHeight };
    }));
    const fixedContentGeometry = await contentGeometry();
    for (let step = 2; step <= 8; step++) {
      await page.evaluate(step => {
        const { target, base, origin } = window.__gestureTarget;
        target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: origin.x, clientY: origin.y + step * 12 }));
      }, step);
      await page.waitForTimeout(18);
    }
    const afterDragMetrics = await geometryCdp.send('Performance.getMetrics');
    await page.evaluate(() => performance.mark('day-steady-drag-end'));
    const dragTraceComplete = new Promise(resolve => geometryCdp.once('Tracing.tracingComplete', resolve));
    await geometryCdp.send('Tracing.end');
    await dragTraceComplete;
    await fs.writeFile(path.join(out, 'day-view-steady-drag-trace.json'), JSON.stringify({ traceEvents: dragTrace }));
    const metric = (result, name) => result.metrics.find(item => item.name === name)?.value || 0;
    const shellLayouts = metric(afterDragMetrics, 'LayoutCount') - metric(beforeDragMetrics, 'LayoutCount');
    assert.deepEqual(await page.evaluate(() => ({
      viewport: document.querySelector('.day-cal-viewport').style.height,
      clip: document.querySelector('.day-cal-clip').style.height,
      panel: document.querySelector('#day-panel').style.height,
    })), fixedHeights, 'all scene layout heights stay fixed during the drag');
    assert.deepEqual(await contentGeometry(), fixedContentGeometry, 'shell resizing does not resize or reflow date rows and agenda content');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(280);
    await setLevel(page, 0);
    console.log(`✓ 连续拖动期间日期行/日程尺寸固定，外观层高度更新期间 LayoutCount 增量 ${shellLayouts}`);

    // A same-task burst prepares one fixed scene in one rAF, with no grid/list rebuild.
    await page.evaluate(() => {
      const target = document.querySelector('.day-cal-handle');
      const origin = target.getBoundingClientRect();
      const x = origin.left + origin.width / 2, y = origin.top + origin.height / 2;
      const viewport = document.querySelector('.day-cal-viewport');
      const probe = window.__burstProbe = {
        heightBatches: 0, heightRecords: 0, gridMutations: 0, agendaMutations: 0, target, x, y,
        rowHeight: document.querySelector('#day-calendar').style.getPropertyValue('--day-row-h'),
        base: { pointerId: 51, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true },
      };
      probe.heightObserver = new MutationObserver(records => {
        probe.heightBatches++;
        probe.heightRecords += records.length;
      });
      probe.heightObserver.observe(viewport, { attributes: true, attributeFilter: ['style'] });
      probe.gridObserver = new MutationObserver(records => { probe.gridMutations += records.length; });
      probe.gridObserver.observe(document.querySelector('.day-cal-track'), { childList: true });
      probe.agendaObserver = new MutationObserver(records => { probe.agendaMutations += records.length; });
      probe.agendaObserver.observe(document.querySelector('#agenda'), { childList: true });
      target.dispatchEvent(new PointerEvent('pointerdown', { ...probe.base, clientX: x, clientY: y }));
      for (let index = 1; index <= 20; index++) {
        target.dispatchEvent(new PointerEvent('pointermove', { ...probe.base, clientX: x, clientY: y + index * 1.5 }));
      }
    });
    await page.waitForTimeout(60);
    const held = await page.evaluate(() => ({
      heightBatches: window.__burstProbe.heightBatches,
      heightRecords: window.__burstProbe.heightRecords,
      height: document.querySelector('.day-cal-viewport').style.height,
      rowHeight: document.querySelector('#day-calendar').style.getPropertyValue('--day-row-h'),
      rowTransform: document.querySelector('.day-cal-week').style.transform,
      gridMutations: window.__burstProbe.gridMutations,
      agendaMutations: window.__burstProbe.agendaMutations,
      scroll: document.querySelector('#day-content-scroll').scrollTop,
    }));
    assert.equal(held.heightBatches, 1, `20 input events collapse to one visual commit: ${JSON.stringify(held)}`);
    assert.ok(held.heightRecords > 0, 'the fixed viewport and clipping are prepared');
    assert.equal(held.rowHeight, await page.evaluate(() => window.__burstProbe.rowHeight), 'drag does not rewrite the whole grid row-height variable');
    assert.ok(held.rowTransform.includes('translate3d'));
    assert.equal(held.gridMutations, 0);
    assert.equal(held.agendaMutations, 0);
    await page.waitForTimeout(180);
    assert.equal(await page.locator('.day-cal-viewport').evaluate(node => node.style.height), held.height, 'a stationary finger keeps stationary geometry');
    assert.equal(await page.evaluate(() => window.__burstProbe.heightRecords), held.heightRecords, 'no self-driven expansion while holding');
    await page.evaluate(() => {
      const probe = window.__burstProbe;
      probe.target.dispatchEvent(new PointerEvent('pointerup', { ...probe.base, clientX: probe.x, clientY: probe.y + 30, buttons: 0 }));
    });
    await page.waitForTimeout(280);
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0, 'slow 30px hold bounces rather than using stale fling velocity');
    await page.evaluate(() => {
      const probe = window.__burstProbe;
      probe.heightObserver.disconnect();
      probe.gridObserver.disconnect();
      probe.agendaObserver.disconnect();
      delete window.__burstProbe;
    });
    console.log('✓ rAF 合帧、停住不漂移、拖动无网格/日程重建、逐帧不改全网格行高');

    // Pull-back cancellation and continuous opacity in both directions.
    await setLevel(page, 1);
    await syntheticSequence(page, '.day-cal-handle', [[0, 20], [0, 65]], { release: false, pointerId: 52 });
    const faded = await page.locator('.day-cal-week-markers').first().evaluate(node => Number(getComputedStyle(node).opacity));
    assert.ok(faded > 0 && faded < 1, `markers continuously fade: ${faded}`);
    await page.evaluate(() => {
      const { target, base, origin } = window.__gestureTarget;
      target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: origin.x, clientY: origin.y + 20 }));
    });
    await page.waitForTimeout(40);
    await page.evaluate(() => {
      const { target, base, origin } = window.__gestureTarget;
      target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: origin.x, clientY: origin.y }));
    });
    await page.waitForTimeout(180);
    await page.evaluate(() => {
      const { target, base, origin } = window.__gestureTarget;
      target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: origin.x, clientY: origin.y, buttons: 0 }));
      delete window.__gestureTarget;
    });
    await page.waitForTimeout(280);
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 1, 'pulling back to the original level cancels expansion');
    assert.equal(await page.locator('#day-calendar').evaluate(node => Number(getComputedStyle(node).getPropertyValue('--day-marker-opacity'))), 0);
    console.log('✓ 点阵/全天标记连续渐显渐隐，同一指针回拉取消');

    // Actual Redmi input ended at +120px after a predicted +120.595px move.
    // That fractional correction must not turn a completed expansion around.
    await setLevel(page, 0);
    await syntheticSequence(page, '.day-cal-handle', [[0, 118.388], [0, 120.595], [0, 120]], { pointerId: 144, pause: 18 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 1, 'Android pointerup correction keeps the intended expansion');
    await setLevel(page, 0);
    await syntheticSequence(page, '.day-cal-handle', [[0, 120], [0, 100]], { pointerId: 145, pause: 50 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 1, 'a small pullback does not erase an otherwise completed expansion');
    await setLevel(page, 2);
    await syntheticSequence(page, '.day-cal-handle', [[0, -59.8], [0, -60.595], [0, -60]], { pointerId: 146, pause: 18 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 1, 'upward collapse also tolerates a fractional release correction');
    console.log('✓ Redmi 真机抬手坐标修正回归：亚像素回退和小幅回拉保留正确吸附方向');

    // Animation interruption keeps the displayed position and can continue
    // through the next interval without restarting from an integer level.
    await setLevel(page, 0);
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(45);
    const interruption = await page.evaluate(() => {
      const handle = document.querySelector('.day-cal-handle');
      const viewport = document.querySelector('.day-cal-viewport');
      const visibleHeight = () => viewport.getBoundingClientRect().bottom - document.querySelector('.day-cal-clip').getBoundingClientRect().top;
      const before = visibleHeight();
      const calendar = document.querySelector('#day-calendar');
      const rowHeight = parseFloat(getComputedStyle(calendar).getPropertyValue('--day-row-h'));
      const compact = rowHeight * Number(calendar.dataset.rowCount);
      const nearest = Math.abs(before - rowHeight) <= Math.abs(before - compact) ? 0 : 1;
      const box = handle.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      const base = { pointerId: 54, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true };
      handle.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x, clientY: y }));
      const after = visibleHeight();
      handle.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x, clientY: y + 200 }));
      handle.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x, clientY: y + 200, buttons: 0 }));
      return { before, after, nearest };
    });
    assert.ok(Math.abs(interruption.before - interruption.after) < 0.02, `animation takeover must not jump: ${JSON.stringify(interruption)}`);
    await page.waitForTimeout(300);
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 2);
    console.log('✓ 动画中重新按住从当前显示几何接管，无稳定态跳变');

    // A balanced diagonal never switches ownership midway; a dominant diagonal stays horizontal.
    await setLevel(page, 0);
    const selectedBeforeDiagonal = await page.locator('#day-calendar .day-cell.is-selected').getAttribute('data-date');
    await syntheticSequence(page, '.day-cal-handle', [[30, 30]], { pointerId: 55, pause: 60 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0);
    assert.equal(await page.locator('#day-calendar .day-cell.is-selected').getAttribute('data-date'), selectedBeforeDiagonal);
    await syntheticSequence(page, '.day-cal-handle', [[80, 30]], { pointerId: 56, pause: 60 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0, 'dominant horizontal diagonal never expands');
    assert.notEqual(await page.locator('#day-calendar .day-cell.is-selected').getAttribute('data-date'), selectedBeforeDiagonal);
    await tapAppMenuItem(page, '#go-today');
    console.log('✓ 斜滑统一轴锁：均衡方向取消，横向占优只翻周');

    // Second pointer, pointercancel and blur share cleanup and leave the handle usable.
    await setLevel(page, 0);
    await page.evaluate(() => {
      const target = document.querySelector('.day-cal-handle');
      const box = target.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      target.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 60, pointerType: 'touch', isPrimary: true, buttons: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      target.dispatchEvent(new PointerEvent('pointermove', { pointerId: 60, pointerType: 'touch', isPrimary: true, buttons: 1, clientX: x, clientY: y + 40, bubbles: true, cancelable: true }));
      document.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 61, pointerType: 'touch', isPrimary: false, buttons: 1, clientX: x + 20, clientY: y, bubbles: true, cancelable: true }));
      target.dispatchEvent(new PointerEvent('pointerup', { pointerId: 60, pointerType: 'touch', isPrimary: true, buttons: 0, clientX: x, clientY: y + 40, bubbles: true }));
    });
    await page.waitForTimeout(100);
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0);
    await syntheticSequence(page, '.day-cal-handle', [[0, 80]], { pointerId: 62 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 1, 'handle works after second-contact cancellation');
    await page.evaluate(() => {
      const target = document.querySelector('.day-cal-handle');
      const box = target.getBoundingClientRect();
      const base = { pointerId: 63, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true, cancelable: true };
      target.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: box.x + 20, clientY: box.y + 20 }));
      target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: box.x + 20, clientY: box.y + 60 }));
      target.dispatchEvent(new PointerEvent('pointercancel', { ...base, clientX: box.x + 20, clientY: box.y + 60 }));
      window.dispatchEvent(new Event('blur'));
    });
    await page.waitForTimeout(100);
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 1);
    console.log('✓ 第二触点、pointercancel、失焦统一清理且后续手势可用');

    // Same-data clock refresh preserves actual card nodes, details/focus and native scroll.
    await setLevel(page, 2);
    await page.locator('#agenda .note-toggle').first().tap();
    await page.evaluate(() => {
      const host = document.querySelector('#day-content-scroll');
      host.scrollTop = 100;
      const toggle = document.querySelector('#agenda .note-toggle');
      const card = toggle.closest('.event-card[data-id]');
      toggle.focus();
      window.__refreshProbe = { card, toggle, scroll: host.scrollTop, mutations: 0 };
      window.__refreshProbe.observer = new MutationObserver(records => { window.__refreshProbe.mutations += records.length; });
      window.__refreshProbe.observer.observe(document.querySelector('#agenda'), { childList: true });
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForTimeout(180);
    const refreshed = await page.evaluate(() => {
      const probe = window.__refreshProbe;
      const result = {
        sameCard: probe.card === document.querySelector(`#agenda .event-card[data-id="${probe.card.dataset.id}"]`),
        sameToggle: probe.toggle === document.activeElement,
        open: probe.card.querySelector('details').open,
        scroll: document.querySelector('#day-content-scroll').scrollTop,
        beforeScroll: probe.scroll,
        mutations: probe.mutations,
      };
      probe.observer.disconnect();
      delete window.__refreshProbe;
      return result;
    });
    assert.equal(refreshed.sameCard, true);
    assert.equal(refreshed.sameToggle, true, 'focused note summary is not replaced');
    assert.equal(refreshed.open, true);
    assert.equal(refreshed.mutations, 0, 'clock refresh does not rebuild the agenda');
    assert.ok(Math.abs(refreshed.scroll - refreshed.beforeScroll) <= 2);
    console.log('✓ 分钟/恢复局部刷新保留卡片身份、备注、焦点和滚动');

    // Preparing a larger temporary scrollport must not clamp a bottom scroll,
    // and committing a collapse may clamp only to the real final range.
    await setLevel(page, 2);
    const bottomBefore = await page.locator('#day-content-scroll').evaluate(node => {
      node.scrollTop = node.scrollHeight;
      return { top: node.scrollTop, card: node.querySelector('.event-card').getBoundingClientRect().top - node.getBoundingClientRect().top };
    });
    await syntheticSequence(page, '.day-cal-handle', [[0, -12]], { pointerId: 142, release: false });
    const bottomDuring = await page.locator('#day-content-scroll').evaluate(node => ({
      top: node.scrollTop, card: node.querySelector('.event-card').getBoundingClientRect().top - node.getBoundingClientRect().top,
    }));
    assert.ok(Math.abs(bottomDuring.top - bottomBefore.top) < 1, 'preparation preserves bottom scrollTop');
    assert.ok(Math.abs(bottomDuring.card - bottomBefore.card) < 1, 'preparation preserves the visible content anchor');
    await page.evaluate(() => {
      const { target, base, origin } = window.__gestureTarget;
      target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: origin.x, clientY: origin.y - 160 }));
      target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: origin.x, clientY: origin.y - 160, buttons: 0 }));
    });
    await page.waitForTimeout(280);
    const bottomAfter = await page.locator('#day-content-scroll').evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight, padding: node.style.paddingBottom }));
    assert.ok(Math.abs(bottomAfter.top - Math.min(bottomBefore.top, bottomAfter.max)) < 1, 'commit clamps only to the final native scroll range');
    assert.equal(bottomAfter.padding, '', 'temporary scroll padding is removed');
    assert.equal(await page.locator('.is-day-moving').count(), 0);
    console.log('✓ 列表底部起拖保留内容锚点，提交后恢复真实滚动范围并清理临时样式');

    // A previously scrolled degraded grid must use that displayed offset as
    // its drag origin. A boundary bounce preserves the user's month position.
    await page.setViewportSize({ width: 740, height: 360 });
    await page.waitForTimeout(280);
    await setLevel(page, 2);
    const scrolledGrid = await page.evaluate(() => {
      const viewport = document.querySelector('.day-cal-viewport');
      viewport.scrollTop = viewport.scrollHeight;
      const cell = document.querySelector('.day-cell.is-selected');
      return { top: cell.getBoundingClientRect().top - document.querySelector('.day-cal-clip').getBoundingClientRect().top, scroll: viewport.scrollTop };
    });
    assert.ok(scrolledGrid.scroll > 0, 'short landscape uses a scrollable month');
    await syntheticSequence(page, '.day-cal-handle', [[0, 12]], { pointerId: 143, release: false });
    const scrolledGridDuring = await page.locator('.day-cell.is-selected').evaluate(node => node.getBoundingClientRect().top - document.querySelector('.day-cal-clip').getBoundingClientRect().top);
    assert.ok(Math.abs(scrolledGridDuring - scrolledGrid.top) < 0.1, 'preparation incorporates the native month scroll offset');
    await page.waitForTimeout(120);
    await page.evaluate(() => {
      const { target, base, origin } = window.__gestureTarget;
      target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: origin.x, clientY: origin.y + 12, buttons: 0 }));
    });
    await page.waitForTimeout(280);
    assert.ok(Math.abs(await page.locator('.day-cal-viewport').evaluate(node => node.scrollTop) - scrolledGrid.scroll) < 1, 'boundary bounce preserves month scrolling');
    await page.setViewportSize({ width: 393, height: 852 });
    await page.waitForTimeout(280);
    console.log('✓ 降级月历滚动后起拖无跳位，边界回弹保留浏览位置');

    // Cross a breakpoint with an active gesture: no stale rAF or duplicate mount remains.
    await page.evaluate(() => {
      const target = document.querySelector('.day-cal-handle');
      const box = target.getBoundingClientRect();
      const base = { pointerId: 64, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true, cancelable: true };
      target.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: box.x + 20, clientY: box.y + 20 }));
      target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: box.x + 20, clientY: box.y + 60 }));
    });
    await page.setViewportSize({ width: 840, height: 852 });
    await page.waitForTimeout(250);
    assert.equal(await page.locator('#mobile-day-view').isVisible(), false);
    assert.equal(await page.locator('#day-panel').count(), 1);
    await page.setViewportSize({ width: 839, height: 852 });
    await page.waitForTimeout(280);
    assert.equal(await page.locator('#mobile-day-view').isVisible(), true);
    await setLevel(page, 0);
    console.log('✓ 拖动中跨 839/840 断点清理并恢复唯一节点');

    // CDP native browser input. This is real Chromium input plumbing, not synthetic DOM events,
    // but it is still desktop Edge touch emulation rather than an Android WebView/device claim.
    await page.setViewportSize({ width: 393, height: 852 });
    await page.waitForTimeout(280);
    const cdp = await context.newCDPSession(page);
    const blockingMoveListeners = async () => {
      const { result } = await cdp.send('Runtime.evaluate', { expression: 'document.querySelector("#day-content-scroll")' });
      const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
      await cdp.send('Runtime.releaseObject', { objectId: result.objectId });
      return listeners.filter(item => item.type === 'touchmove' && !item.passive).length;
    };
    assert.equal(await blockingMoveListeners(), 0, 'idle agenda has no blocking touchmove listener');
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    assert.ok(await page.evaluate(() => navigator.maxTouchPoints > 0));
    await page.evaluate(() => {
      window.__nativeProbe = { trustedPointer: 0, trustedTouch: 0, frames: [], longtasks: [], events: [] };
      for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture']) {
        document.addEventListener(type, event => {
          if (event.isTrusted) window.__nativeProbe.trustedPointer++;
          window.__nativeProbe.events.push({ type, trusted: event.isTrusted, id: event.pointerId, primary: event.isPrimary, x: event.clientX, y: event.clientY, prevented: event.defaultPrevented, target: event.target.id || event.target.className });
        }, true);
      }
      for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
        document.addEventListener(type, event => {
          if (event.isTrusted) window.__nativeProbe.trustedTouch++;
          window.__nativeProbe.events.push({ type, trusted: event.isTrusted, prevented: event.defaultPrevented, target: event.target.id || event.target.className });
        }, true);
      }
      window.__nativeProbe.observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.__nativeProbe.longtasks.push({ start: entry.startTime, duration: entry.duration });
      });
      window.__nativeProbe.observer.observe({ type: 'longtask', buffered: true });
    });
    const traceEvents = [];
    cdp.on('Tracing.dataCollected', event => traceEvents.push(...event.value));
    await cdp.send('Tracing.start', {
      categories: 'devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline.frame',
      transferMode: 'ReportEvents',
    });
    async function touch(type, points) {
      await cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map((point, index) => ({ x: point.x, y: point.y, id: point.id ?? index })),
      });
    }
    async function nativeDrag(selector, dx, dy, { steps = 8, delay = 18, startScroll = null, settle = 300 } = {}) {
      const origin = await rect(page, selector);
      if (startScroll != null) await page.locator('#day-content-scroll').evaluate((node, value) => { node.scrollTop = value; }, startScroll);
      await touch('touchStart', [{ ...origin, id: 0 }]);
      for (let index = 1; index <= steps; index++) {
        await touch('touchMove', [{ x: origin.x + dx * index / steps, y: origin.y + dy * index / steps, id: 0 }]);
        if (delay) await page.waitForTimeout(delay);
      }
      await touch('touchEnd', []);
      if (settle) await page.waitForTimeout(settle);
    }
    await setLevel(page, 0);
    await page.evaluate(() => {
      let previous = 0;
      window.__nativeProbe.frameActive = true;
      function frame(time) {
        if (!window.__nativeProbe?.frameActive) return;
        if (previous) window.__nativeProbe.frames.push(time - previous);
        previous = time;
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
    await nativeDrag('.day-cal-handle', 0, 100, { steps: 18, delay: 18, settle: 0 });
    await page.evaluate(() => { window.__nativeProbe.frameActive = false; });
    await page.waitForTimeout(300);
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 1, `native slow drag expands one level: ${JSON.stringify({ errors, events: await page.evaluate(() => window.__nativeProbe.events) })}`);
    await nativeDrag('.day-cal-handle', 0, 30, { steps: 2, delay: 0 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 2, 'native short fling advances one level');
    await nativeDrag('.day-cal-handle', 0, -160, { steps: 8, delay: 12 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0, 'native reverse drag continues past compact toward week');

    await nativeDrag('.day-cal-handle', 0, 300, { steps: 18, delay: 18 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 2, 'trusted input expands all three stages in one drag');
    await nativeDrag('.day-cal-handle', 0, -300, { steps: 18, delay: 18 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0, 'trusted input collapses all three stages in one drag');
    await nativeDrag('#day-content-scroll', 0, 300, { steps: 18, delay: 18, startScroll: 0 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 2, 'agenda top pull shares the continuous three-stage controller');

    await setLevel(page, 1);

    const selectedBeforeHorizontal = await page.locator('#day-calendar .day-cell.is-selected').getAttribute('data-date');
    await nativeDrag('#day-content-scroll', 90, 0, { steps: 6, delay: 12, startScroll: 0 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 1, 'top horizontal gesture is not pulled into expansion');
    assert.equal(await page.locator('#day-calendar .day-cell.is-selected').getAttribute('data-date'), selectedBeforeHorizontal);

    await setLevel(page, 2);
    const beforeNativeScroll = await page.locator('#day-content-scroll').evaluate(node => { node.scrollTop = 120; return node.scrollTop; });
    await nativeDrag('#day-content-scroll', 0, -90, { steps: 8, delay: 18 });
    const afterNativeScroll = await page.locator('#day-content-scroll').evaluate(node => node.scrollTop);
    assert.ok(afterNativeScroll > beforeNativeScroll, `native mid-list scrolling remains native: ${beforeNativeScroll} -> ${afterNativeScroll}`);
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 2);
    assert.equal(await blockingMoveListeners(), 0, 'mid-list native scrolling installs no blocking listener');

    await setLevel(page, 0);
    await nativeDrag('#day-content-scroll', 0, 100, { steps: 10, delay: 18, startScroll: 0 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 1, 'native top downward pull uses the shared state machine');
    assert.equal(await blockingMoveListeners(), 0, 'top-pull blocking listener is removed after release');

    // Native cancellation and a second contact must not strand the next gesture.
    const cancelOrigin = await rect(page, '.day-cal-handle');
    await touch('touchStart', [{ ...cancelOrigin, id: 0 }]);
    await touch('touchMove', [{ x: cancelOrigin.x, y: cancelOrigin.y + 30, id: 0 }]);
    await touch('touchStart', [{ x: cancelOrigin.x, y: cancelOrigin.y + 30, id: 0 }, { x: cancelOrigin.x + 30, y: cancelOrigin.y, id: 1 }]);
    await touch('touchCancel', []);
    await page.waitForTimeout(200);
    await nativeDrag('.day-cal-handle', 0, 100, { steps: 10, delay: 15 });
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 2, 'native gesture works after second contact and touchCancel');

    const tracingComplete = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.end');
    await tracingComplete;
    const native = await page.evaluate(() => {
      const probe = window.__nativeProbe;
      probe.observer.disconnect();
      const result = {
        trustedPointer: probe.trustedPointer,
        trustedTouch: probe.trustedTouch,
        frames: probe.frames,
        longtasks: probe.longtasks,
        userAgent: navigator.userAgent,
      };
      delete window.__nativeProbe;
      return result;
    });
    assert.ok(native.trustedPointer > 0 && native.trustedTouch > 0, 'CDP events must be browser-trusted input');
    const tracePath = path.join(out, 'day-view-cdp-touch-trace.json');
    await fs.writeFile(tracePath, JSON.stringify(traceEvents));
    const summary = {
      environment: 'Headless Microsoft Edge with CDP touch emulation; not an Android device/WebView certification',
      viewport: { width: 393, height: 852 },
      userAgent: native.userAgent,
      androidDeviceVerified: false,
      trustedInputEvents: { pointer: native.trustedPointer, touch: native.trustedTouch },
      continuousDragFrameIntervalsMs: {
        count: native.frames.length,
        p50: percentile(native.frames, 0.5),
        p95: percentile(native.frames, 0.95),
        max: Math.max(0, ...native.frames),
      },
      longtasks: native.longtasks,
      trace: path.relative(root, tracePath),
      note: 'Frame samples cover the continuous native slow-drag segment. Intentional pauses between scenarios are excluded. No cross-machine FPS threshold is asserted.',
    };
    await fs.writeFile(path.join(out, 'day-view-cdp-performance.json'), JSON.stringify(summary, null, 2));
    console.log(`✓ CDP 原生输入可信事件 ${native.trustedPointer}/${native.trustedTouch}，已保存浏览器轨迹与帧/长任务摘要`);

    assert.deepEqual(errors, []);
    console.log('Mobile day gesture verification passed: dynamic rows, rAF, opacity, interruption, cancellation, local refresh, native input and trace.');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
