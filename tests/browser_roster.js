'use strict';
// Exercise actual decision buttons on a clean generated club.
module.exports = async function roster(browser, url, check) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.goto(url);
    await page.click('#btnNewGame');
    await page.locator('.team-pick').first().click();
    await page.waitForSelector('#app:not(.hidden)');
    const pick = await page.evaluate(() => {
      const s = BBGM_STATE.get(), t = BBGM_STATE.userTeam();
      s.meta.currentDate = { year: 2026, month: 9, day: 10 };
      const [back, p] = t.roster.map(id => s.players[id]).filter(q => q.primaryPosition === 'RP');
      p.rule5 = { year: 2026, fromTeamId: s.league.teams.find(c => c !== t).id };
      p.name = 'Protected Pick';
      p.ilCallUpFor = back.id;
      BBGM_ROSTER.placeOnILWithMove(s, t, back);
      s.pendingDecisions = [{ kind: 'il-return', playerId: back.id }];
      BBGM_MAIN.showPendingDecisions(s);
      return p.id;
    });
    const choices = page.locator('.modal .roster-row');
    check(await choices.count() > 0 && !(await page.innerText('.modal')).includes('Protected Pick'),
      'IL return dialog excludes Rule 5 pick');
    await page.getByRole('button', { name: 'Let the AI Decide' }).click();
    await page.waitForFunction(() => !BBGM_STATE.get().pendingDecisions.length);
    check(await page.evaluate(id => {
      const t = BBGM_STATE.userTeam();
      return t.roster.length === 26 && t.roster.includes(id) && !t.minors.includes(id);
    }, pick), 'delegating the activation keeps the pick active');
    await page.evaluate(id => {
      const s = BBGM_STATE.get(), t = BBGM_STATE.userTeam();
      BBGM_UI_TEAM.confirmRelease(s, t, s.players[id], t.minors.includes(id));
    }, pick);
    const keep = page.getByRole('button', { name: 'Keep Him', exact: true });
    await keep.waitFor();
    check((await page.innerText('.modal')).includes('$50K') && !await page.getByText('Waive Him', { exact: true }).count(),
      'releasing a pick offers return to his original club');
    await keep.click();
    await page.evaluate(() => {
      const s = BBGM_STATE.get(), t = BBGM_STATE.userTeam();
      const p = t.roster.map(id => s.players[id]).find(p => !p.rule5 && p.primaryPosition === 'RP' && p.id !== t.closer);
      p.contract = { years: 1, annualSalary: 5.4 };
      BBGM_UI_TEAM.confirmRelease(s, t, p, false);
    });
    const waiver = await page.innerText('.modal');
    check(/waivers/i.test(waiver) && /payroll/i.test(waiver) && !/you eat/i.test(waiver),
      'in-season waiver dialog keeps the claim window and explains payroll');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    const cut = await page.evaluate(() => {
      const s = BBGM_STATE.get(), t = BBGM_STATE.userTeam();
      s.meta.offseasonPhase = 'freeAgency';
      s.meta.currentDate = { year: 2026, month: 11, day: 15 };
      BBGM_FA.buildMarket(s);
      const p = t.roster.map(id => s.players[id]).find(p => !p.rule5 && p.primaryPosition === 'RP' && p.id !== t.closer);
      p.contract = { years: 1, annualSalary: 5.4 };
      BBGM_MAIN.navigate('team');
      BBGM_UI_PLAYER.show(p.id);
      return { id: p.id, name: p.name, payroll: BBGM_FA.payrollLedger(t, s.players) };
    });
    await page.getByRole('button', { name: /Release \/ Waive/ }).click();
    const release = page.getByRole('button', { name: 'Release Him', exact: true });
    await release.waitFor({ timeout: 4000 });
    const text = await page.innerText('.modal');
    check(text.includes('$5.4') && /payroll/i.test(text) && !/you eat/i.test(text),
      'winter confirmation explains payroll relief');
    await release.click();
    const freed = await page.evaluate(() => {
      const s = BBGM_STATE.get();
      BBGM_MAIN.navigate('gm', { tab: 'freeagents' });
      return BBGM_FA.payrollLedger(BBGM_STATE.userTeam(), s.players);
    });
    check(Math.abs(cut.payroll - freed - 5.4) < 1e-8 &&
      await page.locator('#mainView .roster-row').filter({ hasText: cut.name }).count() === 1,
      'released player appears once on the FA board and payroll falls by the stated amount');
    await page.evaluate(() => {
      const s = BBGM_STATE.get(), t = BBGM_STATE.userTeam();
      BBGM_UI_TEAM.confirmRelease(s, t, s.players[t.minors.find(id => !s.players[id].rule5)], true);
    });
    check((await page.innerText('.modal')).includes('payroll stays the same'),
      'a farm release promises no active payroll savings');
    check(!errors.length, 'roster flows have no uncaught browser errors ' + errors.join(', '));
  } finally { await ctx.close(); }
};
