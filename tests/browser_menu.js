'use strict';

module.exports = async function menu(browser, url, check) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const fits = () => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight &&
    document.documentElement.scrollWidth <= innerWidth);
  try {
    await page.goto(url);
    await page.click('#btnNewGame');
    await page.locator('.team-pick').nth(7).click();
    await page.waitForSelector('#app:not(.hidden)');
    await page.waitForSelector('.toast', { state: 'hidden' });
    await page.click('#btnMenu');
    check(await button('Export Save (.json)').isVisible() && await button('Import Save (.json)').isVisible() &&
      !await button('Restore Previous Save').isVisible() && !await button('Simulate Season…').isVisible() &&
      await fits(), 'Menu opens on Save, with no backup or simulation action on a fresh save');
    await button('New Game (erase save)').click();
    await button('Erase & Restart').waitFor();
    await button('Cancel').click();
    check(await page.locator('.menu-club').isVisible(), 'canceling restart keeps the active club');
    await button('Simulation').click();
    const switches = page.getByRole('switch');
    check(await switches.count() === 9 && await fits(), 'all nine simulation stops fit on a phone');
    const weekly = page.getByRole('switch', { name: 'Monday paper' });
    const before = await weekly.getAttribute('aria-checked');
    await weekly.click();
    const after = await weekly.getAttribute('aria-checked');
    const enabled = await page.locator('.stop-row[aria-checked=true]').count();
    check(before !== after && await page.textContent('.stop-heading span') === enabled + ' of 9 on',
      'stop count tracks the switch');
    await page.evaluate(() => BBGM_STATE.saveNow());
    await page.reload();
    await page.click('#btnLoadGame');
    await page.waitForSelector('#app:not(.hidden)');
    await page.click('#btnMenu');
    await button('Simulation').click();
    check(await weekly.getAttribute('aria-checked') === after, 'simulation preference survives reload');
    await button('Guide').click();
    const topics = page.locator('.guide-topic');
    check(await topics.count() === 12 && await fits(), 'all twelve Guide topics fit together');
    for (let i = 0; i < 12; i++) {
      await topics.nth(i).click();
      await page.locator('.guide-copy p').first().waitFor();
      await button('Back to Guide').click();
    }
    check(await topics.first().isVisible(), 'all Guide articles return to the topic list');
    await button('Ledger').click();
    await page.evaluate(() => {
      const s = BBGM_STATE.get();
      const ed = BBGM_PAPER.composeSpecial(s, 'preseason');
      s.paper = { current: ed, specials: [ed] };
      BBGM_MAIN.refresh();
    });
    const issues = page.locator('.ledger-issue');
    check(await issues.count() === 1 && await fits(), 'refresh keeps Ledger open and lists a current special once');
    await issues.first().click();
    await page.locator('.paper-copy').waitFor();
    await button('Fold the Paper').click();
    await page.evaluate(() => {
      const ps = BBGM_STATE.get().paper;
      ps.specials = Array.from({ length: 5 }, (_, i) => ({
        ...ps.current, date: { year: 2026, month: 4, day: i + 1 },
      }));
      ps.current = { ...ps.current, kind: 'weekly' };
      BBGM_MAIN.refresh();
    });
    check(await issues.count() === 6, 'weekly paper leaves all five retained specials accessible');
    await page.setViewportSize({ width: 320, height: 640 });
    for (const name of ['Save', 'Simulation', 'Guide', 'Ledger']) {
      await button(name).click();
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('.menu-view .section-picker button')].every(b =>
          b.getBoundingClientRect().right <= innerWidth)), name + ' fits the narrow Menu width');
    }
    await button('Simulation').click();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await button('Guide').click();
    check(await page.evaluate(() => window.scrollY === 0), 'switching sections starts at the top on a short screen');
    check(!errors.length, 'Menu browser errors: ' + JSON.stringify(errors));
  } finally {
    await page.close();
  }
};
