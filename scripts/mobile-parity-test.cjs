const { chromium } = require('playwright');
const { tapAppMenuItem, selectCalendarView, selectPlanView, swipeCalendarPeriod, openTaskFilterSheet, closeTaskFilterSheet } = require('./mobile-ui-helpers.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MobileRepository } = require('../mobile/repository.cjs');
const { createMobileServer } = require('./mobile-server.cjs');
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
function shift(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return dateKey(date);
}
async function seed() {
  const today = shift(0), yesterday = shift(-1), tomorrow = shift(1), plus3 = shift(3), plus12 = shift(12);
  const repo = new MobileRepository(memoryStorage());
  await repo.mutate('events', { type: 'create', title: '晨间课程', date: today, categoryId: 'course', allDay: false, startTime: '08:00', endTime: '09:30', location: '三教 201', notes: '带教材\n第二行' });
  await repo.mutate('events', { type: 'create', title: '项目评审', date: today, categoryId: 'work', allDay: false, startTime: '09:00', endTime: '10:30', important: true, color: '#d06b5a', location: '线上会议', notes: '准备演示' });
  await repo.mutate('events', { type: 'create', title: '全天校庆', date: today, categoryId: 'activity', allDay: true, location: '全校区' });
  await repo.mutate('events', { type: 'create', title: '凌晨已结束', date: today, categoryId: 'personal', allDay: false, startTime: '00:00', endTime: '00:01' });
  await repo.mutate('events', { type: 'create', title: '明日讲座', date: tomorrow, categoryId: 'course', allDay: false, startTime: '14:00', endTime: '15:00', location: '报告厅' });
  let state = await repo.mutate('tasks', { type: 'create', title: '提交周报', dueDate: today, categoryId: 'task-work', important: true, notes: '包含本周进度' });
  await repo.mutate('tasks', { type: 'create', title: '逾期作业', dueDate: yesterday, categoryId: 'task-study' });
  await repo.mutate('tasks', { type: 'create', title: '三天后的展示', dueDate: plus3, categoryId: 'task-work' });
  await repo.mutate('tasks', { type: 'create', title: '十二天后的计划', dueDate: plus12, categoryId: 'task-life' });
  await repo.mutate('tasks', { type: 'create', title: '没有截止日期的想法', categoryId: '' });
  await repo.mutate('tasks', { type: 'create', title: '计划任务', dueDate: today, categoryId: 'task-study', plannedDate: today, plannedStartTime: '15:00', plannedEndTime: '16:00', notes: '与时间轴对应' });
  await repo.mutate('tasks', { type: 'create', title: '待安排任务', categoryId: 'task-work' });
  state = await repo.mutate('tasks', { type: 'create', title: '刚完成的任务', categoryId: 'task-life' });
  const recentId = state.tasks.tasks[0].id;
  await repo.mutate('tasks', { type: 'toggle', id: recentId });
  state = await repo.mutate('tasks', { type: 'create', title: '较早完成的任务', categoryId: 'task-life' });
  const oldId = state.tasks.tasks[0].id;
  await repo.mutate('tasks', { type: 'toggle', id: oldId });
  await repo.mutate('countdowns', { type: 'create', title: '项目截止', date: today, kind: 'countdown', repeat: 'yearly', leadDays: 7, pinned: true, color: '#c75b55', notes: '里程碑' });
  await repo.mutate('countdowns', { type: 'create', title: '开始记录', date: shift(-30), kind: 'countup', repeat: 'none', leadDays: null, pinned: false, color: null, notes: '' });
  await repo.mutate('countdowns', { type: 'create', title: '农历中秋纪念', date: lunar.getSolar({ year: 2026, month: 8, day: 15, isLeapMonth: false }), dateCalendar: 'lunar', kind: 'countdown', repeat: 'yearly', leadDays: 7, pinned: false, color: '#7a5cff', notes: '' });
  const saved = await repo.storage.read();
  const parsed = JSON.parse(saved.data);
  parsed.tasks.tasks.find(task => task.id === oldId).completedAt = new Date(Date.now() - 3 * 86400000).toISOString();
  return { data: JSON.stringify(parsed), today, tomorrow, recent: '刚完成的任务', old: '较早完成的任务' };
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
async function readSnapshot(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('calender-mobile', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise((resolve, reject) => {
      const req = db.transaction('state').objectStore('state').get('snapshot');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return JSON.parse(record.data);
  });
}
async function variables(page) {
  return page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const pick = name => style.getPropertyValue(name).trim();
    return {
      canvas: pick('--canvas'), surface: pick('--surface'), subtle: pick('--surface-subtle'), line: pick('--line'),
      primary: pick('--primary'), meta: document.querySelector('meta[name="theme-color"]').content,
      mode: document.documentElement.dataset.mode,
    };
  });
}
function parseColor(value) {
  const text = String(value).trim().toLowerCase();
  let match = /^#([0-9a-f]{6})$/.exec(text);
  if (match) return [0, 2, 4].map(index => parseInt(match[1].slice(index, index + 2), 16));
  match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}
function luminance(rgb) {
  return rgb.map(value => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
}
function contrastRatio(a, b) {
  const [first, second] = [luminance(a), luminance(b)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}
async function assertThemeContrast(page, label) {
  const colors = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const names = ['--canvas', '--surface', '--surface-subtle', '--accent-soft', '--text', '--muted', '--primary',
      '--on-primary', '--accent-ink', '--warning', '--lunar-festival', '--danger', '--danger-soft'];
    return Object.fromEntries(names.map(name => [name, style.getPropertyValue(name).trim()]));
  });
  const parsed = Object.fromEntries(Object.entries(colors).map(([name, value]) => [name, parseColor(value)]));
  const pairs = [
    ['--text', '--canvas'], ['--text', '--surface'], ['--text', '--surface-subtle'], ['--text', '--accent-soft'],
    ['--muted', '--canvas'], ['--muted', '--surface'], ['--muted', '--surface-subtle'], ['--muted', '--accent-soft'],
    ['--primary', '--surface'], ['--primary', '--surface-subtle'], ['--on-primary', '--primary'],
    ['--accent-ink', '--accent-soft'], ['--warning', '--surface'], ['--warning', '--surface-subtle'],
    ['--lunar-festival', '--surface'], ['--lunar-festival', '--accent-soft'], ['--danger', '--danger-soft'],
  ];
  for (const [foreground, background] of pairs) {
    assert.ok(parsed[foreground] && parsed[background], `${label}: missing color ${foreground}/${background}`);
    const ratio = contrastRatio(parsed[foreground], parsed[background]);
    assert.ok(ratio >= 4.5, `${label}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1 (< 4.5)`);
  }
}
async function elementContrast(page, selector, pseudo = null) {
  return page.evaluate(({ selector, pseudo }) => {
    const parse = str => {
      const values = String(str).match(/[\d.]+/g)?.map(Number);
      return values && values.length >= 3 ? [...values.slice(0, 3), values[3] ?? 1] : null;
    };
    const mix = (top, base) => top.slice(0, 3).map((value, index) => value * top[3] + base[index] * (1 - top[3]));
    const lum = rgb => rgb.map(value => {
      value /= 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const node = document.querySelector(selector);
    if (!node) return { error: `missing ${selector}` };
    const chain = [];
    for (let current = node; current; current = current.parentElement) chain.unshift(current);
    let background = [255, 255, 255];
    let opacity = 1;
    for (const current of chain) {
      const style = getComputedStyle(current);
      const color = parse(style.backgroundColor);
      if (color) background = mix(color, background);
      opacity *= Number(style.opacity);
    }
    const style = pseudo ? getComputedStyle(node, pseudo) : getComputedStyle(node);
    const ink = parse(style.color);
    if (!ink) return { error: `missing color ${selector}` };
    ink[3] *= opacity * (pseudo ? Number(style.opacity) : 1);
    return { ratio: contrast(mix(ink, background), background), color: style.color, background: background.map(Math.round) };
  }, { selector, pseudo });
}

// The day calendar carries the month grid now; only its selected week row is
// interactive while collapsed, so expand before picking another day.
async function tapDayCell(page, date) {
  while (await page.locator('#day-calendar').getAttribute('data-level') === '0') {
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(280);
  }
  await page.locator(`#day-calendar .day-cell[data-date="${date}"]`).tap();
  await page.waitForFunction(date => document.querySelector('#day-calendar .day-cell.is-selected')?.dataset.date === date, date);
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const out = path.join(root, 'test-results');
  await fs.mkdir(out, { recursive: true });
  const { data, today, tomorrow, recent, old } = await seed();
  const server = createMobileServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, colorScheme: 'light' });
    const page = await context.newPage();
    const errors = [], external = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (!request.url().startsWith(url)) external.push(request.url()); });
    await page.goto(url);
    await page.waitForTimeout(250);
    await seedPage(page, data);

    // Cold entry lands on the day view: task projection, all-day marker, editor round-trip.
    assert.equal(await page.locator('#month-view, #month-grid, [data-calendar-view="month"]').count(), 0, 'the standalone month view is gone');
    assert.equal(await page.locator('#calendar-view-menu-list [data-calendar-view]').count(), 3);
    assert.equal(await page.locator('#calendar-view-menu-label').innerText(), '日');
    assert.equal(await page.locator('#day-calendar').isVisible(), true);
    assert.equal(await page.locator('#agenda .event-card').filter({ hasText: '计划任务' }).count(), 1);
    assert.equal(await page.locator('#agenda > .event-card').first().locator('.all-day-text').innerText(), '全天');
    await page.getByRole('button', { name: '编辑任务计划：计划任务' }).tap();
    assert.ok((await page.locator('#editor-title').innerText()).includes('编辑任务'));
    assert.equal(await page.locator('#record-title').inputValue(), '计划任务');
    await page.locator('#close-editor').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    console.log('✓ 日视图冷启动、全天标记与任务时间投影');

    // Day, week and year views.
    assert.ok(await page.locator('#agenda .event-card').count() >= 3, 'narrow day view shows the agenda including timed task projection');
    assert.ok((await page.locator('#agenda').innerText()).includes('全天校庆'));
    assert.equal(await page.locator('#day-timeline-panel').isVisible(), false);
    assert.equal(await page.locator('#day-content-modes, [data-day-content-mode]').count(), 0);
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(280);
    await swipeCalendarPeriod(page, 1);
    const browsedMonth = await page.locator('#day-calendar-title').textContent();
    const selectedDaySummary = await page.locator('#day-title').textContent();
    await tapAppMenuItem(page, '[data-page="settings"]');
    await page.locator('#settings-back').tap();
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#day-calendar-title').textContent(), browsedMonth, 'returning from settings preserves the browsed month');
    assert.equal(await page.locator('#day-title').textContent(), selectedDaySummary, 'settings does not change the selected day');
    assert.equal(await page.locator('#day-calendar').getAttribute('data-level'), '1');
    await tapAppMenuItem(page, '#go-today');
    await tapAppMenuItem(page, '#calendar-view-menu');
    await page.locator('#calendar-view-menu-list [data-calendar-view="week"]').tap();
    assert.equal(await page.locator('.week-day-head').count(), 7);
    assert.ok(await page.locator('#week-timeline .week-event').count() >= 1);
    assert.ok(await page.locator('#week-timeline-scroll').evaluate(el => el.scrollWidth === el.clientWidth));
    assert.ok((await page.locator('#week-visible-range').innerText()).includes('当前显示'));
    await page.locator('#week-timeline-scroll').evaluate(node => { node.scrollTop = 90; });
    await page.waitForTimeout(60);
    const beforeFocus = await page.locator('#week-timeline-scroll').evaluate(node => ({ top: node.scrollTop, left: node.scrollLeft }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(120);
    const afterFocus = await page.locator('#week-timeline-scroll').evaluate(node => ({ top: node.scrollTop, left: node.scrollLeft }));
    assert.deepEqual(afterFocus, beforeFocus, 'focus refresh must preserve the week timeline scroll position');
    const readWeekZoom = () => page.evaluate(() => {
      const scroll = document.getElementById('week-timeline-scroll');
      return {
        top: scroll.scrollTop,
        height: parseFloat(getComputedStyle(document.querySelector('#week-timeline .week-timeline-grid')).getPropertyValue('--week-hour-height')),
        viewY: scroll.getBoundingClientRect().height / 2,
      };
    });
    const before = await readWeekZoom();
    await page.evaluate(() => {
      const scroll = document.getElementById('week-timeline-scroll');
      const rect = scroll.getBoundingClientRect();
      scroll.dispatchEvent(new WheelEvent('wheel', {
        ctrlKey: true, deltaY: -60, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
        bubbles: true, cancelable: true,
      }));
    });
    await page.waitForTimeout(120);
    const after = await readWeekZoom();
    assert.ok(after.height > before.height, `ctrl+wheel should zoom the week timeline in: ${JSON.stringify({ before, after })}`);
    const expectedTop = (before.top + before.viewY) * after.height / before.height - before.viewY;
    assert.ok(Math.abs(after.top - expectedTop) <= 2, `zoom should preserve the time under the gesture: ${JSON.stringify({ before, after })}`);
    await page.evaluate(() => {
      const scroll = document.getElementById('week-timeline-scroll');
      const rect = scroll.getBoundingClientRect();
      scroll.dispatchEvent(new WheelEvent('wheel', {
        ctrlKey: true, deltaY: 2400, clientX: rect.left + 8, clientY: rect.top + 8,
        bubbles: true, cancelable: true,
      }));
    });
    await page.waitForTimeout(120);
    const fit = await page.evaluate(() => {
      const scroll = document.getElementById('week-timeline-scroll');
      const grid = document.querySelector('#week-timeline .week-timeline-grid');
      return { content: grid.getBoundingClientRect().height, visible: scroll.clientHeight };
    });
    assert.ok(fit.content >= fit.visible - 1, `minimum zoom must fill the visible timeline without blank space: ${JSON.stringify(fit)}`);
    const stretch = await page.evaluate(() => {
      const scroll = document.getElementById('week-timeline-scroll');
      scroll.scrollTop = 0;
      const grid = document.querySelector('#week-timeline .week-timeline-grid');
      const touch = (type, y) => {
        const t = new Touch({ identifier: 7, target: scroll, clientX: 120, clientY: y });
        scroll.dispatchEvent(new TouchEvent(type, {
          touches: type === 'touchend' ? [] : [t],
          changedTouches: [t],
          bubbles: true,
          cancelable: true,
        }));
      };
      touch('touchstart', 500);
      touch('touchmove', 560);
      touch('touchmove', 610);
      const during = getComputedStyle(grid).transform;
      touch('touchend', 610);
      return { during };
    });
    const scaleY = stretch.during.startsWith('matrix(1, 0, 0,') ? parseFloat(stretch.during.slice('matrix(1, 0, 0,'.length)) : 1;
    assert.ok(scaleY > 1.01, `pulling down at the top bound should stretch the grid instead of exposing blank space: ${JSON.stringify(stretch)}`);
    await page.waitForTimeout(700);
    const settled = await page.evaluate(() => getComputedStyle(document.querySelector('#week-timeline .week-timeline-grid')).transform);
    assert.ok(settled === 'none' || settled === 'matrix(1, 0, 0, 1, 0, 0)', `the grid should spring back after release: ${settled}`);
    const wheelStretch = await page.evaluate(() => {
      const scroll = document.getElementById('week-timeline-scroll');
      scroll.scrollTop = 0;
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -240, bubbles: true, cancelable: true }));
      return getComputedStyle(document.querySelector('#week-timeline .week-timeline-grid')).transform;
    });
    const wheelScaleY = wheelStretch.startsWith('matrix(1, 0, 0,') ? parseFloat(wheelStretch.slice('matrix(1, 0, 0,'.length)) : 1;
    assert.ok(wheelScaleY > 1.01, `wheel overscroll at the top bound should stretch the grid: ${wheelStretch}`);
    await page.waitForTimeout(700);
    const wheelSettled = await page.evaluate(() => getComputedStyle(document.querySelector('#week-timeline .week-timeline-grid')).transform);
    assert.ok(wheelSettled === 'none' || wheelSettled === 'matrix(1, 0, 0, 1, 0, 0)', `the grid should spring back after wheel overscroll: ${wheelSettled}`);
    await page.waitForTimeout(320);
    await selectCalendarView(page, 'year');
    assert.equal(await page.locator('.year-month-card').count(), 12);
    assert.ok(await page.locator('.year-day.has-coverage').count() >= 1);
    await page.locator('.year-month-card').first().locator('.year-month-heading').tap();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#day-calendar').isVisible(), true, 'a year month card opens the day view, which carries the month calendar');
    assert.equal(await page.locator('#calendar-view-menu-label').innerText(), '日');
    await tapAppMenuItem(page, '#go-today');
    console.log('✓ 手机日日程、周概览/时间表、年视图与热力着色');

    // Task filters, groups, search, sort, recent completions.
    await page.locator('[data-page="tasks"]').tap();
    assert.equal(await page.locator('#task-filters [data-filter]').count(), 5);
    assert.ok((await page.locator('#task-summary').innerText()).includes('项待办'));
    assert.ok((await page.locator('#task-list .task-group').count()) >= 4);
    assert.equal(await page.locator('#recent-completed').isVisible(), true);
    assert.ok((await page.locator('#recent-completed-list').innerText()).includes(recent));
    assert.equal((await page.locator('#recent-completed-list').innerText()).includes(old), false);
    await page.locator('[data-filter="upcoming"]').tap();
    assert.equal(await page.locator('#task-list .task-card').filter({ hasText: '逾期作业' }).count(), 0);
    assert.ok(await page.locator('#task-list .task-card').filter({ hasText: '三天后的展示' }).count() === 1);
    await page.locator('[data-filter="undated"]').tap();
    assert.ok(await page.locator('#task-list .task-card').filter({ hasText: '没有截止日期的想法' }).count() === 1);
    await page.locator('[data-filter="completed"]').tap();
    assert.equal(await page.locator('#recent-completed').isVisible(), false);
    assert.equal(await page.locator('#task-list .task-card').first().innerText().then(text => text.includes(recent)), true);
    await page.locator('[data-filter="all"]').tap();
    await openTaskFilterSheet(page);
    await page.locator('#task-category-filters').getByRole('button', { name: /^学习，/ }).tap();
    assert.ok(await page.locator('#task-list .task-card').filter({ hasText: '逾期作业' }).count() === 1);
    await page.locator('#task-category-filters').getByRole('button', { name: /^全部分类/ }).tap();
    await page.locator('#task-search').fill('周报');
    assert.equal(await page.locator('#task-list .task-card').count(), 1);
    await page.locator('#task-search').fill('');
    await page.locator('#task-sort-filters').getByRole('button', { name: '最近添加' }).tap();
    assert.equal(await page.locator('#task-sort-filters button[aria-pressed="true"]').innerText(), '最近添加');
    await closeTaskFilterSheet(page);
    const firstGroupHeading = page.locator('.task-group-heading').first();
    await firstGroupHeading.tap();
    assert.equal(await firstGroupHeading.getAttribute('aria-expanded'), 'false');
    await firstGroupHeading.tap();
    await page.getByRole('button', { name: '完成任务：提交周报' }).tap();
    await page.waitForTimeout(250);
    assert.equal(await page.locator('#task-list .task-card').filter({ hasText: '提交周报' }).count(), 0);
    assert.ok((await page.locator('#recent-completed-list').innerText()).includes('提交周报'));
    console.log('✓ 任务五种筛选、分类、搜索、排序、折叠与最近完成');

    // Copy event fields and day copy/paste with atomic undo.
    await page.locator('[data-page="calendar"]').tap();
    await page.getByRole('button', { name: '编辑日程：晨间课程' }).tap();
    await page.locator('#copy-event').tap();
    await page.locator('#close-editor').tap();
    await page.locator('#add-event').tap();
    await page.locator('#paste-event').tap();
    assert.equal(await page.locator('#record-title').inputValue(), '晨间课程');
    assert.equal(await page.locator('#event-date').inputValue(), today);
    await page.locator('#close-editor').tap();
    await page.locator('#discard-dialog').waitFor({ state: 'visible' });
    await page.locator('#cancel-discard').tap();
    assert.equal(await page.locator('#editor').isVisible(), true, 'cancel discard keeps the form');
    await page.locator('#close-editor').tap();
    await page.locator('#confirm-discard').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    const beforeEvents = (await readSnapshot(page)).events.events.length;
    await page.locator('#day-more-button').tap();
    await page.locator('#copy-day').tap();
    await tapDayCell(page, tomorrow);
    await page.locator('#day-more-button').tap();
    await page.locator('#paste-day').tap();
    await page.waitForFunction(() => document.querySelectorAll('#agenda .event-card').length === 5);
    assert.equal((await readSnapshot(page)).events.events.length, beforeEvents + 4);
    await page.locator('#undo').tap();
    await page.waitForFunction(() => document.querySelectorAll('#agenda .event-card').length === 1);
    assert.equal((await readSnapshot(page)).events.events.length, beforeEvents);
    await tapDayCell(page, today);
    console.log('✓ 日程字段复制粘贴、深/浅盘顶部字段、整天复制粘贴与撤销');

    // Lunar picker and custom event color; default category follows when untouched.
    await page.locator('#add-event').tap();
    await page.locator('#record-title').fill('农历中秋');
    await page.locator('.lunar-button[data-lunar-picker="event-date"]').tap();
    await page.locator('#lunar-year').selectOption('2026');
    await page.locator('#lunar-month').selectOption({ label: '八月' });
    await page.locator('#lunar-day').selectOption('15');
    const solar = lunar.getSolar({ year: 2026, month: 8, day: 15, isLeapMonth: false });
    assert.equal(await page.locator('#confirm-lunar').getAttribute('data-solar'), solar);
    await page.locator('#confirm-lunar').tap();
    assert.equal(await page.locator('#event-date').inputValue(), solar);
    assert.ok((await page.locator('#event-date-lunar').innerText()).includes('农历'));
    await page.locator('#event-color').evaluate(input => { input.value = '#336699'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.locator('#save-record').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    let snapshot = await readSnapshot(page);
    const lunarEvent = snapshot.events.events.find(event => event.title === '农历中秋');
    assert.equal(lunarEvent.dateCalendar, 'lunar');
    assert.equal(lunarEvent.date, solar);
    assert.equal(lunarEvent.color, '#336699');
    await page.getByRole('button', { name: '编辑日程：农历中秋' }).tap();
    assert.ok((await page.locator('#event-date-lunar').innerText()).includes('农历'));
    await page.locator('#record-title').fill('项目评审（改）');
    await page.locator('#event-color-follow').tap();
    await page.locator('#save-record').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    console.log('✓ 农历输入（2026 八月十五）、日程自定义色与跟随种类');

    // Category management with delete transfer.
    await page.locator('#add-event').tap();
    await page.locator('#manage-category').tap();
    await page.locator('#category-editor > summary').tap();
    await page.locator('#category-name').fill('临时分类');
    await page.locator('#category-color').evaluate(input => { input.value = '#123456'; });
    await page.locator('#save-category').tap();
    await page.locator('#category-list').getByText('临时分类', { exact: true }).waitFor();
    const row = page.locator('.category-item').filter({ hasText: '临时分类' });
    await row.getByRole('button', { name: /删除日程种类：临时分类/ }).tap();
    await page.locator('#category-delete-panel').waitFor({ state: 'visible' });
    assert.ok(await page.locator('#category-transfer option').count() >= 5);
    await page.locator('#confirm-category-delete').tap();
    await page.locator('#category-list').getByText('临时分类', { exact: true }).waitFor({ state: 'detached' });
    await page.locator('#category-done').tap();
    assert.equal(await page.locator('#editor').isVisible(), true);
    await page.locator('#close-editor').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    console.log('✓ 分类新增、删除转移及编辑弹层联动');

    // Plan day: assign, unplan, complete from pool onto selected date.
    await tapAppMenuItem(page, '#go-today');
    await page.locator('[data-page="plan"]').tap();
    await page.locator('#toggle-plan-pool').tap();
    const poolTask = page.locator('#plan-pool-list .task-card').filter({ hasText: '待安排任务' });
    await poolTask.locator('[data-plan-action="assign"]').tap();
    await page.locator('#plan-day-list .task-card').filter({ hasText: '待安排任务' }).waitFor();
    snapshot = await readSnapshot(page);
    assert.equal(snapshot.tasks.tasks.find(task => task.title === '待安排任务').plannedDate, today);
    await page.locator('#plan-day-list .task-card').filter({ hasText: '待安排任务' }).locator('.record-body').tap();
    await page.locator('#editor').waitFor({ state: 'visible' });
    await page.locator('#task-planned').fill('');
    await page.locator('#save-record').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    await page.locator('#plan-pool-list .task-card').filter({ hasText: '待安排任务' }).waitFor();
    await page.locator('#plan-pool-list .task-card').filter({ hasText: '待安排任务' }).locator('.task-check').tap();
    await page.waitForTimeout(250);
    snapshot = await readSnapshot(page);
    const completedPool = snapshot.tasks.tasks.find(task => task.title === '待安排任务');
    assert.equal(completedPool.completed, true);
    assert.equal(completedPool.plannedDate, today);
    await selectPlanView(page, 'week');
    assert.equal(await page.locator('.plan-week-day').count(), 7);
    await selectPlanView(page, 'month');
    assert.equal(await page.locator('.plan-month-day').count() >= 28, true);
    await tapAppMenuItem(page, '#go-today');
    assert.equal(await page.locator('.bottom-nav [aria-current="page"]').getAttribute('data-page'), 'plan', 'global today keeps the plan page');
    console.log('✓ 计划日/周/月视图、待安排池、安排/移回/完成后落到所选日期');

    // Special days day summary, manager, lunar formatting, color and undo.
    // The day summary list lives in the wide day layout; the narrow one keeps
    // the same manager behind “更多”.
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.locator('[data-page="calendar"]').tap();
    await selectCalendarView(page, 'day');
    await page.locator('#toggle-day-countdowns').tap();
    await page.locator('#day-countdowns').waitFor({ state: 'visible' });
    assert.ok((await page.locator('#day-countdowns').innerText()).includes('项目截止'));
    const summaryToday = page.locator('#day-countdowns .countdown-item').filter({ hasText: '项目截止' });
    assert.equal(await summaryToday.evaluate(node => node.style.getPropertyValue('--item-color')), '#c75b55');
    await page.setViewportSize({ width: 393, height: 852 });
    await page.waitForTimeout(200);
    await page.locator('#day-more-button').tap();
    assert.equal(await page.locator('#manage-countdowns').evaluate(node => node.parentElement.id), 'day-more-menu');
    await page.locator('#manage-countdowns').tap();
    const lunarCard = page.locator('#countdown-list .countdown-item').filter({ hasText: '农历中秋纪念' });
    const lunarListing = await lunarCard.innerText();
    assert.ok(lunarListing.includes('农历 2026年八月十五'), lunarListing);
    await lunarCard.getByRole('button', { name: /编辑特殊日/ }).tap();
    assert.equal(await page.locator('#countdown-date').inputValue(), '2026-09-25');
    assert.equal(await page.locator('#countdown-repeat').inputValue(), 'yearly');
    await page.locator('#cancel-countdown-edit').tap();
    assert.equal(await lunarCard.evaluate(node => node.style.getPropertyValue('--item-color')), '#7a5cff');
    // Editing an item with color:null without touching the color control must preserve null.
    const nullColorCard = page.locator('#countdown-list .countdown-item').filter({ hasText: '开始记录' });
    await nullColorCard.getByRole('button', { name: /编辑特殊日：开始记录/ }).tap();
    await page.locator('#countdown-title').fill('开始记录（改）');
    await page.locator('#save-countdown').tap();
    await page.locator('#countdown-list').getByText('开始记录（改）', { exact: true }).waitFor();
    snapshot = await readSnapshot(page);
    assert.equal(snapshot.countdowns.items.find(item => item.title === '开始记录（改）').color, null);
    await page.locator('#countdown-editor > summary').tap();
    await page.locator('#countdown-title').fill('纪念日');
    await page.locator('#countdown-date').fill(today);
    await page.locator('#countdown-kind').selectOption('countdown');
    await page.locator('#countdown-repeat').selectOption('yearly');
    await page.locator('#save-countdown').tap();
    await page.locator('#countdown-list').getByText('纪念日', { exact: true }).waitFor();
    snapshot = await readSnapshot(page);
    assert.equal(snapshot.countdowns.items.length, 4);
    // Delete from the manager should expose a real 10-second undo and restore the record.
    const deleteCard = page.locator('#countdown-list .countdown-item').filter({ hasText: '纪念日' });
    await deleteCard.getByRole('button', { name: /删除特殊日：纪念日/ }).tap();
    await page.locator('#confirm-delete').tap();
    await page.locator('#countdown-dialog').waitFor({ state: 'hidden' });
    await page.locator('#toast-message').getByText('特殊日已删除', { exact: true }).waitFor();
    assert.equal(await page.locator('#undo').isVisible(), true);
    assert.equal((await readSnapshot(page)).countdowns.items.length, 3);
    await page.locator('#undo').tap();
    await page.locator('#toast-message').getByText('已撤销删除', { exact: true }).waitFor();
    snapshot = await readSnapshot(page);
    assert.equal(snapshot.countdowns.items.length, 4);
    assert.ok(snapshot.countdowns.items.some(item => item.title === '纪念日'));
    await selectCalendarView(page, 'day');
    console.log('✓ 特殊日摘要、更多管理入口、农历真实日期、颜色、删除撤销与颜色语义保留');

    // Appearance backgrounds for every preset, light/dark, custom and restore.
    await tapAppMenuItem(page, '[data-page="settings"]');
    const names = ['浅绿', '雾蓝', '薰衣草紫', '杏橙', '桃粉', '石墨灰'];
    const light = {};
    await page.locator('#color-mode button[value="light"]').tap();
    for (const name of names) {
      await page.locator('#theme-palette').getByRole('button', { name, exact: true }).tap();
      light[name] = await variables(page);
      assert.equal(light[name].meta, light[name].canvas, `${name} meta background`);
      await assertThemeContrast(page, `${name} light`);
    }
    assert.equal(new Set(Object.values(light).map(value => value.canvas)).size, 6, 'preset canvases are distinct');
    assert.notEqual(light['雾蓝'].canvas, light['桃粉'].canvas);
    const grey = /^#?(..)(..)(..)$/.exec(light['石墨灰'].canvas).slice(1).map(value => parseInt(value, 16));
    assert.equal(grey[0], grey[1]);
    assert.equal(grey[1], grey[2]);
    await page.locator('#theme-palette').getByRole('button', { name: '雾蓝', exact: true }).tap();
    const blue = await variables(page);
    await page.locator('#theme-palette').getByRole('button', { name: '桃粉', exact: true }).tap();
    const pink = await variables(page);
    assert.notEqual(blue.canvas, pink.canvas);
    await page.locator('#theme-palette').getByRole('button', { name: '浅绿', exact: true }).tap();
    const mintLight = await variables(page);
    assert.notEqual(mintLight.canvas, pink.canvas);
    await page.locator('#theme-color').evaluate(input => { input.value = '#336699'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    const custom = await variables(page);
    assert.notEqual(custom.canvas, mintLight.canvas);
    await assertThemeContrast(page, 'custom light');
    await page.locator('#color-mode button[value="dark"]').tap();
    const dark = {};
    for (const name of names) {
      await page.locator('#theme-palette').getByRole('button', { name, exact: true }).tap();
      dark[name] = await variables(page);
      assert.equal(dark[name].meta, dark[name].canvas);
      await assertThemeContrast(page, `${name} dark`);
    }
    assert.equal(new Set(Object.values(dark).map(value => value.canvas)).size, 6);
    await page.locator('#theme-color').evaluate(input => { input.value = '#336699'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await assertThemeContrast(page, 'custom dark');
    await page.locator('#theme-palette').getByRole('button', { name: '石墨灰', exact: true }).tap();
    await page.reload();
    await page.locator('#content').waitFor({ state: 'visible' });
    await tapAppMenuItem(page, '[data-page="settings"]');
    const restored = await variables(page);
    assert.equal(restored.canvas, dark['石墨灰'].canvas);
    assert.equal(restored.mode, 'dark');
    await page.locator('[data-page="tasks"]').tap();
    await openTaskFilterSheet(page);
    const searchPlaceholder = await elementContrast(page, '#task-search', '::placeholder');
    assert.ok(searchPlaceholder.ratio >= 4.5, `dark search placeholder contrast ${searchPlaceholder.ratio}`);
    await closeTaskFilterSheet(page);
    await tapAppMenuItem(page, '[data-page="settings"]');
    await page.locator('#color-mode button[value="system"]').tap();
    await page.locator('#theme-palette').getByRole('button', { name: '浅绿', exact: true }).tap();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.mode === 'dark');
    await page.waitForTimeout(180);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => document.documentElement.dataset.mode === 'light');
    console.log('✓ 六预设 + 自定义色浅/深背景、窗口 meta、重启恢复与跟随系统');

    // Responsive overflow at the plan's required widths.
    for (const width of [320, 360, 393, 412, 768, 1024]) {
      await page.setViewportSize({ width, height: 852 });
      for (const name of ['calendar', 'tasks', 'plan', 'settings']) {
        if (name === 'settings') await tapAppMenuItem(page, '[data-page="settings"]');
        else await page.locator(`.bottom-nav [data-page="${name}"]`).tap();
        await page.waitForTimeout(50);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name} overflow at ${width}px`);
      }
    }
    console.log('✓ 320/360/393/412/768/1024px 无横向溢出');

    // Final screenshots for the delivery notes.
    await page.setViewportSize({ width: 393, height: 852 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('#color-mode button[value="light"]').tap();
    await page.locator('#theme-palette').getByRole('button', { name: '浅绿', exact: true }).tap();
    await page.locator('[data-page="calendar"]').tap();
    await tapAppMenuItem(page, '#go-today');
    await selectCalendarView(page, 'day');
    await page.screenshot({ path: path.join(out, 'android-parity-calendar.png'), fullPage: true });
    await selectCalendarView(page, 'week');
    await page.waitForTimeout(180);
    await page.screenshot({ path: path.join(out, 'android-parity-week.png'), fullPage: true });
    await page.locator('[data-page="tasks"]').tap();
    await page.screenshot({ path: path.join(out, 'android-parity-tasks.png'), fullPage: true });
    await page.locator('[data-page="plan"]').tap();
    await page.screenshot({ path: path.join(out, 'android-parity-plan.png'), fullPage: true });
    await tapAppMenuItem(page, '[data-page="settings"]');
    await page.screenshot({ path: path.join(out, 'android-parity-settings.png'), fullPage: true });
    const backupHelp = page.locator('.settings-disclosure > summary').filter({ hasText: '备份说明' });
    if (!await backupHelp.evaluate(node => node.closest('details').open)) await backupHelp.tap();
    const settingsText = await page.locator('#settings-page').innerText();
    const versionName = (await fs.readFile(path.join(__dirname, '..', 'android', 'version.properties'), 'utf8')).match(/^\s*versionName=(.+?)\s*$/m)[1];
    assert.ok(settingsText.includes(`Android ${versionName}`), 'settings must show the build version');
    assert.equal(settingsText.includes('__ANDROID_VERSION__'), false);
    assert.ok(settingsText.includes('Windows 版目前只提供导出入口'), 'backup copy must state Windows only exports');
    // Dark editor placeholder/concrete element contrast and a review screenshot.
    await page.locator('#color-mode button[value="dark"]').tap();
    await page.locator('#theme-palette').getByRole('button', { name: '浅绿', exact: true }).tap();
    await page.locator('[data-page="calendar"]').tap();
    await page.locator('#add-event').tap();
    await page.waitForTimeout(200);
    for (const selector of ['#record-notes', '#event-location']) {
      const result = await elementContrast(page, selector, '::placeholder');
      assert.ok(result.ratio >= 4.5, `dark placeholder ${selector} contrast ${result.ratio}`);
    }
    await page.screenshot({ path: path.join(out, 'android-parity-dark-editor.png') });
    await page.locator('#close-editor').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    for (const selector of ['#day-calendar .day-cell-lunar', '.event-card.is-ended .record-title']) {
      const result = await elementContrast(page, selector);
      assert.ok(result.ratio >= 4.5, `dark state ${selector} contrast ${result.ratio}`);
    }
    await page.locator('[data-page="tasks"]').tap();
    const completedContrast = await elementContrast(page, '.task-card.completed .record-title');
    assert.ok(completedContrast.ratio >= 4.5, `dark completed task contrast ${completedContrast.ratio}`);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log('Android UI parity passed: theme surfaces, day/week/year/plan views, task rules, editing, categories, lunar dates, clipboard, countdowns and responsive layouts.');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
