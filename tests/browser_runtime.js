// All browser tests serve this checkout on an ephemeral loopback port.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function launchOptions() {
  if (process.env.CHROME_BIN) return { executablePath: process.env.CHROME_BIN };
  // Playwright knows its own browser path (including PLAYWRIGHT_BROWSERS_PATH).
  // Retain support for images with a shared, preinstalled Chromium.
  const shared = '/opt/pw-browsers';
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(shared) && !fs.existsSync(chromium.executablePath())) {
    for (const dir of fs.readdirSync(shared).filter(name => name.startsWith('chromium'))) {
      for (const file of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome']) {
        const executablePath = path.join(shared, dir, file);
        if (fs.existsSync(executablePath)) return { executablePath };
      }
    }
  }
  return {};
}

async function startBrowser() {
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const file = path.resolve(ROOT, url === '/' ? 'index.html' : url.slice(1));
    if (!file.startsWith(ROOT + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const browser = await chromium.launch(launchOptions());
    return { server, browser, port: server.address().port };
  } catch (err) {
    server.close();
    throw err;
  }
}

module.exports = { startBrowser };
