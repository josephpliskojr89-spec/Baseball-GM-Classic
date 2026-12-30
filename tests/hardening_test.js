// Hardening (v2.18.0): every hole the hostile agent and the 25-season
// soak found, pinned as an engine-level refusal or heal. See
// tests/hostile/REPORT.md for the original findings.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = require('path').join(__dirname, '..');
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
const sandbox = { window: {}, console, Math, JSON, Array, Object, Date, Promise, Number,
  CompressionStream, DecompressionStream, Response, TextEncoder, TextDecoder, Uint8Array,
  btoa, atob, setTimeout, clearTimeout };
sandbox.window.CompressionStream = CompressionStream;
vm.createContext(sandbox);
for (const f of files) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
const W = sandbox.window;
let pass = 0, fail = 0;
const check = (ok, label) => { console.log((ok ? '✓ ' : '✗ ') + label); ok ? pass++ : fail++; };
const R = W.BBGM_ROSTER, FA = W.BBGM_FA, TR = W.BBGM_TRADES, INTL = W.BBGM_INTL;

const rng = W.BBGM_RNG.makeRng(1999);
const league = W.BBGM_LEAGUE_GEN.generate(rng);
const players = W.BBGM_PLAYER_GEN.generate(rng, league);
const schedule = W.BBGM_SCHEDULE.generate(rng, league, 2026);
const state = { version: 'x', meta: { seed: 1999, userTeamId: league.teams[0].id,
  currentDate: { year: 2026, month: 6, day: 10 }, gamesPlayedByTeam: {} },
  league: { teams: league.teams, schedule }, players, news: [], freeAgents: [], history: { seasons: [] } };
W.BBGM_STAFF.ensureStaff(state); W.BBGM_SCOUT.ensureTiers(state);
for (const t of league.teams) R.safeRebuild(state, t);
const user = league.teams[0], rival = league.teams[1];

// ---- 1. Rotation ∩ bullpen (the 40-start season) --------------------------
{
  const t = league.teams[5];
  const arm = players[t.rotation[0]];
  t.rotation = t.rotation.slice(0, 4);           // shrink: ensureRotation must pad
  t.bullpen = t.bullpen || [];
  if (!t.bullpen.includes(arm.id)) t.bullpen.push(arm.id);   // plant him in the pen too
  const sp = W.BBGM_SIM.pickStarter(t, players, state, false);
  const overlap = (t.rotation || []).filter((id) => (t.bullpen || []).includes(id));
  check(!!sp && t.rotation.length === 5 && overlap.length === 0,
    `ensureRotation pads to 5 and nobody sits in rotation AND bullpen (overlap ${overlap.length})`);
}

