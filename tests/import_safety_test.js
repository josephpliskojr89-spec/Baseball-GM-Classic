// Import safety (v2.18.5, hostile QA round 2): a broken save file can
// never replace the good one. Runs the REAL importFromFile / restoreBackup
// path against a mocked native Filesystem (the Android shell's storage),
// with a sentinel good save on disk, and checks after every candidate
// that the sentinel is byte-identical. See tests/hostile/REPORT.md #1.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const files = [
  'js/data/constants.js', 'js/data/name_pools.js', 'js/data/intl_name_pools.js',
  'js/data/city_pools.js', 'js/data/teams.js', 'js/util/rng.js', 'js/util/dates.js',
  'js/state.js',
  'js/generation/ballparks.js', 'js/generation/league.js', 'js/generation/players.js',
  'js/engine/schedule.js', 'js/engine/stats.js', 'js/engine/injuries.js',
  'js/engine/fatigue.js', 'js/engine/roster.js', 'js/engine/progression.js',
  'js/engine/minors.js', 'js/engine/flavorleagues.js', 'js/engine/trades.js',
  'js/engine/freeagency.js', 'js/engine/waivers.js', 'js/engine/staff.js',
  'js/engine/scouting.js', 'js/engine/draft.js', 'js/engine/intl.js', 'js/engine/rule5.js',
  'js/engine/awards.js', 'js/engine/simulation.js', 'js/engine/standings.js',
  'js/engine/offseason.js',
];

// ---- Mocked Android shell storage ------------------------------------------
const disk = new Map();
const Filesystem = {
  writeFile: ({ path: p, data }) => { disk.set(p, data); return Promise.resolve(); },
  readFile: ({ path: p }) => disk.has(p) ? Promise.resolve({ data: disk.get(p) }) : Promise.reject(new Error('File does not exist')),
  stat: ({ path: p }) => disk.has(p) ? Promise.resolve({}) : Promise.reject(new Error('File does not exist')),
  deleteFile: ({ path: p }) => { disk.delete(p); return Promise.resolve(); },
};
class File { constructor(parts, name) { this.text = parts.join(''); this.name = name; } }
class FileReader {
  readAsText(file) { this.result = file.text; setTimeout(() => this.onload && this.onload(), 0); }
}
const sandbox = { window: {}, console, Math, JSON, Array, Object, Date, Promise, Number, String,
  CompressionStream, DecompressionStream, Response, TextEncoder, TextDecoder, Uint8Array,
  btoa, atob, setTimeout, clearTimeout, File, FileReader };
sandbox.window.Capacitor = { isNativePlatform: () => true, Plugins: { Filesystem } };
sandbox.window.CompressionStream = CompressionStream;
sandbox.window.FileReader = FileReader;
vm.createContext(sandbox);
for (const f of files) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
const W = sandbox.window;
const ST = W.BBGM_STATE;
let pass = 0, fail = 0;
const check = (ok, label) => { console.log((ok ? '✓ ' : '✗ ') + label); ok ? pass++ : fail++; };
const MAIN = 'bbgm-classic-save.json', BACKUP = 'bbgm-classic-save.backup.json';

// ---- A healthy in-season save --------------------------------------------
const rng = W.BBGM_RNG.makeRng(4242);
const league = W.BBGM_LEAGUE_GEN.generate(rng);
const players = W.BBGM_PLAYER_GEN.generate(rng, league);
const schedule = W.BBGM_SCHEDULE.generate(rng, league, 2026);
const good = { version: W.BBGM_CONSTANTS.VERSION, meta: { seed: 4242, userTeamId: league.teams[0].id,
  currentDate: { year: 2026, month: 6, day: 10 }, gamesPlayedByTeam: {} },
  league: { teams: league.teams, schedule }, players, news: [], freeAgents: [], history: { seasons: [] } };
W.BBGM_STAFF.ensureStaff(good); W.BBGM_SCOUT.ensureTiers(good);
for (const t of league.teams) W.BBGM_ROSTER.safeRebuild(good, t);
const clone = (o) => JSON.parse(JSON.stringify(o));
const asFile = (o) => new File([JSON.stringify(o)], 'save.json');
const tryImport = async (o) => { try { await ST.importFromFile(asFile(o)); return null; } catch (e) { return String(e.message || e); } };

