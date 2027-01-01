const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MobileRepository } = require('../mobile/repository.cjs');
const { createMobileServer } = require('./mobile-server.cjs');
const { tapAppMenuItem, selectCalendarView } = require('./mobile-ui-helpers.cjs');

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
  for (let index = 0; index < 12; index++) {
    const start = 6 + index;
    await repo.mutate('events', {
      type: 'create', title: `全屏检查日程 ${index + 1}`, date: today,
      categoryId: index % 2 ? 'personal' : 'work', important: index === 2,
      allDay: false, startTime: `${String(start).padStart(2, '0')}:00`,
      endTime: `${String(start).padStart(2, '0')}:30`, location: `地点 ${index + 1}`,
    });
  }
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
    if (current === target) {
      await page.waitForTimeout(320);
      return;
    }
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(320);
  }
  assert.fail(`could not reach level ${target}`);
}

async function gotoDate(page, date) {
  await tapAppMenuItem(page, '#calendar-view-menu');
  await page.locator('#calendar-view-menu-list [data-calendar-view="year"]').tap();
  await page.locator('#year-date-input').evaluate((input, value) => {
    input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, date);
  await selectCalendarView(page, 'day');
  await page.waitForTimeout(380);
}

function closeTo(actual, expected, tolerance, label) {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} ± ${tolerance}, received ${actual}`);
}

async function geometry(page) {
  return page.evaluate(() => {
    const rect = node => node.getBoundingClientRect().toJSON();
    const host = document.querySelector('#mobile-day-view');
    const calendar = document.querySelector('#day-calendar');
    const clip = calendar.querySelector('.day-cal-clip');
    const viewport = calendar.querySelector('.day-cal-viewport');
    const track = calendar.querySelector('.day-cal-track');
    const handle = calendar.querySelector('.day-cal-handle');
    const panel = document.querySelector('#day-panel');
    const rows = [...calendar.querySelectorAll('.day-cal-week')];
    return {
      level: Number(calendar.dataset.level),
      visualLevel: Number(calendar.dataset.visualLevel),
      rows: rows.length,
      host: rect(host),
      calendar: rect(calendar),
      clip: rect(clip),
      viewport: { ...rect(viewport), clientHeight: viewport.clientHeight, scrollHeight: viewport.scrollHeight,
        scrollTop: viewport.scrollTop, overflowY: getComputedStyle(viewport).overflowY },
      track: rect(track),
      handle: rect(handle),
      navTop: document.querySelector('.bottom-nav').getBoundingClientRect().top,
      rowHeights: rows.map(row => rect(row).height),
      lastRowBottom: rect(rows.at(-1)).bottom,
      hostFullscreen: host.classList.contains('is-month-fullscreen'),
      hostGap: getComputedStyle(host).gap,
      panel: {
        ...rect(panel), visibility: getComputedStyle(panel).visibility,
        position: getComputedStyle(panel).position, inert: panel.inert,
        ariaHidden: panel.getAttribute('aria-hidden'),
        inline: { left: panel.style.left, width: panel.style.width, height: panel.style.height,
          flex: panel.style.flex, visibility: panel.style.visibility, pointerEvents: panel.style.pointerEvents },
      },
      activeClass: document.activeElement?.className || '',
      panelCount: document.querySelectorAll('#day-panel').length,
    };
  });
}

async function assertFullscreen(page, { filled = true } = {}) {
  const value = await geometry(page);
  assert.equal(value.level, 2);
  assert.equal(value.hostFullscreen, true);
  assert.equal(value.hostGap, '0px');
  assert.equal(value.panel.visibility, 'hidden');
  assert.equal(value.panel.inert, true);
  assert.equal(value.panel.ariaHidden, 'true');
  assert.equal(value.panel.position, 'absolute');
  assert.ok(value.panel.top >= value.host.bottom - 1, 'agenda starts beyond the host bottom');
  assert.ok(value.panel.height > 0, 'offscreen agenda keeps measurable cached height');
  closeTo(value.calendar.top, value.host.top, 1, 'fullscreen calendar top');
  closeTo(value.calendar.bottom, value.host.bottom, 1, 'fullscreen calendar bottom');
  assert.ok(value.handle.bottom <= value.navTop + 1, 'collapse handle remains above bottom navigation');
  assert.ok(value.handle.height >= 44, 'collapse handle keeps a 44px target');
  assert.equal(value.panelCount, 1);
  if (filled) {
    closeTo(value.track.height, value.viewport.height, 1, 'month track fills viewport');
    closeTo(value.lastRowBottom, value.clip.bottom, 1, 'last visible week reaches the grid bottom');
    assert.ok(value.rowHeights.every(height => Math.abs(height - value.rowHeights[0]) < 0.1),
      'all actual month weeks share one fractional row height');
  }
  return value;
}

async function dragPath(page, points, pointerId, { release = true } = {}) {
  const origin = await page.locator('.day-cal-handle').evaluate(node => {
    const box = node.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  await page.evaluate(({ origin, pointerId }) => {
    const target = document.querySelector('.day-cal-handle');
    const base = { pointerId, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1,
      bubbles: true, cancelable: true, composed: true };
    target.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: origin.x, clientY: origin.y }));
    window.__fullscreenGesture = { target, base, origin };
  }, { origin, pointerId });
  const frames = [];
  for (const position of points) {
    await page.evaluate(async position => {
      const { target, base, origin } = window.__fullscreenGesture;
      target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: origin.x, clientY: origin.y + position }));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, position);
    frames.push(await page.evaluate(position => {
      const calendar = document.querySelector('#day-calendar');
      const clip = calendar.querySelector('.day-cal-clip');
      const viewport = calendar.querySelector('.day-cal-viewport');
      const panel = document.querySelector('#day-panel');
      return {
        position,
        height: viewport.getBoundingClientRect().bottom - clip.getBoundingClientRect().top,
        panelTop: panel.getBoundingClientRect().top,
        panelWidth: panel.getBoundingClientRect().width,
        hostBottom: document.querySelector('#mobile-day-view').getBoundingClientRect().bottom,
        markers: Number(getComputedStyle(calendar.querySelector('.day-cal-week-markers')).opacity),
        panelInert: panel.inert,
        hostFullscreen: document.querySelector('#mobile-day-view').classList.contains('is-month-fullscreen'),
      };
    }, position));
  }
  if (release) {
    await page.evaluate(position => {
      const { target, base, origin } = window.__fullscreenGesture;
      target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: origin.x, clientY: origin.y + position, buttons: 0 }));
      delete window.__fullscreenGesture;
    }, points.at(-1));
    await page.waitForTimeout(340);
  }
  return frames;
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const out = path.join(root, 'test-results', 'day-view');
  await fs.mkdir(out, { recursive: true });
  const { data } = await seed();
  const server = createMobileServer({ directory: path.join(root, 'mobile', '.preview') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const report = { environment: 'Headless Microsoft Edge touch emulation; not an Android device', months: {}, short: {} };
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({
      viewport: { width: 393, height: 852 }, deviceScaleFactor: 1,
      isMobile: true, hasTouch: true, colorScheme: 'light',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForTimeout(250);
    await seedPage(page, data);
    await selectCalendarView(page, 'day');
    await page.waitForTimeout(380);
    await setLevel(page, 1);

    // Move focus out of the agenda before the stable fullscreen state makes it inert.
    await page.locator('#agenda .record-body').first().focus();
    await page.locator('.day-cal-handle').evaluate(node => node.click());
    await page.waitForTimeout(360);
    const standard = await assertFullscreen(page);
    assert.ok(standard.activeClass.includes('day-cal-handle'), 'focused agenda transfers focus to the handle');
    report.standard = { hostHeight: standard.host.height, gridHeight: standard.viewport.height,
      rows: standard.rows, rowHeight: standard.rowHeights[0] };
    await page.screenshot({ path: path.join(out, 'day-view-fullscreen-month.png') });
    console.log(`✓ 393×852 全屏：宿主 ${standard.host.height.toFixed(2)}px，网格 ${standard.viewport.height.toFixed(2)}px，日程隐藏且不可聚焦`);

    for (const [date, rows] of [['2021-02-03', 4], ['2026-12-24', 5], ['2026-08-18', 6]]) {
      await gotoDate(page, date);
      const value = await assertFullscreen(page);
      assert.equal(value.rows, rows);
      report.months[date.slice(0, 7)] = { rows: value.rows, gridHeight: value.viewport.height,
        rowHeight: value.rowHeights[0], trackHeight: value.track.height };
      console.log(`✓ ${date.slice(0, 7)}：${rows} 行，行高 ${value.rowHeights[0].toFixed(3)}px，末行完整`);
    }

    // One held pointer crosses both intervals, returns through occupancy, and
    // exactly retraces geometry before settling back at the original week.
    await setLevel(page, 0);
    const forward = await dragPath(page, [160, 360, 720, 360, 160, 0], 301);
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0);
    const reached = forward.find(frame => frame.position === 720);
    assert.equal(reached.markers, 1);
    assert.equal(reached.panelInert, false, 'agenda is not aria-hidden midway through a reverse-capable gesture');
    assert.ok(reached.panelTop >= reached.hostBottom - 1,
      'agenda reaches the host bottom and only rubber-band overshoot travels beyond it');
    closeTo(forward[1].height, forward[3].height, 0.05, 'continuous reversal grid height');
    closeTo(forward[1].panelTop, forward[3].panelTop, 0.05, 'continuous reversal agenda position');
    await setLevel(page, 2);
    const reverse = await dragPath(page, [-160, -360, -720], 302);
    assert.ok(reverse.some(frame => frame.panelInert === false), 'reverse preparation restores agenda interaction');
    assert.equal(Number(await page.locator('#day-calendar').getAttribute('data-level')), 0);
    assert.equal(await page.locator('#mobile-day-view').evaluate(node => node.classList.contains('is-month-fullscreen')), false);
    console.log('✓ 同一按住路径 0→1→2→1→0 与稳定第三阶段 2→1→0 连续回拉');

    // The existing two-column agenda and its date-keyed native scroll survive.
    await tapAppMenuItem(page, '#go-today');
    await setLevel(page, 1);
    const beforeScroll = await page.locator('#day-content-scroll').evaluate(node => {
      node.scrollTop = Math.min(160, node.scrollHeight - node.clientHeight);
      return { top: node.scrollTop, columns: getComputedStyle(node.querySelector('.record-body')).gridTemplateColumns };
    });
    assert.ok(beforeScroll.top > 0);
    assert.equal(beforeScroll.columns.split(' ').length, 2);
    const selected = await page.locator('#day-calendar .day-cell.is-selected').getAttribute('data-date');
    await setLevel(page, 2);
    await setLevel(page, 1);
    const restored = await page.locator('#day-content-scroll').evaluate(node => node.scrollTop);
    closeTo(restored, beforeScroll.top, 2, 'agenda scroll restoration');
    assert.equal(await page.locator('#day-calendar .day-cell.is-selected').getAttribute('data-date'), selected);
    assert.equal(await page.locator('#agenda .important-mark').count(), 1);
    assert.equal(await page.locator('#agenda .event-ended-label, #agenda .event-ongoing-label').count(), 0);
    await page.locator('#agenda .record-body').first().tap();
    await page.locator('#editor').waitFor({ state: 'visible' });
    await page.locator('#close-editor').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    console.log(`✓ 收起恢复：滚动 ${beforeScroll.top.toFixed(1)}px → ${restored.toFixed(1)}px，双栏样式和编辑入口有效`);

    // Short landscape plus enlarged text keeps the handle/nav usable and only
    // the date viewport scrolls to reveal the final row.
    await page.setViewportSize({ width: 740, height: 360 });
    await setLevel(page, 2);
    const short = await assertFullscreen(page, { filled: false });
    assert.equal(short.viewport.overflowY, 'auto');
    assert.ok(short.viewport.scrollHeight > short.viewport.clientHeight + 1);
    const shortVisible = await page.evaluate(() => {
      const viewport = document.querySelector('.day-cal-viewport');
      viewport.scrollTop = viewport.scrollHeight;
      const last = document.querySelector('.day-cal-week:last-child').getBoundingClientRect();
      const box = viewport.getBoundingClientRect();
      return last.bottom <= box.bottom + 1 && last.bottom >= box.top;
    });
    assert.equal(shortVisible, true);
    closeTo(short.panel.width, short.host.width, 1, 'fullscreen resize updates offscreen agenda width');
    const resizedReverse = await dragPath(page, [-12], 303, { release: false });
    closeTo(resizedReverse[0].panelWidth, short.host.width, 1, 'reverse animation uses resized agenda width');
    await page.evaluate(() => {
      const { target, base, origin } = window.__fullscreenGesture;
      target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: origin.x, clientY: origin.y - 12, buttons: 0 }));
      delete window.__fullscreenGesture;
    });
    await page.waitForTimeout(340);
    await assertFullscreen(page, { filled: false });
    report.short.normal = { gridHeight: short.viewport.height, scrollHeight: short.viewport.scrollHeight,
      rowHeight: short.rowHeights[0], handleBottom: short.handle.bottom, navTop: short.navTop,
      agendaWidth: short.panel.width, hostWidth: short.host.width };
    await page.evaluate(() => {
      const calendar = document.querySelector('#day-calendar');
      calendar.style.setProperty('--day-date-font', '28px');
      calendar.style.setProperty('--day-lunar-font', '18px');
      window.dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(420);
    const large = await assertFullscreen(page, { filled: false });
    assert.ok(large.rowHeights[0] > short.rowHeights[0]);
    assert.ok(large.viewport.scrollHeight > large.viewport.clientHeight + 1);
    report.short.largeText = { gridHeight: large.viewport.height, scrollHeight: large.viewport.scrollHeight,
      rowHeight: large.rowHeights[0], handleBottom: large.handle.bottom, navTop: large.navTop };
    console.log(`✓ 740×360 与大字体：行高 ${large.rowHeights[0].toFixed(1)}px，仅日期区滚动，拖动柄底 ${large.handle.bottom.toFixed(1)} ≤ 导航顶 ${large.navTop.toFixed(1)}`);

    // Extreme heights prioritize the 44px collapse control. The grid and agenda
    // yield instead of placing that control underneath the fixed navigation.
    await page.evaluate(() => {
      const calendar = document.querySelector('#day-calendar');
      calendar.style.removeProperty('--day-date-font');
      calendar.style.removeProperty('--day-lunar-font');
      window.dispatchEvent(new Event('resize'));
    });
    const assertConstrained = async expectedLevel => {
      const value = await geometry(page);
      assert.equal(value.level, expectedLevel);
      assert.equal(value.hostFullscreen, expectedLevel === 2);
      assert.equal(await page.locator('#mobile-day-view').evaluate(node => node.classList.contains('is-height-constrained')), true);
      assert.equal(value.panel.visibility, 'hidden');
      assert.equal(value.panel.inert, true);
      closeTo(value.calendar.bottom, value.host.bottom, 1, 'constrained calendar bottom');
      closeTo(value.handle.bottom, value.host.bottom, 1, 'anchored constrained handle');
      assert.ok(value.handle.height >= 44);
      assert.ok(value.handle.bottom <= value.navTop + 1, 'extreme-height handle stays above navigation');
      const handleHit = await page.locator('.day-cal-handle').evaluate(node => {
        const box = node.getBoundingClientRect();
        return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('.day-cal-handle') === node;
      });
      assert.equal(handleHit, true, 'the complete 44px collapse target remains hittable');
      return value;
    };
    report.extreme = {};
    await page.setViewportSize({ width: 740, height: 160 });
    await page.waitForTimeout(420);
    for (const level of [2, 0, 1, 2]) {
      await setLevel(page, level);
      const value = await assertConstrained(level);
      if (level === 2) report.extreme['740x160'] = { hostHeight: value.host.height, handleBottom: value.handle.bottom, navTop: value.navTop };
    }
    await page.setViewportSize({ width: 740, height: 120 });
    await page.waitForTimeout(420);
    const extreme = await assertConstrained(2);
    report.extreme['740x120'] = { hostHeight: extreme.host.height, handleBottom: extreme.handle.bottom, navTop: extreme.navTop };
    console.log(`✓ 极短屏：160px 三阶段及 120px 全屏均锚定 44px 收起柄，120px 手柄底 ${extreme.handle.bottom.toFixed(1)} ≤ 导航顶 ${extreme.navTop.toFixed(1)}`);

    // Page switches and the 840px boundary remove every stable fullscreen trace.
    await page.evaluate(() => {
      const calendar = document.querySelector('#day-calendar');
      calendar.style.removeProperty('--day-date-font');
      calendar.style.removeProperty('--day-lunar-font');
    });
    await page.setViewportSize({ width: 393, height: 852 });
    await page.waitForTimeout(420);
    await setLevel(page, 2);
    await assertFullscreen(page);
    await page.locator('.bottom-nav [data-page="tasks"]').tap();
    await page.waitForTimeout(220);
    const pageCleanup = await page.evaluate(() => {
      const panel = document.querySelector('#day-panel');
      return { fullscreen: document.querySelector('#mobile-day-view').classList.contains('is-month-fullscreen'),
        inert: panel.inert, aria: panel.getAttribute('aria-hidden'), position: panel.style.position,
        left: panel.style.left, width: panel.style.width, height: panel.style.height,
        visibility: panel.style.visibility, count: document.querySelectorAll('#day-panel').length };
    });
    assert.deepEqual(pageCleanup, { fullscreen: false, inert: false, aria: null, position: '', left: '', width: '', height: '', visibility: '', count: 1 });
    await page.locator('.bottom-nav [data-page="calendar"]').tap();
    await page.waitForTimeout(380);
    const remounted = await assertFullscreen(page);
    assert.ok(remounted.panel.height > 100, 'remount retains real normal agenda height rather than caching flex-shrunk zero');
    await page.setViewportSize({ width: 840, height: 852 });
    await page.waitForTimeout(420);
    const breakpointCleanup = await page.evaluate(() => {
      const panel = document.querySelector('#day-panel');
      return { mobileVisible: Boolean(document.querySelector('#mobile-day-view').offsetParent),
        fullscreen: document.querySelector('#mobile-day-view').classList.contains('is-month-fullscreen'),
        parent: panel.parentElement.className, inert: panel.inert, aria: panel.getAttribute('aria-hidden'),
        position: getComputedStyle(panel).position, inlinePosition: panel.style.position,
        inlineHeight: panel.style.height, agendaVisible: Boolean(document.querySelector('#agenda').offsetParent),
        count: document.querySelectorAll('#day-panel').length };
    });
    assert.equal(breakpointCleanup.mobileVisible, false);
    assert.equal(breakpointCleanup.fullscreen, false);
    assert.ok(breakpointCleanup.parent.includes('calendar-layout'));
    assert.equal(breakpointCleanup.inert, false);
    assert.equal(breakpointCleanup.aria, null);
    assert.notEqual(breakpointCleanup.position, 'absolute');
    assert.equal(breakpointCleanup.inlinePosition, '');
    assert.equal(breakpointCleanup.inlineHeight, '');
    assert.equal(breakpointCleanup.agendaVisible, true);
    assert.equal(breakpointCleanup.count, 1);
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(out, 'day-view-fullscreen-report.json'), JSON.stringify(report, null, 2));
    console.log('✓ 切页与 840px 断点清理全屏类、离屏样式、inert/aria-hidden，日程节点保持唯一');
    console.log(`Fullscreen day-view targeted verification passed. Screenshot: ${path.join(out, 'day-view-fullscreen-month.png')}`);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