// ---- 2. Contract shape + offer stacking ------------------------------------
{
  FA.buildMarket(state);
  state.faMarket = state.faMarket || { entries: [], userOffers: [], round: 0, totalRounds: 8 };
  // Put ten real FAs on the market with asks that fit the cap one at a time.
  const pool = Object.values(players).filter((p) => !p.retired && p.status === 'active' && R.overall(p) >= 50).slice(0, 10);
  for (const p of pool) {
    FA.releaseToPool(state, p, 'released');
    FA.addMarketEntry(state, p);
  }
  state.meta.offseasonPhase = 'freeAgency';
  // A stale or damaged market must never sell a player from another club.
  {
    const s = JSON.parse(JSON.stringify(state));
    const p = s.players[s.league.teams[1].roster[0]];
    const e = FA.addMarketEntry(s, p);
    Object.assign(e, { tier: 1, askTotal: 1, askAAV: 1, askYears: 1 });
    s.league.teams[0].payrollBase = 500;
    check(!!FA.makeUserOffer(s, p.id, 1, 5), 'cannot bid on a rostered market entry');
    s.faMarket.userOffers = [{ playerId: p.id, years: 1, total: 100 }];
    const owners = () => s.league.teams.filter(t => t.roster.includes(p.id) || t.minors.includes(p.id));
    const owner = p.teamId;
    FA.resolveRound(s);
    check(owners().length === 1 && p.teamId === owner && !e.signedTeamId, 'resolution rechecks player availability');
  }
  // Isolate payroll from roster trims, rival budgets and valuation noise.
  function bidding(payroll) {
    const s = JSON.parse(JSON.stringify(state));
    const [club, ...others] = s.league.teams;
    for (const other of others) other.payrollBase = 0;
    club.payrollBase = 99;
    club.roster = [];
    club.il = [];
    club.tradeCash = { out: payroll };
    for (const e of s.faMarket.entries) Object.assign(e, { tier: 1, askYears: 1, askTotal: 0.74, askAAV: 0.74 });
    const offer = (i, years = 2, total = 15.1) => FA.makeUserOffer(s, pool[i].id, years, total);
    return { s, club, offer };
  }
  {
    const { s, offer } = bidding(96.4);
    check(!!offer(0) && !s.faMarket.userOffers.length, '96.4 + rounded 7.6 exceeds 103.95');
    check(!!offer(0, 2, 15.06), 'normalize to stored 15.1 before checking');
  }
  {
    const { s, club, offer } = bidding(96.3);
    check(!offer(0) && FA.resolveRound(s).length === 1 &&
      s.players[pool[0].id].contract.annualSalary === 7.6 && FA.computePayroll(club, s.players) === 103.9,
      '96.3 + rounded 7.6 fits and signs');
  }
  {
    const { s, club, offer } = bidding(96.3);
    const placed = !offer(0);
    club.tradeCash.out = 96.4;
    check(placed && !FA.resolveRound(s).length && s.faMarket.withdrawn[0].playerId === pool[0].id,
      'rounded stale bid withdrawn at resolution');
  }
  {
    const { offer } = bidding(88);
    check(!offer(0) && !offer(1) && !!offer(2, 1, 0.8), 'two standing offers reserve 15.2');
  }
  {
    const { s, club, offer } = bidding(88.7);
    const placed = !offer(0) && !offer(1);
    club.tradeCash.out = 88.8;
    check(placed && FA.resolveRound(s).length === 1 && s.faMarket.withdrawn.length === 1 &&
      FA.computePayroll(club, s.players) === 96.4, 'second signing sees updated books');
  }
  {
    const { s, club, offer } = bidding(97.4);
    club.payrollBase = 100;
    check(!offer(0) && FA.resolveRound(s).length === 1, 'exact cap signs');
    club.tradeCash.out = 50.1;
    club.roster = [];
    check(!offer(1, 1, 32.2) && !offer(2, 1, 22.7) && FA.resolveRound(s).length === 2,
      '50.1 + 32.2 + 22.7 is exactly 105 despite floating point');
  }
  {
    const { s, offer } = bidding(0);
    check(!offer(0, 1, 0.74) && FA.resolveRound(s).length === 1 &&
      s.players[pool[0].id].contract.annualSalary === 0.74, 'league minimum survives offer normalization');
  }
  for (const years of [1, 2, 3, 4, 5]) {
    const { s, offer } = bidding(0);
    const minimum = 74 * years / 100;
    const placed = !offer(0, years, minimum) && s.faMarket.userOffers[0].total === minimum;
    const rejected = !!offer(0, years, minimum - 0.01);
    FA.resolveRound(s);
    const c = s.players[pool[0].id].contract;
    check(placed && rejected && c?.annualSalary === 0.74 && c.totalValue === minimum,
      'minimum salary, bid and contract total agree for ' + years + ' years');
  }
  {
    const { s, club, offer } = bidding(0);
    const ids = s.league.teams.find(t => t.roster.length >= 25).roster.splice(0, 25);
    club.roster = ids.slice(0, 24);
    club.il = ids.slice(24);
    ids.forEach((id, i) => { s.players[id].contract = { annualSalary: i < 23 ? 4 : i === 23 ? 10.5 : 0.74 }; });
    check(ids.length === 25 && Math.abs(ids.reduce((n, id) => n + s.players[id].contract.annualSalary, 0) - 103.24) < 1e-9,
      'payroll fixture has 23 × 4, 10.50 and 0.74');
    check(!!offer(0, 1, 0.74), '103.24 including IL plus 0.74 exceeds 103.95');
    club.tradeCash.in = 0.03;
    const placed = !offer(0, 1, 0.74);
    club.tradeCash.out = 0.01;
    check(placed && !FA.resolveRound(s).length && s.faMarket.withdrawn?.length === 1 && s.faMarket.withdrawn[0].payroll === 103.22,
      'exact cap with trade cash is legal, 0.01 increase withdraws at resolution');
  }
  {
    const { s, offer } = bidding(102.47);
    check(!offer(0, 1, 0.74) && !offer(1, 1, 0.74) && FA.resolveRound(s).length === 2,
      'two minimum offers sign at exact 103.95 cap');
  }
  const bad = [[0, 10], [99, 100], [2.5, 10], [1, Infinity], [1, NaN], [1, -5], [3, 1]];
  const refused = bad.filter(([y, t]) => FA.makeUserOffer(state, pool[0].id, y, t) !== null).length;
  check(refused === bad.length, `garbage FA offers refused (${refused}/${bad.length}: years 0/99/2.5, Infinity/NaN/negative, sub-minimum)`);
  const payroll = FA.computePayroll(user, players);
  const cap = user.payrollBase;
  const room = Math.max(1, cap * 1.05 - payroll);
  let placed = 0;
  for (const p of pool) if (FA.makeUserOffer(state, p.id, 1, Math.max(0.74, room * 0.6)) === null) placed++;
  check(placed >= 1 && placed <= 2, `standing offers count as committed money — ${placed} of 10 offers at 60% of room could be placed`);
  const ext = players[user.roster[0]];
  const extBad = [[0, 1], [99, 1e6], [1, Infinity], [2.5, 50]].filter(([y, t]) => FA.offerExtension(state, ext, y, t) !== null).length;
  check(extBad === 4, 'garbage extension offers refused (years 0/99/2.5, Infinity)');

  // v2.18.5 (hostile QA round 2): offer -> extension -> resolve. The
  // offer fit when placed; the extension signed afterwards ate the room;
  // resolution must withdraw the stale offer instead of signing the club
  // over budget.
  state.faMarket.userOffers = [];
  const target = pool.find((p) => state.faMarket.entries.some((e) => e.playerId === p.id && !e.signedTeamId));
  const payrollNow = FA.computePayroll(user, players);
  user.payrollBase = Math.round((payrollNow + 6) / 1.05 * 10) / 10;       // exactly $6M of room
  const offerErr = FA.makeUserOffer(state, target.id, 1, 5);               // $5M AAV fits today
  const extP = user.roster.map((id) => players[id]).find((p) => p.contract && !FA.extensionTalks(state, p).closed);
  const talks = FA.extensionTalks(state, extP);
  const extErr = FA.offerExtension(state, extP, talks.askYears, Math.round(talks.askTotal * 3 * 10) / 10); // blow-away: accepted
  const payrollAfterExt = FA.computePayroll(user, players);
  const roomLeft = user.payrollBase * 1.05 - payrollAfterExt;
  let withdrawn = null, guard = 0;
  while (!withdrawn && guard++ < 8) {
    FA.resolveRound(state);
    withdrawn = (state.faMarket.withdrawn || []).find((w) => w.playerId === target.id);
    const entry = state.faMarket.entries.find((e) => e.playerId === target.id);
    if (entry.signedTeamId) break;
  }
  const entry = state.faMarket.entries.find((e) => e.playerId === target.id);
  const payrollEnd = FA.computePayroll(user, players);
  check(offerErr === null && extErr === null && roomLeft < 5,
    `fixture: offer placed ($5M into $6M room), extension accepted, room now $${roomLeft.toFixed(1)}M`);
  check(!!withdrawn && entry.signedTeamId !== user.id && !state.faMarket.userOffers.some((o) => o.playerId === target.id),
    `a standing offer that no longer fits is withdrawn at resolution, not signed (${withdrawn ? 'withdrawn round ' + withdrawn.round : 'NOT withdrawn'}; signed by ${entry.signedTeamId || 'nobody'})`);
  check(payrollEnd <= user.payrollBase * 1.05 + 1e-9, `payroll stays inside the budget ($${payrollEnd.toFixed(1)}M of $${user.payrollBase}M ×1.05)`);
  state.faMarket.userOffers = [];
  state.meta.offseasonPhase = null;
}

