// Run on the disposable league used by the recovery walkthrough.
'use strict';
module.exports = async function finance(page, check) {
  await page.evaluate(() => {
    BBGM_UI.closeModal();
    const s = BBGM_STATE.get();
    const team = s.league.teams.find(t => t.id === s.meta.userTeamId);
    team.payrollBase = 500;
    team.tradeCash = null;
    const other = s.league.teams.find(t => t !== team);
    const p = other.minors.map(id => s.players[id]).find(p => BBGM_FA.neverPlayedMLB(p));
    BBGM_FA.releaseToPool(s, p, 'released');
    s.freeAgents = [p.id];
    BBGM_FA.buildMarket(s);
    s.meta.offseasonPhase = 'freeAgency';
    BBGM_MAIN.navigate('gm', { tab: 'freeagents' });
  });
  for (const [years, total] of [[1, 0.74], [2, 1.48], [3, 2.22]]) {
    if (years > 1) await page.evaluate(years => {
      const m = BBGM_STATE.get().faMarket;
      // Earlier winters saved the ask rounded to tenths.
      Object.assign(m.entries[0], { askYears: years, askAAV: 0.74, askTotal: Math.round(7.4 * years) / 10 });
      BBGM_MAIN.refresh();
    }, years);
    const row = page.locator('#mainView .roster-row').first();
    const label = await row.innerText();
    await row.click();
    const button = page.getByRole('button', { name: /Meet ask/ });
    const price = await button.innerText();
    await button.click();
    const offer = await page.evaluate(() => BBGM_STATE.get().faMarket.userOffers[0]);
    check(label.includes('$' + total + 'M') && price.includes('$' + total + 'M') &&
      offer?.years === years && offer.total === total &&
      (await page.locator('.toast').last().innerText()).includes('$' + total + 'M'),
      'Meet ask displays and submits the minimum for ' + years + ' year(s)');
  }
  await page.evaluate(() => {
    const s = BBGM_STATE.get();
    s.meta.currentDate = { year: 2027, month: 1, day: 15 };
    BBGM_INTL.generateClass(s, 2027);
    BBGM_INTL.openWindow(s);
    const i = s.intl;
    Object.assign(i.budgets[s.meta.userTeamId], { pool: 6, spent: 4.7 });
    i.userOffers[i.board[0]] = 4.7;
    BBGM_MAIN.navigate('draft', { tab: 'intl' });
  });
  const budget = () => page.locator('#mainView').innerText();
  check((await budget()).includes('offers out $4.70M'), 'pending international bids reserve money');
  await page.evaluate(() => {
    BBGM_STATE.get().intl.windowStep = 2; // saved before the fix, stale offers present
    BBGM_MAIN.refresh();
  });
  const after = await budget();
  check(after.includes('$1.30M left') && !after.includes('offers out'), 'prior saves ignore resolved international commitments');
};
