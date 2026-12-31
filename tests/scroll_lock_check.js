'use strict';
const { startBrowser } = require('./browser_runtime');
(async () => {
  const { browser, server, port } = await startBrowser();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/`); await page.waitForSelector('#btnNewGame'); await page.click('#btnNewGame');
  await page.waitForSelector('.team-pick', { timeout: 120000 }); await page.locator('.team-pick').nth(7).click();
  await page.waitForSelector('#app:not(.hidden)'); await page.waitForTimeout(400);
  await page.click('.nav-btn[data-tab="team"]'); await page.waitForTimeout(300);
  await page.evaluate(() => window.scrollTo(0, 700)); await page.waitForTimeout(200);
  // Playwright may scroll a generated row into view before the click.
  // The app must restore the offset at which the card actually opened.
  const requested = await page.evaluate(() => {
    document.addEventListener('click', () => { window.cardOffset = window.scrollY; }, { capture: true, once: true });
    return window.scrollY;
  });
  await page.locator('#mainView .roster-row').nth(6).click(); await page.waitForTimeout(400);
  const y0 = await page.evaluate(() => window.cardOffset);
  const locked = await page.evaluate(() => document.body.classList.contains('scroll-locked'));
  // try to scroll the page while the card is open (wheel + touch drag on the veil)
  await page.mouse.wheel(0, 600); await page.waitForTimeout(200);
  const yDuring = await page.evaluate(() => window.scrollY);
  // modal body scrolls internally
  const inner = await page.evaluate(() => { const b = document.querySelector('.modal-full .modal-body'); b.scrollTop = 500; return b.scrollTop; });
  await page.evaluate(() => window.BBGM_UI.closeModal()); await page.waitForTimeout(200);
  const yAfter = await page.evaluate(() => window.scrollY);
  const unlocked = await page.evaluate(() => !document.body.classList.contains('scroll-locked') && document.body.style.top === '');
  // tab switch resets to top
  await page.click('.nav-btn[data-tab="league"]'); await page.waitForTimeout(300);
  const yTab = await page.evaluate(() => window.scrollY);
  // progress + modal interplay: lock survives progress hide while modal open
  await page.evaluate(() => { window.BBGM_UI.showModal({ title: 'x', body: 'y', actions: [{ label: 'ok', kind: 'primary' }] }); window.BBGM_UI.showProgress('w'); window.BBGM_UI.hideProgress(); });
  const stillLocked = await page.evaluate(() => document.body.classList.contains('scroll-locked'));
  await page.evaluate(() => window.BBGM_UI.closeModal());
  const finallyUnlocked = await page.evaluate(() => !document.body.classList.contains('scroll-locked'));
  console.log(JSON.stringify({ requested, y0, locked, yDuring, inner, yAfter, unlocked, yTab, stillLocked, finallyUnlocked, errors }));
  if (!locked || yAfter !== y0 || !unlocked || yTab !== 0 || !stillLocked || !finallyUnlocked || errors.length) process.exitCode = 1;
  await browser.close(); server.close();
})();