// A direct winter release enters the live market even after signing there.
{
  const s = JSON.parse(JSON.stringify(state));
  const t = s.league.teams[0];
  const p = s.players[t.roster[0]];
  p.contract = { annualSalary: 5.4, years: 1 };
  const before = FA.payrollLedger(t, s.players);
  s.meta.offseasonPhase = 'freeAgency';
  const m = FA.buildMarket(s);
  const listed = () => m.entries.filter(e => e.playerId === p.id);
  FA.releaseToPool(s, p, 'released');
  check(Math.abs(before - FA.payrollLedger(t, s.players) - 5.4) < 1e-8 &&
    listed().length === 1 && !listed()[0].signedTeamId && FA.availableForBid(s, p.id),
    'winter release frees payroll and creates one live market listing');
  const entry = listed()[0] || FA.addMarketEntry(s, p);
  FA.signPlayer(s, t, p, 1, 5.4, entry);
  FA.releaseToPool(s, p, 'released');
  check(listed().length === 1 && !listed()[0].signedTeamId && s.freeAgents.filter(id => id === p.id).length === 1,
    're-release reopens the signed listing exactly once');
  m.round = m.totalRounds;
  const late = s.players[t.minors[0]];
  FA.releaseToPool(s, late, 'released');
  check(s.freeAgents.includes(late.id) && !m.entries.some(e => e.playerId === late.id),
    'closed winter market stays closed');
}

