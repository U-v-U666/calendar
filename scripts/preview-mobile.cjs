const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { createMobileServer } = require('./mobile-server.cjs');
const { buildMobile } = require('./build-mobile.cjs');

async function startPreview({ root = path.resolve(__dirname, '..'), port = Number(process.env.CALENDER_MOBILE_PORT || 4173) } = {}) {
  const directory = await buildMobile({ root, preview: true });
  const server = createMobileServer({ directory, liveReload: true });
  const events = new EventEmitter();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}`;
  let timer, building = false, pending = false, closed = false;
  async function rebuild() {
    if (closed) return;
    if (building) { pending = true; return; }
    building = true;
    try {
      await buildMobile({ root, preview: true });
      if (!closed) { server.publishReload(); events.emit('built'); }
    } catch (error) { console.error('Preview build failed; keeping the current page.', error.message); }
    finally {
      building = false;
      if (pending && !closed) { pending = false; void rebuild(); }
    }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => void rebuild(), 120); };
  const watchers = [
    fs.watch(path.join(root, 'mobile'), { recursive: true }, (_event, filename) => {
      const name = String(filename || '').replaceAll('\\', '/');
      if (name.startsWith('src/') || name === 'repository.cjs') schedule();
    }),
    fs.watch(path.join(root, 'app'), { recursive: true }, (_event, filename) => {
      const name = String(filename || '').replaceAll('\\', '/');
      if (name.startsWith('core/') || name.startsWith('ui/') || ['calendar.js', 'lunar.js', 'holidays.js', 'theme.js', 'categories.cjs', 'task-selectors.js', 'calendar-entries.js', 'assets/icon.png'].includes(name)) schedule();
    }),
  ];
  for (const watcher of watchers) watcher.on('error', error => console.error('Preview watcher:', error.message));
  return {
    url, events,
    async close() {
      closed = true;
      clearTimeout(timer);
      watchers.forEach(watcher => watcher.close());
      server.closePreviewClients();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

module.exports = { startPreview };
if (require.main === module) startPreview().then(preview => {
  console.log(`Mobile preview: ${preview.url}`);
  console.log('Watching mobile UI and shared rules. Saved changes refresh the browser automatically.');
  console.log('Use Edge/Chrome Ctrl+Shift+M in developer tools for a phone viewport. Ctrl+C stops preview.');
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const opener = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process $env:CALENDER_PREVIEW_URL'], {
      env: { ...process.env, CALENDER_PREVIEW_URL: preview.url }, windowsHide: true, stdio: 'ignore',
    });
    opener.on('error', error => console.error(`Open ${preview.url} in your browser. ${error.message}`));
    opener.unref();
  }
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; await preview.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}).catch(error => {
  console.error(error.code === 'EADDRINUSE' ? 'Preview is already running. Open http://127.0.0.1:4173 or use CALENDER_MOBILE_PORT to choose another port.' : error);
  process.exitCode = 1;
});
