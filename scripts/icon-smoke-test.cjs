const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

async function main() {
  const root = path.resolve(__dirname, '..');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
  const dataDirectory = path.join(await fs.mkdtemp(path.join(root, '.test-data', 'icon-')), 'data');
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
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.waitForFunction(() => document.getElementById('app-icon').src.startsWith('data:image/png;'));
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.iconUpdates = [];
      const setIcon = window.setIcon;
      window.setIcon = function (image) {
        this.iconUpdates.push(image);
        return setIcon.call(this, image);
      };
      window.showInactive();
    });
    return page;
  };
  const nativeCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].iconUpdates.length);
  const waitForIcon = async (page, before) => {
    await page.waitForFunction(previous => document.getElementById('app-icon').src !== previous, before);
    const png = await page.locator('#app-icon').getAttribute('src');
    let matches = false;
    for (let attempt = 0; attempt < 100 && !matches; attempt++) {
      matches = await app.evaluate(({ BrowserWindow, nativeImage }, source) => {
        const updates = BrowserWindow.getAllWindows()[0].iconUpdates;
        const last = updates.at(-1);
        return Boolean(last && last.getSize().width === 256 &&
          last.toBitmap().equals(nativeImage.createFromDataURL(source).toBitmap()));
      }, png);
      if (!matches) await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(matches, 'the native window receives the same pixels as the titlebar icon');
    return png;
  };
  const pixels = page => page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const context = canvas.getContext('2d');
    context.drawImage(document.getElementById('app-icon'), 0, 0, 256, 256);
    const read = (x, y) => Array.from(context.getImageData(x, y, 1, 1).data);
    return { corner: read(0, 0), paper: read(128, 75), sun: read(128, 120), mark: read(100, 180) };
  });
  try {
    let page = await launch();
    await page.locator('[data-page="settings"]').click();
    const presets = await page.evaluate(() => window.CalenderTheme.THEME_PRESETS);
    const rendered = new Set();
    for (const [name, color] of presets) {
      const before = await page.locator('#app-icon').getAttribute('src');
      await page.locator('#color-mode button[value="light"]').click();
      // Switch away from the initial preset so every iteration exercises IPC.
      if (color === presets[0][1]) {
        await page.evaluate(() => window.CalenderTheme.save('#4070c0'));
        await waitForIcon(page, before);
      }
      const previous = await page.locator('#app-icon').getAttribute('src');
      await page.locator('#theme-palette').getByRole('button', { name, exact: true }).click();
      const png = await waitForIcon(page, previous);
      rendered.add(png);
      const sample = await pixels(page);
      assert.equal(sample.corner[3], 0, 'rounded corners remain transparent');
      assert.equal(sample.sun[3], 255);
      assert.ok(sample.sun[0] > sample.sun[1] && sample.sun[1] > sample.sun[2], 'sun stays warm gold');
      const expected = await page.evaluate(() => window.CalenderTheme.iconPalette(window.CalenderTheme.read()).mark);
      assert.deepEqual(sample.mark.slice(0, 3), [1, 3, 5].map(index => parseInt(expected.slice(index, index + 2), 16)));
      await fs.writeFile(path.join(root, 'test-results', `icon-${color.slice(1)}.png`), Buffer.from(png.split(',')[1], 'base64'));
    }
    assert.equal(rendered.size, presets.length, 'each theme produces a distinct icon');
    console.log('Verified six theme presets and native icon pixels.');

    let previous = await page.locator('#app-icon').getAttribute('src');
    await page.locator('#theme-color').evaluate(input => {
      input.value = '#4070c0';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitForIcon(page, previous);
    const light = await pixels(page);
    previous = await page.locator('#app-icon').getAttribute('src');
    await page.locator('#color-mode button[value="dark"]').click();
    const savedDarkIcon = await waitForIcon(page, previous);
    const dark = await pixels(page);
    assert.deepEqual(dark.sun, light.sun, 'changing mode preserves sun color');
    assert.ok(dark.paper[0] < light.paper[0] && dark.paper[1] < light.paper[1]);

    const beforeRapid = await nativeCount();
    await page.evaluate(() => {
      for (const color of ['#bfadd7', '#ddc3ac', '#4070c0']) window.CalenderTheme.save(color);
    });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(await nativeCount(), beforeRapid + 1, 'rapid color changes are merged');
    assert.equal(await page.locator('#app-icon').getAttribute('src'), savedDarkIcon);
    await page.evaluate(() => window.CalenderTheme.refresh());
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(await nativeCount(), beforeRapid + 1, 'an unchanged theme does not regenerate the icon');

    previous = await page.locator('#app-icon').getAttribute('src');
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.locator('#color-mode button[value="system"]').click();
    await waitForIcon(page, previous);
    previous = await page.locator('#app-icon').getAttribute('src');
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await waitForIcon(page, previous);
    assert.equal(await page.locator('html').getAttribute('data-mode'), 'dark');
    await page.locator('#color-mode button[value="dark"]').click();

    const beforeInvalid = await nativeCount();
    await page.evaluate(() => {
      const tiny = document.createElement('canvas');
      tiny.width = tiny.height = 1;
      for (const payload of [null, {}, 'file:///icon.png', 'data:image/png;base64,AAAA', tiny.toDataURL(), 'x'.repeat(200001)]) {
        window.calender.setIcon(payload);
      }
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(await nativeCount(), beforeInvalid, 'invalid payloads never reach the native icon API');
    console.log('Verified custom colors, dark/system modes and invalid IPC.');

    await app.close();
    page = await launch();
    assert.equal(await page.locator('#app-icon').getAttribute('src'), savedDarkIcon, 'theme icon persists across restart');
    await page.reload();
    await page.waitForFunction(() => document.getElementById('app-icon').src.startsWith('data:image/png;'));
    await waitForIcon(page, '');
    assert.deepEqual(errors, []);
    console.log('PASS: six presets, custom color, native window pixels, transparent corners, dark/system modes, merged updates, invalid IPC and restart persistence.');
  } finally {
    if (app) await app.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
