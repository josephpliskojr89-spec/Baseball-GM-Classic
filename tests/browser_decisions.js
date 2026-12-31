'use strict';

// Isolated generated franchise, including a synthetic deep winter pool.
module.exports = async function decisions(browser, url, check) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const main = page.locator('#mainView');
  const rows = main.locator('.compact-roster .roster-row');
  const button = name => page.getByRole('button', { name, exact: true });
  const fits = locator => locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
      el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  try {
    await page.goto(url);
    await page.click('#btnNewGame');
    await page.locator('.team-pick').nth(7).click();
    await page.waitForSelector('#app:not(.hidden)');
    await page.waitForSelector('.toast', { state: 'hidden' });
    page.setDefaultTimeout(4000);
    await page.evaluate(() => BBGM_UI_PLAYER.show(BBGM_STATE.userTeam().roster[0]));
    const tabs = page.locator('.player-card .tabs');
    await tabs.getByText('Ratings').click();
    check(await page.locator('.player-card .flat-title').first().innerText().then(t => /ratings/i.test(t)),
      'scouted grades have a direct player tab');
    await tabs.getByText('File', { exact: true }).click();
    check(/current deal/i.test(await page.innerText('.player-card')), 'file retains current deal');
    await page.setViewportSize({ width: 320, height: 640 });
    check(await tabs.evaluate(el => [...el.children].every(b => b.scrollWidth <= b.clientWidth + 1))
      && await fits(button('Close')), 'small phone player tabs and actions fit');
    await button('Close').click();
    await page.evaluate(() => {
      const s = BBGM_STATE.get();
      const rival = s.league.teams.find(t => t !== BBGM_STATE.userTeam());
      BBGM_UI_FRONTOFFICE.startTradeFor(s, s.players[rival.roster[0]]);
    });
    const next = button('Next: Your Offer ▶');
    check(await fits(next), 'next step reachable without scrolling through a roster');
    await button('Minors').click();
    const name = await rows.first().locator('.player-row-name').innerText();
    await rows.first().click();
    await button('Selected').click();
    check(await rows.count() === 2 && (await rows.last().innerText()).includes(name),
      'trade preserves major and minor league picks');
    await main.locator('summary').first().click();
    await button('+1').first().click();
    check(await main.locator('details').first().evaluate(d => d.open && d.innerText.includes('$1M')),
      'cash stays open and updated after a step');
    await next.click();
    await rows.first().click();
    await main.getByText(/Deal at a Glance/).click();
    const deal = await main.locator('details[open]').innerText();
    check(deal.includes(name) && deal.includes('$1M cash in') && deal.includes('1 out / 2 in'),
      'review includes both sides and cash');
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    check(await fits(button('Propose Trade')) && await fits(button('Discard')),
      'proposal controls stay above the navigation at the end of a long roster');
    await button('◀ Their Side').click();
    check(await rows.count() === 2, 'returning to the other side keeps the selected group');
    await button('Discard').click();

    const last = await page.evaluate(() => {
      const s = BBGM_STATE.get();
      const team = BBGM_STATE.userTeam();
      team.payrollBase = 500;
      const ids = s.league.teams.filter(t => t !== team).flatMap(t => t.minors).slice(0, 95);
      for (const id of ids) BBGM_FA.releaseToPool(s, s.players[id], 'released');
      s.freeAgents = ids;
      BBGM_FA.buildMarket(s);
      s.meta.offseasonPhase = 'freeAgency';
      s.meta.currentDate = { year: 2026, month: 11, day: 25 };
      BBGM_MAIN.navigate('home');
      return s.players[s.faMarket.entries[94].playerId].name;
    });
    check(await fits(button('Browse Free Agents')) && await fits(button('One Period ▶')),
      'small phone winter actions appear before calendar details');
    await main.getByText('Offseason calendar').click();
    check(await main.getByText(/Awards week/).isVisible(), 'offseason calendar still opens');
    await button('Browse Free Agents').click();
    await main.getByLabel('Player range').selectOption('9');
    check(await rows.count() === 5 && (await rows.last().innerText()).includes(last),
      'winter market exposes player 95 beyond the previous 80-player cutoff');
    await rows.last().click();
    await page.getByRole('button', { name: /Meet ask/ }).click();
    await button('My offers (1)').click();
    check(await rows.count() === 1 && (await rows.first().innerText()).includes(last) &&
      (await main.locator('.offer-line').innerText()).includes('Offered'),
      'standing offers show the submitted player');
    await rows.first().click();
    await button('Withdraw Offer').click();
    check(await rows.count() === 0 && await button('My offers (0)').isVisible(),
      'withdrawal updates the offers view');
    await button('My offers (0)').click();
    const position = await main.locator('.pos-badge').first().innerText();
    await main.getByLabel('Position').selectOption(position);
    check(await main.locator('.pos-badge').evaluateAll((bs, pos) =>
      bs.length > 0 && bs.every(b => b.textContent === pos), position),
      'position selection restricts market results');
    await page.evaluate(() => {
      BBGM_STATE.get().meta.offseasonPhase = null;
      BBGM_MAIN.refresh();
    });
    await main.getByLabel('Position').selectOption('');
    await main.getByLabel('Player range').selectOption('9');
    check(await rows.count() === 5, 'in-season pool also reaches the last page');
    check(!errors.length, 'decision flows have no uncaught errors ' + errors.join(', '));
  } finally {
    await page.close();
  }
};
