async function openAppMenu(page) {
  if (!(await page.locator('#app-more-menu').isVisible())) await page.locator('#app-more-button').tap();
}

async function tapAppMenuItem(page, selector) {
  if (selector === '[data-page="settings"]' && await page.locator('#settings-page').isVisible()) return;
  await openAppMenu(page);
  await page.locator(selector).tap();
  if (selector !== '#calendar-view-menu' && await page.locator('#app-more-menu').isVisible()) {
    await page.locator('#app-more-button').tap();
  }
}

module.exports = { openAppMenu, tapAppMenuItem };