// ---- 3. Injury-aware trade value -------------------------------------------
{
  const p = players[rival.roster[0]];
  const healthy = TR.tradeValue(p);
  p.ilStatus = { daysRemaining: 400 };
  p.currentInjury = { type: 'Tommy John', careerAltering: true };
  const hurt = TR.tradeValue(p);
  delete p.ilStatus; delete p.currentInjury;
  check(hurt < healthy * 0.5, `a 400-day career-altering injury prices in (TV ${healthy.toFixed(1)} → ${hurt.toFixed(1)})`);
}

// ---- 4. Trade proposal validation ------------------------------------------
{
  const mine = players[user.roster[0]], theirs = players[rival.roster[0]];
  const third = players[league.teams[2].roster[0]];
  const r1 = TR.evaluateProposal(state, rival, [third], [theirs], 0, 0, 0, 0);
  check(r1.verdict === 'reject' && /own organization/.test(r1.feedback), 'giving a third club\'s player is refused');
  const r2 = TR.evaluateProposal(state, rival, [mine, mine], [theirs], 0, 0, 0, 0);
  check(r2.verdict === 'reject' && /twice/.test(r2.feedback), 'a duplicated player is refused');
  const r3 = TR.evaluateProposal(state, rival, [mine], [theirs], 1e9, 0, 0, 0);
  const r4 = TR.evaluateProposal(state, rival, [mine], [theirs], Infinity, 0, 0, 0);
  check(r3.verdict === 'reject' && r4.verdict === 'reject', 'cash of 1e9 / Infinity is refused');
}

