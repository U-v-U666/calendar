async function openAppMenu(page) {
  if (!(await page.locator('#app-more-menu').isVisible())) await page.locator('#app-more-button').tap();
}

async function tapAppMenuItem(page, selector) {
  if (selector === '[data-page="settings"]' && await page.locator('#settings-page').isVisible()) return;
  if (selector === '#go-today' && await page.locator('#go-today-header').isVisible()) {
    await page.locator('#go-today-header').tap();
    return;
  }
  await openAppMenu(page);
  await page.locator(selector).tap();
  const submenu = selector === '#calendar-view-menu' || selector === '#plan-view-menu';
  if (!submenu && await page.locator('#app-more-menu').isVisible()) {
    await page.locator('#app-more-button').tap();
  }
}

async function selectCalendarView(page, view) {
  await tapAppMenuItem(page, '#calendar-view-menu');
  await page.locator(`#calendar-view-menu-list [data-calendar-view="${view}"]`).tap();
}

async function selectPlanView(page, view) {
  await tapAppMenuItem(page, '#plan-view-menu');
  await page.locator(`#plan-view-menu-list [data-plan-view="${view}"]`).tap();
}

async function swipeCalendarPeriod(page, direction) {
  await page.evaluate(direction => {
    const day = document.querySelector('#day-calendar');
    const year = document.querySelector('#year-view');
    const visible = node => node && node.getBoundingClientRect().height > 0;
    const root = visible(day) ? day : visible(year) ? year : document.querySelector('.app-header');
    const target = root === day ? root.querySelector('.day-cal-week:not([inert]) .day-cell') : root;
    const rect = target.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + Math.min(rect.height / 2, 80);
    const dx = direction > 0 ? -100 : 100;
    const base = { pointerId: 71, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true };
    target.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: x, clientY: y }));
    target.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x + dx, clientY: y }));
    target.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x + dx, clientY: y, buttons: 0 }));
  }, direction);
  await page.waitForFunction(() => !document.querySelector('#day-calendar').classList.contains('is-moving'));
}

async function openTaskFilterSheet(page) {
  if (!(await page.locator('#task-filter-dialog').isVisible())) await page.locator('#task-filter-more').click();
  // Sheet entrance animation starts at opacity 0; computed-style probes must wait it out.
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#task-filter-dialog')).opacity === '1');
}

async function closeTaskFilterSheet(page) {
  if (await page.locator('#task-filter-dialog').isVisible()) await page.locator('#close-task-filter').click();
}

module.exports = { openAppMenu, tapAppMenuItem, selectCalendarView, selectPlanView, swipeCalendarPeriod, openTaskFilterSheet, closeTaskFilterSheet };
