const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { createInterface } = require('node:readline');
const path = require('node:path');
const { screen } = require('electron');

function observeTouchpad(window) {
  if (process.platform !== 'win32') return;
  const executable = path.join(__dirname, 'native', 'touchpad-gesture.exe');
  if (!existsSync(executable)) return;
  const buffer = window.getNativeWindowHandle();
  const handle = buffer.length === 8 ? buffer.readBigInt64LE().toString() : String(buffer.readInt32LE());
  const child = spawn(executable, [handle], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const send = event => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('touchpad:phase', event);
  };
  const lines = createInterface({ input: child.stdout });
  let pendingMove = null, scheduled = false;
  const flushMove = () => {
    if (pendingMove) send(pendingMove);
    pendingMove = null;
  };
  lines.on('line', line => {
    const [phase, ...coordinates] = line.split(' ');
    if (phase === 'move') {
      const [dx, dy, pinch] = coordinates.map(Number);
      if (![dx, dy, pinch].every(Number.isFinite)) return;
      pendingMove = { phase, dx, dy, pinch };
      if (!scheduled) {
        scheduled = true;
        setImmediate(() => { scheduled = false; flushMove(); });
      }
      return;
    }
    flushMove();
    if (phase === 'begin' && !window.isDestroyed()) {
      const point = screen.getCursorScreenPoint(), bounds = window.getContentBounds();
      send({ phase, x: point.x - bounds.x, y: point.y - bounds.y });
    } else if (phase === 'release' || phase === 'cancel' || phase === 'abort') send({ phase });
  });
  child.stdin.on('error', () => {});
  const cancel = () => { pendingMove = null; send({ phase: 'cancel' }); };
  child.on('error', cancel);
  child.on('exit', cancel);
  window.on('blur', cancel);
  window.once('closed', () => { lines.close(); child.stdin.end(); });
}

module.exports = { observeTouchpad };
