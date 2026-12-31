// Start without a worker, as another application on the same Pages host might.
'use strict';
module.exports = async function cache(browser, url, check) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.goto(new URL('manifest.json', url).href);
    await page.evaluate(async () => {
      await caches.open('bbgm-classic-v0.46.0');
      const other = await caches.open('other-app-v9');
      for (const file of ['index.html', 'manifest.json']) await other.put(file, new Response('other data'));
    });
    await page.goto(url);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const version = await page.evaluate(() => BBGM_CONSTANTS.VERSION);
    const keys = await page.evaluate(() => caches.keys());
    check(keys.includes('bbgm-classic-v' + version) && !keys.includes('bbgm-classic-v0.46.0'),
      'activation keeps the current game cache and removes the obsolete version');
    check(keys.includes('other-app-v9') && await page.evaluate(async () =>
      (await (await caches.match('manifest.json', { cacheName: 'other-app-v9' })).text()) === 'other data'),
      'activation preserves unrelated cache data');
    await context.setOffline(true);
    await page.goto(new URL('index.html?offline', url).href);
    check(await page.evaluate(v => window.BBGM_CONSTANTS?.VERSION === v, version),
      'offline navigation boots the current game');
    check(await page.evaluate(async () => (await (await fetch('manifest.json')).json()).name.includes('Baseball')),
      'offline assets come from the game cache');
    check(!errors.length, 'offline boot has no uncaught errors ' + errors.join(', '));
  } finally { await context.close(); }
};
