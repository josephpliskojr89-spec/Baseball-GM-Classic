// Postseason + season rollover (bible 18 / Phase 15 slice, extended with
// the interactive free-agency period in 0.9.0).
//
// The offseason now runs in two parts around an interactive FA window:
//
//   runSeasonRolloverPartA(state)
//     1. Postseason (3.4): 12-team bracket through the World Series
//     2. Minor-league season stat lines (12.2), career agg + milestones (8.6)
//     3. Retirements (9.6, with the 17.9 coaching flag)
//     4. Annual progression (9.1-9.5) and aging
//     5. Service time; contract ticks — EXPIRED CONTRACTS NOW REACH FREE
//        AGENCY (16.2) instead of auto-renewing
//     6. FA market built (asking prices, preferences); offseasonPhase set
//
//   advanceFARound(state)  — one bidding round (16.5-16.7); stars sign
//        first (18.8); occasional offseason AI-AI trades
//
//   runSeasonRolloverPartB(state)
//     7. Remaining FA rounds auto-resolve; unsigned FAs stay available for
//        mid-season minor-league deals (16.8/16.9)
//     8. New schedule; injury clocks fast-forwarded season-end → Opening
//        Day (10.5); healed IL players rejoin
//     9. Minors level reassignment + 30-cap (12.4/12.8)
//    10. Org backfill/top-up, self-healing config rebuild, records reset,
//        Opening Day
//
// runSeasonRollover(state) runs A + all rounds + B in one shot (harness,
// "Sim Rest of Offseason" button).
//
// Not yet modeled (later phases): awards voting, manager/coach hiring,
// arbitration, Rule 5, scouting budgets, spring-training battles,
// postseason injuries carrying over.
window.BBGM_OFFSEASON = (function () {
  const D = () => window.BBGM_DATES;
  const S = () => window.BBGM_STATS;
  const GEN = () => window.BBGM_PLAYER_GEN;
  const PROG = () => window.BBGM_PROGRESSION;
  const MIN = () => window.BBGM_MINORS;
  const ROSTER = () => window.BBGM_ROSTER;
  const ST = () => window.BBGM_STANDINGS;
  const FA = () => window.BBGM_FA;
  const TRADES = () => window.BBGM_TRADES;

  function rand() { return Math.random(); }
  function rint(lo, hi) { return lo + Math.floor(rand() * (hi - lo + 1)); }

  // ---- Postseason (bible 3.4) --------------------------------------------

  function seedLeague(state, league) {
    const teams = state.league.teams.filter((t) => t.league === league);
    const byDiv = {};
    for (const t of teams) {
      if (!byDiv[t.division]) byDiv[t.division] = [];
      byDiv[t.division].push(t);
    }
    const winners = [];
    for (const div in byDiv) winners.push(ST().sortDivision(byDiv[div])[0]);
    const cmp = (a, b) => {
      const d = ST().winPct(b) - ST().winPct(a);
      if (d !== 0) return d;
      return (b.seasonRecord.rs - b.seasonRecord.ra) - (a.seasonRecord.rs - a.seasonRecord.ra);
    };
    winners.sort(cmp);
    const rest = teams.filter((t) => !winners.includes(t)).sort(cmp);
    return winners.concat(rest.slice(0, 3)); // seeds 1-6
  }

  // Home patterns by series length: true = higher seed hosts.
  const HOST = {
    3: [true, true, true],                       // WC: all at higher seed (3.4)
    5: [true, true, false, false, true],         // 2-2-1
    7: [true, true, false, false, false, true, true], // 2-3-2
  };

  // ---- Day-by-day bracket (0.13.1) ----------------------------------------
  // The postseason plays on the calendar like the regular season: the two
  // wild-card series in each league run in parallel starting three days
  // after the season ends, each round opens two rest days after its
  // feeders finish, and Advance Day plays exactly that day's games. The
  // one-shot runPostseason() below loops the same day code, so the
  // harness and "sim it all" paths exercise identical mechanics.

  function startPostseason(state) {
    const year = state.meta.currentDate.year;
    // Anchor at seasonEnd+3, but never in the past: empty calendar days
    // can tick by before the user starts the bracket, and a first game
    // dated before "today" would otherwise never fire (0.44.1).
    let firstDate = D().addDays(state.league.schedule.seasonEnd, 3);
    const tomorrow = D().addDays(state.meta.currentDate, 1);
    if (D().compare(firstDate, tomorrow) < 0) firstDate = tomorrow;
    const mk = (tag, league, bestOf) => ({
      tag, league, bestOf,
      highId: null, lowId: null, hw: 0, lw: 0, n: 0,
      nextDate: null, lastDate: null, winnerId: null, loserId: null,
    });
    const seedsByLeague = {};
    const series = [];
    for (const lg of ['east', 'west']) {
      const seeds = seedLeague(state, lg);
      seedsByLeague[lg] = seeds.map((t) => t.id);
      // Wild card: 3v6, 4v5 (bo3, all at higher seed); 1 & 2 have byes.
      const wc1 = mk(`${lg}_wc1`, lg, 3);
      wc1.highId = seeds[2].id; wc1.lowId = seeds[5].id; wc1.nextDate = { ...firstDate };
      const wc2 = mk(`${lg}_wc2`, lg, 3);
      wc2.highId = seeds[3].id; wc2.lowId = seeds[4].id; wc2.nextDate = { ...firstDate };
      // Division series: 1 vs (4/5 winner), 2 vs (3/6 winner).
      const ds1 = mk(`${lg}_ds1`, lg, 5); ds1.highId = seeds[0].id;
      const ds2 = mk(`${lg}_ds2`, lg, 5); ds2.highId = seeds[1].id;
      series.push(wc1, wc2, ds1, ds2, mk(`${lg}_lcs`, lg, 7));
    }
    series.push(mk('ws', null, 7));
    state.postseason = { year, phase: 'active', seeds: seedsByLeague, series, games: [] };
    return state.postseason;
  }

  function findSeries(ps, tag) { return ps.series.find((s) => s.tag === tag); }

  function winPctOfId(state, id) {
    return ST().winPct(state.league.teams.find((t) => t.id === id));
  }

  // Play every playoff game scheduled for `today`. Returns the games and
  // any series that finished; flips phase to 'complete' when the World
  // Series is decided.
  function simPostseasonDay(state, today) {
    const ps = state.postseason;
    if (!ps || ps.phase !== 'active') return { played: [], completed: [], done: false };
    const played = [], completed = [];
    S().setStatBucket('postseason');
    try {
      for (const s of ps.series) {
        // Play when due OR overdue (0.44.1): an exact date match froze
        // the bracket forever if the calendar had drifted past a game's
        // scheduled day — this also heals any save already stuck that way.
        if (s.winnerId || !s.highId || !s.lowId || !s.nextDate || D().compare(s.nextDate, today) > 0) continue;
        const highHosts = HOST[s.bestOf][s.n];
        const g = {
          gameId: `ps${ps.year}_${s.tag}_${s.n}`,
          date: { ...today },
          homeId: highHosts ? s.highId : s.lowId,
          awayId: highHosts ? s.lowId : s.highId,
          played: false, result: null, postseason: s.tag,
        };
        window.BBGM_SIM.simulateGame(state, g);
        // October injuries don't carry (simplification — result.injuries
        // are not applied); strip the AB log to keep the save lean.
        if (g.result) { g.result.gameLog = null; g.result.injuries = null; }
        ps.games.push(g);
        played.push(g);
        const homeWon = g.result.homeRuns > g.result.awayRuns;
        const highWon = (homeWon && highHosts) || (!homeWon && !highHosts);
        if (highWon) s.hw++; else s.lw++;
        s.n++;
        s.lastDate = { ...today };
        const need = Math.floor(s.bestOf / 2) + 1;
        if (s.hw === need || s.lw === need) {
          s.winnerId = s.hw === need ? s.highId : s.lowId;
          s.loserId = s.hw === need ? s.lowId : s.highId;
          s.nextDate = null;
          completed.push(s);
          advanceBracket(state, s);
        } else {
          s.nextDate = D().addDays(today, 1);
        }
      }
    } finally {
      S().setStatBucket(null);
    }
    if (findSeries(ps, 'ws').winnerId) ps.phase = 'complete';
    return { played, completed, done: ps.phase === 'complete' };
  }

  // Feed winners forward and open the next round two rest days after its
  // last feeder finishes.
  function advanceBracket(state, s) {
    const ps = state.postseason;
    const lg = s.league;
    const later = (a, b) => (D().compare(a, b) >= 0 ? a : b);
    if (s.tag.endsWith('wc1') || s.tag.endsWith('wc2')) {
      // ds2 takes the wc1 winner; ds1 takes the wc2 winner (3.4).
      findSeries(ps, `${lg}_${s.tag.endsWith('wc1') ? 'ds2' : 'ds1'}`).lowId = s.winnerId;
      const wc1 = findSeries(ps, `${lg}_wc1`), wc2 = findSeries(ps, `${lg}_wc2`);
      if (wc1.winnerId && wc2.winnerId) {
        const start = D().addDays(later(wc1.lastDate, wc2.lastDate), 3);
        findSeries(ps, `${lg}_ds1`).nextDate = { ...start };
        findSeries(ps, `${lg}_ds2`).nextDate = { ...start };
      }
    } else if (s.tag.endsWith('ds1') || s.tag.endsWith('ds2')) {
      const ds1 = findSeries(ps, `${lg}_ds1`), ds2 = findSeries(ps, `${lg}_ds2`);
      if (ds1.winnerId && ds2.winnerId) {
        // LCS: better regular-season record is the "high" seed.
        const lcs = findSeries(ps, `${lg}_lcs`);
        const [h, l] = winPctOfId(state, ds1.winnerId) >= winPctOfId(state, ds2.winnerId)
          ? [ds1.winnerId, ds2.winnerId] : [ds2.winnerId, ds1.winnerId];
        lcs.highId = h; lcs.lowId = l;
        lcs.nextDate = { ...D().addDays(later(ds1.lastDate, ds2.lastDate), 3) };
      }
    } else if (s.tag.endsWith('lcs')) {
      const e = findSeries(ps, 'east_lcs'), w = findSeries(ps, 'west_lcs');
      if (e.winnerId && w.winnerId) {
        // World Series: home field by regular-season record (3.4).
        const ws = findSeries(ps, 'ws');
        const [h, l] = winPctOfId(state, e.winnerId) >= winPctOfId(state, w.winnerId)
          ? [e.winnerId, w.winnerId] : [w.winnerId, e.winnerId];
        ws.highId = h; ws.lowId = l;
        ws.nextDate = { ...D().addDays(later(e.lastDate, w.lastDate), 3) };
      }
    }
  }

  // Condense the finished bracket into the archival shape (rounds/summary
  // objects the Playoffs tab, history, and Part A consume) and clear the
  // live object.
  function finalizePostseason(state) {
    const ps = state.postseason;
    const sum = (s) => ({
      winnerId: s.winnerId, loserId: s.loserId,
      // Score from the WINNER's perspective (the winner has more wins).
      score: s.hw >= s.lw ? [s.hw, s.lw] : [s.lw, s.hw],
    });
    const rounds = ['east', 'west'].map((lg) => ({
      league: lg,
      seeds: ps.seeds[lg],
      wildCard: [sum(findSeries(ps, `${lg}_wc1`)), sum(findSeries(ps, `${lg}_wc2`))],
      divisionSeries: [sum(findSeries(ps, `${lg}_ds1`)), sum(findSeries(ps, `${lg}_ds2`))],
      lcs: sum(findSeries(ps, `${lg}_lcs`)),
    }));
    const ws = findSeries(ps, 'ws');
    const result = {
      year: ps.year, games: ps.games, rounds,
      worldSeries: sum(ws),
      champion: state.league.teams.find((t) => t.id === ws.winnerId),
      runnerUp: state.league.teams.find((t) => t.id === ws.loserId),
    };
    delete state.postseason;
    return result;
  }

  // One-shot postseason (harness, "sim rest of October"): loops the same
  // day-by-day code, advancing the calendar until the champion is crowned.
  function runPostseason(state) {
    if (!state.postseason) startPostseason(state);
    let guard = 0;
    while (state.postseason.phase === 'active' && guard++ < 80) {
      // October birthdays fire here too (0.68.0) — the browser plays
      // these days through simOneDay's tick; this one-shot loop (the
      // harness path) used to skip them, so ~8% of the league entered
      // Part A a year young in soaks but not in real play.
      PROG().birthdayTickAll(state, state.meta.currentDate);
      simPostseasonDay(state, state.meta.currentDate);
      if (state.postseason.phase === 'active') {
        state.meta.currentDate = D().addDays(state.meta.currentDate, 1);
      }
    }
    return finalizePostseason(state);
  }

  // ---- Offseason part A ------------------------------------------------------

  function nextGenId(state) {
    if (!state.meta.nextGenId) state.meta.nextGenId = 1;
    return `g${state.meta.currentDate.year}_${state.meta.nextGenId++}`;
  }

  function runSeasonRolloverPartA(state) {
    // v2.18.0 (hostile QA): the season is archived under the SCHEDULE's
    // year, never the calendar's (a date drifted into February archived
    // 2026 as 2027); and Part A refuses to run twice — a second call
    // double-archived the season and double-ticked every contract.
    if (state.meta.offseasonPhase === 'freeAgency') {
      throw new Error('Season rollover already applied — the offseason is open.');
    }
    const sched = state.league.schedule;
    const year = (sched && sched.seasonEnd && sched.seasonEnd.year) || state.meta.currentDate.year;
    const players = state.players;
    const teams = state.league.teams;
    // Rule 5 graduations FIRST (§26, v2.18.0): every pick who stuck the
    // season is his club's player before any winter release path (the
    // non-tender door now returns flagged picks home) can see the flag.
    const summaryRule5Survivors = window.BBGM_RULE5 ? window.BBGM_RULE5.clearFlags(state, year) : [];
    // Trade-cash books close with the SEASON (v2.18.0): resetting them
    // in Part B let July cash-in deals shrink the winter payroll check.
    for (const t of teams) t.tradeCash = { in: 0, out: 0 };
    // Winter runs on real ages (0.68.0): catch up before the offseason's
    // age-gated decisions — retirement, arbitration, conversions — read
    // p.age. Every calendar jump below re-ticks the same way.
    PROG().birthdayTickAll(state, state.meta.currentDate);

    // 0. Waiver-wire hygiene (0.22.0): nobody winters on the wire —
    // unresolved entries clear to free agency before anything else runs.
    if (window.BBGM_WAIVERS) window.BBGM_WAIVERS.clearAll(state);
    const summary = { year, retirements: [], milestones: [], newFAs: 0, nonTenders: [], abroadReturns: [] };
    const arbCases = [];

    // 1. Postseason: consume the bracket the user played through day by
    //    day, or sim it in one shot if they skipped straight here.
    const ps = (state.postseason && state.postseason.phase === 'complete')
      ? finalizePostseason(state)
      : runPostseason(state);
    summary.postseason = ps;
    state.league.postseason = {
      year, games: ps.games, rounds: ps.rounds, worldSeries: ps.worldSeries,
      championId: ps.champion.id, runnerUpId: ps.runnerUp.id,
    };
    // Championship rings for the champion's whole active org (26-man + IL).
    const champ = ps.champion;
    for (const pid of champ.roster.concat(champ.il || [])) {
      const p = players[pid];
      if (!p) continue;
      if (!p.achievements) p.achievements = { awards: [], allStarSelections: [], championships: [], milestones: [] };
      p.achievements.championships.push(year);
    }

    // Archive the season NOW, while records are still on the teams
    // (they're reset in part B's rebuild).
    const records = {};
    for (const t of teams) {
      records[t.id] = { w: t.seasonRecord.w, l: t.seasonRecord.l, rs: t.seasonRecord.rs, ra: t.seasonRecord.ra };
    }
    if (!state.history) state.history = { seasons: [] };
    state.history.seasons.push({
      year,
      championId: ps.champion.id,
      runnerUpId: ps.runnerUp.id,
      worldSeries: ps.worldSeries,
      records,
      playoffSeeds: ps.rounds.map((r) => ({ league: r.league, seeds: r.seeds })),
    });
    // Record book (0.55.0): freeze the closed season's best marks and the
    // updated career leaderboards BEFORE any pruning can touch a holder.
    window.BBGM_AWARDS.updateRecordBook(state, year);

    // 1.5. Awards week (18.3/19.2): voted on final regular-season stats,
    // announced before retirements so a retiring MVP still collects his
    // hardware. All-Star selections were stamped in July.
    summary.awards = window.BBGM_AWARDS.runAwardsVoting(state, records, year);

    // 2. Minor-league + flavor-league season stat lines (12.2, monthly
    // since 0.41.0) — with the ratings the players actually had this
    // season, i.e. before progression. The 1st-of-month ticks (May-Sep)
    // already accumulated five chunks; here the season gets its sixth,
    // closing chunk. Players who missed the monthly path (signed late,
    // saves migrated mid-season) get the classic one-shot backfill.
    {
      const FLAV = window.BBGM_FLAVOR;
      // Level-relative grading (v2.11.0): measure each level's actual
      // average talent once, then every farm line grades against it.
      const anchors = MIN().dynamicAnchors(players);
      for (const id in players) {
        const p = players[id];
        if (p.retired) continue;
        const isFarm = p.status === 'minors';
        const isFlavor = p.status === 'FA' && p.playsIn && FLAV;
        if (!isFarm && !isFlavor) continue;
        const opts = isFlavor ? (FLAV.lineOpts(p) || {}) : { anchors };
        const hasMonthly = p.stats && p.stats[year] && p.stats[year].minorsLine;
        if (hasMonthly) {
          MIN().monthlyLine(p, year, opts);
        } else if (isFarm) {
          MIN().simSeasonLine(p, year, { anchors });
        } else {
          MIN().monthlyLine(p, year, { ...opts, frac: 1 });
        }
      }
    }

    // 3. Career aggregation + milestones (8.6).
    for (const id in players) {
      const p = players[id];
      if (p.retired || !p.stats[year]) continue;
      const crossed = S().aggregateSeasonIntoCareer(p, year);
      for (const m of crossed) summary.milestones.push({ playerId: p.id, name: p.name, ...m });
    }

    // 4. Retirements (9.6). Config cleanup happens in part B's rebuild.
    // Unemployment spells tick first — retirement odds read them (a second
    // unsigned winter drives most careers out of the league).
    for (const id in players) {
      const p = players[id];
      if (!p.retired && p.status === 'FA') p.faSeasons = (p.faSeasons || 0) + 1;
    }

    // 4.2. Back stateside (0.74.0): the unsigned seniors who took the
    // one-year deal in Japan/Korea after June come home to the winter
    // market. Only NOW do they join state.freeAgents — all season they
    // were under contract abroad, posting flavor lines, unsignable.
    processAbroadReturns(state, year, summary);

    for (const id in players) {
      const p = players[id];
      if (p.retired) continue;
      if (PROG().rollRetirement(p, year)) {
        summary.retirements.push({
          playerId: p.id, name: p.name, age: p.age,
          overall: Math.round(ROSTER().overall(p)),
          openToCoaching: p.retired.openToCoaching,
          teamId: p.teamId,
        });
      }
    }
    const retiredIds = new Set(summary.retirements.map((r) => r.playerId));
    for (const t of teams) {
      t.roster = t.roster.filter((id) => !retiredIds.has(id));
      t.minors = (t.minors || []).filter((id) => !retiredIds.has(id));
      t.roster40 = (t.roster40 || []).filter((id) => !retiredIds.has(id));
      t.il = (t.il || []).filter((id) => !retiredIds.has(id));
    }
    state.freeAgents = (state.freeAgents || []).filter((id) => !retiredIds.has(id));

    // 4.4. Hall of Fame vote (19.6): January's ballot, compressed into the
    // rollover like the rest of the offseason calendar. Runs after
    // retirements so this winter's retirees start their 5-year clocks.
    summary.hof = window.BBGM_AWARDS.runHofVoting(state, year);

    // 4.45. Archive compaction (0.19.1): the retired population is the one
    // part of the save that only ever grows. Two-stage diet, run after the
    // HoF vote so it never touches a live candidacy:
    //   - Every retiree sheds his hidden development block (curve state +
    //     ceilings). Progression and scouting never read a retired player,
    //     so it's pure dead weight — and it's the largest per-player blob.
    //   - Fringe retirees whose Hall case is mathematically over — past
    //     the writers' ballot window (eligible at 5 years retired, 10
    //     appearances) and nowhere near the veterans-committee bar
    //     (score > 6.0 to induct) — are deleted outright. Every UI that
    //     links by player id already tolerates a missing player (the
    //     farm-cap cut has deleted washouts since 0.16.x).
    {
      const hofScore = window.BBGM_AWARDS.hofScore;
      // "Played MLB" = any big-league season line with real activity —
      // minors/flavor numbers live under stats[y].minorsLine and don't
      // count. Career farmhands and indie-league FAs retire with no MLB
      // record, no award case, and nothing linking to them.
      const playedMLB = (p) => {
        for (const y in (p.stats || {})) {
          const s = p.stats[y];
          if (s && ((s.g || 0) > 0 || (s.gs || 0) > 0 || (s.pa || 0) > 0 || (s.ipOuts || 0) > 0)) return true;
        }
        return false;
      };
      for (const id in players) {
        const p = players[id];
        if (!p.retired) continue;
        if (p.hidden) delete p.hidden;
        if (p.scoutBook) delete p.scoutBook; // the book closes with the career (0.69.0)
        if (p.extTalks) delete p.extTalks; // nothing left to negotiate (0.70.0)
        if (p.hof) continue;
        const retiredFor = year - (p.retired.year || year);
        // Never-MLB retirees leave the archive after two winters (0.46.0)
        // — measured at roughly half the retiree blob on long saves, the
        // single biggest term in save growth.
        if (retiredFor >= 2 && !playedMLB(p)) { delete players[id]; continue; }
        // 6.0 matches the veterans-committee induction bar: below it a
        // Hall case is mathematically over once the writers' window has
        // passed — the old 5.0 gate kept a dead band of 5-6.0 retirees
        // in the save forever (0.46.0).
        if (retiredFor >= 16 && hofScore(p) < 6.0) delete players[id];
      }

      // 0.54.0 (dynasty soak): the 20-season profile put yearly stat-line
      // EXTRAS — not the MLB lines themselves (~133 B/yr, irreducible) —
      // at the top of save growth: historical minors lines (1.14MB of an
      // 8-year save), pitcher batting lines nothing reads past the award
      // year (0.47MB), and full attribute/salary/injury histories on
      // journeyman retirees. Rolling trims: every player keeps minors
      // rows for his 5 newest stat-years and pitcher batting for his 2
      // newest; a retiree below the veterans-committee bar sheds his
      // attribute chart, salary ledger, injury log, and all stat-line
      // extras (his MLB rows, postseason rows, career totals and
      // achievements — the record that matters — stay forever).
      for (const id in players) {
        const p = players[id];
        const years = Object.keys(p.stats || {}).map(Number).sort((a, b) => b - a);
        years.forEach((y, i) => {
          const s = p.stats[y];
          if (!s) return;
          if (i >= 5 && s.minorsLine) delete s.minorsLine;
          if (i >= 2 && s.batting) delete s.batting;
        });
        if (p.retired && !p.hof && hofScore(p) < 6.0) {
          delete p.ratingsHistory;
          delete p.salaryHistory;
          delete p.injuryHistory;
          delete p.txLog;
          for (const y of years) {
            const s = p.stats[y];
            if (s) { delete s.minorsLine; delete s.batting; }
          }
        }
      }
      // Draft / intl class archives: a decade of history is plenty for the
      // hub's history tabs; each season adds ~400 rows between the two.
      if ((state.draftHistory || []).length > 10) state.draftHistory = state.draftHistory.slice(-10);
      if ((state.intlHistory || []).length > 10) state.intlHistory = state.intlHistory.slice(-10);
    }

    // 4.5. Staff offseason (17.6/17.9): manager records and reputation,
    // owner-driven firings, coach churn, the retired-player coaching
    // pipeline, AI hiring. Runs before progression so this year's coach
    // modifiers reflect the staff that actually coached the season.
    const STAFF = window.BBGM_STAFF;
    STAFF.ensureStaff(state);
    const staffEvents = STAFF.runStaffOffseason(state, records, summary.retirements, year);
    summary.staffEvents = staffEvents;

    // 4.6. Scouting budgets (6.9): make sure every team has a tier, then
    // let owners react to the season (cheap owners cut after losing years).
    const SCOUT = window.BBGM_SCOUT;
    SCOUT.ensureTiers(state);
    summary.scoutingEvents = SCOUT.runScoutingOffseason(state, records);

    // 4.9. Ceiling breakouts (0.25.0): the rare offseason where a young
    // player's POTENTIAL genuinely grows — a velocity jump, a swing
    // rework. Rolled before progression so this same winter's development
    // starts climbing toward the new ceiling. ~15-25 league-wide per year.
    // 4.85. Mound conversions (0.62.0): the Jansen/Doolittle second
    // life. AI orgs quietly move one dead-bat cannon-arm to the pen a
    // winter when a candidate exists; the USER'S candidates are skipped
    // here — his pitching coach proposes by letter instead (main.js).
    // Runs before breakouts/progression so the new arm develops as a
    // pitcher this same winter.
    summary.moundConversions = [];
    for (const t of teams) {
      if (t.id === state.meta.userTeamId) continue;
      const cands = (t.minors || []).map((id) => players[id])
        .filter((p) => window.BBGM_ROSTER.moundCandidate(p))
        .sort((a, b) => (b.ratings.arm || 0) - (a.ratings.arm || 0));
      if (cands.length && Math.random() < 0.35) {
        const p = cands[0];
        window.BBGM_ROSTER.convertToMound(p);
        summary.moundConversions.push({ playerId: p.id, name: p.name, teamId: t.id });
      }
    }

    summary.breakouts = [];
    // 0.57.0: the generational leap — the lottery ticket above the
    // ordinary breakout. When everything lines up (age window, work
    // ethic, a targeted coaching project, a live archetype, good
    // health) a player can blow through his ceiling entirely. Rolled
    // first; a leap supersedes the small breakout that winter.
    summary.leaps = [];
    for (const id in players) {
      const p = players[id];
      if (p.retired) continue;
      // Makeup layer hygiene (0.61.0): trade adjustments never winter over.
      if (p.adjusting) delete p.adjusting;
      const leap = PROG().rollGenerationalLeap(p, year);
      if (leap) {
        summary.leaps.push({ playerId: p.id, name: p.name, teamId: p.teamId,
          isPitcher: p.isPitcher, before: leap.before, after: leap.after,
          coachId: p.devProject && p.devProject.coachId });
        continue;
      }
      const bo = PROG().rollCeilingBreakout(p);
      if (bo) {
        summary.breakouts.push({ playerId: p.id, name: p.name, teamId: p.teamId,
          isPitcher: p.isPitcher, key: bo.key, amount: bo.amount });
      }
    }

    // 4.95. Ratings history (0.33.0): snapshot every living player's
    // current tools AS the season just played, right before progression
    // rewrites them. Since 0.38.0 the season's in-season dev ticks are
    // already baked in, so the point reads "as-played by season's end".
    // Feeds the attribute-history charts on the player card — the raw
    // material for archetype detective work. Ints only; storage is
    // bounded because washout retirees are deleted outright in the 4.45
    // compaction above.
    {
      const HKEYS = ['contactVsR', 'contactVsL', 'powerVsR', 'powerVsL', 'discipline', 'speed', 'defense', 'arm', 'bunting'];
      const PKEYS = ['stuff', 'velocity', 'movement', 'control', 'stamina'];
      for (const id in players) {
        const p = players[id];
        if (p.retired) continue;
        if (!p.ratingsHistory) p.ratingsHistory = {};
        const snap = {};
        for (const k of (p.isPitcher ? PKEYS : HKEYS)) {
          if (p.ratings[k] != null) snap[k] = Math.round(p.ratings[k]);
        }
        p.ratingsHistory[year] = snap;
      }
    }

    // 5. Progression + aging (9.1-9.5), with org coach modifiers (9.3).
    const coachModByTeam = {};
    for (const t of teams) coachModByTeam[t.id] = STAFF.coachModsFor(state, t);
    for (const id in players) {
      const p = players[id];
      if (p.retired) continue;
      const mods = p.teamId && coachModByTeam[p.teamId];
      const coachMod = mods ? (p.isPitcher ? mods.pitching : mods.hitting) : 0;
      PROG().progressPlayer(p, year, coachMod);
      // Age no longer bumps here (0.66.2): players age ON their birthday
      // via the daily birthdayTick, so the card's birth line and the age
      // beside it finally agree year-round.
      // Fill-out (0.49.0): the wiry kid grows into his adult frame a few
      // pounds a winter — signed at 16 around 155, listed near his frame
      // weight by his mid-20s. Cosmetic only; no rating reads weight.
      if (p.frameLb == null && p.heightIn != null) p.frameLb = GEN().frameFor(p.heightIn, 0);
      if (p.frameLb != null && p.weightLb != null && p.age <= 27 && p.weightLb < p.frameLb) {
        p.weightLb = Math.min(p.frameLb, p.weightLb + rint(4, 8));
      }
    }

    // 5.1. Coach-project verdicts (0.48.0): after the year's development
    // is booked, the user's coaches report out on their personal projects
    // (main.js writes the letters from summary.coachProjects), then every
    // project ends with the season — the AI's included.
    {
      const verdicts = [];
      for (const id in players) {
        const p = players[id];
        if (!p || !p.devProject) continue;
        if (p.teamId === state.meta.userTeamId) {
          const dv = p.devProject;
          let delta = 0, n = 0;
          for (const k of dv.attrs) {
            if (dv.startVals[k] != null && p.ratings[k] != null) {
              delta += p.ratings[k] - dv.startVals[k];
              n++;
            }
          }
          verdicts.push({
            coachId: dv.coachId, playerId: id, name: p.name,
            delta: n ? Math.round((delta / n) * 10) / 10 : 0,
          });
        }
        delete p.devProject;
      }
      summary.coachProjects = verdicts;
    }

    // 5.2. Position development (0.20.0 — utility men). A minor leaguer on
    // a position-work assignment (Team → Minors) banks a season of side
    // work at the new spot; then every player's learned positions graduate
    // into his visible secondary list (aptitude 60+ → the org lists him
    // there). MLB reps accrued in games during the season already live in
    // posReps — this is where they become permanent.
    for (const id in players) {
      const p = players[id];
      if (p.retired) continue;
      if (p.devPosition && !p.isPitcher && p.status === 'minors') {
        if (!p.posReps) p.posReps = {};
        p.posReps[p.devPosition] = (p.posReps[p.devPosition] || 0) + 24;
      }
      GEN().syncPositions(p);
    }

    // 5.3. AI role conversions (0.40.0). Real orgs rework arms in the
    // winter: the failed starter with reliever tools moves to the pen,
    // and — rarely — a thin rotation stretches out a durable relief arm.
    // The user's club is untouched (Pillar 4: that call is the GM's).
    // Conservative caps keep league SP supply stable: one conversion per
    // org per winter, pen-ward only from genuine SP surplus, rotation-
    // ward only out of genuine scarcity. Uses the same applyRoleShift
    // price the user pays, so AI arms live under the same physics.
    summary.roleConversions = [];
    for (const t of teams) {
      if (t.id === state.meta.userTeamId) continue;
      const orgArms = t.roster.concat(t.minors || [])
        .map((id) => players[id])
        .filter((p) => p && p.isPitcher && !p.retired);
      const spArms = orgArms.filter((p) => p.primaryPosition === 'SP')
        .sort((a, b) => ROSTER().overall(b) - ROSTER().overall(a));
      let conv = null;
      if (spArms.length > 8) {
        // Surplus: among the depth starters (below the org's top 8), find
        // the classic pen profile — a stalled arm (23+, still fringe)
        // whose stuff/velo clearly outrun his command. Every org carries
        // 9-19 SP-primary arms, so the profile + the one-per-winter cap
        // are what actually govern the league-wide rate (~5-15/winter).
        conv = spArms.slice(8).find((p) => {
          const r = p.ratings;
          return p.age >= 23 && ROSTER().overall(p) < 50 &&
            (r.stuff + r.velocity) / 2 - r.control >= 3;
        }) || null;
        if (conv) {
          ROSTER().applyRoleShift(conv, 'RP');
          conv.primaryPosition = 'RP';
          summary.roleConversions.push({ playerId: conv.id, teamId: t.id, to: 'RP' });
        }
      } else if (spArms.length < 6) {
        // Scarcity: stretch out the best durable, young-enough relief arm
        // (never the closer's chair — he IS the pen's identity).
        const cand = orgArms
          .filter((p) => p.primaryPosition === 'RP' && p.id !== t.closer &&
            p.age <= 30 && p.ratings.stamina >= 55)
          .sort((a, b) => ROSTER().overall(b) - ROSTER().overall(a))[0];
        if (cand) {
          ROSTER().applyRoleShift(cand, 'SP');
          cand.primaryPosition = 'SP';
          summary.roleConversions.push({ playerId: cand.id, teamId: t.id, to: 'SP' });
        }
      }
    }

    // 5b. AI winter extensions (0.70.0): clubs re-sign their own
    //     walk-year players BEFORE the contract tick, so an extended
    //     cornerstone never reaches the pool. This is why real FA
    //     classes are thin — the best names rarely make it to market.
    summary.aiExtensions = FA().aiWinterExtensions(state);

    // 6. Service time and contract ticks. Only players with 6+ years of
    //    service reach free agency when their deal expires (bible 11.4);
    //    everyone else is under team control — renewed at the minimum
    //    pre-arb, or with escalating arbitration raises at 3-5 years
    //    (11.4's simplified arbitration: automatic salary steps, no
    //    hearing process).
    summary.walkYears = [];
    summary.expiring = [];
    for (const id in players) {
      const p = players[id];
      if (p.retired) continue;
      if (p.rosterStatus === '26-man' || p.rosterStatus === 'IL') {
        p.serviceTime.years = Math.min(20, (p.serviceTime.years || 0) + 1);
        // Salary ledger (profile Contract tab): the MLB salary he played
        // this season under, recorded before the contract ticks.
        if (p.contract) {
          if (!p.salaryHistory) p.salaryHistory = [];
          p.salaryHistory.push({ year, salary: p.contract.annualSalary, type: p.contract.signedAt });
          if (p.salaryHistory.length > 25) p.salaryHistory = p.salaryHistory.slice(-25);
        }
      }
      if (p.contract && p.teamId) {
        p.contract.years = Math.max(0, (p.contract.years || 1) - 1);
        // Walk-year flag (0.70.0): a user-team regular entering his final
        // control season gets an agent letter — the clock on an extension
        // is now visibly ticking. Once per contract.
        if (p.contract.years === 1 && p.teamId === state.meta.userTeamId &&
            (p.serviceTime.years || 0) + 1 >= 6) {
          const wOvr = ROSTER().overall(p);
          // Every FA-bound expiring deal lands on the front office's
          // winter ledger letter (0.71.1), stars or not.
          summary.expiring.push({ playerId: p.id, name: p.name, age: p.age,
            pos: p.primaryPosition, ovr: Math.round(wOvr),
            salary: p.contract.annualSalary || 0 });
          if (wOvr >= 55 && !p.contract.walkNoted) {
            p.contract.walkNoted = true;
            summary.walkYears.push({ playerId: p.id, name: p.name, age: p.age,
              pos: p.primaryPosition, ovr: Math.round(wOvr) });
          }
        }
        if (p.contract.years === 0) {
          const sv = p.serviceTime.years || 0;
          if (sv >= 6) {
            FA().releaseToPool(state, p, 'contract-expired');
            summary.newFAs++;
          } else {
            // Team control: renew. Arb years step toward market value AND
            // ratchet off the prior salary (real arbitration almost never
            // cuts pay) — a declining player's number keeps climbing past
            // his worth, which is what makes non-tenders a real decision.
            const ovr = ROSTER().overall(p);
            const isArb = sv >= 3;
            const priorSalary = p.contract.annualSalary || 0.74;
            let salary = 0.74;
            if (isArb) {
              const share = sv === 3 ? 0.4 : sv === 4 ? 0.6 : 0.8;
              salary = Math.max(0.74, TRADES().expectedAAV(ovr, p.age) * share,
                priorSalary * 1.12);
            }
            // v2.18.0: round to cents and floor at the $0.74M minimum —
            // one-decimal rounding stamped 300+ renewals a winter at $0.7M.
            salary = Math.max(0.74, Math.round(salary * 100) / 100);

            // Non-tender decisions (18.7). AI clubs shed arb players whose
            // raise outruns their value — cheap owners most aggressively,
            // win-now owners almost never. Runs before buildMarket, so
            // non-tenders enrich the FA market like real Decembers.
            if (isArb && p.teamId !== state.meta.userTeamId) {
              const team = teams.find((t) => t.id === p.teamId);
              const worth = TRADES().expectedAAV(ovr, p.age);
              const thresh = ({
                cheap: 0.95, patient: 1.10, analytics: 1.05,
                old_school: 1.20, aggressive: 1.15, win_now: 1.35,
              })[team && team.owner] || 1.15;
              if (salary > Math.max(0.9, worth) * thresh && ovr < 56) {
                FA().releaseToPool(state, p, 'non-tendered');
                summary.newFAs++;
                summary.nonTenders.push({ playerId: p.id, name: p.name,
                  teamId: team ? team.id : null, salary, ovr: Math.round(ovr) });
                continue;
              }
            }

            p.contract = {
              years: 1, annualSalary: salary, totalValue: salary,
              signedAt: isArb ? 'arbitration' : 'renewal',
            };

            // The user's arb class (18.7): tendered by default so headless
            // runs and skipped offseasons behave exactly as before, but
            // each case stays open for a non-tender until Opening Day.
            if (isArb && p.teamId === state.meta.userTeamId &&
                (p.rosterStatus === '26-man' || p.rosterStatus === 'IL')) {
              arbCases.push({ playerId: p.id, salary, decision: 'tendered' });
            }
          }
        }
      }
    }
    state.arb = { year, cases: arbCases };
    summary.arbCases = arbCases.length;

    // 6.4b. Personality reveals (v2.16.0, §25) — the winter is when
    // character gets named. Two discovery channels run here:
    //  - October outs the stage traits publicly: a Big-Game player or a
    //    Shrinker who actually took the stage (real postseason innings)
    //    gets written about, ~half the time per October he plays.
    //  - The user's own clubhouse slowly names what it lives with:
    //    each winter a few of the org's undiscovered traits go
    //    org-visible, delivered as the manager's clubhouse letter
    //    (main.js renders it from summary.traitReveals).
    // AI clubs need no reveal ledger — traits act through the player's
    // own behavior (asks, testers, October), never through club fog.
    {
      const octoberOuted = [];
      for (const id in players) {
        const p = players[id];
        const trait = p && p.hidden && p.hidden.trait;
        if (!trait || p.retired || p.hidden.traitReveal === 'public') continue;
        if (trait !== 'big_game' && trait !== 'shrinker') continue;
        const ps = p.stats && p.stats[year] && p.stats[year].postseason;
        const played = ps && ((ps.g || 0) >= 2 || (ps.pa || 0) >= 6 || (ps.ipOuts || 0) >= 9);
        if (!played || rand() >= 0.5) continue;
        p.hidden.traitReveal = 'public';
        octoberOuted.push({ playerId: p.id, name: p.name, trait });
        if (!state.news) state.news = [];
        state.news.push({
          date: { ...state.meta.currentDate },
          body: trait === 'big_game'
            ? `The October book is out on <strong>${p.name}</strong>: the moment finds him, ` +
              `and he rises to it. A big-game player, the whole league agrees.`
            : `The October book is out on <strong>${p.name}</strong>: the stage got big ` +
              `and he got small. The label will follow him now.`,
          go: { type: 'player', id: p.id },
        });
      }
      const clubhouse = [];
      const ut = teams.find((t) => t.id === state.meta.userTeamId);
      if (ut) {
        const cands = [...(ut.roster || []), ...(ut.minors || []), ...(ut.il || [])]
          .map((id) => players[id])
          .filter((p) => p && !p.retired && p.hidden && p.hidden.trait && !p.hidden.traitReveal);
        for (const p of cands) {
          if (clubhouse.length >= 3) break;
          if (rand() >= 0.30) continue;
          p.hidden.traitReveal = 'org';
          clubhouse.push({ playerId: p.id, name: p.name, trait: p.hidden.trait });
        }
      }
      summary.traitReveals = { october: octoberOuted, clubhouse };
    }

    // 6.4c. Rule 5 graduations (v2.17.0, §26) — cleared at the top of
    // Part A since v2.18.0; surfaced here for main.js's letters.
    summary.rule5Survivors = summaryRule5Survivors;

    // 6.5. International (bible 14): special-event players (NPB postings,
    // Cuban defectors, KBO declarations) join the FA pool as headline
    // names BEFORE the market is built. Since v2.15.0 the January 15
    // class posts at season START (intl.js ensureClass) — in the steady
    // state it already exists here, and regenerating would wipe a
    // season's scouting looks and trip money. Generation here is only
    // the fallback for a save that somehow missed the in-season post.
    const INTL = window.BBGM_INTL;
    summary.intlEvents = INTL.rollOffseasonEvents(state);
    if (!state.intl || (state.intl.year < year + 1 && state.intl.phase === 'complete')) {
      INTL.generateClass(state, year + 1);
    }

    // 7. Build the FA market and open the window (16.1: mid-November).
    FA().buildMarket(state);
    state.meta.offseasonPhase = 'freeAgency';
    state.meta.currentDate = D().fromYMD(year, 11, 15);
    PROG().birthdayTickAll(state, state.meta.currentDate); // 0.68.0
    return summary;
  }

  // ---- FA rounds --------------------------------------------------------------

  // One bidding round (~12 days of the offseason calendar). Occasional
  // offseason AI-AI trades fire alongside the market.
  function advanceFARound(state) {
    if (state.meta.offseasonPhase !== 'freeAgency') return { signings: [], done: true };
    // Heal (v2.18.0, hostile QA): an open offseason with no market was a
    // permanent soft-lock (every advance threw and restored the same
    // backup). Rebuild the market and carry on.
    if (!state.faMarket) FA().buildMarket(state);
    const before = (state.faMarket.withdrawn || []).length;
    const signings = FA().resolveRound(state);
    state.meta.currentDate = D().addDays(state.meta.currentDate, 12);
    PROG().birthdayTickAll(state, state.meta.currentDate); // 0.68.0
    TRADES().aiTradeTick(state, state.meta.currentDate);
    const market = state.faMarket;
    const withdrawn = (market.withdrawn || []).slice(before);
    return { signings, withdrawn, round: market.round, done: market.round >= market.totalRounds };
  }

  // ---- Offseason part B ---------------------------------------------------------

  function runSeasonRolloverPartB(state) {
    if (state.meta.offseasonPhase !== 'freeAgency') {
      throw new Error('Part B needs an open offseason — it has already run or Part A never did.');
    }
    const players = state.players;
    const teams = state.league.teams;
    // Real ages before the farm-cut and top-up gates read them (0.68.0)
    // — the age<=25 hard-delete gate was deleting kids who were already
    // 26 by the calendar.
    PROG().birthdayTickAll(state, state.meta.currentDate);
    const summary = { newPlayers: 0 };
    const year = state.history.seasons[state.history.seasons.length - 1].year;

    // Auto-resolve any remaining FA rounds (user skipped ahead).
    let guard = 0;
    while (state.faMarket && state.faMarket.round < state.faMarket.totalRounds && guard++ < 12) {
      FA().resolveRound(state);
    }
    // January 15 signing window (v2.15.0): the new season never opens on
    // an unworked window. The interactive path stops the FA fast-forward
    // at signing day; this is the headless/skipped-ahead backstop — note
    // the date check is on the PHASE, not the calendar, because a user
    // who starts the season from a December date jumps straight past
    // January.
    const INTL = window.BBGM_INTL;
    if (state.intl && state.intl.phase !== 'complete' && state.intl.year <= year + 1) {
      INTL.autoRunWindow(state);
    }
    // Rule 5 backstop (v2.17.0, §26): same contract as the signing
    // window — the December tentpole ALWAYS happens, even for a user
    // who jumps to spring from a November date. Checked on the winter's
    // ledger, not the calendar: an unrun draft runs here, headless.
    if (window.BBGM_RULE5) {
      const wy = window.BBGM_RULE5.winterYearFor(state.meta.currentDate);
      if (!(state.rule5History || []).some((h) => h.year === wy)) {
        window.BBGM_RULE5.runDraft(state, { auto: true });
      }
    }
    // Unsigned FAs stay in state.freeAgents for mid-season deals (16.8/16.9).
    state.meta.offseasonPhase = null;

    // New schedule first (Opening Day anchors the clock math).
    const newYear = year + 1;
    const rng = window.BBGM_RNG.makeRng(
      window.BBGM_RNG.hashStringToSeed(`${state.meta.seed}:${newYear}`));
    const oldSeasonEnd = state.league.schedule.seasonEnd;
    const schedule = window.BBGM_SCHEDULE.generate(rng, state.league, newYear);

    // Injury clocks heal on calendar time across the whole offseason —
    // from the last day recovery actually ticked to Opening Day (10.5).
    // A postseason played day by day keeps ticking recovery through
    // October (main.js stamps lastRecoveryTick), so healing from the
    // regular-season end would count those days twice.
    const lastTick = state.meta.lastRecoveryTick || oldSeasonEnd;
    const healFrom = D().compare(lastTick, oldSeasonEnd) > 0 ? lastTick : oldSeasonEnd;
    const skippedDays = Math.max(0, D().diffDays(healFrom, schedule.openingDay));
    for (const id in players) {
      const p = players[id];
      if (p.retired) continue;
      if (p.dayToDayDaysRemaining) { p.dayToDayDaysRemaining = 0; p.currentInjury = null; }
      if (p.ilStatus) {
        p.ilStatus.daysRemaining -= skippedDays;
        if (p.ilStatus.daysRemaining <= 0) { p.ilStatus = null; p.currentInjury = null; }
      }
      p.fatigue = 0;
      p._restNotified = false;
      p.consecPitchDays = 0;
      p.consecStarts = 0;
      p.lastPitchedDate = null;
    }
    // Trade-cash books close with the season (0.36.0): the payroll
    // ledger of cash sent/received in trades resets every winter.
    for (const t of teams) t.tradeCash = { in: 0, out: 0 };

    // Healed IL players rejoin their rosters; still-injured (TJ) stay on IL.
    const INJ = window.BBGM_INJURIES;
    for (const t of teams) {
      const still = [];
      for (const pid of t.il || []) {
        const p = players[pid];
        if (!p) continue;
        if (INJ.isAvailable(p)) {
          t.roster.push(pid);
          p.rosterStatus = '26-man';
          p.status = 'active';
        } else {
          still.push(pid);
        }
      }
      t.il = still;
      // 26-man cap (0.31.1): a healed IL return on top of a full roster
      // must displace the weakest man — this sweep used to push without
      // a trim and run 27-man rosters into the new season. Configs are
      // rebuilt later in Part B, so a straight demote suffices here.
      while (t.roster.length > 26) {
        const weakest = t.roster.map((id) => players[id]).filter(p => p && !p.rule5)
          .sort((a, b) => ROSTER().overall(a) - ROSTER().overall(b))[0];
        if (!weakest) break;
        t.roster.splice(t.roster.indexOf(weakest.id), 1);
        t.minors.push(weakest.id);
        weakest.status = 'minors';
        weakest.rosterStatus = ROSTER().demotionLevel(weakest);
      }
    }

    // Minors level reassignment + 30-cap (12.4 / 12.8). Spring training
    // confirms assignments (11.8) — the user's org moves are counted for
    // the camp report.
    let userLevelMoves = 0;
    for (const t of teams) {
      for (const pid of t.minors || []) {
        const p = players[pid];
        if (!p) continue;
        const before = p.rosterStatus;
        MIN().reassignLevel(p);
        if (t.id === state.meta.userTeamId && p.rosterStatus !== before) userLevelMoves++;
      }
    }

    // Backfill and top-up every org, then rebuild configs. The old hard
    // 30-cap farm cut is DEAD (v2.12.0, owner: "a very early version
    // relic that should probably be yeeted into the sun") — it silently
    // deleted a dozen of the user's own farmhands the first winter after
    // a big draft + int'l class. In its place: merit washouts. An org
    // releases players whose careers have STALLED — age has caught the
    // ceiling and the dream is dead — however many or few that is.
    // AI orgs act on the list; the USER's club is never auto-cut (Pillar
    // 4: that call is the GM's) — the same list arrives as the farm
    // director's winter letter instead.
    const ceilBest = (p) => {
      const c = (p.hidden && p.hidden.ceiling) || {};
      const vals = Object.keys(c).filter((k) => k !== 'stamina').map((k) => c[k]);
      return vals.length ? Math.max(...vals) : ROSTER().overall(p);
    };
    const farmWashout = (p) => {
      const ovr = ROSTER().overall(p);
      const ceil = ceilBest(p);
      // Orgs hoard catchers — only a genuinely done org lifer goes.
      if (!p.isPitcher && p.primaryPosition === 'C') return p.age >= 27 && ovr < 44;
      // The ladder: each birthday the bar to keep a roster spot rises.
      // Calibrated by soak — inflow is ~11/org/yr (draft + Jan 15 +
      // floor fills), so most non-prospects must move on inside ~3-4
      // years or the league bloats (the 555-seed soak hit avg 59/org
      // on a gentler ladder; this one holds ~30).
      if (p.age >= 26 && ovr < 52 && ceil < 60) return true; // AAA org guy, no future
      if (p.age >= 25 && ovr < 50 && ceil < 62) return true; // depth, org moving on
      if (p.age >= 24 && ovr < 48 && ceil < 56) return true; // the dream is dead
      if (p.age >= 23 && ovr < 42 && ceil < 55) return true; // fringe, going nowhere
      if (p.age >= 22 && ceil < 52) return true;             // never a prospect
      return false;
    };
    summary.farmWashouts = [];
    for (const t of teams) {
      topUpTeam(state, t, summary);
      const isUser = t.id === state.meta.userTeamId;
      const stalled = (t.minors || [])
        .map((id) => players[id])
        .filter((p) => p && !p.rule5 && farmWashout(p));
      if (isUser) {
        // Recommend, never act: the letter is generated from this list
        // at the calendar tick (main.js reads summary.farmWashouts).
        for (const p of stalled) {
          summary.farmWashouts.push({
            playerId: p.id, name: p.name, pos: p.primaryPosition,
            age: p.age, ovr: Math.round(ROSTER().overall(p)), ceil: Math.round(ceilBest(p)),
          });
        }
      } else {
        for (const cut of stalled) {
          t.minors.splice(t.minors.indexOf(cut.id), 1);
          // Young fringe releases leave affiliated ball entirely (indy
          // ball, back to school) instead of accumulating in the FA
          // pool. A cut kid who never appeared in an MLB game is deleted
          // outright — nothing references him and keeping washouts as
          // retired players balloons the save.
          const playedMLB = Object.keys(cut.stats || {}).some((y) => {
            const s = cut.stats[y];
            return s && ((s.pa || 0) > 0 || (s.ipOuts || 0) > 0);
          });
          if (cut.age <= 25 && ceilBest(cut) < 62) {
            if (playedMLB) {
              cut.retired = { year, age: cut.age, openToCoaching: false, released: true };
              cut.status = 'retired';
              cut.rosterStatus = 'retired';
              cut.teamId = null;
            } else {
              delete players[cut.id];
            }
          } else {
            FA().releaseToPool(state, cut, 'released');
          }
        }
      }
      rebuildTeamConfig(state, t, summary);
      t.seasonRecord = { w: 0, l: 0, rs: 0, ra: 0, lastTen: [], streak: 0 };
      // Cover bookkeeping ends with the winter: topUpTeam already used the
      // ilCallUpFor flags to send stint covers back down first, so any flag
      // still on a 26-man player is stale — clearing it stops him from
      // being treated as first-out in every future roster squeeze. (The
      // old code deleted the flag from the RETURNING player instead of his
      // cover, so covers kept theirs forever.)
      for (const pid of t.roster) {
        const p = players[pid];
        if (p && p.ilCallUpFor) delete p.ilCallUpFor;
      }
    }

    // Any manager vacancy the user left unfilled is auto-hired at Opening
    // Day (the owner won't start a season without a skipper).
    window.BBGM_STAFF.ensureStaff(state);

    // ---- Spring training (11.8 / 18.11) ----------------------------------
    // Position battles are read off the manager's rebuilt configs: where
    // the pick over the runner-up was a coin flip, that's a battle that
    // just resolved in camp. Camp injuries are low-probability day-to-day
    // knocks — a few linger past Opening Day (the delayed-start archetype)
    // and the engine simply subs around them.
    const ST = { battles: [], injuries: [], userLevelMoves };
    const userTeam = teams.find((t) => t.id === state.meta.userTeamId);
    if (userTeam) {
      const ovr = (p) => ROSTER().overall(p);
      const inLineup = new Set((userTeam.lineupRH || []).map((s) => s.playerId));
      for (const spot of userTeam.lineupRH || []) {
        const starter = players[spot.playerId];
        if (!starter || spot.position === 'DH') continue;
        const best = userTeam.roster
          .map((id) => players[id])
          .filter((q) => q && !q.isPitcher && !inLineup.has(q.id) && GEN().canPlay(q, spot.position))
          .sort((a, b) => ovr(b) - ovr(a))[0];
        if (best && ovr(starter) - ovr(best) <= 2.5) {
          ST.battles.push({ pos: spot.position, winnerId: starter.id, winner: starter.name,
            runnerUpId: best.id, runnerUp: best.name });
        }
      }
      // The 5th-starter battle: last rotation arm vs the best arm left out.
      const rot = (userTeam.rotation || []).map((id) => players[id]).filter(Boolean);
      const last = rot[rot.length - 1];
      const challenger = userTeam.roster
        .map((id) => players[id])
        .filter((q) => q && q.isPitcher && q.primaryPosition === 'SP' && !userTeam.rotation.includes(q.id))
        .sort((a, b) => ovr(b) - ovr(a))[0];
      if (last && challenger && ovr(last) - ovr(challenger) <= 2.5) {
        ST.battles.push({ pos: 'SP5', winnerId: last.id, winner: last.name,
          runnerUpId: challenger.id, runnerUp: challenger.name });
      }
      ST.battles = ST.battles.slice(0, 4);
    }
    const CAMP_KNOCKS = ['hamstring tightness', 'back stiffness', 'forearm soreness',
      'oblique tightness', 'ankle sprain'];
    for (const t of teams) {
      if (rand() >= 0.30) continue;
      const pool = t.roster.map((id) => players[id]).filter((p) => p && INJ.isAvailable(p));
      const p = pool[rint(0, pool.length - 1)];
      if (!p) continue;
      const days = rint(2, 12);
      INJ.placeOnIL(p, { type: CAMP_KNOCKS[rint(0, CAMP_KNOCKS.length - 1)], daysOut: days },
        schedule.openingDay);
      ST.injuries.push({ playerId: p.id, name: p.name, teamId: t.id,
        type: p.currentInjury.type, days });
    }
    summary.springTraining = ST;

    // Coach projects for the new season (0.48.0): AI clubs auto-approve
    // their coaches' picks here; the user's coaches propose by letter
    // (main.js, from summary.userProjectProposals) — approving is the
    // GM's call.
    window.BBGM_STAFF.assignAiProjects(state, newYear);
    {
      const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
      summary.userProjectProposals = ut ? window.BBGM_STAFF.proposeProjects(state, ut)
        .map((pr) => ({
          coachId: pr.coach.id, coachName: pr.coach.name, specialty: pr.coach.specialty,
          domain: pr.coach.role, playerId: pr.player.id, playerName: pr.player.name,
          playerPos: pr.player.primaryPosition, playerAge: pr.player.age,
          attrs: pr.attrs,
        })) : [];
    }

    // Rule 5 spring compliance (v2.17.0, §26): the rebuilds above have
    // no memory of December — any pick they bumped to the farm is
    // resolved here: AI clubs' bumped picks go home (the March return),
    // the user's pick is re-promoted. Runs BEFORE the readiness check
    // so the validated rosters are the compliant ones.
    if (window.BBGM_RULE5) {
      summary.rule5Spring = window.BBGM_RULE5.springCompliance(state);
    }

    // League minimum on the active roster (v2.18.0): promotions carried
    // minor-league pay onto the 26-man.
    for (const t of teams) ROSTER().enforceMinimumPay(state, t);

    // Fail loud if any org came out of the offseason unplayable.
    GEN().validateLeagueReadiness(state.league, players);

    // Swap in the new season.
    state.pendingTradeOffers = [];
    state.league.schedule = schedule;
    state.meta.gamesPlayedByTeam = {};
    state.meta.currentDate = { ...schedule.openingDay };
    PROG().birthdayTickAll(state, state.meta.currentDate); // 0.68.0: spring birthdays
    summary.newYear = newYear;
    return summary;
  }

  // One-shot convenience: postseason + full FA auto-resolution + new season.
  function runSeasonRollover(state) {
    const a = runSeasonRolloverPartA(state);
    let guard = 0;
    while (state.faMarket.round < state.faMarket.totalRounds && guard++ < 12) {
      advanceFARound(state);
    }
    const b = runSeasonRolloverPartB(state);
    return { ...a, ...b };
  }

  // Keep an org playable: roster trimmed/filled to 26 (13 P / 13 H target),
  // 5 starting pitchers, 2 catchers, all 8 positions covered, minors depth
  // ≥ 22. Interim stand-in for the draft (Phase 11) — generated players are
  // org depth signings, not stars.
  function topUpTeam(state, team, summary) {
    const players = state.players;
    const inj = window.BBGM_INJURIES;

    const rosterPlayers = () => team.roster.map((id) => players[id]).filter(Boolean);
    const countP = () => rosterPlayers().filter((p) => p.isPitcher).length;
    const countC = () => rosterPlayers().filter((p) => p.primaryPosition === 'C').length;
    const countSP = () => rosterPlayers().filter((p) => p.primaryPosition === 'SP').length;

    // type: 'P' demote a pitcher, 'H' a hitter, undefined either. Never
    // demotes below 2 catchers or 5 SP-primary arms.
    function demoteWeakest(type) {
      const cands = rosterPlayers().filter((p) => {
        if (type === 'P' && !p.isPitcher) return false;
        if (type === 'H' && p.isPitcher) return false;
        if (!p.isPitcher && p.primaryPosition === 'C' && countC() <= 2) return false;
        if (p.isPitcher && p.primaryPosition === 'SP' && countSP() <= 5) return false;
        return true;
      }).sort((a, b) => {
        const ca = a.ilCallUpFor ? 0 : 1;
        const cb = b.ilCallUpFor ? 0 : 1;
        if (ca !== cb) return ca - cb;
        return ROSTER().overall(a) - ROSTER().overall(b);
      });
      const down = cands[0];
      if (!down) return false;
      team.roster.splice(team.roster.indexOf(down.id), 1);
      team.minors.push(down.id);
      down.status = 'minors';
      down.rosterStatus = ROSTER().demotionLevel(down);
      delete down.ilCallUpFor;
      return true;
    }

    function promoteOrGenerate(opts) {
      const pick = ROSTER().bestCallUp(team, players, opts.isPitcher, opts.position || null);
      if (pick && (!opts.position || pick.primaryPosition === opts.position)) {
        team.minors.splice(team.minors.indexOf(pick.id), 1);
        team.roster.push(pick.id);
        pick.status = 'active';
        pick.rosterStatus = '26-man';
        return pick;
      }
      const p = GEN().generateNewPlayer(rand, team, {
        slotPos: opts.slotPos, tier: 'depth', isProspect: false,
        ageRange: { mean: 27, stdev: 2, min: 23, max: 32 },
        status: 'active', rosterStatus: '26-man',
        id: nextGenId(state),
      });
      // makePlayer stamps a START_YEAR birthYear; re-anchor to TODAY
      // (0.66.2) or the birthday tick would misread a year-5 signee as
      // years older than he is.
      PROG().alignBirthdate(p, state.meta.currentDate);
      players[p.id] = p;
      team.roster.push(p.id);
      summary.newPlayers++;
      return p;
    }

    // IL healing / FA signings can leave the roster over 26 — trim first.
    let guard = 0;
    while (team.roster.length > 26 && guard++ < 20) {
      if (!demoteWeakest()) break;
    }

    // Structural needs: full rotation, two catchers, position coverage.
    guard = 0;
    while (countSP() < 5 && guard++ < 8) {
      if (team.roster.length >= 26) demoteWeakest('P');
      promoteOrGenerate({ isPitcher: true, position: 'SP', slotPos: 'SP' });
    }
    guard = 0;
    while (countC() < 2 && guard++ < 4) {
      if (team.roster.length >= 26) demoteWeakest('H');
      promoteOrGenerate({ isPitcher: false, position: 'C', slotPos: 'C' });
    }
    for (const pos of ['1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF']) {
      const covered = rosterPlayers().some((p) => !p.isPitcher && GEN().canPlay(p, pos));
      if (!covered) {
        if (team.roster.length >= 26) demoteWeakest('H');
        promoteOrGenerate({ isPitcher: false, position: pos, slotPos: pos });
      }
    }

    // Fill to 26 with a 13/13 balance target.
    guard = 0;
    while (team.roster.length < 26 && guard++ < 60) {
      const needPitcher = countP() < 13;
      promoteOrGenerate({
        isPitcher: needPitcher,
        slotPos: needPitcher ? (countSP() < 6 ? 'SP' : 'RP') : 'UT',
      });
    }

    // Hard balance floor: 12-14 pitchers (bible 11.2 range with room for a
    // legal pen). Swap the weakest of the surplus type for the needed type.
    guard = 0;
    while (countP() < 12 && guard++ < 6) {
      demoteWeakest('H');
      promoteOrGenerate({ isPitcher: true, slotPos: countSP() < 6 ? 'SP' : 'RP' });
    }
    guard = 0;
    while (countP() > 14 && guard++ < 6) {
      demoteWeakest('P');
      promoteOrGenerate({ isPitcher: false, slotPos: 'UT' });
    }
    // Absolute validation floors (11 pitchers / 11 hitters) regardless of
    // which path above eroded the balance — generation always converges.
    guard = 0;
    while (rosterPlayers().filter((p) => !p.isPitcher).length < 11 && guard++ < 8) {
      demoteWeakest('P');
      promoteOrGenerate({ isPitcher: false, slotPos: 'UT' });
    }
    guard = 0;
    while (countP() < 11 && guard++ < 8) {
      demoteWeakest('H');
      promoteOrGenerate({ isPitcher: true, slotPos: 'RP' });
    }

    // Keep a believable farm: ≥ 22 minor leaguers, mixed ages/levels.
    guard = 0;
    while ((team.minors || []).length < 22 && guard++ < 40) {
      const isPitcher = rand() < 0.5;
      const slotPos = isPitcher ? (rand() < 0.6 ? 'SP' : 'RP')
        : ['C', '1B', '2B', '3B', 'SS', 'OF', 'UT'][rint(0, 6)];
      const level = ['Rookie', 'A'][rint(0, 1)];
      const p = GEN().generateNewPlayer(rand, team, {
        slotPos, tier: 'prospect',
        ageRange: { mean: level === 'Rookie' ? 18 : 20, stdev: 1.2, min: 17, max: 23 },
        status: 'minors', rosterStatus: level,
        id: nextGenId(state),
      });
      PROG().alignBirthdate(p, state.meta.currentDate); // 0.66.2
      players[p.id] = p;
      team.minors.push(p.id);
      summary.newPlayers++;
    }

    // Org must always have a healthy backup catcher path.
    const orgCatchers = team.roster.concat(team.minors)
      .map((id) => players[id])
      .filter((p) => p && !p.isPitcher && p.primaryPosition === 'C' && inj.isAvailable(p));
    if (orgCatchers.length < 3) {
      const p = GEN().generateNewPlayer(rand, team, {
        slotPos: 'C', tier: 'depth', isProspect: false,
        ageRange: { mean: 25, stdev: 2, min: 21, max: 30 },
        status: 'minors', rosterStatus: 'AAA',
        id: nextGenId(state),
      });
      PROG().alignBirthdate(p, state.meta.currentDate); // 0.66.2
      players[p.id] = p;
      team.minors.push(p.id);
      summary.newPlayers++;
    }
  }

  // Rebuild lineups/rotation/bullpen via the shared guaranteed-convergent
  // repair loop (roster.js safeRebuild).
  function rebuildTeamConfig(state, team, summary) {
    // enforcePitchingFloor (2.2.0): opening day demands the full 12-arm
    // staff the validator checks — promote/sign until it holds.
    ROSTER().safeRebuild(state, team, { enforcePitchingFloor: true });
  }

  // 18.7: the user backs out of a tendered arbitration contract during
  // the offseason. The player hits the open market immediately, with a
  // live entry so he can sign this winter.
  function nonTenderPlayer(state, playerId) {
    const arb = state.arb;
    const c = arb && (arb.cases || []).find((x) => x.playerId === playerId);
    if (!c || c.decision !== 'tendered') return null;
    if (state.meta.offseasonPhase !== 'freeAgency') return null;
    const p = state.players[playerId];
    if (!p || p.teamId !== state.meta.userTeamId) return null;
    c.decision = 'non-tendered';
    FA().releaseToPool(state, p, 'non-tendered');
    const entry = FA().addMarketEntry(state, p);
    return { player: p, entry };
  }

  // The overseas detour ends (0.74.0): unsigned senior picks whose
  // one-year Japan/Korea deal is up rejoin state.freeAgents at the
  // rollover. faSeasons resets — he was employed, not idle. Dead
  // entries (retired/deleted) are purged so the list never leaks.
  function processAbroadReturns(state, year, summary) {
    const players = state.players;
    const due = (state.abroadIds || []).filter((id) => {
      const p = players[id];
      return p && !p.retired && (p.abroadYear == null || p.abroadYear <= year);
    });
    if ((state.abroadIds || []).length) {
      state.abroadIds = state.abroadIds.filter((id) => {
        const p = players[id];
        return p && !p.retired && !due.includes(id);
      });
      if (!state.freeAgents) state.freeAgents = [];
      for (const id of due) {
        const p = players[id];
        const from = window.BBGM_FLAVOR ? window.BBGM_FLAVOR.leagueName(p.playsIn) : null;
        delete p.abroadYear;
        p.faSeasons = 0;
        if (!state.freeAgents.includes(id)) state.freeAgents.push(id);
        ROSTER().logTx(state, p, `Returned stateside from the ${from || 'overseas league'} — entered free agency`);
        if (summary && summary.abroadReturns) {
          summary.abroadReturns.push({
            playerId: id, name: p.name, pos: p.primaryPosition, age: p.age,
            overall: Math.round(ROSTER().overall(p)), from,
          });
        }
      }
    }
    return due.length;
  }

  return {
    runSeasonRollover, runSeasonRolloverPartA, runSeasonRolloverPartB,
    advanceFARound, runPostseason, seedLeague, nonTenderPlayer,
    startPostseason, simPostseasonDay, finalizePostseason,
    processAbroadReturns,
  };
})();
