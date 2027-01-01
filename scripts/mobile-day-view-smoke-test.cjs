const { chromium } = require('playwright');
const { openAppMenu, tapAppMenuItem, selectCalendarView, swipeCalendarPeriod, openTaskFilterSheet, closeTaskFilterSheet } = require('./mobile-ui-helpers.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MobileRepository } = require('../mobile/repository.cjs');
const { createMobileServer } = require('./mobile-server.cjs');
const { buildMobile } = require('./build-mobile.cjs');
const lunar = require('../app/lunar.js');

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
function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function shift(days, date = new Date()) {
  const value = new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12, 0, 0);
  return dateKey(value);
}
function weekdayLong(date) {
  return ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][new Date(`${date}T12:00:00`).getDay()];
}
function shortDate(date) {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}
async function seed() {
  const today = shift(0), tomorrow = shift(1), plus10 = shift(10);
  const repo = new MobileRepository(memoryStorage());
  await repo.mutate('events', {
    type: 'create', title: '晨间课程', date: today, categoryId: 'course', allDay: false,
    startTime: '07:00', endTime: '08:30', location: '三教 201', notes: '带教材',
    origin: {
      kind: 'nju', semesterId: '2026-2027-1', key: 'a'.repeat(64),
      courseKey: 'b'.repeat(64), sourceNotes: '',
    },
  });
  await repo.mutate('events', {
    type: 'create', title: '项目评审', date: today, categoryId: 'work', allDay: false,
    startTime: '09:00', endTime: '10:30', important: true, color: '#d06b5a', location: '线上会议',
  });
  await repo.mutate('events', {
    type: 'create', title: '个人阅读', date: today, categoryId: 'personal', allDay: false,
    startTime: '14:00', endTime: '15:00',
  });
  await repo.mutate('events', {
    type: 'create', title: '全天校庆', date: today, categoryId: 'activity', allDay: true, location: '全校区',
  });
  await repo.mutate('events', {
    type: 'create', title: '明日讲座', date: tomorrow, categoryId: 'course', allDay: false,
    startTime: '14:00', endTime: '15:00', location: '报告厅',
  });
  await repo.mutate('tasks', {
    type: 'create', title: '计划任务', dueDate: today, categoryId: 'task-study',
    plannedDate: today, plannedStartTime: '15:00', plannedEndTime: '16:00', notes: '与时间轴对应',
  });
  await repo.mutate('tasks', {
    type: 'create', title: '当天待办', dueDate: today, categoryId: 'task-work', plannedDate: today,
  });
  await repo.mutate('tasks', { type: 'create', title: '空日的待办', dueDate: plus10, categoryId: 'task-life', plannedDate: plus10 });
  await repo.mutate('countdowns', {
    type: 'create', title: '项目截止', date: today, kind: 'countdown', repeat: 'yearly',
    leadDays: 7, pinned: true, color: '#c75b55', notes: '里程碑',
  });
  const saved = await repo.storage.read();
  const parsed = JSON.parse(saved.data);
  // The normal create command deliberately ignores import-only origin data;
  // seed a real NJU-origin record so the shared eventKind() sees a course.
  parsed.events.events.find(event => event.title === '晨间课程').origin = {
    kind: 'nju', semesterId: '2026-2027-1', key: 'a'.repeat(64),
    courseKey: 'b'.repeat(64), sourceNotes: '',
  };
  return { data: JSON.stringify(parsed), today, tomorrow, plus10 };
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
async function readLayout(page) {
  return page.evaluate(() => {
    const calendar = document.querySelector('#day-calendar');
    const viewport = calendar.querySelector('.day-cal-viewport');
    const host = document.querySelector('#day-content-scroll');
    const timeline = document.querySelector('#day-timeline-panel');
    const agenda = document.querySelector('#agenda');
    const menu = document.querySelector('#calendar-view-menu');
    return {
      level: Number(calendar.dataset.level),
      visualLevel: Number(calendar.dataset.visualLevel),
      rowCount: Number(calendar.dataset.rowCount),
      cellCount: calendar.querySelectorAll('.day-cell').length,
      markerColumns: Number(getComputedStyle(calendar).getPropertyValue('--day-marker-columns')),
      markerOpacity: Number(getComputedStyle(calendar).getPropertyValue('--day-marker-opacity')),
      slotCount: Number(calendar.dataset.slotCount),
      degraded: calendar.dataset.degraded === 'true',
      calHeight: calendar.getBoundingClientRect().height,
      viewportHeight: viewport.getBoundingClientRect().height,
      viewportScrollTop: viewport.scrollTop,
      viewportScrollHeight: viewport.scrollHeight,
      viewportOverflow: getComputedStyle(viewport).overflowY,
      hostHeight: host.getBoundingClientRect().height,
      hostScrollTop: host.scrollTop,
      hostScrollHeight: host.scrollHeight,
      pageHeight: document.querySelector('#calendar-page').getBoundingClientRect().height,
      title: document.querySelector('#day-calendar-title').textContent,
      selected: [...calendar.querySelectorAll('.day-cell.is-selected')].map(node => node.dataset.date),
      today: [...calendar.querySelectorAll('.day-cell.is-today')].map(node => node.dataset.date),
      current: [...calendar.querySelectorAll('.day-cell[aria-current="date"]')].map(node => node.dataset.date),
      headerMonth: document.querySelector('#mobile-day-header-month').textContent,
      subtitle: document.querySelector('#day-subtitle').textContent,
      toolbarHeight: document.querySelector('#day-panel .day-heading').getBoundingClientRect().height,
      todayIconText: document.querySelector('#go-today svg text')?.textContent || '',
      todayIconRect: document.querySelector('#go-today svg rect')?.getAttribute('x') || '',
      agendaHidden: agenda.hidden,
      timelineHidden: timeline.hidden,
      timelineHead: timeline.querySelectorAll('.timeline-head').length,
      menuHidden: menu.hidden,
      menuLabel: document.querySelector('#calendar-view-menu-label').textContent,
      bodyLocked: document.documentElement.classList.contains('day-view-compact') && document.body.classList.contains('day-view-compact'),
      mobileVisible: !document.querySelector('#mobile-day-view').hidden,
      panelParent: document.querySelector('#day-panel').parentElement?.id,
      eventCards: agenda.querySelectorAll('.event-card').length,
      timelineEvents: timeline.querySelectorAll('.timeline-event').length,
      timelineAllDay: timeline.querySelectorAll('.timeline-allday-event').length,
    };
  });
}
async function setLevel(page, target) {
  for (let index = 0; index < 5; index++) {
    const current = Number(await page.locator('#day-calendar').getAttribute('data-level'));
    if (current === target) {
      await page.waitForTimeout(260);
      return;
    }
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(260);
  }
  assert.fail(`could not reach level ${target}`);
}
async function dragPointer(page, selector, dx, dy, { clickAfter = false, pointerId = 7 } = {}) {
  await page.evaluate(({ selector, dx, dy, clickAfter, pointerId }) => {
    const target = document.querySelector(selector);
    if (!target) throw new Error(`missing ${selector}`);
    const rect = target.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const base = {
      pointerId, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1,
      bubbles: true, cancelable: true, composed: true,
    };
    target.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x, clientY: y }));
    target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x + dx * 0.4, clientY: y + dy * 0.4 }));
    target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x + dx, clientY: y + dy }));
    target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x + dx, clientY: y + dy, buttons: 0 }));
    if (clickAfter) {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x + dx, clientY: y + dy }));
    }
  }, { selector, dx, dy, clickAfter, pointerId });
}
async function slowDragPointer(page, selector, dy) {
  await page.evaluate(({ selector, dy }) => {
    const target = document.querySelector(selector);
    const rect = target.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const base = { pointerId: 9, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true };
    target.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x, clientY: y }));
    target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x, clientY: y + dy }));
    window.__slowDragTarget = { target, x, y, dy, base };
  }, { selector, dy });
  await page.waitForTimeout(180);
  await page.evaluate(() => {
    const { target, x, y, dy, base } = window.__slowDragTarget;
    target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x, clientY: y + dy, buttons: 0 }));
    delete window.__slowDragTarget;
  });
}
async function touchPull(page, selector, dy, { release = true } = {}) {
  return page.evaluate(({ selector, dy, release }) => {
    const target = document.querySelector(selector);
    const rect = target.getBoundingClientRect();
    const x = rect.left + Math.min(80, rect.width / 2);
    const y = rect.top + 24;
    const make = (clientY) => new Touch({
      identifier: 21, target, clientX: x, clientY, pageX: x, pageY: clientY,
      screenX: x, screenY: clientY, radiusX: 4, radiusY: 4, force: 1,
    });
    target.dispatchEvent(new TouchEvent('touchstart', {
      bubbles: true, cancelable: true, composed: true,
      touches: [make(y)], targetTouches: [make(y)], changedTouches: [make(y)],
    }));
    const move = new TouchEvent('touchmove', {
      bubbles: true, cancelable: true, composed: true,
      touches: [make(y + dy)], targetTouches: [make(y + dy)], changedTouches: [make(y + dy)],
    });
    target.dispatchEvent(move);
    const prevented = move.defaultPrevented;
    if (release) {
      target.dispatchEvent(new TouchEvent('touchend', {
        bubbles: true, cancelable: true, composed: true,
        touches: [], targetTouches: [], changedTouches: [make(y + dy)],
      }));
    }
    return prevented;
  }, { selector, dy, release });
}
async function assertNoOverflow(page, label) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${label}: horizontal overflow`);
}
async function assertLunarDates(page) {
  const cells = await page.locator('#day-calendar .day-cell').evaluateAll(nodes => nodes.map(node => ({
    date: node.dataset.date, text: node.querySelector('.day-cell-lunar')?.textContent,
    label: node.getAttribute('aria-label'),
  })));
  for (const cell of cells) {
    const info = lunar.getLunar(cell.date);
    assert.equal(cell.text, info ? (info.day === 1 ? info.monthName : info.dayName) : '—', cell.date);
    if (info) assert.ok(cell.label.includes(`农历${info.monthName}${info.dayName}`), `${cell.date}: full lunar date is accessible`);
  }
}
async function assertMarkerGeometry(page, date, label) {
  const geometry = await page.evaluate(date => {
    const calendar = document.querySelector('#day-calendar');
    const cell = document.querySelector(`#day-calendar .day-cell[data-date="${date}"]`);
    const rect = node => node.getBoundingClientRect().toJSON();
    const cells = [...cell.parentElement.querySelectorAll('.day-cell')];
    const markers = document.querySelector(`#day-calendar .day-marker-cell[data-date="${date}"]`);
    return {
      level: calendar.dataset.level, slotCount: calendar.dataset.slotCount, degraded: calendar.dataset.degraded,
      cell: rect(cell), number: rect(cell.querySelector('.day-cell-number')),
      allDay: rect(markers.querySelector('.day-cell-allday')), top: rect(cell.querySelector('.day-cell-top')),
      lunar: rect(cell.querySelector('.day-cell-lunar')),
      slots: rect(markers.querySelector('.day-cal-slots')),
      starts: [...cell.parentElement.querySelectorAll('.day-marker-cell')].map(node => rect(node.querySelector('.day-cal-slots')).top - rect(node).top),
      rowHeights: cells.map(node => rect(node).height), rowHeight: rect(cell.parentElement).height,
    };
  }, date);
  assert.ok(geometry.allDay.left - geometry.number.right >= 3, `${label}: all-day square does not crowd the date numeral`);
  assert.ok(geometry.lunar.top - geometry.top.bottom >= 1.9, `${label}: Gregorian and lunar lines remain separate`);
  assert.ok(geometry.slots.top - geometry.lunar.bottom >= 5.9, `${label}: lunar text and markers have separate vertical regions`);
  assert.ok(geometry.cell.bottom - geometry.slots.bottom >= 5.5, `${label}: marker bottom is not clipped (level ${geometry.level}, slots ${geometry.slotCount}, degraded ${geometry.degraded}, gap ${(geometry.cell.bottom - geometry.slots.bottom).toFixed(1)}px, slots h ${geometry.slots.height.toFixed(1)}, row ${geometry.rowHeight.toFixed(1)})`);
  assert.ok(Math.max(...geometry.starts) - Math.min(...geometry.starts) < 0.1, `${label}: all-day presence never shifts slot origin`);
  assert.ok(geometry.rowHeights.every(height => Math.abs(height - geometry.rowHeight) < 0.1), `${label}: cell height equals its row height`);
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const out = path.join(root, 'test-results', 'day-view');
  await fs.mkdir(out, { recursive: true });
  await buildMobile({ root });
  const { data, today, tomorrow, plus10 } = await seed();
  const server = createMobileServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({
      viewport: { width: 393, height: 852 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, colorScheme: 'light',
    });
    const page = await context.newPage();
    const errors = [], external = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (!request.url().startsWith(url)) external.push(request.url()); });
    await page.goto(url);
    await page.waitForTimeout(250);
    await seedPage(page, data);
    // A legacy timeline preference is ignored and removed, never hiding the agenda.
    await page.evaluate(() => localStorage.setItem('calender-day-content-mode', 'timeline'));
    await page.reload();
    await page.locator('#content').waitFor({ state: 'visible' });

    // Settings is a shared overflow-menu destination, with a real return path.
    assert.deepEqual(await page.locator('.bottom-nav [data-page]').evaluateAll(nodes => nodes.map(node => node.dataset.page)), ['calendar', 'tasks', 'plan']);
    for (const source of ['calendar', 'tasks', 'plan']) {
      await page.locator(`.bottom-nav [data-page="${source}"]`).tap();
      if (source === 'tasks') {
        await openTaskFilterSheet(page);
        await page.locator('#task-search').fill('计划');
        await closeTaskFilterSheet(page);
      }
      await tapAppMenuItem(page, '[data-page="settings"]');
      assert.equal(await page.locator('#settings-page').isVisible(), true);
      assert.equal(await page.locator('.bottom-nav [aria-current="page"]').getAttribute('data-page'), source);
      assert.equal(await page.locator('#app-more-menu').isVisible(), false);
      await page.locator('#settings-back').tap();
      assert.equal(await page.locator(`#${source}-page`).isVisible(), true);
      if (source === 'tasks') {
        await openTaskFilterSheet(page);
        assert.equal(await page.locator('#task-search').inputValue(), '计划');
        await page.locator('#task-search').fill('');
        await closeTaskFilterSheet(page);
      }
    }
    await page.locator('.bottom-nav [data-page="calendar"]').tap();

    // 1. Enter the mobile day view from the existing month page.
    await selectCalendarView(page, 'day');
    await page.waitForTimeout(320);
    let layout = await readLayout(page);
    assert.equal(layout.mobileVisible, true);
    assert.equal(layout.level, 0, 'cold entry starts collapsed as a week');
    assert.equal(layout.today.length, 1);
    assert.equal(layout.today[0], today);
    assert.equal(layout.current.length, 1);
    assert.equal(layout.selected[0], today);
    assert.equal(layout.calHeight < 220, true, 'week state stays compact');
    assert.ok(layout.rowCount >= 4 && layout.rowCount <= 6);
    assert.equal(layout.cellCount, layout.rowCount * 7);
    assert.equal(await page.locator('#day-calendar .day-cal-week').count(), layout.rowCount);
    assert.equal(await page.locator('#day-calendar [inert]').count(), layout.rowCount - 1, 'only the selected week row is interactive while collapsed');
    assert.equal(await page.locator('#month-view, #month-grid').count(), 0, 'the standalone month view is gone; the day calendar carries the month grid');
    assert.equal(await page.locator('#month-title').isVisible(), false);
    assert.equal(await page.locator('#calendar-view-switch').count(), 0);
    assert.equal(await page.locator('#mobile-day-header-info').isVisible(), true);
    assert.equal(layout.headerMonth, `${Number(today.slice(5, 7))}月`);
    assert.equal(await page.locator('#mobile-day-header-month').evaluate(node => getComputedStyle(node).fontSize), '24px');
    assert.equal(await page.locator('#day-calendar .day-cell-number').first().evaluate(node => getComputedStyle(node).fontSize), '18px');
    assert.equal(await page.locator('#day-calendar .day-cell-lunar').first().evaluate(node => getComputedStyle(node).fontSize), '11px');
    assert.equal(await page.locator('#day-calendar .day-cal-week:not([inert]) .day-cell-lunar').count(), 7);
    await assertLunarDates(page);
    assert.equal(await page.locator('#mobile-day-header-date, #mobile-day-header-sub').count(), 0, 'redundant date and lunar summaries are removed');
    assert.equal(await page.locator('#day-calendar .day-cal-head').count(), 0, 'calendar navigation lives in the global menu');
    assert.equal(await page.locator('#day-calendar .day-cal-motion-surface').isVisible(), false, 'the date selector has no enclosing card');
    assert.equal(await page.locator('.bottom-nav [data-page]').count(), 3);
    assert.equal(await page.locator('.bottom-nav [data-page="settings"]').count(), 0);
    assert.equal(layout.menuLabel, '日');
    assert.equal(await page.locator('#day-title').isVisible(), false);
    assert.equal(await page.locator('#day-subtitle').isVisible(), false);
    assert.equal(await page.locator('#mobile-day-agenda-title').innerText(), '日程');
    assert.equal(await page.locator('#day-content-modes, [data-day-content-mode]').count(), 0);
    assert.equal(layout.agendaHidden, false, 'legacy timeline preference still enters the agenda');
    assert.equal(await page.evaluate(() => localStorage.getItem('calender-day-content-mode')), null);
    assert.equal(await page.locator('#day-tasks-section').isVisible(), false);
    assert.equal(await page.locator('#day-countdowns-section').isVisible(), false);
    assert.equal(layout.bodyLocked, true);
    // Empty state keeps the existing minimal prompt; no new illustration/cards.
    assert.equal(await page.locator('#agenda-empty').innerText(), '当天暂无日程');
    assert.equal(await page.locator('.empty-illustration, .empty-cta, .empty-encouragement').count(), 0);
    // Today button uses the shared today icon, 44px target and accessible name.
    const todayButton = page.locator('#go-today-header');
    assert.equal(await todayButton.getAttribute('aria-label'), '回到今天');
    assert.equal(await todayButton.locator('svg').count(), 1);
    assert.equal(layout.todayIconText, String(Number(today.slice(8))));
    assert.equal(layout.todayIconRect, '3.5');
    assert.equal(await todayButton.locator('svg text').getAttribute('y'), '18.5');
    assert.equal(await todayButton.locator('svg text').getAttribute('fill'), 'currentColor');
    assert.equal(await todayButton.locator('svg text').getAttribute('stroke'), 'none');
    assert.equal(await todayButton.locator('svg text').getAttribute('font-size'), '10');
    assert.equal(await todayButton.locator('svg rect').getAttribute('rx'), '2.5');
    assert.equal(await todayButton.locator('svg path').getAttribute('d'), 'M8 3v4m8-4v4M3.5 10h17');
    const todayButtonBox = await todayButton.boundingBox();
    assert.ok(todayButtonBox.width >= 44 && todayButtonBox.height >= 44, 'today button must be at least 44px');
    const todayIconBox = await todayButton.locator('svg').boundingBox();
    assert.ok(todayIconBox.width >= 20 && todayIconBox.width <= 22, 'header today icon should be 20–22px');
    const todayCell = page.locator(`#day-calendar .day-cell[data-date="${today}"]`);
    const todayMarkers = page.locator(`#day-calendar .day-marker-cell[data-date="${today}"]`);
    assert.equal(await todayCell.getAttribute('aria-current'), 'date');
    assert.ok((await todayCell.getAttribute('aria-label')).includes('今天'));
    assert.equal(await page.locator('#day-calendar .day-cell-today').count(), 0);
    assert.equal(await todayCell.evaluate(node => getComputedStyle(node).boxShadow), 'none');
    assert.equal(await page.locator('#day-calendar .day-cell.is-selected.is-today').count(), 1);
    // The all-day square is beside the date row and hidden with occupancy markers while collapsed.
    assert.equal(await todayMarkers.locator('.day-cell-allday').count(), 1);
    assert.equal(await todayMarkers.locator('.day-cell-allday').evaluate(node => getComputedStyle(node).visibility), 'visible');
    assert.equal(await todayMarkers.locator('.day-cell-allday').evaluate(node => node.getBoundingClientRect().width), 4);
    assert.equal(layout.markerOpacity, 0);
    const compactCellGeometry = await todayCell.evaluate(node => ({
      cell: node.getBoundingClientRect().height,
      row: node.parentElement.getBoundingClientRect().height,
      minHeight: getComputedStyle(node).minHeight,
    }));
    assert.equal(compactCellGeometry.cell, compactCellGeometry.row);
    assert.equal(compactCellGeometry.minHeight, '0px');
    console.log('✓ 手机日视图入口、动态今天图标、无格内今天图标、收起周态与日程列表');

    // 2. View menu opens the three view options and closes with Escape.
    await tapAppMenuItem(page, '#calendar-view-menu');
    assert.equal(await page.locator('#calendar-view-menu-list').isVisible(), true);
    assert.equal(await page.locator('#calendar-view-menu-list [role="menuitemradio"]').count(), 3);
    assert.equal(await page.locator('#calendar-view-menu-list [data-calendar-view="month"]').count(), 0, 'the standalone month view is no longer offered');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#calendar-view-menu-list').isVisible(), false);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#app-more-menu').isVisible(), false);
    assert.equal(await page.locator('#app-more-button').evaluate(node => node === document.activeElement), true);
    // Day copy/paste stays available through the compact “more” menu (single node instances).
    assert.equal(await page.locator('#copy-day').isVisible(), false);
    await page.locator('#day-more-button').tap();
    assert.equal(await page.locator('#day-more-menu').isVisible(), true);
    assert.equal(await page.locator('#copy-day').isVisible(), true);
    assert.equal(await page.locator('#paste-day').isVisible(), true);
    assert.equal(await page.locator('#manage-countdowns').isVisible(), true);
    assert.equal(await page.locator('#manage-countdowns').evaluate(node => node.parentElement.id), 'day-more-menu');
    assert.equal(await page.locator('#copy-day').getAttribute('aria-label'), '复制当天日程');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#day-more-menu').isVisible(), false);
    assert.equal(await page.locator('#copy-day').count(), 1);
    assert.equal(await page.locator('#paste-day').count(), 1);
    await page.screenshot({ path: path.join(out, 'day-view-implemented-week.png') });
    await openAppMenu(page);
    await page.screenshot({ path: path.join(out, 'day-view-implemented-menu.png') });
    await page.locator('#app-more-button').tap();

    // 3. Three stable states through the handle, including the 0→1→2→1→0 cycle.
    const labels = [];
    labels.push(await page.locator('.day-cal-handle').getAttribute('aria-label'));
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(300);
    layout = await readLayout(page);
    assert.equal(layout.level, 1);
    labels.push(await page.locator('.day-cal-handle').getAttribute('aria-label'));
    const rowHeight = await page.locator('#day-calendar .day-cal-week').first().evaluate(node => node.getBoundingClientRect().height);
    assert.equal(layout.viewportHeight, layout.rowCount * rowHeight, 'compact month reserves both Gregorian and lunar date lines');
    await assertLunarDates(page);
    assert.equal(await page.locator('#day-calendar [inert]').count(), 0);
    assert.equal(await page.locator('#day-calendar .day-cal-slots').first().evaluate(node => getComputedStyle(node).display), 'grid');
    assert.equal(layout.markerOpacity, 0, 'prebuilt markers fade in rather than switching display');
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(300);
    layout = await readLayout(page);
    assert.equal(layout.level, 2);
    labels.push(await page.locator('.day-cal-handle').getAttribute('aria-label'));
    assert.equal(layout.slotCount, 8);
    assert.equal(layout.degraded, false);
    assert.ok(layout.viewportHeight >= layout.rowCount * 76, 'eight-slot rows reserve the lunar line above occupancy');
    assert.equal(await page.locator('#day-calendar .day-cal-slots').first().evaluate(node => getComputedStyle(node).display), 'grid');
    assert.equal(layout.markerOpacity, 1);
    assert.deepEqual(labels, ['展开月份', '显示时段占用', '收起月历']);
    // Every date cell uses one uniform density and keeps empty slot positions.
    const cellSlotCounts = await page.evaluate(() => {
      const cells = [...document.querySelectorAll('#day-calendar .day-marker-cell')];
      return cells.map(cell => cell.querySelectorAll('.day-cal-slot').length);
    });
    assert.ok(cellSlotCounts.every(count => count === 8), `uniform eight-slot grid: ${new Set(cellSlotCounts).size}`);
    // Windows-compatible shapes and colors from shared daySlots in 8-slot mode.
    const markerClasses = await todayMarkers.locator('.day-cal-slot.has-event').evaluateAll(nodes => nodes.map(node => node.className));
    assert.ok(markerClasses.some(value => value.includes('kind-course')));
    assert.ok(markerClasses.some(value => value.includes('kind-important')));
    assert.ok(markerClasses.some(value => value.includes('kind-personal')));
    assert.equal(await todayMarkers.locator('.day-cal-slot').count(), 8);
    const shapes = await page.evaluate(date => {
      const cell = document.querySelector(`#day-calendar .day-marker-cell[data-date="${date}"]`);
      const sample = kind => {
        const node = cell.querySelector(`.day-cal-slot.has-event.kind-${kind}`);
        if (!node) return null;
        const style = getComputedStyle(node, '::after');
        return { radius: style.borderRadius, background: style.backgroundColor, border: style.borderTopWidth, transform: style.transform, opacity: style.opacity };
      };
      return { course: sample('course'), personal: sample('personal'), important: sample('important') };
    }, today);
    assert.equal(shapes.course.radius, '50%');
    assert.notEqual(shapes.course.background, 'rgba(0, 0, 0, 0)');
    assert.equal(shapes.personal.background, 'rgba(0, 0, 0, 0)');
    assert.ok(parseFloat(shapes.personal.border) >= 1);
    assert.ok(shapes.important.transform !== 'none');
    assert.equal(await todayMarkers.locator('.day-cell-allday').evaluate(node => getComputedStyle(node).visibility), 'visible');
    await assertMarkerGeometry(page, today, '8-slot markers');
    // 2 → 1 → 0 closes the four-step handle loop.
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(300);
    assert.equal((await readLayout(page)).level, 1);
    assert.equal(await page.locator('.day-cal-handle').getAttribute('aria-label'), '收起为一周', 'handle label follows the remembered downward direction');
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(300);
    assert.equal((await readLayout(page)).level, 0);
    assert.equal(await page.locator('#day-calendar [inert]').count(), (await readLayout(page)).rowCount - 1);
    console.log('✓ 动态周三档布局、4/8 统一密度、Windows 形状与拖动柄往返');

    // 4. Vertical pointer gestures: bounce, short fling, continuous long drag, no stray click.
    const selectedBeforeDrag = (await readLayout(page)).selected[0];
    const visibleCell = page.locator('#day-calendar .day-cal-week:not([inert]) .day-cell').nth(1);
    const cellSelector = await visibleCell.evaluate(node => {
      node.dataset.testTarget = 'visible-cell';
      return `#day-calendar .day-cell[data-test-target="visible-cell"]`;
    });
    await slowDragPointer(page, cellSelector, 30);
    await page.waitForTimeout(280);
    assert.equal((await readLayout(page)).level, 0, 'short slow drag bounces back');
    await dragPointer(page, cellSelector, 0, 20);
    await page.waitForTimeout(300);
    assert.equal((await readLayout(page)).level, 1, 'fast 20px flick advances one level');
    await dragPointer(page, cellSelector, 0, 300);
    await page.waitForTimeout(300);
    assert.equal((await readLayout(page)).level, 2, 'long downward drag reaches occupancy');
    await dragPointer(page, cellSelector, 0, -1000, { clickAfter: true, pointerId: 8 });
    await page.waitForTimeout(300);
    assert.equal((await readLayout(page)).level, 0, 'one long upward drag crosses the fullscreen interval and compact before returning to week');
    assert.equal((await readLayout(page)).selected[0], selectedBeforeDrag, 'drag release must not select a date');
    await dragPointer(page, cellSelector, 0, -300, { pointerId: 10 });
    await page.waitForTimeout(300);
    assert.equal((await readLayout(page)).level, 0, 'further upward drag stays at the week boundary');
    // A fresh click still works after the suppressed gesture.
    const tomorrowCell = page.locator(`#day-calendar .day-cell[data-date="${tomorrow}"]`);
    await tomorrowCell.tap();
    await page.waitForTimeout(120);
    assert.deepEqual((await readLayout(page)).selected, [tomorrow], 'next click selects normally');
    await tapAppMenuItem(page, '#go-today');
    await page.waitForTimeout(160);
    assert.deepEqual((await readLayout(page)).selected, [today]);
    console.log('✓ 垂直跟手回弹、短甩与连续跨档、拖后误点抑制与后续点击恢复');

    // 5. Horizontal swipes and navigation buttons: week moves selected date by 7; month only browses.
    await setLevel(page, 0);
    const weekNav = await page.evaluate(() => {
      const cell = document.querySelector('#day-calendar .day-cal-week:not([inert]) .day-cell');
      const rect = cell.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const base = { pointerId: 12, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true };
      cell.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x, clientY: y }));
      cell.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x - 80, clientY: y }));
      cell.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x - 80, clientY: y, buttons: 0 }));
    });
    await page.waitForTimeout(180);
    layout = await readLayout(page);
    assert.equal(layout.selected[0], shift(7), 'collapsed swipe moves the selected date by seven days');
    assert.equal(layout.headerMonth, `${Number(shift(7).slice(5, 7))}月`);
    assert.equal(layout.agendaHidden, false);
    // Swipe back to today, then repeat the horizontal navigation gestures.
    await page.evaluate(() => {
      const cell = document.querySelector('#day-calendar .day-cal-week:not([inert]) .day-cell');
      const rect = cell.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const base = { pointerId: 13, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true };
      cell.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x, clientY: y }));
      cell.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x + 80, clientY: y }));
      cell.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x + 80, clientY: y, buttons: 0 }));
    });
    await page.waitForTimeout(180);
    assert.equal((await readLayout(page)).selected[0], today);
    await swipeCalendarPeriod(page, 1);
    await page.waitForTimeout(140);
    assert.equal((await readLayout(page)).selected[0], shift(7), 'left swipe moves seven days');
    await swipeCalendarPeriod(page, -1);
    await page.waitForTimeout(140);
    assert.equal((await readLayout(page)).selected[0], today);

    await setLevel(page, 1);
    const monthBefore = await readLayout(page);
    await swipeCalendarPeriod(page, 1);
    await page.waitForTimeout(160);
    layout = await readLayout(page);
    assert.notEqual(layout.title, monthBefore.title, 'month navigation changes the browse month');
    assert.ok(layout.selected.length <= 1 && layout.selected.every(date => date === today), 'browsing preserves the selected date when it remains visible as an adjacent-month filler');
    assert.notEqual(layout.headerMonth, monthBefore.headerMonth, 'month heading follows the browsed month');
    assert.equal(layout.subtitle, monthBefore.subtitle);
    // Swiping in full-month state also only browses.
    await page.evaluate(() => {
      const cell = document.querySelector('#day-calendar .day-cal-week .day-cell');
      const rect = cell.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const base = { pointerId: 14, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true };
      cell.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x, clientY: y }));
      cell.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x + 80, clientY: y }));
      cell.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x + 80, clientY: y, buttons: 0 }));
    });
    await page.waitForTimeout(160);
    layout = await readLayout(page);
    assert.equal(layout.title, monthBefore.title, 'swiping back browses the selected date month again');
    assert.deepEqual(layout.selected, [today], 'the already-selected date is shown again without being changed');
    // Collapsing resets the browse anchor to the selected date's month/week.
    await tapAppMenuItem(page, '#go-today');
    await page.waitForTimeout(160);
    await setLevel(page, 0);
    layout = await readLayout(page);
    assert.deepEqual(layout.selected, [today]);
    assert.equal(layout.title, `${today.slice(0, 4)}年 ${Number(today.slice(5, 7))}月`);
    // Click an adjacent-month filler cell: it selects that date and syncs the browse month.
    await setLevel(page, 1);
    const filler = page.locator('#day-calendar .day-cell.is-outside:not(:disabled)').first();
    const fillerDate = await filler.getAttribute('data-date');
    await filler.tap();
    await page.waitForTimeout(180);
    layout = await readLayout(page);
    assert.deepEqual(layout.selected, [fillerDate]);
    assert.equal(layout.title, `${fillerDate.slice(0, 4)}年 ${Number(fillerDate.slice(5, 7))}月`);
    assert.equal(layout.headerMonth, `${Number(fillerDate.slice(5, 7))}月`);
    await tapAppMenuItem(page, '#go-today');
    await page.waitForTimeout(160);
    assert.deepEqual((await readLayout(page)).selected, [today]);
    console.log('✓ 周/月导航、整月浏览不改选中日期、收起回所选周、补齐日期同步浏览月');

    // 6. Today and selected date identities can be separate or combined.
    await setLevel(page, 1);
    const tomorrowSelectCell = page.locator(`#day-calendar .day-cell[data-date="${tomorrow}"]`);
    await tomorrowSelectCell.tap();
    await page.waitForTimeout(160);
    layout = await readLayout(page);
    assert.deepEqual(layout.selected, [tomorrow]);
    assert.deepEqual(layout.today, [today], 'today stays marked while another date is selected');
    const todayCellBox = await page.locator(`#day-calendar .day-cell[data-date="${today}"]`).evaluate(node => ({ selected: node.classList.contains('is-selected'), today: node.classList.contains('is-today'), current: node.getAttribute('aria-current'), weight: getComputedStyle(node.querySelector('.day-cell-number')).fontWeight }));
    assert.equal(todayCellBox.selected, false);
    assert.equal(todayCellBox.today, true);
    assert.equal(todayCellBox.current, 'date');
    assert.ok(Number(todayCellBox.weight) >= 600, 'unselected today keeps only a lightweight numeral hint');
    const tomorrowBox = await page.locator(`#day-calendar .day-cell[data-date="${tomorrow}"]`).evaluate(node => ({ selected: node.classList.contains('is-selected'), today: node.classList.contains('is-today') }));
    assert.deepEqual(tomorrowBox, { selected: true, today: false });
    // Selecting another date never changes the real local date in the header icon.
    assert.equal((await readLayout(page)).todayIconText, String(Number(today.slice(8))));
    await page.locator(`#day-calendar .day-cell[data-date="${today}"]`).tap();
    await page.waitForTimeout(160);
    assert.equal(await page.locator('#day-calendar .day-cell.is-selected.is-today').count(), 1);
    assert.notEqual(await page.locator('#day-calendar .day-cell.is-selected.is-today .day-cell-selection').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal(await page.locator('#day-calendar .day-cell.is-selected.is-today .day-cell-selection').evaluate(node => getComputedStyle(node).opacity), '1');
    assert.equal(await page.locator('#day-calendar .day-cell-today').count(), 0);
    console.log('✓ 今天与选中日的轻量提示/底色组合正确，页头数字不随选中日变化');

    // 7. Agenda-only content: timed task projection, no ordinary task/countdown sections, date-keyed scroll memory.
    await tapAppMenuItem(page, '#go-today');
    await page.waitForTimeout(160);
    await setLevel(page, 0);
    layout = await readLayout(page);
    assert.equal(layout.agendaHidden, false);
    assert.equal(layout.timelineHidden, true);
    assert.equal(layout.eventCards, 5, 'agenda shows four events plus one timed task projection');
    assert.ok((await page.locator('#agenda .event-card').first().innerText()).includes('全天校庆'));
    assert.ok((await page.locator('#agenda').innerText()).includes('计划任务'));
    assert.equal((await page.locator('#agenda').innerText()).includes('当天待办'), false, 'ordinary tasks stay in task/plan pages');
    assert.equal(await page.locator('#day-tasks-section').isVisible(), false);
    assert.equal(await page.locator('#day-countdowns-section').isVisible(), false);
    const scrollHosts = await page.evaluate(() => {
      const all = [...document.querySelectorAll('#day-panel *')];
      return all.filter(node => {
        const style = getComputedStyle(node);
        return ['auto', 'scroll'].includes(style.overflowY);
      }).map(node => node.id || node.className);
    });
    assert.deepEqual(scrollHosts, ['day-content-scroll'], `only one vertical day scroll host: ${JSON.stringify(scrollHosts)}`);
    await setLevel(page, 1);
    await page.evaluate(() => { document.querySelector('#day-content-scroll').scrollTop = 120; });
    await page.waitForTimeout(60);
    const agendaScroll = (await readLayout(page)).hostScrollTop;
    assert.ok(agendaScroll > 0, 'expanded agenda has native scrollable content');
    await page.locator(`#day-calendar .day-cell[data-date="${tomorrow}"]`).tap();
    await page.waitForTimeout(180);
    assert.equal((await readLayout(page)).hostScrollTop, 0, 'a new date starts at its own agenda position');
    await page.locator(`#day-calendar .day-cell[data-date="${today}"]`).tap();
    await page.waitForTimeout(180);
    assert.ok(Math.abs((await readLayout(page)).hostScrollTop - agendaScroll) <= 2, 'agenda scroll is restored by date only');
    const scrollBeforeLevel = (await readLayout(page)).hostScrollTop;
    await setLevel(page, 0);
    layout = await readLayout(page);
    const expectedScrollAfterLevel = Math.min(scrollBeforeLevel, Math.max(0, layout.hostScrollHeight - layout.hostHeight));
    assert.ok(Math.abs(layout.hostScrollTop - expectedScrollAfterLevel) <= 2, 'calendar resizing preserves scroll within the new native scroll range');
    await setLevel(page, 0);
    console.log('✓ 只保留日程、时间任务投影、普通待办收敛与按日期滚动记忆');

    // 8. Page switch keeps level and agenda content; handle listeners are not duplicated.
    await setLevel(page, 2);
    const beforePageSwitch = await readLayout(page);
    await page.locator('[data-page="tasks"]').tap();
    await page.waitForTimeout(120);
    assert.equal(await page.locator('#tasks-page').isVisible(), true);
    await page.locator('[data-page="calendar"]').tap();
    await page.waitForTimeout(260);
    layout = await readLayout(page);
    assert.equal(layout.level, 2, 'session level survives page switch');
    assert.equal(layout.agendaHidden, false, 'agenda remains the only narrow-screen day content');
    assert.equal(layout.timelineHidden, true);
    assert.equal(layout.selected[0], beforePageSwitch.selected[0]);
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(300);
    assert.equal((await readLayout(page)).level, 1, 'handle click toggles exactly one level after remount');
    await setLevel(page, 2);
    console.log('✓ 切页返回保留展开级别与日程列表，重新进入不重复绑定');

    // 9. Data changes immediately update occupancy and labels; task projection edits the source task.
    await tapAppMenuItem(page, '#go-today');
    await page.waitForTimeout(200);
    await setLevel(page, 1);
    const openSlotCountBefore = await todayMarkers.locator('.day-cal-slot.has-event').count();
    await page.locator('#add-event').tap();
    await page.locator('#record-title').fill('日视图新增');
    await page.locator('#event-start').fill('18:00');
    await page.locator('#event-end').fill('19:00');
    await page.locator('#save-record').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    await page.waitForTimeout(240);
    layout = await readLayout(page);
    assert.equal(layout.level, 1, 'adding an event keeps the compact-month agenda level');
    assert.equal(await todayMarkers.locator('.day-cal-slot.has-event').count(), openSlotCountBefore + 1, 'new event adds an occupancy marker');
    assert.ok((await page.locator('#agenda').innerText()).includes('日视图新增'));
    // Task projection opens the original task editor and remains a single projection after saving.
    await page.getByRole('button', { name: '编辑任务计划：计划任务' }).tap();
    assert.ok((await page.locator('#editor-title').innerText()).includes('编辑任务'));
    assert.equal(await page.locator('#record-title').inputValue(), '计划任务');
    await page.locator('#save-record').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#agenda .event-card').filter({ hasText: '计划任务' }).count(), 1, 'task projection is not duplicated');
    // Delete + undo returns markers and list together.
    await page.getByRole('button', { name: '编辑日程：日视图新增' }).tap();
    await page.locator('#delete-record').tap();
    await page.locator('#confirm-delete').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    await page.waitForTimeout(240);
    assert.equal(await todayMarkers.locator('.day-cal-slot.has-event').count(), openSlotCountBefore, 'deletion removes the marker immediately');
    await page.locator('#undo').tap();
    await page.waitForTimeout(240);
    assert.equal(await todayMarkers.locator('.day-cal-slot.has-event').count(), openSlotCountBefore + 1, 'undo restores the marker');
    assert.ok((await page.locator('#agenda').innerText()).includes('日视图新增'));
    console.log('✓ 新增/删除/撤销和任务投影编辑后，占用点与当天内容同步');

    // 10. An empty day keeps the expanded level and only the existing minimal prompt.
    await setLevel(page, 2);
    const emptyCell = page.locator(`#day-calendar .day-cell.is-outside:not([data-date="${today}"]):not([data-date="${tomorrow}"]):not(:disabled)`).first();
    const emptyDate = await emptyCell.getAttribute('data-date');
    assert.notEqual(emptyDate, plus10);
    await emptyCell.tap();
    await page.waitForTimeout(200);
    layout = await readLayout(page);
    assert.equal(layout.level, 2, 'an empty day does not change the calendar expansion');
    assert.deepEqual(layout.selected, [emptyDate]);
    assert.equal(await page.locator('#agenda-empty').evaluate(node => node.hidden), false, 'the existing empty prompt stays mounted offscreen');
    assert.equal(await page.locator('#day-panel').evaluate(node => node.inert), true, 'fullscreen agenda is removed from interaction');
    assert.equal(await page.locator('#agenda-empty').isVisible(), false, 'fullscreen does not display the agenda empty state');
    // innerText is empty while the fullscreen panel is parked with visibility:hidden.
    assert.equal(await page.locator('#agenda-empty').textContent(), '当天暂无日程');
    assert.equal(await page.locator('.empty-illustration, .empty-cta, .empty-encouragement, [data-empty-design]').count(), 0);
    await tapAppMenuItem(page, '#go-today');
    await page.waitForTimeout(200);
    console.log('✓ 空日程保留原提示与展开状态，没有新增空状态设计');

    // 11. Handle/dialog/keyboard and viewport adaptation: 8, 4 and degraded selections.
    await setLevel(page, 0);
    const densityAt = async () => {
      const previousLevel = Number(await page.locator('#day-calendar').getAttribute('data-level'));
      await setLevel(page, 2);
      await page.waitForTimeout(360);
      const value = await readLayout(page);
      await assertNoOverflow(page, `density ${value.slotCount}`);
      await setLevel(page, previousLevel);
      return value;
    };
    await page.setViewportSize({ width: 393, height: 852 });
    let density = await densityAt();
    assert.equal(density.slotCount, 8, 'standard 393×852 selects eight slots');
    assert.equal(density.degraded, false);
    await page.setViewportSize({ width: 430, height: 932 });
    density = await densityAt();
    assert.equal(density.slotCount, 8, '430×932 is not artificially fixed to four');
    await page.setViewportSize({ width: 393, height: 744 });
    density = await densityAt();
    assert.equal(density.slotCount, 8, '393×744 fullscreen still fits eight slots without an agenda reserve');
    assert.equal(density.degraded, false);
    await page.setViewportSize({ width: 393, height: 700 });
    density = await densityAt();
    assert.equal(density.slotCount, 8);
    assert.equal(density.degraded, false, 'fullscreen fills available height before degrading readable rows');
    await page.setViewportSize({ width: 320, height: 568 });
    density = await densityAt();
    assert.equal(density.slotCount, density.rowCount === 4 ? 8 : 4);
    assert.equal(density.degraded, density.viewportScrollHeight > density.viewportHeight + 1, '320×568 degrades exactly when readable rows overflow the budget');
    assert.equal(density.viewportHeight >= 52, true, 'month keeps a readable dual-line viewport');
    await page.setViewportSize({ width: 360, height: 640 });
    density = await densityAt();
    assert.equal(density.slotCount, density.rowCount === 6 ? 4 : 8);
    assert.equal(density.degraded, false);
    await page.setViewportSize({ width: 740, height: 360 });
    density = await densityAt();
    assert.equal(density.slotCount, 4);
    assert.equal(density.degraded, true);
    assert.ok(density.hostHeight >= 30, `landscape keeps a usable content entry: ${density.hostHeight}`);
    const handleBox = await page.locator('.day-cal-handle').boundingBox();
    assert.ok(handleBox.height >= 44, 'drag handle keeps a 44px click target');
    assert.equal(await page.locator('#day-subtitle').isVisible(), false);
    // In degraded month state every actual intersecting week is reachable by scrolling the grid.
    assert.ok(handleBox.y + handleBox.height <= 297, 'degraded handle stays above the bottom navigation');
    await setLevel(page, 2);
    const degradedGrid = await page.evaluate(() => {
      const viewport = document.querySelector('.day-cal-viewport');
      const rows = [...document.querySelectorAll('.day-cal-week')];
      viewport.scrollTop = viewport.scrollHeight;
      const last = rows.at(-1).getBoundingClientRect();
      const box = viewport.getBoundingClientRect();
      return { scrollable: viewport.scrollHeight > viewport.clientHeight + 1, rows: rows.length, lastVisible: last.bottom <= box.bottom + 1 && last.bottom >= box.top };
    });
    assert.equal(degradedGrid.rows, (await readLayout(page)).rowCount);
    assert.equal(degradedGrid.scrollable, true, 'degraded month scrolls internally');
    assert.equal(degradedGrid.lastVisible, true, 'the final visible week remains accessible');
    // While a dialog is open (and the viewport is compressed), the calendar layout must not jump.
    await page.setViewportSize({ width: 393, height: 852 });
    await densityAt();
    await setLevel(page, 1);
    const beforeDialog = await readLayout(page);
    await page.locator('#add-event').tap();
    await page.waitForTimeout(80);
    await page.setViewportSize({ width: 393, height: 480 });
    await page.waitForTimeout(260);
    const duringDialog = await readLayout(page);
    assert.equal(duringDialog.slotCount, beforeDialog.slotCount, 'slot density freezes while the editor is open');
    assert.equal(duringDialog.degraded, beforeDialog.degraded);
    assert.equal(duringDialog.calHeight, beforeDialog.calHeight, 'underlying calendar does not resize behind the modal');
    await page.locator('#close-editor').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    await page.waitForTimeout(360);
    const afterDialog = await readLayout(page);
    assert.equal(afterDialog.level, 1, 'closing the editor preserves the agenda level');
    assert.notEqual(afterDialog.calHeight, 0);
    assert.equal(afterDialog.slotCount, 4, 'layout recalculates after the modal closes');
    assert.equal(afterDialog.degraded, true, 'compressed viewport degrades after the editor closes');
    await page.setViewportSize({ width: 393, height: 852 });
    await densityAt();
    // Enlarged text recomputes row heights and can downgrade; it never clips the handle.
    const normalRows = await page.evaluate(() => {
      const calendar = document.querySelector('#day-calendar');
      return { row: parseFloat(getComputedStyle(calendar).getPropertyValue('--day-row-h')), slot: calendar.dataset.slotCount };
    });
    await page.evaluate(() => document.querySelector('#day-calendar').style.setProperty('--day-date-font', '26px'));
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await page.waitForTimeout(360);
    const largeText = await page.evaluate(() => {
      const calendar = document.querySelector('#day-calendar');
      return { row: parseFloat(getComputedStyle(calendar).getPropertyValue('--day-row-h')), slot: calendar.dataset.slotCount, degraded: calendar.dataset.degraded, handle: document.querySelector('.day-cal-handle').getBoundingClientRect().height, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    assert.ok(largeText.row > normalRows.row, `font scaling grows rows: ${JSON.stringify({ normalRows, largeText })}`);
    assert.equal(largeText.handle >= 44, true);
    assert.equal(largeText.overflow, false);
    await page.evaluate(() => document.querySelector('#day-calendar').style.removeProperty('--day-date-font'));
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await densityAt();
    await page.evaluate(() => document.querySelector('#day-calendar').style.setProperty('--day-lunar-font', '22px'));
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await densityAt();
    const largeLunarRow = await page.locator('#day-calendar').evaluate(node => parseFloat(getComputedStyle(node).getPropertyValue('--day-row-h')));
    assert.ok(largeLunarRow > normalRows.row, 'enlarged lunar text grows the measured row budget');
    // Marker geometry is only meaningful where markers render; the compact row
    // budget deliberately excludes the invisible marker region.
    await setLevel(page, 2);
    await assertMarkerGeometry(page, today, 'enlarged lunar text');
    await setLevel(page, 1);
    await page.evaluate(() => document.querySelector('#day-calendar').style.removeProperty('--day-lunar-font'));
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await densityAt();
    // 150% and 200% text at the narrowest target: rows grow and degrade without clipping.
    await page.setViewportSize({ width: 320, height: 568 });
    await densityAt();
    const narrowNormalRow = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#day-calendar')).getPropertyValue('--day-row-h')));
    for (const size of [27, 36]) {
      await page.evaluate(value => document.querySelector('#day-calendar').style.setProperty('--day-date-font', `${value}px`), size);
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      await page.waitForTimeout(340);
      const scaled = await page.evaluate(() => {
        const calendar = document.querySelector('#day-calendar');
        return {
          row: parseFloat(getComputedStyle(calendar).getPropertyValue('--day-row-h')),
          handle: document.querySelector('.day-cal-handle').getBoundingClientRect().height,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          slots: calendar.dataset.slotCount,
          font: getComputedStyle(calendar.querySelector('.day-cell-number')).fontSize,
          top: calendar.querySelector('.day-cell-top').getBoundingClientRect().height,
          columns: getComputedStyle(calendar).getPropertyValue('--day-marker-columns'),
        };
      });
      assert.ok(scaled.row >= narrowNormalRow, `text ${size}px never compresses the row: ${JSON.stringify({ narrowNormalRow, scaled })}`);
      if (size === 36) assert.ok(scaled.row > narrowNormalRow, '200% text grows once content exceeds the 4-slot row budget');
      assert.equal(scaled.handle >= 44, true);
      assert.equal(scaled.overflow, false);
      assert.equal(scaled.slots.length > 0, true);
    }
    await page.evaluate(() => document.querySelector('#day-calendar').style.removeProperty('--day-date-font'));
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await page.setViewportSize({ width: 393, height: 852 });
    await densityAt();
    // Freeze density during a drag even if the viewport resizes mid-gesture.
    const frozenStart = await page.evaluate(() => document.querySelector('#day-calendar').dataset.slotCount);
    await page.evaluate(() => {
      const target = document.querySelector('.day-cal-viewport');
      const rect = target.getBoundingClientRect();
      const x = rect.left + 30, y = rect.top + 30;
      window.__freezePointer = { pointerId: 31, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true };
      target.dispatchEvent(new PointerEvent('pointerdown', { ...window.__freezePointer, clientX: x, clientY: y }));
      target.dispatchEvent(new PointerEvent('pointermove', { ...window.__freezePointer, clientX: x, clientY: y + 60 }));
    });
    await page.setViewportSize({ width: 393, height: 480 });
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => document.querySelector('#day-calendar').dataset.slotCount), frozenStart, 'density is frozen during drag');
    await page.evaluate(() => {
      const target = document.querySelector('.day-cal-viewport');
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new PointerEvent('pointerup', { ...window.__freezePointer, clientX: rect.left + 30, clientY: rect.top + 90, buttons: 0 }));
      delete window.__freezePointer;
    });
    await page.waitForTimeout(360);
    assert.equal(await page.evaluate(() => document.querySelector('#day-calendar').dataset.slotCount), '4', 'density recalculates after the gesture settles');
    await page.setViewportSize({ width: 393, height: 852 });
    await densityAt();
    console.log('✓ 8/4/降级空间决策、对话框暂停、字体放大重测、拖动期冻结与横屏降级');

    // 12. Content-region pull-down expands only from the top and below level 2.
    await tapAppMenuItem(page, '#go-today');
    await page.waitForTimeout(180);
    await setLevel(page, 0);
    await page.evaluate(() => { document.querySelector('#day-content-scroll').scrollTop = 0; });
    const pullPrevented = await touchPull(page, '#day-content-scroll', 120);
    await page.waitForTimeout(320);
    assert.equal(pullPrevented, true, 'top pull claims the touch stream');
    assert.equal((await readLayout(page)).level, 1, 'pulling the agenda at the top expands one level');
    await tapAppMenuItem(page, '#go-today');
    await page.waitForTimeout(200);
    await setLevel(page, 0);
    // Starting mid-list keeps native scrolling: no claim and no level change.
    // The trimmed agenda fits the 852px host exactly, so shrink the viewport
    // to give the mid-list scenario real scrollable content.
    await page.setViewportSize({ width: 393, height: 600 });
    await page.waitForTimeout(240);
    await setLevel(page, 0);
    await page.evaluate(() => { document.querySelector('#day-content-scroll').scrollTop = 30; });
    const preScroll = await page.evaluate(() => {
      const host = document.querySelector('#day-content-scroll');
      return { top: host.scrollTop, scrollHeight: host.scrollHeight, clientHeight: host.clientHeight };
    });
    const midPrevented = await touchPull(page, '#day-content-scroll', 100);
    await page.waitForTimeout(200);
    assert.equal(midPrevented, false, `mid-list pull is left to native scrolling pre=${JSON.stringify(preScroll)}`);
    assert.equal((await readLayout(page)).level, 0);
    await page.setViewportSize({ width: 393, height: 852 });
    await page.waitForTimeout(240);
    await setLevel(page, 0);
    await page.evaluate(() => { document.querySelector('#day-content-scroll').scrollTop = 0; });
    // Upward swipes in content are never intercepted.
    const upPrevented = await touchPull(page, '#day-content-scroll', -60);
    await page.waitForTimeout(120);
    assert.equal(upPrevented, false);
    assert.equal((await readLayout(page)).level, 0);
    // At full occupancy, pulling the list at the top no longer changes the level.
    await setLevel(page, 2);
    await page.evaluate(() => { document.querySelector('#day-content-scroll').scrollTop = 0; });
    const occupancyPrevented = await touchPull(page, '#day-content-scroll', 120);
    await page.waitForTimeout(200);
    assert.equal(occupancyPrevented, false);
    assert.equal((await readLayout(page)).level, 2);
    await setLevel(page, 0);
    console.log('✓ 内容区顶部下拉展开、列表中部/上滑不抢占、占用态下拉不再升级');

    // 13. 839/840 breakpoint: restore original nodes and listeners, then re-enter cleanly.
    await page.setViewportSize({ width: 839, height: 852 });
    await page.waitForTimeout(320);
    layout = await readLayout(page);
    assert.equal(layout.mobileVisible, true);
    assert.equal(layout.menuHidden, false);
    assert.equal(await page.locator('#day-panel').count(), 1, 'never clone id-bearing nodes');
    await page.setViewportSize({ width: 840, height: 852 });
    await page.waitForTimeout(360);
    layout = await readLayout(page);
    assert.equal(layout.mobileVisible, false);
    assert.equal(layout.bodyLocked, false);
    assert.equal(await page.locator('#calendar-page.mobile-day-layout').count(), 0);
    assert.equal(await page.locator('#day-panel').count(), 1);
    assert.equal(await page.locator('#day-panel').evaluate(node => node.parentElement.classList.contains('calendar-layout')), true, 'day panel restored to the wide layout');
    assert.equal(await page.locator('#day-timeline-panel').evaluate(node => node.parentElement.classList.contains('calendar-main')), true, 'timeline restored to the main column');
    assert.equal(await page.locator('#mobile-day-view').isVisible(), false);
    assert.equal(await page.locator('#month-title').isVisible(), true);
    assert.equal(await page.locator('#calendar-view-switch').count(), 0);
    assert.equal(await page.locator('#day-title').isVisible(), true);
    assert.ok(await page.locator('#day-timeline .timeline-head').count() === 1, 'wide day view restores the original timeline heading');
    assert.equal(await page.locator('#day-timeline .timeline-scroll').evaluate(node => getComputedStyle(node).overflowY), 'auto');
    assert.equal(await page.locator('#day-panel').evaluate(node => node.parentElement.classList.contains('calendar-layout')), true);
    assert.equal(await page.locator('#agenda').isVisible(), true);
    // Back below 840: mobile layout activates again without duplicated listeners.
    await page.setViewportSize({ width: 839, height: 852 });
    await page.waitForTimeout(360);
    assert.equal(await page.locator('#mobile-day-view').isVisible(), true);
    assert.equal(await page.locator('#day-title').isVisible(), false);
    const levelBeforeClick = (await readLayout(page)).level;
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(300);
    const expectedLevel = levelBeforeClick === 0 ? 1 : levelBeforeClick === 1 ? 2 : 1;
    assert.equal((await readLayout(page)).level, expectedLevel, 'handle toggles exactly one level after remount');
    assert.equal(await page.locator('#day-panel').count(), 1);
    await setLevel(page, 0);
    console.log('✓ 839/840 断点完整恢复节点、滚动与事件且无重复绑定');

    // 14. Screenshots at 320×568 and 393×852, plus a non-degraded four-slot example.
    async function cleanForScreenshots(width, height) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(360);
      await tapAppMenuItem(page, '#go-today');
      await page.waitForTimeout(180);
      await setLevel(page, 0);
    }
    for (const [width, height, name] of [[320, 568, '320x568'], [393, 852, '393x852']]) {
      await cleanForScreenshots(width, height);
      const initial = await readLayout(page);
      assert.equal(initial.level, 0);
      await page.screenshot({ path: path.join(out, `day-view-${name}-week.png`) });
      await page.locator('.day-cal-handle').tap();
      await page.waitForTimeout(320);
      assert.equal((await readLayout(page)).level, 1);
      await page.screenshot({ path: path.join(out, `day-view-${name}-compact.png`) });
      await page.locator('.day-cal-handle').tap();
      await page.waitForTimeout(320);
      const occupied = await readLayout(page);
      assert.equal(occupied.level, 2);
      await page.screenshot({ path: path.join(out, `day-view-${name}-occupancy.png`) });
      if (name === '393x852') {
        assert.equal(occupied.slotCount, 8);
        assert.equal(occupied.degraded, false);
      } else {
        assert.equal(occupied.slotCount, occupied.rowCount === 4 ? 8 : 4);
        assert.equal(occupied.degraded, occupied.viewportScrollHeight > occupied.viewportHeight + 1, 'degraded matches real grid overflow');
      }
      await assertNoOverflow(page, `screenshot ${name}`);
    }
    const fourSlotRows = (await readLayout(page)).rowCount;
    const fourSlotHeight = 201 + fourSlotRows * 76;
    await cleanForScreenshots(393, fourSlotHeight);
    await setLevel(page, 2);
    const fourSlot = await readLayout(page);
    assert.equal(fourSlot.slotCount, 4);
    assert.equal(fourSlot.degraded, false);
    await assertMarkerGeometry(page, today, '4-slot markers');
    await page.screenshot({ path: path.join(out, `day-view-393x${fourSlotHeight}-occupancy-4slot.png`) });
    await page.setViewportSize({ width: 393, height: 852 });
    await page.waitForTimeout(320);
    console.log('✓ 320/393 三档截图与 4 段非降级实例');

    // 14b. Reduced motion, dark/custom theme, and quiet time states on today's agenda.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setLevel(page, 0);
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(30);
    layout = await readLayout(page);
    assert.equal(layout.level, 1);
    assert.ok(layout.viewportHeight > 200, 'reduced motion snaps without a tween');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await setLevel(page, 0);

    await tapAppMenuItem(page, '[data-page="settings"]');
    await page.locator('#color-mode button[value="dark"]').tap();
    await page.locator('#theme-color').evaluate(input => { input.value = '#336699'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.locator('[data-page="calendar"]').tap();
    await page.waitForTimeout(340);
    await setLevel(page, 2);
    layout = await readLayout(page);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), 'dark');
    assert.equal(layout.mobileVisible, true);
    const darkTheme = await page.evaluate(() => {
      const cell = document.querySelector('#day-calendar .day-cell.is-selected.is-today');
      return {
        selected: cell ? getComputedStyle(cell.querySelector('.day-cell-selection')).backgroundColor : null,
        page: getComputedStyle(document.querySelector('#calendar-page')).backgroundColor,
        icon: getComputedStyle(document.querySelector('#go-today svg')).color,
        todayNumeral: cell ? getComputedStyle(cell.querySelector('.day-cell-number')).color : null,
        marker: document.querySelector('#day-calendar .day-cal-slot.has-event') ? getComputedStyle(document.querySelector('#day-calendar .day-cal-slot.has-event'), '::after').backgroundColor : null,
      };
    });
    assert.notEqual(darkTheme.selected, 'rgba(0, 0, 0, 0)');
    assert.notEqual(darkTheme.selected, darkTheme.page);
    assert.notEqual(darkTheme.icon, 'rgba(0, 0, 0, 0)');
    assert.notEqual(darkTheme.todayNumeral, 'rgba(0, 0, 0, 0)');
    assert.notEqual(darkTheme.marker, 'rgba(0, 0, 0, 0)');
    await tapAppMenuItem(page, '[data-page="settings"]');
    await page.locator('#color-mode button[value="light"]').tap();
    await page.locator('#theme-palette').getByRole('button', { name: '浅绿', exact: true }).tap();
    await page.locator('[data-page="calendar"]').tap();
    await page.waitForTimeout(300);

    const nowMinute = await page.evaluate(() => new Date().getHours() * 60 + new Date().getMinutes());
    if (nowMinute < 23 * 60 + 59) {
      await tapAppMenuItem(page, '#go-today');
      await page.waitForTimeout(180);
      await setLevel(page, 1);
      await page.locator('#add-event').tap();
      await page.locator('#record-title').fill('进行中检查');
      await page.locator('#event-start').fill('00:00');
      await page.locator('#event-end').fill('23:59');
      await page.locator('#save-record').tap();
      await page.locator('#editor').waitFor({ state: 'hidden' });
      await page.waitForTimeout(220);
      const ongoingCard = page.locator('#agenda .event-card').filter({ hasText: '进行中检查' });
      assert.equal(await ongoingCard.count(), 1);
      assert.equal(await ongoingCard.evaluate(card => card.classList.contains('is-ongoing')), true);
      assert.equal(await ongoingCard.locator('.event-ongoing-label').count(), 0);
      assert.equal(await ongoingCard.locator('.event-ended-label').count(), 0);
      await page.getByRole('button', { name: '编辑日程：进行中检查' }).tap();
      await page.locator('#delete-record').tap();
      await page.locator('#confirm-delete').tap();
      await page.locator('#editor').waitFor({ state: 'hidden' });
      await page.waitForTimeout(200);
      assert.equal(await page.locator('#agenda .event-card').filter({ hasText: '进行中检查' }).count(), 0);
    }
    console.log('✓ 减少动态效果、深色/自定义主题可辨、当前日程不显示冗余状态文字');

    // 15. Midnight and minute refresh keep selection, level and scroll.
    const clockContext = await browser.newContext({
      viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, colorScheme: 'light',
    });
    const clockPage = await clockContext.newPage();
    const clockErrors = [];
    clockPage.on('pageerror', error => clockErrors.push(error.message));
    await clockPage.clock.install({ time: new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate(), 23, 59, 20) });
    await clockPage.goto(url);
    await clockPage.waitForTimeout(200);
    await seedPage(clockPage, data);
    await selectCalendarView(clockPage, 'day');
    await clockPage.waitForTimeout(280);
    await setLevel(clockPage, 2);
    const beforeMidnight = await readLayout(clockPage);
    await clockPage.evaluate(() => { document.querySelector('#day-content-scroll').scrollTop = 140; });
    await clockPage.waitForTimeout(40);
    const beforeMidnightScroll = (await readLayout(clockPage)).hostScrollTop;
    assert.equal(beforeMidnight.today[0], today);
    assert.equal(beforeMidnight.todayIconText, String(Number(today.slice(8))));
    await clockPage.clock.runFor(90_000);
    await clockPage.waitForTimeout(320);
    const afterMidnight = await readLayout(clockPage);
    assert.equal(afterMidnight.level, 2, 'midnight keeps the expanded level');
    assert.equal(afterMidnight.agendaHidden, false, 'midnight keeps the offscreen fullscreen agenda mounted');
    assert.equal(afterMidnight.todayIconText, String(Number(shift(1).slice(8))), 'midnight updates the header to the real new today');
    assert.deepEqual(afterMidnight.selected, [today], 'midnight does not jump away from the selected date');
    assert.equal(afterMidnight.today[0], shift(1), 'today identity moves to the next civil date');
    assert.equal(afterMidnight.current[0], shift(1));
    assert.equal(afterMidnight.headerMonth, `${Number(today.slice(5, 7))}月`, 'midnight keeps the selected calendar month');
    assert.ok(Math.abs(afterMidnight.hostScrollTop - beforeMidnightScroll) <= 2, 'midnight refresh preserves day scroll');
    // A minute refresh with no date change also keeps the state.
    await clockPage.clock.runFor(60_000);
    await clockPage.waitForTimeout(280);
    const afterMinute = await readLayout(clockPage);
    assert.equal(afterMinute.level, 2);
    assert.equal(afterMinute.agendaHidden, false);
    assert.deepEqual(afterMinute.selected, [today]);
    assert.ok(Math.abs(afterMinute.hostScrollTop - beforeMidnightScroll) <= 2);
    // Background resume / focus refresh follows the same non-destructive path.
    await clockPage.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await clockPage.waitForTimeout(280);
    const afterResume = await readLayout(clockPage);
    assert.equal(afterResume.level, 2);
    assert.equal(afterResume.agendaHidden, false);
    assert.equal(afterResume.todayIconText, String(Number(shift(1).slice(8))), 'background resume retains the updated real-today numeral');
    assert.deepEqual(afterResume.selected, [today]);
    assert.ok(Math.abs(afterResume.hostScrollTop - beforeMidnightScroll) <= 2);
    assert.deepEqual(clockErrors, []);
    await clockContext.close();
    console.log('✓ 跨午夜与分钟刷新保持选中日、级别、日程滚动并更新真实今天数字');

    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log('Mobile day view passed: dynamic-week three-level calendar, 8/4/degraded layout, Windows occupancy, dynamic today icon, agenda-only content, gestures, breakpoint restore, dialogs and midnight refresh.');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
