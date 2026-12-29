const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');

function createMobileServer({ directory = path.resolve(__dirname, '..', 'mobile', 'dist'), liveReload = false } = {}) {
  let revision = `${Date.now()}-0`;
  const clients = new Set();
  const files = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/theme-boot.js': ['theme-boot.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'], '/icon.png': ['icon.png', 'image/png'] };
  const server = http.createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (liveReload && pathname === '/__preview_events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
      response.write(`data: ${JSON.stringify({ revision })}\n\n`);
      clients.add(response);
      const heartbeat = setInterval(() => response.write(': keep-alive\n\n'), 15000);
      request.on('close', () => { clearInterval(heartbeat); clients.delete(response); });
      return;
    }
    if (liveReload && pathname === '/__preview_reload.js') {
      try {
        const client = await fs.readFile(path.join(__dirname, 'preview-reload.js'));
        response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' }).end(client);
      } catch { response.writeHead(500).end(); }
      return;
    }
    const file = files[pathname];
    if (!file) { response.writeHead(404).end(); return; }
    try {
      let body = await fs.readFile(path.join(directory, file[0]));
      if (liveReload && file[0] === 'index.html') body = body.toString('utf8').replace('</head>', '<script src="/__preview_reload.js" defer></script></head>');
      response.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-store' }).end(body);
    } catch { response.writeHead(500).end('Run pnpm build:mobile first.'); }
  });
  server.publishReload = () => {
    revision = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    for (const client of clients) client.write(`data: ${JSON.stringify({ revision })}\n\n`);
  };
  server.closePreviewClients = () => { for (const client of clients) client.end(); };
  return server;
}
module.exports = { createMobileServer };
