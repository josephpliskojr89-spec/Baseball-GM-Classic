// Run after smoke in an independent, disposable browser context.
'use strict';
module.exports = async function storage(browser, url, check) {
  const ctx = await browser.newContext();
  const errors = [];
  ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  try {
    const first = await ctx.newPage();
    await first.goto(url);
    await first.click('#btnNewGame');
    await first.locator('.team-pick').first().click();
    await first.waitForSelector('#app:not(.hidden)');
    await first.evaluate(async () => {
      BBGM_STATE.get().meta.marker = 'initial';
      await BBGM_STATE.saveNow();
      const file = new File([JSON.stringify(BBGM_STATE.get())], 'initial.json');
      await BBGM_STATE.importFromFile(file);
    });
    const second = await ctx.newPage();
    await second.goto(url);
    await second.click('#btnLoadGame');
    await second.waitForSelector('#app:not(.hidden)');
    await second.waitForTimeout(800); // let any startup debounce finish
    await first.evaluate(async () => {
      BBGM_STATE.get().meta.marker = 'newer';
      await BBGM_STATE.saveNow();
    });
    const marker = () => first.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('bbgm-classic');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const read = key => new Promise((resolve, reject) => {
        const req = db.transaction('saves').objectStore('saves').get(key);
        req.onsuccess = () => resolve(req.result?.meta.marker);
        req.onerror = () => reject(req.error);
      });
      try { return [await read('main'), await read('backup')].join('/'); }
      finally { db.close(); }
    });
    check(await marker() === 'newer/initial', 'opening Continue elsewhere does not take ownership from an unchanged tab');
    await second.click('#btnMenu');
    await second.getByRole('button', { name: 'Simulation', exact: true }).click();
    await second.getByText('IL return', { exact: true }).click();
    await second.evaluate(() => BBGM_STATE.saveNow());
    check(await marker() === 'newer/initial' && await second.locator('.modal').isVisible(),
      'stale Menu change warns and leaves the newer save intact');
    const stale = await second.evaluate(async () => {
      const file = new File([JSON.stringify(BBGM_STATE.get())], 'old.json');
      const rejects = async fn => { try { await fn(); return false; } catch { return true; } };
      await BBGM_STATE.hasSave(); // a presence lookup must not refresh a live writer
      return [
        await rejects(() => BBGM_STATE.importFromFile(file)),
        await rejects(BBGM_STATE.restoreBackup),
        await rejects(() => BBGM_STATE.createGame(BBGM_STATE.get(), true)),
        await rejects(BBGM_STATE.reset),
      ];
    });
    check(stale.every(Boolean) && await marker() === 'newer/initial', 'stale import, restore, New Game and reset cannot replace either slot');


    const probe = await ctx.newPage();
    await probe.addInitScript(() => {
      const getKey = IDBObjectStore.prototype.getKey;
      IDBObjectStore.prototype.getKey = function (key) {
        const req = getKey.call(this, key);
        if (!window.failedLookup && key === 'main') {
          window.disabledDuringLookup = document.querySelector('#btnNewGame').disabled;
          window.failedLookup = true;
          this.transaction.abort();
        }
        return req;
      };
    });
    await probe.goto(url);
    await probe.waitForFunction(() => window.failedLookup);
    check(await probe.evaluate(() => window.disabledDuringLookup), 'New Game disabled during discovery');
    const retry = probe.getByRole('button', { name: 'Retry', exact: true });
    await retry.waitFor({ timeout: 3000 }).catch(() => {});
    check(await retry.isVisible() && await probe.isDisabled('#btnNewGame') && await marker() === 'newer/initial',
      'failed IndexedDB lookup blocks New Game with retry');
    if (await retry.isVisible()) {
      await retry.click();
      await probe.waitForSelector('#btnLoadGame');
      await probe.click('#btnNewGame');
      check((await probe.textContent('.modal')).includes('erase'), 'retry recovers overwrite confirmation');
      await probe.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
    const readSafe = await probe.evaluate(async () => {
      const key = 'bbgm-classic-save-v1';
      localStorage.setItem(key, JSON.stringify({ meta: { marker: 'stale' } }));
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (id) {
        const request = get.call(this, id);
        if (id === 'main') this.transaction.abort();
        return request;
      };
      try { await BBGM_STATE.load(); return false; }
      catch { return !!localStorage.getItem(key) && !BBGM_STATE.get(); }
      finally {
        IDBObjectStore.prototype.get = get;
        localStorage.removeItem(key);
      }
    });
    check(readSafe && await marker() === 'newer/initial', 'failed Continue cannot promote stale localStorage');
    await probe.close();
    await first.evaluate(async () => {
      window.beforeReset = BBGM_STATE.get();
      await BBGM_STATE.reset();
    });
    await second.evaluate(() => BBGM_STATE.saveNow());
    check(await marker() === '/initial', 'stale save cannot undo deletion');
    const protectedLegacy = await first.evaluate(async () => {
      const game = window.beforeReset;
      const key = 'bbgm-classic-save-v1';
      localStorage.setItem(key, JSON.stringify({ ...game, meta: { ...game.meta, marker: 'legacy' } }));
      await BBGM_STATE.importFromFile(new File([JSON.stringify(game)], 'replace.json'));
      return localStorage.getItem(key) === null;
    });
    check(protectedLegacy && await marker() === 'newer/legacy', 'import backs up a legacy-only save');
    await second.close();
    check(!errors.length, 'storage browser flows have no uncaught errors ' + errors.join(', '));
  } finally { await ctx.close(); }
};
