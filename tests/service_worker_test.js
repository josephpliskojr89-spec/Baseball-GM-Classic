// Exercise the shipped worker without a browser or network.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'service-worker.js'), 'utf8');
const hooks = {};
const stores = new Map();
const other = 'other-app-v9';
const similar = 'bbgm-classic-videos';
const old = 'bbgm-classic-v0.46.0';
const index = './index.html';
const asset = './manifest.json';
for (const name of [other, similar, old]) stores.set(name, new Map([[index, name], [asset, name]]));
let current, claimed = false, skipped = false, failInstall = true;
const caches = {
  async keys() { return [...stores.keys()]; },
  async delete(name) { return stores.delete(name); },
  async open(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    current = name;
    const contents = stores.get(name);
    return {
      async addAll(files) {
        if (failInstall) throw Error('incomplete installation');
        for (const f of files) contents.set(f, name);
      },
      async put(key, value) { contents.set(key, value); },
    };
  },
  async match(req, options = {}) {
    const key = typeof req === 'string' ? req : req.url;
    for (const [name, contents] of stores) {
      if ((!options.cacheName || options.cacheName === name) && contents.has(key)) return contents.get(key);
    }
  },
};
const self = {
  addEventListener(type, handler) { hooks[type] = handler; },
  clients: { claim() { claimed = true; } },
  skipWaiting() { skipped = true; },
};
vm.runInNewContext(source, { self, caches, fetch: async () => { throw Error('offline'); } });
function dispatch(type, request) {
  let pending;
  const accept = promise => { pending = promise; };
  hooks[type]({ waitUntil: accept, respondWith: accept, request });
  return pending;
}
(async () => {
  await assert.rejects(dispatch('install'), /incomplete installation/);
  assert.ok(!skipped && stores.has(old));
  failInstall = false;
  await dispatch('install');
  assert.ok(skipped && current !== old && stores.get(current).has(index));
  await dispatch('activate');
  assert.ok(claimed && !stores.has(old) && stores.has(current));
  assert.ok(stores.has(other) && stores.has(similar), 'activation deleted unrelated caches');
  assert.equal(await dispatch('fetch', { method: 'GET', mode: 'navigate' }), current);
  assert.equal(await dispatch('fetch', { method: 'GET', url: asset }), current);
  assert.equal(dispatch('fetch', { method: 'POST' }), undefined);
  console.log('Service worker installation, cleanup and isolated offline reads passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
