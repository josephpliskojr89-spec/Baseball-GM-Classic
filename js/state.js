// State management: in-memory game state plus IndexedDB persistence.
//
// Storage moved from localStorage to IndexedDB in 0.6.0. A measured
// end-of-season save is ~5 MB — right at the classic localStorage quota —
// and multi-season saves only grow. IndexedDB stores the state object via
// structured clone (no 5 MB string, far larger quota). Saves created under
// the old localStorage key are migrated transparently on first load.
//
// The persistence API is asynchronous: load(), hasSave(), reset(), and
// saveNow() return Promises. Save failures are surfaced through the
// onSaveError handler (main.js shows the user a loud warning) instead of
// being silently console.warn'd — a save that stops persisting mid-season
// must never look like everything is fine.
window.BBGM_STATE = (function () {
  const DB_NAME = 'bbgm-classic';
  const DB_VERSION = 1;
  const STORE = 'saves';
  const SAVE_KEY = 'main';
  // Pre-import backup slot (v2.18.5): the save an import replaced.
  const BACKUP_KEY = 'backup';
  // Pre-0.6.0 localStorage key. Read once for migration, then removed.
  const LEGACY_STORAGE_KEY = 'bbgm-classic-save-v1';

  let state = null;
  let saveTimer = null;
  let saveBlocked = false;
  let changedWhileBlocked = false;
  let replacingSave = false;
  let writeTail = Promise.resolve();
  let saveErrorHandler = null;
  const subscribers = new Set();

  // ---- IndexedDB plumbing ----
  let dbPromise = null;
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('IndexedDB not available in this browser'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      req.onblocked = () => reject(new Error('IndexedDB open blocked'));
    });
    // Allow a retry on the next call if opening failed.
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  }

  // The revision lives outside exported data. Keep it across deletion so
  // an older tab cannot recreate a game that has since been erased.
  let revision = null;
  function conflict() {
    const e = new Error('Another tab changed this save. Export this tab’s progress before reloading.');
    e.name = 'SaveConflict';
    return e;
  }

  // The check and mutation must use ONE transaction. Never adopt another
  // writer's revision on a presence check while a game is already open.
  async function idbSlot(key, { read = false, write = null } = {}) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, write ? 'readwrite' : 'readonly');
      const store = tx.objectStore(STORE);
      let result, stamp, failure;
      tx.onabort = () => reject(failure || tx.error || new Error('IndexedDB transaction aborted'));
      tx.oncomplete = () => {
        if (key === SAVE_KEY && (write || read || !state)) revision = stamp;
        resolve(result);
      };
      const presence = store.getKey(key);
      const data = read && store.get(key);
      const version = store.get('revision');
      version.onsuccess = () => {
        try {
          const exists = presence.result !== undefined;
          stamp = version.result ?? 0;
          if (!Number.isSafeInteger(stamp) || stamp < 0) throw new Error('Invalid save revision');
          if (read && exists && !isObject(data.result)) throw new Error('Unreadable IndexedDB save');
          result = read ? (exists ? data.result : null) : exists;
          if (write) {
            if (revision === null ? exists || stamp !== 0 : stamp !== revision) throw conflict();
            write(store, result);
            store.put(++stamp, 'revision');
          }
        } catch (e) {
          failure = e;
          // A failed request may have already aborted the transaction.
          try { tx.abort(); } catch (err) { if (err.name !== 'InvalidStateError') reject(err); }
        }
      };
    });
  }

  // ---- Native shell storage (§24 stage 1) ---------------------------------
  // Inside the Capacitor Android shell the save lives as a real file in
  // app-private storage (Directory.Data) instead of IndexedDB — the OS
  // protects files like documents, while IndexedDB is evictable cache
  // the browser may wipe under storage pressure. The four primitives
  // below dispatch on the runtime; in any browser this whole branch is
  // dead code and persistence is byte-identical to before.
  const SAVE_FILE = 'bbgm-classic-save.json';
  const BACKUP_FILE = 'bbgm-classic-save.backup.json';
  function nativeFS() {
    const cap = window.Capacitor;
    if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return null;
    const fs = cap.Plugins && cap.Plugins.Filesystem;
    if (!fs) throw new Error('Native storage is unavailable');
    return fs;
  }

  // Native saves are gzip-compressed (v2.18.0): a 25-year dynasty's JSON
  // reached 20.6 MB against Android Auto Backup's 25 MB cap; gzip runs
  // ~4-5x smaller. The file is written as base64 of the gzip bytes and
  // read back by sniffing: gzip magic → inflate, otherwise plain JSON
  // (every pre-2.18.0 save). Any compression failure falls back to
  // plain JSON — the save is never lost to a missing API.
  function gzipText(text) {
    if (typeof CompressionStream === 'undefined') return Promise.resolve(null);
    try {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      const bytesOut = new Response(cs.readable).arrayBuffer();
      return Promise.all([bytesOut, writer.write(new TextEncoder().encode(text)), writer.close()]).then(([buf]) => {
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return btoa(bin);
      }).catch(() => null);
    } catch (e) { return Promise.resolve(null); }
  }

  function gunzipBase64(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    const text = new Response(ds.readable).text();
    return Promise.all([text, writer.write(bytes), writer.close()]).then(([decoded]) => decoded);
  }

  function isGzipBase64(s) {
    // 'H4sI' is the base64 of the gzip magic bytes 1f 8b 08.
    return typeof s === 'string' && s.startsWith('H4sI');
  }

  function storePut(value) {
    const fs = nativeFS();
    if (!fs) return idbSlot(SAVE_KEY, { write: store => store.put(value, SAVE_KEY) });
    const json = typeof value === 'string' ? value : JSON.stringify(value);
    return gzipText(json).then(b64 => fs.writeFile({
      path: SAVE_FILE, directory: 'DATA', encoding: 'utf8', data: b64 || json,
    }));
  }

  function missingFile(e) {
    return e && (e.code === 'ENOENT' || /does not exist|no such file/i.test(e.message));
  }

  async function nativeRead(fs, path) {
    let result;
    try {
      result = await fs.readFile({ path, directory: 'DATA', encoding: 'utf8' });
    } catch (e) {
      // Only Filesystem errors can signal absence. Never interpret a
      // decompressor or JSON parser message as a missing file.
      if (missingFile(e)) return null;
      throw e;
    }
    if (!result || typeof result.data !== 'string') throw new Error('Unreadable native save file');
    return result.data;
  }

  async function decodeNative(raw) {
    const text = isGzipBase64(raw) ? await gunzipBase64(raw) : raw;
    let saved;
    try { saved = JSON.parse(text); }
    catch (e) { throw new Error('Native save file is corrupted: ' + e.message); }
    if (!isObject(saved)) throw new Error('Unreadable native save');
    return saved;
  }

  async function storeGet(slot = 'main') {
    const fs = nativeFS();
    if (!fs) return idbSlot(slot === 'backup' ? BACKUP_KEY : SAVE_KEY, { read: true });
    const raw = await nativeRead(fs, slot === 'backup' ? BACKUP_FILE : SAVE_FILE);
    return raw === null ? null : decodeNative(raw);
  }

  function importError(step, e) {
    return new Error(`Could not ${step} your current save (${e.message || e}) — import aborted.`);
  }

  // Keep the read, backup and replacement in one transaction. An abort
  // (including after a successful request) rolls back BOTH keys.
  async function importIndexedDB(obj) {
    let step = 'read';
    try {
      await idbSlot(SAVE_KEY, { read: true, write(store, current) {
        if (current === null) current = readLegacySave();
        if (current !== null) {
          step = 'back up';
          store.put(current, BACKUP_KEY);
        }
        step = 'replace';
        store.put(obj, SAVE_KEY);
      } });
    } catch (e) { throw importError(step, e); }
  }

  async function restoreBytes(fs, path, data) {
    if (await nativeRead(fs, path) === data) return;
    if (data === null) await fs.deleteFile({ path, directory: 'DATA' });
    else await fs.writeFile({ path, directory: 'DATA', encoding: 'utf8', data });
  }

  // New Game, legacy promotion and restore do not rotate the import backup.
  // A rejected native write may already have truncated the old main.
  async function replaceMain(value) {
    const fs = nativeFS();
    if (!fs) return storePut(value);
    const prior = await nativeRead(fs, SAVE_FILE);
    try { await storePut(value); }
    catch (e) {
      try { await restoreBytes(fs, SAVE_FILE, prior); }
      catch (err) { throw new Error(`Save failed (${e.message}). Recovery failed: ${err.message}`); }
      throw e;
    }
  }

  async function persistImport(obj) {
    const fs = nativeFS();
    if (!fs) return importIndexedDB(obj);
    let current, backup, previous;
    try {
      current = await nativeRead(fs, SAVE_FILE);
      backup = current ?? legacyBytes();
      if (backup !== null) {
        await decodeNative(backup);
        previous = await nativeRead(fs, BACKUP_FILE);
      }
    } catch (e) { throw importError('read', e); }

    // Copy exact bytes (including uncompressed legacy saves). A rejected
    // native write may already have truncated its destination.
    const write = (path, data) => fs.writeFile({ path, directory: 'DATA', encoding: 'utf8', data });
    let replacing = false;
    try {
      if (backup !== null) await write(BACKUP_FILE, backup);
      replacing = true;
      await storePut(obj);
    } catch (e) {
      try {
        // Keep the recovery copy until the original main is safe.
        if (replacing) await restoreBytes(fs, SAVE_FILE, current);
        if (backup !== null) await restoreBytes(fs, BACKUP_FILE, previous);
      } catch (err) {
        throw new Error(`Import aborted (${e.message}). Could not restore storage: ${err.message}`);
      }
      throw importError(replacing ? 'replace' : 'back up', e);
    }
  }

  async function storeHasKey(slot = 'main') {
    const fs = nativeFS();
    if (!fs) return idbSlot(slot === 'backup' ? BACKUP_KEY : SAVE_KEY);
    try {
      await fs.stat({ path: slot === 'backup' ? BACKUP_FILE : SAVE_FILE, directory: 'DATA' });
      return true;
    } catch (e) {
      if (missingFile(e)) return false;
      throw e;
    }
  }

  async function storeDelete() {
    const fs = nativeFS();
    if (!fs) return idbSlot(SAVE_KEY, { write: store => store.delete(SAVE_KEY) });
    try { await fs.deleteFile({ path: SAVE_FILE, directory: 'DATA' }); }
    catch (e) { if (!missingFile(e)) throw e; }
  }

  // ---- Pre-import backup slot (v2.18.5, hostile QA round 2) --------------
  // Validation can only refuse what it knows to look for. The slot is
  // the guarantee behind it: the save an import replaces is copied here
  // first, so a candidate that passes every check and still fails at
  // startup (or a week later) can be put back from the failure dialog
  // or the Menu. One slot — the next import overwrites it.
  function hasBackup() {
    return storeHasKey('backup').catch(() => false);
  }

  // A pagehide or debounce during replacement must not queue a write
  // of the outgoing live object behind the new main save.
  async function replaceSave(persist) {
    if (replacingSave) throw new Error('A save replacement is already in progress.');
    replacingSave = true;
    try {
      await writeTail;
      state = await persist();
      clearTimeout(saveTimer);
      saveTimer = null;
      notify();
      return state;
    } finally {
      replacingSave = false;
    }
  }

  function restoreBackup() {
    return replaceSave(async () => {
      const saved = await storeGet('backup');
      if (!saved) throw new Error('No pre-import backup is stored.');
      const structural = structuralSaveError(saved);
      if (structural) throw new Error(`The backup itself is unreadable (${structural}).`);
      await replaceMain(saved);
      return saved;
    });
  }

  function legacyBytes() {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(LEGACY_STORAGE_KEY);
  }

  function readLegacySave() {
    const raw = legacyBytes();
    if (raw === null) return null;
    const legacy = JSON.parse(raw);
    if (!isObject(legacy)) throw new Error('Unreadable legacy save');
    return legacy;
  }

  function clearLegacySave() {
    try { localStorage.removeItem(LEGACY_STORAGE_KEY); } catch (e) {}
  }

  // ---- Public API ----
  function get() {
    return state;
  }

  function set(s) {
    state = s;
    if (saveBlocked) changedWhileBlocked = true;
    notify();
    queueSave();
  }

  function reset() {
    return replaceSave(async () => {
      await storeDelete();
      clearLegacySave();
      return null;
    });
  }

  function subscribe(fn) {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }

  function notify() {
    for (const fn of subscribers) {
      try { fn(state); } catch (e) { console.error(e); }
    }
  }

  function queueSave() {
    if (saveBlocked) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }

  function setSaveBlocked(b, { onlyIfChanged = false } = {}) {
    saveBlocked = b;
    if (b) changedWhileBlocked = false;
    // A read-only Continue must not invalidate another tab's revision.
    else if (!onlyIfChanged || changedWhileBlocked) queueSave();
  }

  // Register a handler invoked whenever a persistence write fails.
  function onSaveError(fn) {
    saveErrorHandler = fn;
  }

  function saveNow() {
    if (!state || saveBlocked || replacingSave) return Promise.resolve();
    clearTimeout(saveTimer);
    saveTimer = null;
    // Serialize the entire operation, including compression. Capture a
    // snapshot now so a queued write cannot see a later half-simmed day.
    const value = state;
    let snapshot;
    try {
      if (nativeFS()) snapshot = JSON.stringify(value);
      else snapshot = typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
    } catch (e) {
      reportSaveError(e);
      return Promise.resolve();
    }
    writeTail = writeTail.then(() => storePut(snapshot)).catch(reportSaveError);
    return writeTail;
  }

  function reportSaveError(e) {
    console.error('Save failed:', e);
    if (saveErrorHandler) {
      try { saveErrorHandler(e); } catch (err) { console.error(err); }
    }
  }

  // Only a positively absent main slot permits legacy migration. In
  // particular a failed read must never authorize a fallback write.
  async function load() {
    return replaceSave(async () => {
      const saved = await storeGet();
      if (saved !== null) return saved;
      const legacy = readLegacySave();
      if (!legacy) return null;
      await replaceMain(legacy);
      clearLegacySave();
      return legacy;
    });
  }

  async function hasSave() {
    return await storeHasKey() || legacyBytes() !== null;
  }

  // Generation and validation finish before the old game is touched.
  // On the web the transaction also checks the splash screen's revision.
  function createGame(game, overwrite) {
    return replaceSave(async () => {
      if (!overwrite && await hasSave()) throw conflict();
      await replaceMain(game);
      clearLegacySave();
      return game;
    });
  }

  function exportToFile() {
    if (!state) return;
    // Compact stringify (0.46.0): pretty-printing inflated the export
    // ~2x — a late-career save became a 50MB+ string plus a Blob copy in
    // memory, a realistic mobile tab crash during the one operation that
    // protects the save. Guard the filename too: export is offered from
    // the save-failure modal, exactly when state may be damaged, and the
    // lifeline must not throw on a missing meta.
    const teamTag = (state.meta && state.meta.userTeamId) || 'save';
    const blob = new Blob([JSON.stringify(state)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bbgm-classic-${teamTag}-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

  const validDate = d => d && Number.isInteger(d.year) && Number.isInteger(d.month) &&
    Number.isInteger(d.day) && d.month >= 1 && d.month <= 12 && d.day >= 1 && d.day <= 31 &&
    new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDate() === d.day;
  const positive = n => Number.isFinite(n) && n > 0;
  const count = n => Number.isInteger(n) && n >= 0;
  const identifier = id => typeof id === 'string' && id.length > 0;

  function validSchedule(sched, clubs) {
    if (!sched || !validDate(sched.seasonEnd) || !Array.isArray(sched.games) ||
        !sched.games.length || (sched.openingDay != null && !validDate(sched.openingDay))) return false;
    const ids = new Set();
    const D = window.BBGM_DATES;
    for (const g of sched.games) {
      if (!g || !identifier(g.gameId) || ids.has(g.gameId) || !validDate(g.date) ||
          !clubs.has(g.homeId) || !clubs.has(g.awayId) || g.homeId === g.awayId ||
          D.compare(g.date, sched.seasonEnd) >= 0 ||
          (sched.openingDay && D.compare(g.date, sched.openingDay) < 0) ||
          (g.played && (!g.result || !count(g.result.homeRuns) || !count(g.result.awayRuns)))) return false;
      ids.add(g.gameId);
    }
    return true;
  }

  // Live bracket only. The archival rounds produced by finalizePostseason
  // live in history and are never resumed by simPostseasonDay.
  function validPostseason(ps, teams) {
    if (!['active', 'complete'].includes(ps.phase) || !Number.isInteger(ps.year) ||
        !isObject(ps.seeds) || !Array.isArray(ps.games) || !Array.isArray(ps.series) ||
        ps.series.length !== 11 || !ps.series.every(isObject)) return false;
    const series = new Map(ps.series.map(s => [s.tag, s]));
    function valid(tag, league, bestOf, high, low, ready) {
      const s = series.get(tag);
      if (!s || s.league !== league || s.bestOf !== bestOf ||
          (s.highId ?? null) !== high || (s.lowId ?? null) !== low ||
          !count(s.hw) || !count(s.lw) || s.n !== s.hw + s.lw) return false;
      const need = (bestOf + 1) / 2;
      if (Math.max(s.hw, s.lw) > need || Math.min(s.hw, s.lw) >= need) return false;
      const won = s.hw === need || s.lw === need;
      if (s.n && (!ready || !validDate(s.lastDate))) return false;
      if (won) return s.winnerId === (s.hw > s.lw ? high : low) &&
        s.loserId === (s.hw > s.lw ? low : high) && s.nextDate == null;
      return s.winnerId == null && s.loserId == null &&
        (ready ? validDate(s.nextDate) : s.nextDate == null);
    }
    // LCS and WS get both opponents together, in regular-season record order.
    function final(tag, league, a, b) {
      if (!a || !b) return valid(tag, league, 7, null, null, false);
      return valid(tag, league, 7, a, b, true) || valid(tag, league, 7, b, a, true);
    }
    const winner = tag => series.get(tag).winnerId ?? null;
    for (const lg of ['east', 'west']) {
      const seeds = ps.seeds[lg];
      if (!Array.isArray(seeds) || seeds.length !== 6 || new Set(seeds).size !== 6 ||
          seeds.some(id => !teams.some(t => t.id === id && t.league === lg))) return false;
      if (!valid(lg + '_wc1', lg, 3, seeds[2], seeds[5], true) ||
          !valid(lg + '_wc2', lg, 3, seeds[3], seeds[4], true)) return false;
      // A DS opponent can be known while the other wild card is still playing.
      const a = winner(lg + '_wc1'), b = winner(lg + '_wc2');
      if (!valid(lg + '_ds1', lg, 5, seeds[0], b, a && b) ||
          !valid(lg + '_ds2', lg, 5, seeds[1], a, a && b) ||
          !final(lg + '_lcs', lg, winner(lg + '_ds1'), winner(lg + '_ds2'))) return false;
    }
    if (!final('ws', null, winner('east_lcs'), winner('west_lcs')) ||
        (ps.phase === 'complete') !== !!winner('ws')) return false;
    const games = new Map();
    for (const g of ps.games) {
      const s = g && series.get(g.postseason);
      if (!s || !identifier(g.gameId) || !validDate(g.date) || !g.played ||
          !g.result || !count(g.result.homeRuns) || !count(g.result.awayRuns) ||
          g.homeId === g.awayId || ![s.highId, s.lowId].includes(g.homeId) ||
          ![s.highId, s.lowId].includes(g.awayId)) return false;
      games.set(s.tag, (games.get(s.tag) || 0) + 1);
    }
    return ps.series.every(s => s.n === (games.get(s.tag) || 0));
  }

  // Pure structural check used by import (v2.18.0). Returns a message or
  // null. Deliberately strict about the things that make startGame or the
  // first simmed day throw; permissive about everything the migration
  // chain and the in-game heals already tolerate.
  function structuralSaveError(obj) {
    const d = obj && obj.meta && obj.meta.currentDate;
    if (!validDate(d)) {
      return 'Save file has an unreadable calendar date';
    }
    const teams = obj.league && obj.league.teams;
    if (!Array.isArray(teams) || teams.length < 2 || teams.some((t) => !t || !t.id)) return 'Save file has no usable league';
    if (!obj.players || typeof obj.players !== 'object' || !Object.keys(obj.players).length) return 'Save file has no players';
    if (obj.meta.userTeamId != null && !teams.some((t) => t.id === obj.meta.userTeamId)) return 'Save file names a team that does not exist';
    const clubs = new Set(teams.map(t => t.id));
    if (clubs.size !== teams.length || teams.some(t => !identifier(t.id) || !t.seasonRecord ||
        !count(t.seasonRecord.w) || !count(t.seasonRecord.l))) return 'Save file has invalid clubs or team records';
    if (!validSchedule(obj.league.schedule, clubs)) return 'Save file has an invalid schedule';
    if (obj.meta.offseasonPhase != null && obj.meta.offseasonPhase !== 'freeAgency') return 'Unknown offseason phase';
    // Player records (v2.18.5, hostile QA round 2): a null or shapeless
    // entry in the players map passed the v2.18.0 check and then blew up
    // the migration chain at startup — after the import had already
    // replaced the good save. Every record the game will touch has to be
    // a real player: an object with a name, a ratings block and a
    // pitcher flag.
    const isRecord = (p) => p && typeof p === 'object' && typeof p.name === 'string' &&
      p.ratings && typeof p.ratings === 'object' && typeof p.isPitcher === 'boolean';
    for (const [id, p] of Object.entries(obj.players)) {
      if (!isRecord(p)) return `Player record ${id} is malformed`;
    }
    const owned = new Set();
    const inSeason = obj.meta.offseasonPhase !== 'freeAgency';
    for (const t of teams) {
      if (!Array.isArray(t.roster)) return `Team ${t.abbr || t.id} has no roster`;
      for (const key of ['minors', 'il', 'rotation', 'bullpen']) {
        if (t[key] != null && !Array.isArray(t[key])) return `Team ${t.abbr || t.id}'s ${key} list is malformed`;
      }
      // The 40-man list is an overlay. A player can occupy only one
      // active, farm or injured-list slot across all organizations.
      for (const id of [...t.roster, ...(t.minors || []), ...(t.il || [])]) {
        const p = obj.players[id];
        if (!identifier(id) || !p || p.id !== id || p.teamId !== t.id || owned.has(id)) {
          return `Team ${t.abbr || t.id} has an invalid or duplicate player assignment`;
        }
        owned.add(id);
      }
      // An in-season roster has to be simmable: a starter to hand the
      // ball to and nine men to write on a card. Offseason rosters are
      // legitimately thin and get rebuilt before Opening Day.
      if (inSeason) {
        const live = t.roster.map(id => obj.players[id]);
        const arms = live.filter((p) => p.isPitcher).length;
        // ensureRotation never pads from the closer slot. With no
        // rostered rotation arm, pickStarter exits before its fallback.
        if (!arms || !live.some(p => p.isPitcher && (p.id !== t.closer ||
            (t.rotation || []).includes(p.id)))) return `Team ${t.abbr || t.id} has no pitcher on its roster`;
        if (live.length < 9) return `Team ${t.abbr || t.id} cannot field nine men`;
        // getLineupWithPositions uses either card and can backfill missing
        // bats from the farm. Don't count today's injuries against the save.
        const cards = [t.lineupRH, t.lineupLH].filter(card => card != null);
        if (!cards.some(card => card.length) || cards.some(card => !Array.isArray(card) ||
            card.some(spot => !isObject(spot)))) return `Team ${t.abbr || t.id} has no usable lineup`;
        const bats = live.length - arms;
        const reserve = (t.minors || []).filter(id => !obj.players[id].isPitcher);
        if (!bats || bats + reserve.length < 8) return `Team ${t.abbr || t.id} cannot field eight hitters`;
      }
    }
    if (obj.freeAgents != null && (!Array.isArray(obj.freeAgents) ||
        new Set(obj.freeAgents).size !== obj.freeAgents.length || obj.freeAgents.some(id =>
          !identifier(id) || owned.has(id) || obj.players[id]?.status !== 'FA' ||
          obj.players[id].teamId != null))) return 'Invalid free-agent pool';
    if (obj.postseason != null && !validPostseason(obj.postseason, teams)) return 'Save file has a malformed postseason';
    const lists = {
      inbox: m => identifier(m.id) && validDate(m.date) && typeof m.subject === 'string' &&
        typeof m.body === 'string' && typeof m.from === 'string' && (m.read == null || typeof m.read === 'boolean'),
      news: n => validDate(n.date) && typeof n.body === 'string',
      pendingDecisions: d => identifier(d.kind) && identifier(d.playerId) && (d.date == null || validDate(d.date)),
    };
    for (const [key, valid] of Object.entries(lists)) {
      const list = obj[key];
      if (list != null && (!Array.isArray(list) || list.some(item => !isObject(item) || !valid(item)))) {
        return `Save file's ${key} is malformed`;
      }
    }
    if (obj.history != null && (!isObject(obj.history) ||
        (obj.history.seasons != null && (!Array.isArray(obj.history.seasons) ||
          obj.history.seasons.some(season => !isObject(season) || !Number.isInteger(season.year)))))) return 'Save file has a malformed history';
    const market = obj.faMarket;
    if (market != null) {
      const marketIds = new Set();
      const years = n => Number.isInteger(n) && n > 0;
      if (!count(market.round) || !years(market.totalRounds) ||
          !Array.isArray(market.entries) || !Array.isArray(market.userOffers) ||
          market.entries.some(e => !isObject(e) || !identifier(e.playerId) || !years(e.askYears) ||
            !positive(e.askTotal) || !positive(e.askAAV) || (e.prefs != null && !Array.isArray(e.prefs)) ||
            (e.tier != null && ![1, 2, 3].includes(e.tier))) ||
          market.userOffers.some(o => !isObject(o) || !identifier(o.playerId) || !years(o.years) ||
            !positive(o.total))) return 'Save file has a malformed free-agent market';
      // A completed winter board remains in the save through summer.
      // Unsigned names there may have since taken minor-league deals.
      const historical = inSeason && market.round === market.totalRounds;
      for (const e of market.entries) {
        if (marketIds.has(e.playerId) || (e.signedTeamId != null
          ? !clubs.has(e.signedTeamId)
          : !historical && (owned.has(e.playerId) || !window.BBGM_FA.availableForBid(obj, e.playerId)))) {
          return 'Invalid free-agent market assignment';
        }
        marketIds.add(e.playerId);
      }
      if (market.userOffers.some(o => !marketIds.has(o.playerId))) return 'Offer has no market entry';
    }
    return null;
  }

  function importFromFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const obj = JSON.parse(reader.result);
          if (!obj || !obj.version || !obj.league || !obj.players) {
            reject(new Error('File does not look like a Baseball GM Classic save.'));
            return;
          }
          // Validate BEFORE persisting: importing used to overwrite the
          // existing (good) save first and only then hit the load-time
          // gates — a structurally broken or pre-NABL file destroyed the
          // save it replaced with nothing to fall back to.
          if (!obj.meta || !obj.meta.currentDate || !Array.isArray(obj.league.teams) ||
              !obj.league.teams.length || !obj.league.schedule) {
            reject(new Error('Save file is missing required sections — import aborted, your current save is untouched.'));
            return;
          }
          const v = String(obj.version).split('.').map((x) => parseInt(x, 10) || 0);
          const preNABL = (v[0] === 0 && v[1] < 3) ||
            obj.league.teams.some((t) => t.league === 'A' || t.league === 'B');
          if (preNABL) {
            reject(new Error('This save predates the fixed NABL league and cannot be imported — your current save is untouched.'));
            return;
          }
          // Forward-version guard (0.46.0): migrations only run forward. A
          // save from a NEWER app would import silently, get re-stamped
          // backward, and have its unknown fields mishandled on the next
          // rollover.
          const app = String(window.BBGM_CONSTANTS.VERSION).split('.').map((x) => parseInt(x, 10) || 0);
          if (v[0] > app[0] || (v[0] === app[0] && v[1] > app[1]) ||
              (v[0] === app[0] && v[1] === app[1] && (v[2] || 0) > (app[2] || 0))) {
            reject(new Error(`This save is from a newer version (v${obj.version}) than the app (v${window.BBGM_CONSTANTS.VERSION}) — update the app first, then import.`));
            return;
          }
          // Structural validation (v2.18.0, hostile QA): a file that parses
          // but can't be played used to be persisted and THEN blow up in
          // startGame — the good save was gone and the toast said "Import
          // failed". Nothing is written until the object can stand up.
          const structural = structuralSaveError(obj);
          if (structural) {
            reject(new Error(`${structural} — import aborted, your current save is untouched.`));
            return;
          }
          // Persist FIRST, swap the live state only on success (0.46.0):
          // swapping first meant a failed put left the session running an
          // unsaved import while disk still held the old save — a crash
          // silently reverted the player hours back. Persist-before-resolve
          // also beats menu.js's success reload racing the debounced save.
          // v2.18.5: the save being replaced is copied to the backup slot
          // first; if that copy fails the import is refused outright.
          replaceSave(async () => {
            await persistImport(obj);
            clearLegacySave();
            return obj;
          }).then(resolve, reject);
        } catch (e) { reject(e); }
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });
  }

  // ---- Simulation-stop settings (0.21.0) ----------------------------------
  // Which league events halt a sim run and hand the decision to the user
  // instead of the AI. Defaults are merged lazily so old saves and newly
  // added toggles both work without a migration. The game is as deep as
  // the player wants it: turn a stop off and the AI quietly handles that
  // event exactly as it did before 0.21.0.
  const SIM_STOP_DEFAULTS = {
    injury: true,      // IL injury on your club → you choose the call-up
    ilReturn: true,    // IL activation needing a send-down → you choose who
    dayToDay: false,   // minor day-to-day knocks (no roster move) → notice only
    tradeOffer: true,  // a rival GM sends you a trade offer
    deadline: true,    // heads-up 3 days before the July 31 trade deadline
    waiverWire: true,  // a claimable player (48+ OVR) hits the waiver wire
    promotion: true,   // a farmhand outplays a big-league roster spot (0.38.0)
    inboxMail: false,  // a letter lands in the inbox mid-run (0.63.0)
    weeklyPaper: true, // Monday morning: stop to read The NABL Ledger (0.73.0)
  };

  function simStops(s) {
    const st = s || state;
    return { ...SIM_STOP_DEFAULTS, ...((st && st.settings && st.settings.simStops) || {}) };
  }

  function setSimStop(s, key, value) {
    if (!s.settings) s.settings = {};
    if (!s.settings.simStops) s.settings.simStops = {};
    s.settings.simStops[key] = !!value;
  }

  // Helpers
  function getPlayer(id) {
    return state && state.players[id];
  }

  function getTeam(id) {
    return state && state.league.teams.find((t) => t.id === id);
  }

  function userTeam() {
    if (!state) return null;
    return getTeam(state.meta.userTeamId);
  }

  return {
    get, set, reset, subscribe, saveNow, load, hasSave, createGame,
    flushPending: () => saveTimer && saveNow(),
    exportToFile, importFromFile, setSaveBlocked, onSaveError,
    hasBackup, restoreBackup,
    getPlayer, getTeam, userTeam,
    simStops, setSimStop,
    // v2.18.0 test seams: import structural check + native save codec.
    structuralSaveError, gzipText, gunzipBase64, isGzipBase64,
  };
})();
