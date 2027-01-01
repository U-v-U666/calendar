const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { MobileRepository } = require('../mobile/repository.cjs');
const model = require('../app/core/sync-model.cjs');
async function main() {
  const root = path.resolve(__dirname, '..');
  const directory = await fs.mkdtemp(path.join(root, '.test-data', 'sync-ui-'));
  const env = { ...process.env, CALENDER_DATA_DIR: directory, CALENDER_TEST_MODE: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: ['.'], cwd: root, env });
  try {
    const page = await app.firstWindow(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#quick-title:not([disabled])').waitFor({ state: 'attached' });
    await page.evaluate(() => { window.__syncEvents = 0; window.calender.onSyncData(() => window.__syncEvents++); });
    // A fake WebDAV server inside this test's isolated main process; no network
    // requests or real credentials are used by this smoke test.
    await app.evaluate(() => {
      globalThis.__davFiles = new Map(); globalThis.__davSerial = 0;
      globalThis.__realNow = Date.now;
      globalThis.fetch = async (url, request) => {
        if (!url.href.startsWith('https://dav.jianguoyun.com/dav/')) throw new Error('Unexpected host');
        const directory = url.pathname.slice(5).replace(/[^/]+$/, '');
        const name = url.pathname.split('/').at(-1), file = __davFiles.get(name);
        if (request.method === 'PROPFIND') return new Response(`<d:multistatus xmlns:d="DAV:">${[...__davFiles].map(([name, data]) => `<d:response><d:href>/dav/${directory}${name}</d:href><d:propstat><d:prop><d:getetag>&quot;${data.etag}&quot;</d:getetag></d:prop></d:propstat></d:response>`).join('')}</d:multistatus>`, { status: 207 });
        if (request.method === 'GET') return file ? new Response(file.body, { status: 200, headers: { etag: `"${file.etag}"` } }) : new Response('', { status: 404 });
        if (request.method === 'PUT') { __davFiles.set(name, { body: request.body, etag: ++__davSerial }); return new Response('', { status: 201, headers: { etag: `"${__davSerial}"` } }); }
        return new Response('', { status: 201 });
      };
    });
    await page.locator('#open-settings').click();
    await page.locator('#cloud-sync-enabled').check();
    await page.locator('#cloud-sync-username').fill('sync-test@example.com');
    await page.locator('#cloud-sync-password').fill('fake-application-password');
    await page.locator('#cloud-sync-save').click();
    await page.waitForFunction(() => document.querySelector('#cloud-sync-status').textContent.startsWith('已同步'));
    assert.equal(await page.locator('#cloud-sync-password').inputValue(), '');
    const settings = JSON.parse(await fs.readFile(path.join(directory, 'webdav-settings.json'), 'utf8'));
    assert.ok(settings.password); assert.notEqual(settings.password, 'fake-application-password');
    const status = await page.evaluate(() => window.calender.syncStatus());
    assert.equal(status.state.config.hasPassword, true); assert.equal(status.state.config.password, undefined);
    await app.evaluate(() => { Date.now = () => __realNow() + 60000; });
    await page.evaluate(() => window.calender.mutate({ type: 'create', title: '电脑自动上传任务' }));
    await app.evaluate(async () => {
      const until = __realNow() + 10000;
      while (__realNow() < until) {
        if ([...__davFiles.values()].some(file => file.body.includes('电脑自动上传任务'))) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('Local edit was not automatically uploaded');
    });
    const raw = await app.evaluate(() => [...__davFiles.values()][0].body);
    let saved = { data: null, revision: 0 };
    const mobile = new MobileRepository({ async read() { return saved; }, async commit({ data }) { saved = { data, revision: saved.revision + 1 }; return { revision: saved.revision }; } });
    await mobile.mergeSync([model.parse(raw)]);
    const task = (await mobile.read()).tasks.tasks[0];
    await mobile.mutate('tasks', { type: 'update', id: task.id, title: '手机传回的任务' });
    const remote = model.wire((await mobile.mergeSync([])).replica);
    await app.evaluate((_electron, remote) => { __davFiles.set(`${remote.deviceId}.json`, { body: JSON.stringify(remote), etag: ++__davSerial }); Date.now = () => __realNow() + 120000; }, remote);
    const downloaded = await page.evaluate(() => window.calender.syncNow());
    assert.equal(downloaded.state?.phase, 'idle', JSON.stringify(downloaded));
    await page.waitForFunction(async () => (await window.calender.read()).tasks.some(task => task.title === '手机传回的任务'));
    await page.locator('[data-page="tasks"]').click();
    await page.getByText('手机传回的任务', { exact: true }).waitFor({ timeout: 5000 }).catch(async error => {
      throw new Error(`${error.message}\nPage errors: ${errors.join('; ')}\nEvents: ${await page.evaluate(() => window.__syncEvents)}\nStatus: ${JSON.stringify(await page.evaluate(() => window.calender.syncStatus()))}\nTask page: ${await page.locator('#tasks-page').innerText()}`);
    });
    await page.locator('#open-settings').click();
    await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
    await page.screenshot({ path: path.join(root, 'test-results', 'webdav-settings-desktop.png') });
    assert.deepEqual(errors, []);
    console.log('Windows sync settings, encrypted credentials, automatic upload and mobile change refresh passed (mock WebDAV).');
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