// ---- 5. Intl signing guards --------------------------------------------------
{
  INTL.generateClass(state, 2027);
  state.meta.currentDate = { year: 2027, month: 1, day: 20 };
  INTL.openWindow(state);
  check(state.intl.phase === 'window' && state.intl.windowStep === 1, 'window opens on signing day');
  const top = state.intl.board[0];
  {
    const s = JSON.parse(JSON.stringify(state));
    const i = s.intl, second = i.board[1];
    for (const t of s.league.teams) i.budgets[t.id].restricted = t.id !== user.id && t.id !== rival.id;
    Object.assign(i.budgets[user.id], { pool: 6, spent: 0 });
    i.budgets[rival.id].pool = 1;
    i.prospects[top].ask = 1;
    i.prospects[second].ask = 4.7;
    i.userOffers = { [top]: 0.1, [second]: 4.7 };
    const random = Math.random;
    let results;
    try {
      Math.random = () => { Math.random = random; return 0; }; // rival enters first auction
      results = INTL.advanceWindow(s).results;
    } finally { Math.random = random; }
    check(results.some(r => r.prospectId === top && !r.user && r.userOffer === 0.1) &&
      results.some(r => r.prospectId === second && r.user && r.userOffer === 4.7) &&
      i.budgets[user.id].spent === 4.7 && !Object.keys(i.userOffers).length,
      'won and lost bids clear together, retaining feedback and charging only the winner');
  }
  {
    const s = JSON.parse(JSON.stringify(state));
    const i = s.intl;
    const budget = i.budgets[user.id];
    Object.assign(budget, { pool: 6, spent: 0 });
    i.userLooks = i.board.slice(1, 1 + W.BBGM_SCOUT.targetedLooks(s, 'intl').budget);
    i.userOffers[top] = 5.9;
    const probe = JSON.parse(JSON.stringify(s));
    check(!INTL.buyExtraLook(probe, i.board[12]).ok && probe.intl.budgets[user.id].pool === 6,
      'paid trip cannot spend standing bids');
    check(!!TR.poolTradeBlocker(s, user.id, rival.id, 0.25) &&
      !TR.poolTradeBlocker(s, user.id, rival.id, 0.1), 'only uncommitted pool space can be traded');
    i.userOffers[top] = 5.8;
    check(INTL.buyExtraLook(s, i.board[12]).ok && budget.pool === 5.8,
      'paid trip can spend exactly the uncommitted balance');
    for (const t of s.league.teams) i.budgets[t.id].restricted = t.id !== user.id;
    let recap;
    try { recap = INTL.autoRunWindow(s); } catch (e) { console.log(e.message); }
    check(s.meta.userTeamId === user.id && recap?.userSignings.some(x => x.prospectId === top && x.bonus === 5.8),
      'automatic window honors pending bids before AI takes over');
  }
  {
    // A legacy save may have spent the rest of its pool on a trip
    // with bids outstanding. A clamped zero bid cannot win a player.
    const s = JSON.parse(JSON.stringify(state));
    for (const t of s.league.teams) s.intl.budgets[t.id].restricted = t.id !== user.id;
    s.intl.budgets[user.id].pool = 0;
    s.intl.userOffers[top] = 1;
    INTL.advanceWindow(s);
    check(!s.intl.signings.some(x => x.prospectId === top), 'exhausted pool cannot win a zero-dollar signing');
  }
  {
    const s = JSON.parse(JSON.stringify(state));
    s.intl.windowStep = 2;
    Object.assign(s.intl.budgets[user.id], { pool: 4, spent: 5, restricted: false });
    s.intl.prospects[top].ask = 0.21;
    const blocked = INTL.userSign(s, top).error;
    s.intl.prospects[top].ask = 0.20;
    check(blocked && INTL.userSign(s, top).signing && s.intl.budgets[user.id].spent === 5.2,
      'direct signing allows 130% and refuses one unit beyond');
  }
  for (const threshold of [5, 15, 30]) {
    const failures = [];
    for (const pool of [4, 5, 6, 7, 8, 9, 10]) for (const delta of [-1, 0, 1]) {
      const spent = (pool * (100 + threshold) + delta) / 100;
      const s = { meta: state.meta, league: { teams: [user] }, news: [],
        intl: { year: 2027, signings: [], budgets: { [user.id]: { pool, spent } } } };
      INTL.closeWindow(s);
      const ledger = s.intlLedger[user.id];
      const pct = threshold + delta / pool;
      const factor = pct > 15 ? 0.5 : pct > 5 ? 0.85 : null;
      if (ledger.penaltyMul !== factor || ledger.restrictedYears !== (pct > 30 ? 2 : 0) ||
          (factor && !s.news.some(n => n.body.includes(factor === 0.5 ? 'HALVED' : 'cut 15%')))) {
        failures.push([pool, spent]);
      }
    }
    check(!failures.length, 'international penalties and news at ' + threshold + '% ± $0.01M: ' + JSON.stringify(failures));
  }
  const r1 = INTL.userSign(state, top);
  check(!!r1.error, 'step-1 direct signing of a top name is refused');
  // Bid clamp: an absurd user bid is bounded by the remaining pool at resolution.
  const b = state.intl.budgets[user.id];
  state.intl.userOffers[top] = 99;
  const res = INTL.advanceWindow(state);
  const won = (state.intl.signings || []).find((s) => s.prospectId === top && s.teamId === user.id);
  check(!won || won.bonus <= b.pool + 1e-9, `a $99M bid can't exceed the pool (signed for $${won ? won.bonus : '—'}M of $${b.pool}M)`);
  // Step 2: the 130% ceiling first (the pool is nearly spent from the
  // clamped top-tier win), then the duplicate guard with money to spare.
  let blocked = 0, signed = 0;
  for (const id of state.intl.board) {
    const r = INTL.userSign(state, id);
    if (r.error && /league office/.test(r.error)) blocked++;
    else if (!r.error) signed++;
  }
  const bb = state.intl.budgets[user.id];
  check(blocked > 0 && bb.spent <= bb.pool * 1.30 + 0.5, `spending stops ~30% over the pool ($${bb.spent.toFixed(2)}M of $${bb.pool}M; ${blocked} blocked, ${signed} signed)`);
  bb.pool = 500;
  const mid = state.intl.board.find((id) => !(state.intl.signings || []).some((s) => s.prospectId === id));
  const first = INTL.userSign(state, mid);
  const again = INTL.userSign(state, mid);
  check(!first.error && !!again.error, 'the same prospect cannot be signed twice');
  // Date gate: a fresh class can't be resolved early.
  INTL.generateClass(state, 2028);
  state.meta.currentDate = { year: 2027, month: 6, day: 1 };
  const early = INTL.advanceWindow(state);
  check(early.blocked === true && state.intl.phase === 'scouting', 'a class whose window is not open cannot be resolved');
}

