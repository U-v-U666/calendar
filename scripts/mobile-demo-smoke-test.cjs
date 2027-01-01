const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildMobile } = require('./build-mobile.cjs');
const { createMobileServer } = require('./mobile-server.cjs');
const { tapAppMenuItem } = require('./mobile-ui-helpers.cjs');

async function readSnapshot(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('calender-mobile', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('state').objectStore('state').get('snapshot');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  });
}

(async () => {
  const root = path.resolve(__dirname, '..');
  const out = path.join(root, 'test-results', 'mobile-demo');
  await fs.mkdir(out, { recursive: true });
  await buildMobile({ root });
  const server = createMobileServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
    const errors = [], external = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (!request.url().startsWith(url)) external.push(request.url()); });
    await page.goto(url);
    await page.locator('#content').waitFor({ state: 'visible' });
    await page.locator('#add-event').tap();
    await page.locator('#record-title').fill('我的原有日程');
    await page.locator('#event-all-day').check();
    await page.locator('#save-record').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    const ownData = JSON.parse((await readSnapshot(page)).data);
    assert.equal(ownData.events.events.length, 1, 'samples are never inserted automatically');
    const own = ownData.events.events[0];

    await tapAppMenuItem(page, '[data-page="settings"]');
    if (!await page.locator('#demo-title').evaluate(node => node.closest('details').open)) await page.locator('#demo-title').tap();
    await page.locator('#load-demo-data').tap();
    await page.locator('#mobile-day-header-month').waitFor({ state: 'visible' });
    await page.waitForTimeout(180);
    assert.equal(await page.locator('#day-calendar').getAttribute('data-level'), '0');
    let snapshot = await readSnapshot(page);
    let data = JSON.parse(snapshot.data);
    assert.deepEqual([data.events.events.length, data.tasks.tasks.length, data.countdowns.items.length], [17, 10, 3]);
    assert.deepEqual(data.events.events.find(item => item.id === own.id), own);
    assert.equal(await page.locator('#agenda .event-card').count(), 8, 'today includes examples, the timed task and the original record');
    assert.equal(await page.locator('#day-calendar .day-cal-week:not([inert]) .day-cell-lunar').count(), 7);
    await page.screenshot({ path: path.join(out, 'demo-day-week.png') });
    for (let index = 0; index < 2; index++) {
      await page.locator('.day-cal-handle').tap();
      await page.waitForTimeout(280);
    }
    for (const kind of ['course', 'important', 'personal']) {
      assert.ok(await page.locator(`.day-cal-slot.has-event.kind-${kind}`).count());
    }
    await page.screenshot({ path: path.join(out, 'demo-day-occupancy.png') });

    // The occupancy level parks the agenda offscreen, so collapse once before editing a record.
    await page.locator('.day-cal-handle').tap();
    await page.waitForTimeout(280);
    await page.getByRole('button', { name: '编辑日程：【演示】项目评审', exact: true }).tap();
    await page.locator('#record-title').fill('【演示】项目评审（已修改）');
    await page.locator('#record-notes').fill('我的编辑应在重复载入后保留');
    await page.locator('#save-record').tap();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    const beforeRepeat = await readSnapshot(page);
    await tapAppMenuItem(page, '[data-page="settings"]');
    if (!await page.locator('#demo-title').evaluate(node => node.closest('details').open)) await page.locator('#demo-title').tap();
    await page.locator('#load-demo-data').tap();
    await page.locator('#mobile-day-header-month').waitFor({ state: 'visible' });
    await page.waitForTimeout(120);
    assert.deepEqual(await readSnapshot(page), beforeRepeat, 'duplicate load neither writes nor overwrites edits');
    await page.reload();
    await page.locator('#content').waitFor({ state: 'visible' });
    data = JSON.parse((await readSnapshot(page)).data);
    assert.equal(data.events.events.find(item => item.title === '【演示】项目评审（已修改）').notes, '我的编辑应在重复载入后保留');
    assert.deepEqual(data.events.events.find(item => item.id === own.id), own);

    await page.locator('.bottom-nav [data-page="tasks"]').tap();
    await page.locator('#task-filters [data-filter="undated"]').tap();
    assert.ok((await page.locator('#task-list').innerText()).includes('【演示】尝试一个新的兴趣项目'));
    await page.locator('#task-filters [data-filter="completed"]').tap();
    assert.ok(await page.locator('#task-list .task-card').count() >= 2);
    await page.locator('.bottom-nav [data-page="plan"]').tap();
    assert.ok((await page.locator('#plan-day-list').innerText()).includes('【演示】准备演示资料'));
    await page.setViewportSize({ width: 320, height: 568 });
    await tapAppMenuItem(page, '[data-page="settings"]');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log('Mobile demo passed: explicit load, original data preserved, all marker types, timed plans, task filters, edited examples retained, idempotency, restart and narrow layout.');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
