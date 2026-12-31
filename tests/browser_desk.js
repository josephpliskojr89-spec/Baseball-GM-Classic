'use strict';

// One isolated club for Home, Inbox, the scouting preview and a live pick.
module.exports = async function desk(browser, url, check) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const main = page.locator('#mainView');
  const button = name => page.getByRole('button', { name, exact: true });
  const row = main.locator('.draft-board .roster-row');
  const mail = page.locator('.wire-row');
  const visible = locator => locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight &&
      el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  try {
    await page.goto(url);
    await page.click('#btnNewGame');
    await page.locator('.team-pick').nth(7).click();
    await page.waitForSelector('#app:not(.hidden)');
    await page.waitForSelector('.toast', { state: 'hidden' });
    page.setDefaultTimeout(6000);
    const openSeason = async () => {
      await page.click('#btnMenu');
      await page.getByRole('button', { name: 'Simulation', exact: true }).click();
      await button('Simulate Season…').click();
    };
    const date = await page.innerText('#hdrDate');
    check(!await main.getByRole('button', { name: /Season/ }).count(), 'season simulation stays off Home');
    await openSeason();
    await button('Cancel').click();
    check(await button('Simulate Season…').isVisible(), 'cancel leaves the user in Menu');
    await page.click('.nav-btn[data-tab="home"]');
    check(await page.innerText('#hdrDate') === date && await visible(button('Sim 7 Days')),
      'canceling the season run leaves the calendar and controls intact');
    // Exercise the UI dispatch without advancing a random number of days.
    await page.evaluate(() => {
      window.calls = [];
      window.realSim = {};
      for (const key of ['simToNextEvent', 'simToEndOfMonth', 'simToSeasonEnd']) {
        realSim[key] = BBGM_MAIN[key];
        BBGM_MAIN[key] = () => calls.push(key);
      }
    });
    await button('Sim 7 Days').click();
    await button('Month End').click();
    await openSeason();
    check(await page.evaluate(() => calls.join() === 'simToNextEvent,simToEndOfMonth'),
      'week and month route directly and season waits for confirmation');
    await button('Simulate Season').click();
    await page.waitForFunction(() => calls.length === 3);
    check(await page.evaluate(() => calls[2] === 'simToSeasonEnd' && !document.body.classList.contains('scroll-locked')),
      'confirmed season run dispatches with the dialog closed');
    await page.evaluate(() => {
      Object.assign(BBGM_MAIN, realSim);
      const s = BBGM_STATE.get();
      s.inbox = [];
      for (let i = 1; i <= 60; i++) {
        BBGM_INBOX.push(s, { from: 'Front Office', subject: 'Report ' + i, body: 'Letter ' + i,
          action: i % 2 ? { type: 'navigate', tab: 'team', opts: { tab: 'roster' } } : null }).read = i < 44;
      }
      BBGM_MAIN.refresh();
    });
    await main.locator('.desk-letter').click();
    check(await page.innerText('.wire-body') === 'Letter 60', 'Home opens the newest unread letter');
    await button('Close').click();
    check((await main.innerText()).includes('Report 59'), 'Home advances to the next unread letter');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.click('#btnInbox');
    check(await visible(button('Mark All Read')) && await visible(button('Close')) && await mail.count() === 8,
      'full inbox keeps controls in reach on a small phone');
    await page.getByLabel('Message range').selectOption('7');
    check((await mail.last().innerText()).includes('Report 1'), 'oldest letter remains reachable');
    await button('Unread (16)').click();
    await button('Next').click();
    await mail.first().click();
    await button('Back to Inbox').click();
    await button('Unread (15)').waitFor();
    check(await page.getByLabel('Message range').inputValue() === '1' && await mail.count() === 7,
      'Back to Inbox retains the unread filter and page after reading');
    await button('With actions').click();
    await mail.first().click();
    await button('Take a Look').click();
    await main.locator('.roster-tools').waitFor();
    check(await main.locator('.compact-roster .roster-row').count() === 26, 'letter actions still navigate to their target');
    await page.click('.nav-btn[data-tab="home"]');
    await page.click('#btnInbox');
    await button('Mark All Read').click();
    check(await main.locator('.desk-letter').count() === 0 && await page.locator('#inboxBadge').isHidden(),
      'marking all read clears the preview and header badge');

    await page.evaluate(() => {
      const s = BBGM_STATE.get();
      s.meta.currentDate = { year: 2026, month: 5, day: 1 };
      BBGM_DRAFT.ensureClass(s, s.meta.currentDate);
      BBGM_MAIN.navigate('draft', { tab: 'board' });
    });
    const range = page.getByLabel('Prospect range');
    await range.selectOption('34');
    check(await row.last().locator('.pos-badge').innerText() === '350', 'all 350 draft ranks remain reachable');
    await row.last().click();
    await page.getByRole('button', { name: /Add to Board/ }).click();
    check(await range.inputValue() === '34' && (await row.last().innerText()).includes('★'),
      'adding a scouting target retains the preview page');
    await page.getByLabel('All positions').selectOption('SP');
    await page.getByLabel('All schools').selectOption('HS');
    const expected = await page.evaluate(() => {
      const d = BBGM_STATE.get().draft;
      return d.board.map(id => d.prospects[id]).filter(p =>
        p.primaryPosition === 'SP' && p.background === 'HS').slice(0, 10).map(p => p.name);
    });
    const actual = await row.locator('.player-row-name').allTextContents();
    check(actual.length === expected.length && expected.every((name, i) => actual[i].includes(name)) &&
      (!await range.count() || await range.inputValue() === '0'), 'draft filters reset the page before slicing');
    await page.getByLabel('All positions').selectOption('ALL');
    await page.getByLabel('All schools').selectOption('ALL');
    await page.setViewportSize({ width: 390, height: 844 });
    // Run each real sim from the day before a mandatory stop. Restore
    // the same fixture each time so injuries never leak into the next run.
    await page.evaluate(() => { window.previewFixture = JSON.stringify(BBGM_STATE.get()); });
    for (const label of ['Sim 7 Days', 'Month End', 'Season…']) {
      await page.evaluate(() => {
        const s = JSON.parse(previewFixture);
        s.meta.currentDate = { year: 2026, month: 6, day: 29 };
        BBGM_STATE.set(s);
        BBGM_MAIN.navigate('home');
      });
      if (label === 'Season…') {
        await openSeason();
        await button('Simulate Season').click();
      } else await button(label).click();
      await page.waitForFunction(() => BBGM_STATE.get().meta.currentDate.day !== 29 &&
        !document.getElementById('btnAdvance').disabled);
      check(await page.evaluate(() => {
        const s = BBGM_STATE.get();
        return BBGM_DRAFT.draftDayPending(s, s.meta.currentDate) &&
          !document.querySelector('.modal-title')?.textContent.includes('Simulation Error');
      }), label + ' respects the June 30 draft stop');
      await page.evaluate(() => BBGM_UI.closeModal());
    }
    await page.evaluate(() => {
      const s = JSON.parse(previewFixture);
      s.meta.currentDate = { year: 2026, month: 6, day: 30 };
      BBGM_STATE.set(s);
      BBGM_MAIN.navigate('home');
    });
    check(!await button('Sim 7 Days').count() && /Draft/.test(await page.innerText('#btnAdvance')),
      'draft-day gate takes priority over multi-day controls');
    await page.click('#btnAdvance');
    await page.locator('.modal').getByText('Go to the Draft Hub').click();
    await button('Begin the Draft').click();
    if (await button('Sim to My Pick ▶▶').isVisible()) await button('Sim to My Pick ▶▶').click();
    check(await visible(row.first()) && await row.count() === 10, 'on-clock board starts in the viewport');
    const target = await row.first().locator('.player-row-name').innerText();
    await row.first().click();
    await page.getByRole('button', { name: /^Draft #/ }).click();
    await button('Your Picks (1)').click();
    const picked = await page.evaluate(() => BBGM_STATE.get().draft.picks.at(-1).name);
    check(target.includes(picked) && (await main.innerText()).includes(picked),
      'user selection appears in Your Picks');
    await button('Sim to My Pick ▶▶').click();
    check(await visible(row.first()) && await page.evaluate(() => BBGM_DRAFT.isUserOnClock(BBGM_STATE.get())),
      'second round puts available players above the tracker');
    await button('Live Tracker').click();
    check(await main.locator('.news-item').count() === 10, 'live tracker retains the ten latest picks');
    await button('Available').click();
    check(await row.count() === 10, 'returning to Available restores the board');

    // Force the same call-up that can randomly interrupt Opening Day.
    await page.evaluate(() => {
      const s = BBGM_STATE.get(), t = BBGM_STATE.userTeam();
      const p = t.roster.map(id => s.players[id]).find(q => q.primaryPosition === 'RP');
      BBGM_ROSTER.placeOnILWithMove(s, t, p, { skipCallUp: true });
      s.pendingDecisions = [{ kind: 'il-callup', playerId: p.id }];
      BBGM_MAIN.navigate('home');
    });
    await page.click('#btnAdvance');
    await require('./browser_sim_dialogs')(page);
    check(await page.evaluate(() => !BBGM_STATE.get().pendingDecisions.length &&
      BBGM_STATE.userTeam().roster.length === 26), 'display capitalization does not block IL call-up handling');
    check(!errors.length, 'desk flows finish without page errors ' + errors.join(', '));
  } finally {
    await page.close();
  }
};