// ---- 6. Draft double-pick + Rule 5 once-per-winter -------------------------
{
  state.meta.currentDate = { year: 2027, month: 6, day: 30 };
  W.BBGM_DRAFT.generateClass(state);
  if (W.BBGM_DRAFT.startDraft) W.BBGM_DRAFT.startDraft(state); else state.draft.phase = 'live';
  const pid = state.draft.board ? state.draft.board[0] : Object.keys(state.draft.prospects)[0];
  const a = W.BBGM_DRAFT.makePick(state, pid);
  const bb = W.BBGM_DRAFT.makePick(state, pid);
  check(!!a && bb === null, 'the same prospect cannot be drafted twice');
  state.history.seasons.push({ year: 2027, records: {} });
  state.meta.offseasonPhase = 'freeAgency';
  state.meta.currentDate = { year: 2027, month: 12, day: 10 };
  const d1 = W.BBGM_RULE5.runDraft(state, { auto: true });
  const d2 = W.BBGM_RULE5.runDraft(state, { auto: true });
  check(!d1.already && d2.already === true && (state.rule5History || []).filter((h) => h.year === 2027).length === 1,
    'Rule 5 runs once per winter; a second call is a no-op');
  state.meta.offseasonPhase = null;
}

// ---- 7. Rule 5 doors + injured claim --------------------------------------
{
  const pick = Object.values(players).find((p) => p.rule5 && !p.retired);
  if (pick) {
    const club = league.teams.find((t) => t.id === pick.teamId);
    const home = league.teams.find((t) => t.id === pick.rule5.fromTeamId);
    FA.releaseToPool(state, pick, 'released');
    check(!pick.rule5 && pick.teamId === home.id && !(state.freeAgents || []).includes(pick.id),
      `releasing a Rule 5 pick sends him home instead (${pick.name} → ${home.abbr})`);
  } else {
    check(true, '(no Rule 5 pick landed this run — door covered by the soak)');
  }
  // Exercise the actual waiver handoff in isolation. A claimant cannot
  // take an injured player who still occupies a rival's active slot.
  const claimState = JSON.parse(JSON.stringify(state));
  const inj = claimState.players[rival.roster.find(id => !players[id].rule5)];
  inj.ilStatus = { daysRemaining: 30 };
  W.BBGM_WAIVERS.place(claimState, claimState.league.teams[1], inj);
  const claimant = claimState.league.teams[3];
  W.BBGM_WAIVERS.awardClaim(claimState, claimant, inj);
  check((claimant.il || []).includes(inj.id) && !claimant.roster.includes(inj.id) && inj.rosterStatus === 'IL',
    'an injured waiver claim joins the IL, not the 26-man');
  delete inj.ilStatus;
}