(async () => {
  // Sentinel: the good save lands on disk through the real import path.
  const err0 = await tryImport(good);
  check(err0 === null && disk.has(MAIN), `the healthy save imports (${err0 || 'ok'})`);
  const sentinel = disk.get(MAIN);
  check(ST.isGzipBase64(sentinel), 'native save on disk is gzip-compressed');

  // ---- Broken candidates: every one must be refused with disk untouched ----
  const aiTeam = good.league.teams[3];
  const candidates = [
    ['null game', c => c.league.schedule.games.push(null)],
    ['empty schedule', c => { c.league.schedule.games = []; }],
    ['missing season end', c => { delete c.league.schedule.seasonEnd; }],
    ['game beyond season', c => { c.league.schedule.games[0].date = c.league.schedule.seasonEnd; }],
    ['missing opponent', c => { c.league.schedule.games[0].awayId = 'ghost'; }],
    ['duplicate game ID', c => { c.league.schedule.games[0].gameId = c.league.schedule.games[1].gameId; }],
    ['missing record', c => { delete c.league.teams[0].seasonRecord; }],
    ['duplicate club', c => { c.league.teams[3].id = c.league.teams[2].id; }],
    ['impossible calendar date', c => { c.meta.currentDate = { year: 2026, month: 2, day: 31 }; }],
    ['invalid offseason phase', c => { c.meta.offseasonPhase = 'winter'; }],
    ['null season', c => c.history.seasons.push(null)],
    ['active and IL', c => { c.league.teams[3].il = [aiTeam.roster[0]]; }],
    ['two active owners', c => c.league.teams[4].roster.push(aiTeam.roster[0])],
    ['minors and IL overlap', c => { c.league.teams[3].il = [aiTeam.minors[0]]; }],
    ['wrong owner', c => { c.players[aiTeam.roster[0]].teamId = c.meta.userTeamId; }],
    ['free agent still owned', c => c.freeAgents.push(aiTeam.roster[0])],
    ['closer alone with no rotation', c => {
      const t = c.league.teams[3];
      t.roster = t.roster.filter(id => !c.players[id].isPitcher || id === t.closer);
      t.rotation = []; t.bullpen = [];
    }],
    ['unsigned market listing for rostered player', c => {
      W.BBGM_FA.buildMarket(c);
      W.BBGM_FA.addMarketEntry(c, c.players[aiTeam.roster[0]]);
    }],
    ...['ds', 'active', 'complete'].map(phase => ['empty bracket ' + phase, c => {
      c.postseason = { phase, series: [], games: [] };
    }]),
    ...['inbox', 'news', 'pendingDecisions'].flatMap(key =>
      [null, {}].map(record => [key + ' ' + JSON.stringify(record), c => { c[key] = [record]; }])),
    ...['entries', 'userOffers'].flatMap(key =>
      [null, {}].map(record => [key + ' ' + JSON.stringify(record), c => {
        c.faMarket = { round: 0, totalRounds: 8, entries: [], userOffers: [], [key]: [record] };
      }])),
    ['empty AI', c => { c.league.teams[3].roster = []; }],
    ['no lineup card', c => { c.league.teams[3].lineupRH = []; c.league.teams[3].lineupLH = []; }],
    ['eight AI players', c => { c.league.teams[3].roster = aiTeam.roster.slice(0, 8); }],
    ['duplicate pitcher', c => { c.league.teams[3].roster = Array(9).fill(aiTeam.rotation[0]); }],
    ['too few hitters', c => { c.league.teams[3].roster = aiTeam.roster.filter(id => c.players[id].isPitcher); }],
    ...[
      ps => { ps.phase = 'ds'; },
      ps => { ps.phase = 'complete'; },
      ps => { ps.seeds.east[0] = 'ghost'; },
      ps => { ps.series.pop(); },
      ps => { ps.series[0].highId = 'ghost'; },
      ps => { ps.series[0].nextDate = null; },
      ps => { ps.series[0].bestOf = 4; },
      ps => { delete ps.games; },
      ps => { ps.games.push(null); },
    ].map(mutate => [String(mutate), c => mutate(W.BBGM_OFFSEASON.startPostseason(c))]),

    ['null player entry', (c) => { c.players['ghost'] = null; }],
    ['shapeless player entry', (c) => { c.players['blob'] = { name: 'Blob' }; }],
    ['player without ratings on a roster', (c) => { const id = aiTeam.roster[0]; delete c.players[id].ratings; }],
    ['pitcherless in-season roster', (c) => {
      const t = c.league.teams[3];
      t.roster = t.roster.filter((id) => !c.players[id].isPitcher);
      t.rotation = []; t.bullpen = [];
    }],
    ['roster of ghosts', (c) => { c.league.teams[4].roster = ['nobody1', 'nobody2', 'nobody3']; }],
    ['malformed postseason', (c) => { c.postseason = { phase: 'active', series: 'not-a-list' }; }],
    ['postseason with a null series', (c) => { c.postseason = { phase: 'active', series: [null], games: [] }; }],
    ['minors list that is a string', (c) => { c.league.teams[5].minors = 'AAA'; }],
    ['inbox that is an object', (c) => { c.inbox = { msg1: {} }; }],
    ['FA market without entries', (c) => { c.faMarket = { round: 0, userOffers: [] }; }],
    ['history that is an array', (c) => { c.history = []; }],
    ['user roster too short', (c) => { c.league.teams[0].roster = c.league.teams[0].roster.slice(0, 5); }],
    ['bad calendar', (c) => { c.meta.currentDate = { year: 'x', month: 99, day: -1 }; }],
  ];
  const originalWrite = Filesystem.writeFile;
  let attempts = 0;
  Filesystem.writeFile = args => { attempts++; return originalWrite(args); };
  let refused = 0, untouched = 0;
  for (const [label, mutate] of candidates) {
    const c = clone(good);
    mutate(c);
    const err = await tryImport(c);
    const same = disk.get(MAIN) === sentinel;
    if (err) refused++;
    if (same) untouched++;
    if (!err || !same) console.log(`   ✗ ${label}: ${err ? 'refused' : 'ACCEPTED'}, disk ${same ? 'untouched' : 'CHANGED'}`);
  }
  Filesystem.writeFile = originalWrite;
  check(!attempts, "no persistence attempts for malformed candidates");
  check(refused === candidates.length, `every broken candidate is refused (${refused}/${candidates.length})`);
  check(untouched === candidates.length, `the good save on disk is byte-identical after every refusal (${untouched}/${candidates.length})`);
  check(!disk.has(BACKUP), 'no backup slot is written for a refused import');
  check(JSON.stringify(ST.get().meta.currentDate) === JSON.stringify(good.meta.currentDate), 'the live state still points at the good save');

  // ---- A valid second import: the replaced save goes to the backup slot ----
  const later = clone(good);
  later.meta.currentDate = { year: 2026, month: 8, day: 1 };
  const err1 = await tryImport(later);
  check(err1 === null && disk.get(MAIN) !== sentinel, `a valid import replaces the main save (${err1 || 'ok'})`);
  check(disk.get(BACKUP) === sentinel, 'the replaced save is in the backup slot, byte-identical');
  check(await ST.hasBackup(), 'hasBackup() sees the slot');
  check(ST.get().meta.currentDate.month === 8, 'the live state is the imported save');

  // ---- Restore: the backup comes back as the main save ----------------------
  await ST.restoreBackup();
  check(disk.get(MAIN) === sentinel, 'restoreBackup() puts the previous save back on disk');
  check(ST.get().meta.currentDate.month === 6, 'the live state is the restored save');

  // ---- A backup write failure aborts the import -----------------------------
  const realWrite = Filesystem.writeFile;
  Filesystem.writeFile = ({ path: p, data }) => p === BACKUP ? Promise.reject(new Error('disk full')) : realWrite({ path: p, data });
  const err2 = await tryImport(later);
  Filesystem.writeFile = realWrite;
  check(err2 && /back up/.test(err2) && disk.get(MAIN) === sentinel, `a failed backup write refuses the import and leaves the main save alone (${err2 && err2.slice(0, 40)}…)`);

  const older = await ST.gzipText(JSON.stringify(later));
  const read = Filesystem.readFile;
  for (const [label, raw, error, prior] of [
    ['transient read', sentinel, 'I/O failure'],
    ['permission failure', sentinel, 'Permission denied', older],
    ['empty file', '', null, older],
    ['JSON null', 'null', null, older],
    ['bad JSON', '{oops', null, older],
    ['bad gzip', 'H4sIAAAA', null, older],
  ]) {
    disk.set(MAIN, raw);
    if (prior) disk.set(BACKUP, prior); else disk.delete(BACKUP);
    const live = ST.get();
    const before = JSON.stringify(live);
    let writes = 0;
    Filesystem.writeFile = args => { writes++; return realWrite(args); };
    Filesystem.readFile = args => {
      Filesystem.readFile = read;
      return error ? Promise.reject(new Error(error)) : read(args);
    };
    const msg = await tryImport(later);
    Filesystem.writeFile = realWrite;
    check(msg && /read/i.test(msg) && /abort/i.test(msg) && !writes &&
      disk.get(MAIN) === raw && disk.get(BACKUP) === prior &&
      ST.get() === live && JSON.stringify(live) === before, label + ' aborts without writes or live changes');
  }
  disk.set(MAIN, sentinel);
  disk.set(BACKUP, older);
  for (const slot of [BACKUP, MAIN]) {
    const live = ST.get();
    Filesystem.writeFile = args => args.path === slot ? Promise.reject(new Error('full')) : realWrite(args);
    const msg = await tryImport(later);
    Filesystem.writeFile = realWrite;
    check(msg && ST.get() === live && disk.get(MAIN) === sentinel && disk.get(BACKUP) === older,
      'failed write preserves both slots and live state: ' + slot);
  }

  for (const slot of [BACKUP, MAIN]) {
    const live = ST.get();
    Filesystem.writeFile = args => {
      if (args.path !== slot) return realWrite(args);
      Filesystem.writeFile = realWrite;
      disk.set(slot, 'partial');
      return Promise.reject(new Error('interrupted write'));
    };
    const msg = await tryImport(later);
    Filesystem.writeFile = realWrite;
    check(msg && ST.get() === live && disk.get(MAIN) === sentinel && disk.get(BACKUP) === older,
      'recover after native write truncates ' + slot);
  }

  const legacy = clone(good);
  legacy.version = '0.3.0';
  delete legacy.news;
  delete legacy.history;
  check(await tryImport(legacy) === null, 'oldest supported version with optional sections absent');
  const thin = clone(good);
  const team = thin.league.teams[3];
  team.roster = [team.rotation[0], ...team.roster.filter(id => !thin.players[id].isPitcher).slice(0, 8)];
  team.lineupLH = [];
  thin.players[team.roster[1]].currentInjury = { daysRemaining: 1 };
  check(await tryImport(thin) === null, 'nine distinct players with temporary injury and fallback lineup');

  const winter = clone(good);
  winter.meta.offseasonPhase = 'freeAgency';
  winter.league.teams[3].roster = [];
  const free = winter.players[winter.league.teams[1].roster[0]];
  W.BBGM_FA.releaseToPool(winter, free, 'released');
  const market = W.BBGM_FA.buildMarket(winter);
  market.userOffers.push({ playerId: free.id, years: 1, total: 0.7 });
  check(await tryImport(winter) === null, 'winter roster awaiting spring rebuilding');
  const summer = clone(good);
  const depth = summer.players[summer.league.teams[1].roster[0]];
  W.BBGM_FA.releaseToPool(summer, depth, 'released');
  const closed = W.BBGM_FA.buildMarket(summer);
  closed.round = closed.totalRounds;
  check(!W.BBGM_FA.signMidSeason(summer, summer.league.teams[0], depth.id) &&
    await tryImport(summer) === null, 'closed winter listing survives a summer minor-league signing');
  const october = clone(good);
  const O = W.BBGM_OFFSEASON;
  const ps = O.startPostseason(october);
  october.meta.currentDate = ps.series[0].nextDate;
  check(await tryImport(october) === null, 'engine active bracket with future placeholders imports');
  const s = ST.get();
  for (let day = 0; day < 60 && s.postseason.phase === 'active'; day++) {
    O.simPostseasonDay(s, s.meta.currentDate);
    s.meta.currentDate = W.BBGM_DATES.addDays(s.meta.currentDate, 1);
    if (ST.structuralSaveError(s)) throw Error(ST.structuralSaveError(s));
  }
  const invalid = clone(s);
  invalid.postseason.series.find(x => x.tag === 'ws').winnerId = 'ghost';
  const priorMain = disk.get(MAIN);
  check(await tryImport(invalid) && disk.get(MAIN) === priorMain && ST.get() === s,
    'completed bracket requires a real World Series winner');
  check(s.postseason.phase === 'complete' && await tryImport(s) === null &&
    !!O.finalizePostseason(ST.get()).champion, 'imported bracket simulates, reimports and finalizes');

  // Ordinary Continue, autosave and reset use the same storage as import.
  const rejected = async promise => { try { await promise; return false; } catch { return true; } };
  const stat = Filesystem.stat, del = Filesystem.deleteFile;
  disk.set(MAIN, sentinel);
  disk.set(BACKUP, older);
  Filesystem.stat = async () => { throw Error('permission denied'); };
  check(await rejected(ST.hasSave()), 'stat failure is not an empty slot');
  Filesystem.stat = stat;
  const beforeCreate = ST.get();
  check(await rejected(ST.createGame(later, false)) && disk.get(MAIN) === sentinel && ST.get() === beforeCreate,
    'New Game rechecks an unconfirmed slot before replacing it');
  Filesystem.writeFile = async args => {
    await realWrite(args);
    Filesystem.writeFile = realWrite;
    throw Error('interrupted write');
  };
  check(await rejected(ST.createGame(later, true)) && disk.get(MAIN) === sentinel && disk.get(BACKUP) === older &&
    ST.get() === beforeCreate, 'failed native New Game write restores the prior game');
  Filesystem.writeFile = realWrite;
  Filesystem.readFile = async () => { throw Error('permission denied'); };
  check(await rejected(ST.load()) && ST.get() === beforeCreate && disk.get(MAIN) === sentinel,
    'failed Continue without a legacy copy preserves live state');
  Filesystem.readFile = read;
  let legacyText = JSON.stringify(later);
  sandbox.localStorage = { getItem: () => legacyText, removeItem: () => { legacyText = null; } };
  for (const raw of [sentinel, '{bad']) {
    disk.set(MAIN, raw);
    const live = ST.get();
    if (raw === sentinel) Filesystem.readFile = async () => { throw Error('I/O'); };
    check(await rejected(ST.load()) && ST.get() === live && disk.get(MAIN) === raw &&
      disk.get(BACKUP) === older && legacyText, 'Continue read/decode failure cannot promote stale legacy data');
    Filesystem.readFile = read;
    legacyText = JSON.stringify(later);
  }
  disk.delete(MAIN);
  check((await ST.load()).meta.currentDate.month === 8 && disk.has(MAIN) && !legacyText,
    'confirmed absence still migrates a legacy save');
  Filesystem.deleteFile = async () => { throw Error('permission denied'); };
  const beforeReset = ST.get();
  check(await rejected(ST.reset()) && ST.get() === beforeReset && disk.has(MAIN),
    'failed deletion preserves live state and reports failure');
  Filesystem.deleteFile = del;
  await ST.load();
  for (const reset of [false, true]) {
    let release, entered;
    const started = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    Filesystem.writeFile = async args => {
      Filesystem.writeFile = realWrite;
      entered();
      await gate;
      return realWrite(args);
    };
    ST.get().meta.currentDate.day = 11;
    const first = ST.saveNow();
    await started;
    ST.get().meta.currentDate.day = 12;
    const second = reset ? ST.reset() : ST.saveNow();
    await Promise.race([second, new Promise(resolve => setTimeout(resolve, 150))]);
    release();
    await Promise.all([first, second]);
    if (reset) check(!disk.has(MAIN) && !ST.get(), 'late native save cannot resurrect reset game');
    else check((await ST.load()).meta.currentDate.day === 12, 'latest native save wins despite delayed first write');
  }
  check(!await ST.hasSave(), 'missing native file is still recognized');

  const oldSlot = disk.get(BACKUP);
  legacyText = 'broken';
  check(await tryImport(good) && !disk.has(MAIN) && disk.get(BACKUP) === oldSlot && !ST.get(),
    'a malformed legacy-only save cannot be overwritten by import');
  const legacyJSON = legacyText = JSON.stringify(later);
  check(await tryImport(good) === null && disk.get(BACKUP) === legacyJSON && !legacyText,
    'import backs up a legacy-only save before replacement');
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('test crashed:', e); process.exit(1); });
