// Run inside e2e_smoke's disposable Chromium context, after the walkthrough.
'use strict';
module.exports = async function recovery(page, check) {
  const resume = async () => {
    await page.click('#btnLoadGame');
    await page.waitForSelector('#app:not(.hidden)');
  };
  const restore = async button => {
    await Promise.all([page.waitForEvent('load'), button.click()]);
    await resume();
    return page.evaluate(() => BBGM_STATE.get().meta.marker === 'original');
  };
  await page.evaluate(async () => {
    BBGM_STATE.get().meta.marker = 'original';
    await BBGM_STATE.saveNow();
  });
  await page.reload();
  await resume();
  const results = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('bbgm-classic');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const slot = key => new Promise((resolve, reject) => {
      const req = db.transaction('saves').objectStore('saves').get(key);
      req.onsuccess = () => resolve(JSON.stringify(req.result));
      req.onerror = () => reject(req.error);
    });
    const load = s => BBGM_STATE.importFromFile(new File([JSON.stringify(s)], 'save.json'));
    const s = structuredClone(BBGM_STATE.get());
    s.meta.marker = 'imported';
    // Force the same overlap as a pending debounce or pagehide while
    // IndexedDB is committing, before the live object has been swapped.
    const originalPut = IDBObjectStore.prototype.put;
    let flush;
    try {
      IDBObjectStore.prototype.put = function (value, key) {
        const req = originalPut.call(this, value, key);
        if (key === 'main' && value.meta.marker === 'imported') flush = BBGM_STATE.saveNow();
        return req;
      };
      await load(s);
      await flush;
    } finally {
      IDBObjectStore.prototype.put = originalPut;
    }
    const main = await slot('main'), backup = await slot('backup');
    const valid = !!flush && JSON.parse(main).meta.marker === 'imported' && JSON.parse(backup).meta.marker === 'original';
    const unchanged = async () => main === await slot('main') && backup === await slot('backup');
    const refused = async candidate => {
      try { await load(candidate); return false; } catch { return unchanged(); }
    };
    const malformed = await refused({ ...s, inbox: [null] });
    const get = IDBObjectStore.prototype.get;
    const put = IDBObjectStore.prototype.put;
    let writes = 0;
    IDBObjectStore.prototype.put = function (...args) {
      writes++;
      return put.apply(this, args);
    };
    let fired = false, failedRead;
    try {
      IDBObjectStore.prototype.get = function (key) {
        const req = get.call(this, key);
        if (!fired && key === 'main') { fired = true; this.transaction.abort(); }
        return req;
      };
      failedRead = await refused({ ...s, meta: { ...s.meta, marker: 'unexpected' } });
    } finally {
      IDBObjectStore.prototype.get = get;
      IDBObjectStore.prototype.put = put;
    }
    let failedWrite, aborted = false;
    try {
      IDBObjectStore.prototype.put = function (value, key) {
        const req = put.call(this, value, key);
        if (key === 'main') {
          aborted = true;
          this.transaction.abort();
        }
        return req;
      };
      failedWrite = await refused({ ...s, meta: { ...s.meta, marker: 'aborted' } });
    } finally {
      IDBObjectStore.prototype.put = put;
      db.close();
    }
    return { valid, malformed, failedRead: fired && failedRead && !writes, failedWrite: aborted && failedWrite };
  });
  for (const [name, ok] of Object.entries(results)) check(ok, 'IndexedDB ' + name);
  await page.click('#btnMenu');
  await page.getByRole('button', { name: /Restore (Previous|Pre-Import) Save/ }).click();
  check(await restore(page.getByRole('button', { name: 'Restore', exact: true })), 'Menu restore survives reload');

  for (const stage of ['migration', 'dashboard']) {
    await page.evaluate(async stage => {
      const s = structuredClone(BBGM_STATE.get());
      s.meta.marker = stage;
      if (stage === 'migration') delete s.staff;
      await BBGM_STATE.importFromFile(new File([JSON.stringify(s)], 'startup.json'));
    }, stage);
    await page.reload();
    await page.evaluate(stage => {
      const fail = () => {
        BBGM_STATE.get().meta.marker = 'partial startup';
        throw Error('injected ' + stage);
      };
      if (stage === 'migration') BBGM_STAFF.ensureStaff = fail;
      else BBGM_UI_DASHBOARD.render = fail;
    }, stage);
    await page.click('#btnLoadGame');
    const button = page.getByRole('button', { name: 'Restore Previous Save', exact: true });
    await button.waitFor({ timeout: 30000 });
    const marker = await page.evaluate(async () => {
      // Visibility/pagehide also call saveNow while recovery is showing.
      await BBGM_STATE.saveNow();
      return (await BBGM_STATE.load()).meta.marker;
    });
    check(marker === stage, stage + ' failure blocks partial autosave (stored ' + marker + ')');
    check(await restore(button), stage + ' failure offers working recovery');
  }

  // Exercise the real migration chain on a synthetic legacy export.
  await page.evaluate(async () => {
    const old = structuredClone(BBGM_STATE.get());
    old.version = '0.3.0';
    delete old.staff;
    delete old.inbox;
    await BBGM_STATE.importFromFile(new File([JSON.stringify(old)], 'legacy.json'));
  });
  await page.reload();
  await resume();
  check(await page.evaluate(() => BBGM_STATE.get().version === BBGM_CONSTANTS.VERSION &&
    !!BBGM_STATE.get().staff), 'legacy version migrates and opens');

  const october = await page.evaluate(async () => {
    const s = structuredClone(BBGM_STATE.get());
    const O = BBGM_OFFSEASON;
    s.meta.currentDate = O.startPostseason(s).series[0].nextDate;
    const render = async candidate => {
      await BBGM_STATE.importFromFile(new File([JSON.stringify(candidate)], 'october.json'));
      BBGM_MAIN.refresh();
      return document.querySelector('#mainView').innerText;
    };
    const active = await render(s);
    const live = BBGM_STATE.get();
    for (let i = 0; i < 60 && live.postseason.phase === 'active'; i++) {
      O.simPostseasonDay(live, live.meta.currentDate);
      live.meta.currentDate = BBGM_DATES.addDays(live.meta.currentDate, 1);
    }
    return active.includes('Postseason') && (await render(live)).includes('World Series champions');
  });
  check(october, 'active and completed imports render across October simulation');
  for (const method of ['advanceFAPeriod', 'advanceFAToEvent']) {
    check(await page.evaluate(method => {
      const s = structuredClone(BBGM_STATE.get());
      s.inbox = [];
      s.postseason = null;
      s.meta.offseasonPhase = 'freeAgency';
      s.meta.currentDate = { year: 2026, month: 11, day: 1 };
      const club = s.league.teams.find(t => t.id === s.meta.userTeamId);
      const rival = s.league.teams.find(t => t !== club);
      const p = s.players[rival.roster[0]];
      BBGM_FA.releaseToPool(s, p, 'released');
      s.freeAgents = [p.id];
      BBGM_FA.buildMarket(s).entries[0].tier = 1;
      club.payrollBase = 99;
      club.tradeCash = null;
      club.tradeCash = { out: 96.3 - BBGM_FA.computePayroll(club, s.players) };
      if (BBGM_FA.makeUserOffer(s, p.id, 2, 15.1)) return false;
      club.tradeCash.out += 0.1;
      BBGM_STATE.set(s);
      const before = new Set(document.querySelectorAll('.toast'));
      BBGM_MAIN[method]();
      return s.faMarket.round === 1 && s.inbox.some(m => m.from === 'Front Office (Payroll)' &&
        m.subject.includes(p.name) && m.body.includes('$7.6M')) &&
        [...document.querySelectorAll('.toast')].some(t => !before.has(t) && t.textContent.includes('Offer withdrawn') && t.textContent.includes(p.name));
    }, method), method + ' stops, notifies and sends rounded payroll letter');
  }
};