// ---- 8. Minimum pay + FA-phase heal ----------------------------------------
{
  const p = players[user.roster[2]];
  p.contract = { years: 1, annualSalary: 0.3, totalValue: 0.3 };
  R.enforceMinimumPay(state, user);
  check(p.contract.annualSalary === 0.74, 'sub-minimum pay on the 26-man is raised to $0.74M');
  state.meta.offseasonPhase = 'freeAgency';
  state.faMarket = null;
  let threw = false;
  try { W.BBGM_OFFSEASON.advanceFARound(state); } catch (e) { threw = true; }
  check(!threw && !!state.faMarket, 'an open offseason with no market heals instead of soft-locking');
  state.meta.offseasonPhase = null;
}

// ---- 9. Import validation + save codec -------------------------------------
{
  const ST = W.BBGM_STATE;
  const good = JSON.parse(JSON.stringify({ version: '2.18.0', meta: state.meta, league: state.league, players: state.players }));
  check(ST.structuralSaveError(good) === null, 'a healthy save passes structural validation (' + ST.structuralSaveError(good) + ')');
  const bad = [
    [{ ...good, meta: { ...good.meta, currentDate: { year: 'x', month: 99, day: -1 } } }, 'bad date'],
    [{ ...good, meta: { ...good.meta, userTeamId: 'nope' } }, 'bogus user team'],
    [{ ...good, players: {} }, 'no players'],
    [{ ...good, league: { ...good.league, teams: good.league.teams.map((t, i) => i ? t : { ...t, roster: [] }) } }, 'empty user roster'],
    [{ ...good, league: { ...good.league, schedule: null } }, 'no schedule'],
    [{ ...good, players: { ...good.players, ghost: null } }, 'null player'],
    [{ ...good, players: { ...good.players, blob: { name: 'Blob' } } }, 'shapeless player'],
    [{ ...good, postseason: { phase: 'active', series: 'x' } }, 'malformed postseason'],
    [{ ...good, inbox: {} }, 'inbox not a list'],
  ];
  const caught = bad.filter(([obj]) => ST.structuralSaveError(obj) !== null).length;
  check(caught === bad.length, `broken saves are refused before anything is written (${caught}/${bad.length}: ${bad.map((b) => b[1]).join(', ')})`);
}
(async () => {
  const ST = W.BBGM_STATE;
  const json = JSON.stringify(state);
  const b64 = await ST.gzipText(json);
  const back = b64 && await ST.gunzipBase64(b64);
  check(!!b64 && ST.isGzipBase64(b64) && back === json && b64.length < json.length * 0.5,
    `native save round-trips through gzip (${(json.length / 1048576).toFixed(1)} MB → ${(b64.length / 1048576).toFixed(2)} MB)`);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
