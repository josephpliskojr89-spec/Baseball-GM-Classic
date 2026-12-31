'use strict';
const { startBrowser } = require('../browser_runtime');
async function boot() {
  const { browser, server, port } = await startBrowser();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push({ kind: 'pageerror', msg: String(e && e.message || e), stack: String(e && e.stack || '').split('\n').slice(0, 4).join(' / ') }));
  page.on('console', (m) => { if (m.type() === 'error') errors.push({ kind: 'console', msg: m.text().slice(0, 300) }); });
  page.on('dialog', (d) => d.accept());
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForSelector('#btnNewGame', { timeout: 30000 });
  return { server, browser, page, errors, port };
}
async function newGame(page) {
  await page.click('#btnNewGame');
  // "Erase & New" confirm may appear
  try { await page.waitForSelector('.modal', { timeout: 1500 }); const b = page.locator('.modal button', { hasText: 'Erase' }); if (await b.count()) await b.click(); } catch (e) {}
  await page.waitForSelector('.team-pick', { timeout: 120000 });
  await page.locator('.team-pick').first().click();
  await page.waitForSelector('#app:not(.hidden)', { timeout: 30000 });
}
async function waitIdle(page, t = 60000) { await page.waitForFunction(() => !document.getElementById('btnAdvance').disabled && !document.querySelector('#progress:not(.hidden)'), null, { timeout: t }).catch(() => {}); }
async function modalText(page) { const m = page.locator('.modal'); return (await m.count()) ? (await m.first().textContent()).replace(/\s+/g, ' ').slice(0, 300) : null; }
module.exports = { boot, newGame, waitIdle, modalText };
