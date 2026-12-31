'use strict';
// A disposable franchise. No imported files or shared browser storage.
module.exports = async function mobile(browser, url, check) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const main = page.locator('#mainView');
  const rows = main.locator('.roster-row');
  const nav = key => page.click('.nav-btn[data-tab="' + key + '"]');
  const tab = name => main.locator('.tabs .tab').getByText(name, { exact: true }).click();
  const choose = key => main.locator('.section-picker button[data-key="' + key + '"]').click();
  const height = () => page.evaluate(() => document.documentElement.scrollHeight);
  const sticky = async () => {
    await page.evaluate(() => window.scrollTo(0, 650));
    return page.evaluate(() => {
      const header = document.querySelector('.app-header').getBoundingClientRect();
      const tabs = document.querySelector('#mainView > .tabs').getBoundingClientRect();
      return scrollY > 200 && header.top === 0 && Math.abs(tabs.top - header.bottom) < 1;
    });
  };
  try {
    await page.goto(url);
    await page.click('#btnNewGame');
    await page.locator('.team-pick').nth(7).click();
    await page.waitForSelector('#app:not(.hidden)');
    await page.waitForSelector('.toast', { state: 'hidden' });
    check(await main.locator('.standings-row.highlight').count() === 1 && await height() <= 900,
      'Opening Day dashboard surfaces division and actions together');
    await choose('recent');
    check(await main.getByText('No games played yet.').isVisible(), 'recent games remain reachable');
    await page.evaluate(() => {
      const s = BBGM_STATE.get();
      s.news = [{ date: s.meta.currentDate, body: 'Test headline' }];
      BBGM_MAIN.refresh();
    });
    await choose('news');
    check(await main.getByText('Test headline').isVisible(), 'news remains reachable');
    await nav('team');
    check(await rows.count() === 26 && await height() < 2000, 'compact roster keeps all 26 players');
    await main.locator('summary').click();
    check(await main.getByText('Payroll', { exact: true }).isVisible(), 'summary opens above the roster');
    await main.locator('summary').click();
    await main.locator('.roster-tools button').click();
    check(await main.locator('.player-row-strip:visible').count() === 26, 'full ratings available in one tap');
    check(await sticky(), 'team tabs stay directly below the scorebug');
    await tab('Lineup');
    check(await page.evaluate(() => scrollY === 0) && await rows.count() === 9, 'switching tabs opens at the first batter');
    await choose('lineupLH');
    const leadoff = await page.evaluate(() =>
      BBGM_STATE.get().players[BBGM_STATE.userTeam().lineupLH[0].playerId].name);
    check(await rows.count() === 9 && (await rows.first().innerText()).includes(leadoff),
      'left-handed matchup shows the correct batting order');
    await tab('Pitching');
    const rotation = await rows.count();
    await choose('relief');
    const relief = await rows.count();
    check(rotation === 5 && relief === await page.evaluate(() => BBGM_STATE.userTeam().bullpen.length + 1),
      'rotation, closer and bullpen remain reachable');
    await tab('Minors');
    const levels = await main.locator('.section-picker button').evaluateAll(bs => bs.map(b => b.dataset.key));
    let total = 0;
    for (const key of levels) {
      await choose(key);
      total += await rows.count();
    }
    check(levels.length > 1 && total === await page.evaluate(() => BBGM_STATE.userTeam().minors.length),
      'farm level lists cover the organization');
    await nav('home');
    await main.getByText('View Roster').click();
    check(await rows.count() === 26, 'Home opens roster after browsing minors');
    await nav('league');
    await tab('Scores');
    await nav('home');
    await main.getByText('Standings', { exact: true }).click();
    check(await main.locator('.standings-card').count() === 1 && await height() === 844,
      'Home opens division standings on one screen');
    await choose('west');
    check(await main.locator('.standings-card').count() === 3, 'league view shows three divisions');
    await choose('all');
    check(await main.locator('.standings-row:not(.head)').count() === 30 && await sticky(),
      'full standings retain 30 clubs and sticky navigation');
    await nav('draft');
    await tab('Top 100');
    await choose('80');
    check(await rows.first().locator('.pos-badge').innerText() === '81', 'rank ranges preserve national ranking');
    await choose('mine');
    check(await rows.count() === await page.evaluate(() => BBGM_SCOUT.prospectRankings(BBGM_STATE.get())
      .filter(e => e.teamId === BBGM_STATE.userTeam().id).length), 'club filter finds every ranked prospect');
    await choose('all');
    check(await rows.count() === 100, 'full Top 100 remains available');
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 844 });
      let fits = await page.evaluate(() => {
        const date = document.getElementById('hdrDate');
        return date.clientWidth >= date.scrollWidth;
      });
      for (const key of ['home', 'team', 'league', 'gm', 'players', 'draft']) {
        await nav(key);
        fits = fits && await main.evaluate(el => el.scrollWidth <= el.clientWidth &&
          [...el.querySelectorAll('.tabs button,.section-picker button,.standings-row,.team-strip,.home-actions button')]
            .every(b => b.scrollWidth <= b.clientWidth + 1));
      }
      check(fits, 'navigation and tables fit at ' + width + 'px');
    }
    check(!errors.length, 'mobile flows have no uncaught errors ' + errors.join(', '));
  } finally {
    await page.close();
  }
};
