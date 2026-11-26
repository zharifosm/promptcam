// Tiny static server for local testing.
//   node tests/server.js [port] [--redirect-index] [--base /promptcam]
// --redirect-index mimics hosts that 301-redirect /index.html -> / (Safari SW edge case).
const http = require('http');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const port = Number(args.find((a) => /^\d+$/.test(a)) || 8080);
const redirectIndex = args.includes('--redirect-index');
const baseIdx = args.indexOf('--base');
const base = baseIdx >= 0 ? args[baseIdx + 1].replace(/\/$/, '') : '';
const root = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain' };

let swVersionOverride = null; // test hook: simulate a new deployment
const testMode = args.includes('--test');

const server = http.createServer((req, res) => {
  let url = decodeURIComponent(req.url.split('?')[0]);
  if (testMode && url === '/__version') { swVersionOverride = new URL(req.url, 'http://x').searchParams.get('v'); res.writeHead(200); return res.end('ok'); }
  if (base) {
    if (url === base) { res.writeHead(301, { Location: base + '/' }); return res.end(); }
    if (!url.startsWith(base + '/')) { res.writeHead(404); return res.end('not found'); }
    url = url.slice(base.length);
  }
  if (redirectIndex && url.endsWith('/index.html')) { res.writeHead(301, { Location: base + url.slice(0, -'index.html'.length) }); return res.end(); }
  if (url.endsWith('/')) url += 'index.html';
  const file = path.join(root, url);
  if (!file.startsWith(root) || file.includes(`${path.sep}tests${path.sep}`) || file.includes(`${path.sep}.git`)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
    const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
    if (path.basename(file) === 'sw.js') {
      headers['Service-Worker-Allowed'] = base + '/';
      if (swVersionOverride) data = Buffer.from(data.toString().replace(/const VERSION = '[^']+'/, `const VERSION = '${swVersionOverride}'`));
    }
    res.writeHead(200, headers);
    res.end(data);
  });
});
server.listen(port, () => console.log(`PromptCam on http://localhost:${port}${base}/${redirectIndex ? ' (redirecting /index.html -> /)' : ''}`));
module.exports = server;
