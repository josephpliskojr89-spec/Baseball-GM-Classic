// International signings (bible 14 / Phase 12).
//
// Annual cycle (14.1, v2.15.0 — owner: "a January 15 international signing
// day would help a lot... it would mirror real life and be something to
// look forward to"): the next winter's class and pool budgets post at the
// START of the season (the daily ensureClass hook), giving the user the
// whole season plus the early offseason to scout. The signing window opens
// January 15 — the winter's tentpole, landing mid-free-agency — and the
// calendar halts there until the window is worked (or auto-run). The
// rollover only generates as a fallback for saves that missed the
// in-season post.
//
// Pool budgets (6.10): reverse previous-season standings tiers
// ($9.0M worst 5 … $4.0M best 5), small-market +$0.5M / large -$0.5M,
// plus up to 25% carryover of last year's unspent pool and any overspend
// penalty. Owner archetype does NOT affect pool size.
//
// The window (14.3) runs in three phases: top-10 bidding against AI
// competition, mid-tier (11-50) signings at ask, and bulk low-tier
// signings. Signees join the org at Rookie ball (14.5) with wider
// development variance than draft picks — the 16-year-old lottery ticket.
//
// Special events (14.7) ride the existing free-agency machinery: posted
// NPB stars, Cuban defectors, and KBO declarations are created at the
// rollover and injected into the FA market as headline names.
window.BBGM_INTL = (function () {
  const D = () => window.BBGM_DATES;
  const GEN = () => window.BBGM_PLAYER_GEN;
  const MIN = () => window.BBGM_MINORS;

  const CLASS_SIZE = 100;

  function rand() { return Math.random(); }
  function rint(lo, hi) { return lo + Math.floor(rand() * (hi - lo + 1)); }
  function rfloat(lo, hi) { return lo + rand() * (hi - lo); }
  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
  function rnorm(mean, sd) {
    let u = 0, v = 0;
    while (u === 0) u = rand();
    while (v === 0) v = rand();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // ---- Class generation (6.7) --------------------------------------------

  // Reweighted 0.76.1 (user report: 14 Pacific Rim kids per 100-player
  // class read wrong). The real July 2 market is overwhelmingly Latin —
  // roughly three quarters Dominican and Venezuelan — while Japan and
  // Korea's stars arrive years later through the posting/KBO-FA events
  // this module already stages separately. The odd Taiwanese or
  // Australian teen still appears, as in life: a few per class, not a
  // seventh of it.
  const COUNTRIES = [
    ['Dominican Republic', 0.47], ['Venezuela', 0.27], ['Cuba', 0.04],
    ['Mexico', 0.06], ['Puerto Rico', 0.02], ['Colombia', 0.03],
    ['Panama', 0.03], ['Nicaragua', 0.02], ['Japan', 0.01],
    ['South Korea', 0.01], ['Taiwan', 0.01], ['Australia', 0.01],
    ['Curaçao', 0.02],
  ];

  function rollCountry() {
    let r = rand();
    for (const [c, w] of COUNTRIES) {
      if (r < w) return c;
      r -= w;
    }
    return COUNTRIES[0][0];
  }

  // ---- Scouting regions (0.47.0) -------------------------------------------
  // The head scout works ONE region per cycle (his season letter proposes,
  // the GM disposes). Focus tightens the org's reads on prospects from
  // that region; everyone else gets his ordinary look.
  const REGIONS = {
    islands: { label: 'DR & the Islands', countries: ['Dominican Republic', 'Puerto Rico', 'Cuba', 'Curaçao'] },
    southam: { label: 'Venezuela & South America', countries: ['Venezuela', 'Colombia'] },
    central: { label: 'Mexico & Central America', countries: ['Mexico', 'Panama', 'Nicaragua'] },
    pacific: { label: 'Pacific Rim', countries: ['Japan', 'South Korea', 'Taiwan', 'Australia'] },
  };

  function regionOf(country) {
    for (const key in REGIONS) {
      if (REGIONS[key].countries.includes(country)) return key;
    }
    return 'islands';
  }

  function regionLabel(key) {
    return REGIONS[key] ? REGIONS[key].label : key;
  }

  // The scout's read on where this class's talent lives: top-30 heads per
  // region, ordered. Drives his letter's proposals and his own default
  // pick when the GM never answers.
  function regionStrengths(intl) {
    const counts = {};
    for (const key in REGIONS) counts[key] = 0;
    intl.board.slice(0, 30).forEach((pid) => {
      const p = intl.prospects[pid];
      if (p) counts[regionOf(p.origin)]++;
    });
    return Object.keys(counts).sort((a, b) => counts[b] - counts[a])
      .map((key) => ({ key, label: regionLabel(key), top30: counts[key] }));
  }

  // Rename by origin: the generic pool skews Anglo, and a Dominican
  // 16-year-old signing as "Dean Pennington" breaks the fiction. Countries
  // without a dedicated pool (Australia) keep the default draw.
  function applyOriginName(p) {
    const IN = window.BBGM_INTL_NAMES;
    if (!IN || !p.origin) return;
    const drawn = IN.nameFor(p.origin, rand);
    if (!drawn) return;
    p.firstName = drawn.first;
    p.lastName = drawn.last;
    p.name = `${drawn.first} ${drawn.last}`;
  }

  // Signing-day kids are TEENAGERS (0.41.0): predominantly 16-17, a few
  // late-blooming 18s, never older. A 19+ arrival takes a different
  // road to the majors — NPB postings, KBO free agency, defections —
  // which is exactly what rollOffseasonEvents models.
  function rollAge() {
    // §23.17 (v2.2.0, owner report: "entirely too many 18 year olds"):
    // the real international market is overwhelmingly sixteen — the 17s are
    // late bloomers the market re-found, the 18s are rare (defector
    // arcs, visa messes), and both are priced as what they are.
    const r = rand();
    if (r < 0.75) return 16;
    if (r < 0.95) return 17;
    return 18;
  }

  // §23.17: the age on the board is the age at the signing table. A
  // birthday landing between class generation and January 15 silently
  // bumped kids +1 before the window — the board's "16" signed at 17,
  // and a rolled 18 could sign at NINETEEN. Pin the birthday into the
  // window's shadow (after Jan 15, on or before "today" when today is
  // already past that anniversary) so the next birthday always falls
  // AFTER signing.
  function pinBirthdatePostWindow(p, today, windowYear) {
    const bumpsPre = (() => {
      const notYet = p.birthMonth > today.month ||
        (p.birthMonth === today.month && p.birthDay > today.day);
      const nextY = notYet ? today.year : today.year + 1;
      if (nextY < windowYear) return true;
      if (nextY > windowYear) return false;
      return p.birthMonth === 1 && p.birthDay <= 15;
    })();
    if (!bumpsPre) return;
    const pastWindow = today.month > 1 || (today.month === 1 && today.day > 15);
    const lastMonth = pastWindow ? today.month : 12;
    const m = 1 + Math.floor(rand() * lastMonth);
    let dMax = 28;
    // Same-month pins stop at today — a pin even a day into the future
    // is a birthday BEFORE next January's window. (For m === 1,
    // pastWindow guarantees today.day > 15, so dMax >= dMin holds.)
    if (pastWindow && m === today.month) dMax = today.day;
    const dMin = m === 1 ? 16 : 1;
    const d = dMin + Math.floor(rand() * (Math.max(1, dMax - dMin) + 1));
    p.birthMonth = m;
    p.birthDay = Math.min(d, dMax);
    const passed = today.month > m || (today.month === m && today.day >= p.birthDay);
    p.birthYear = today.year - p.age - (passed ? 0 : 1);
  }

  // Best-tool ceiling band by class rank (6.7). Top of the class matches
  // top-of-the-draft ceilings; the bottom 70 are depth lottery tickets.
  // Star-scarcity recalibration (0.76.0, mirrors draft.js): the July
  // class was minting ~15 star-band ceilings a year on top of the
  // draft's 30 — the measured equilibrium carried ~40 int'l-born stars
  // vs a realistic ~15-20. The top-5 legends stay nearly untouched;
  // ranks 6-15 drop out of the star band into high-regular territory.
  function ceilingTargetFor(rank) {
    // Re-founding pipeline re-center (§22.11) — same +3/+2 as the draft
    // bands: the best-tool anchor lifts less under phase-2 tool spread.
    // §23.18 (owner's law): 80 is the wall — see draft.js. Top targets
    // stop at 79; the thin 80 tail (below) and the unicorn are the only
    // mint-time paths to the top of the scale.
    if (rank <= 5 && rand() < 0.15) return rfloat(78.5, 80);
    if (rank <= 5) return rfloat(72, 79);
    // §23 (cone only): the mid-class star-capable tail (see draft.js).
    if (window.BBGM_CONSTANTS.CONE && window.BBGM_CONSTANTS.CONE.ENABLED &&
        rank > 5 && rank <= 15 && rand() < 0.10) {
      return rfloat(70, 78);
    }
    if (rank <= 15) return rfloat(58, 68);
    if (rank <= 30) return rfloat(50, 60);
    return rfloat(42, 54);
  }

  // Expected signing bonus by rank ($M) — the "preferred range" AI bids
  // around (14.3) and the slot guidance the UI shows.
  function askFor(rank) {
    if (rank <= 5) return Math.round(rfloat(3.5, 6.5) * 10) / 10;
    if (rank <= 15) return Math.round(rfloat(1.2, 3.2) * 10) / 10;
    if (rank <= 30) return Math.round(rfloat(0.5, 1.2) * 10) / 10;
    if (rank <= 60) return Math.round(rfloat(0.15, 0.5) * 100) / 100;
    return Math.round(rfloat(0.05, 0.2) * 100) / 100;
  }

  function rollSlotPos() {
    if (rand() < 0.50) return rand() < 0.72 ? 'SP' : 'RP';
    const r = rand();
    if (r < 0.10) return 'C';
    if (r < 0.28) return '2B';
    if (r < 0.50) return 'SS';
    if (r < 0.62) return '3B';
    if (r < 0.72) return '1B';
    return 'OF';
  }

  function talentKeys(p) {
    return p.isPitcher
      ? ['velocity', 'movement', 'control', 'stuff']
      : ['contactVsR', 'contactVsL', 'powerVsR', 'powerVsL', 'discipline', 'speed', 'defense', 'arm'];
  }

  const INTL_HIT_LIFT = 3.5; // v2.18.0 side balance, see draft.js HIT_LIFT

  function makeProspect(state, year, rank) {
    const age = rollAge();
    const p = GEN().generateNewPlayer(rand, { id: null }, {
      slotPos: rollSlotPos(), tier: 'prospect', isProspect: true,
      ageRange: { min: age, max: age },
      status: 'intl', rosterStatus: null,
      id: `int${year}_${rank}`,
    });
    p.age = age;
    // Birthday-consistent (0.66.2): pinned to his class-day age.
    window.BBGM_PROGRESSION.alignBirthdate(p, state.meta.currentDate);
    // §23.17: and pinned past January 15 — board age IS signing age.
    pinBirthdatePostWindow(p, state.meta.currentDate, year);
    p.teamId = null;
    p.contract = null;
    p.serviceTime = { years: 0, days: 0 };
    p.origin = rollCountry();
    p.intlClass = year;
    applyOriginName(p);

    // Best tool lands in the rank band; the rest keep their spread (same
    // additive approach as the draft — no all-80 monsters).
    const keys = talentKeys(p);
    const target = ceilingTargetFor(rank);
    let bestKey = keys[0];
    for (const k of keys) if (p.hidden.ceiling[k] > p.hidden.ceiling[bestKey]) bestKey = k;
    const delta = target - p.hidden.ceiling[bestKey];
    for (const k of keys) {
      // Rank lift raises the bat, not the legs (Phase 16 balance) —
      // speed keeps its body-given draw unless it's the carrying tool.
      if (!p.isPitcher && k === 'speed' && bestKey !== 'speed') {
        p.hidden.ceiling.speed = Math.round(clamp(
          p.hidden.ceiling.speed + Math.max(0, delta) * 0.15, 25, 80) * 10) / 10;
        continue;
      }
      // Side balance (v2.18.0): same hitter-only lift as draft.js, smaller
      // — the intl mint's side gap measured ~1.6 vs the draft's ~3.5-5.
      const spread = k === bestKey ? 0 : rfloat(0, 8) - (p.isPitcher ? 0 : INTL_HIT_LIFT);
      p.hidden.ceiling[k] = Math.round(clamp(p.hidden.ceiling[k] + delta - spread, 25, 80) * 10) / 10;
    }
    // The rank lift never overrides the archetype cap (0.53.1): a
    // quad-A profile stays quad-A at any board slot.
    GEN().applyArchetypeCap(p);

    // Current ratings: a 16-year-old is YEARS from his ceiling — rawer
    // than any draft pick (6.7's higher variance). 0.28.0: gaps widened
    // and the polish cap dropped 52 → 46 — teenagers were showing
    // mid-40s current tools (near-MLB polish at 17); a signee's value is
    // the ceiling, and the currents should read like a project.
    const gapBase = age <= 16 ? 36 : age <= 17 ? 33 : age <= 18 ? 29 : 22;
    for (const k of keys) {
      const gap = Math.max(10, gapBase + rnorm(0, 5));
      p.ratings[k] = clamp(Math.round((p.hidden.ceiling[k] - gap) * 10) / 10, 20,
        Math.min(46, p.hidden.ceiling[k] - 4));
    }
    if (p.isPitcher) {
      // A teenage arm hasn't built a starter's tank yet either.
      p.ratings.stamina = clamp(Math.round((p.hidden.ceiling.stamina - rfloat(12, 20)) * 10) / 10, 25, 50);
    } else {
      // Speed is body-given and visible (1.3.0): even a 16-year-old runs
      // close to what he'll always run — a little below, the frame still
      // filling out — so the raw-teen polish cap never applies to legs.
      const sgap = age <= 16 ? rfloat(3, 7) : rfloat(2, 5);
      p.ratings.speed = clamp(Math.round((p.hidden.ceiling.speed - sgap) * 10) / 10, 20, 80);
    }

    // Scouting view: wider bands than the draft (teenagers, thin data).
    // The band projects TALENT; speed doesn't project — you can watch
    // him run (1.3.0) — so a hitter's band anchors on his best bat tool.
    const bandKeys = p.isPitcher ? keys : keys.filter((k) => k !== 'speed');
    let bestK = bandKeys[0];
    for (const k of bandKeys) if (p.hidden.ceiling[k] > p.hidden.ceiling[bestK]) bestK = k;
    const best = p.hidden.ceiling[bestK];
    GEN().mintCone(p); // §23, minted AFTER the rank lift (no-op while dark)
    if (window.BBGM_CONSTANTS.CONE && window.BBGM_CONSTANTS.CONE.ENABLED) {
      // §23.6 (phase 3): teenage international consensus errs widest of
      // all — and the whole industry can whiff outright. Band width is
      // his TRUE cone width; the edges are real (see draft.js).
      let err = rnorm(0, 7);
      if (rand() < 0.03) err -= rfloat(8, 18);
      const cone = p.hidden.cone;
      const hw = (cone && cone.hi[bestK] != null) ? (cone.hi[bestK] - cone.lo[bestK]) / 2 : 10;
      // §23.18.1: the wall never eats the width. When center + hw runs
      // past 80, the band doesn't amputate its upside — the uncertainty
      // spills DOWNWARD (a 26-point window pinned at 80 reads 54-80:
      // could be fringe, could be the best tool in the sport). The
      // unclipped center survives as scout.seen — the consensus's
      // internal number, allowed to run "off our charts" — so ranking
      // still separates kids whose published bands look identical.
      const mid = best + err;
      const bandHi = Math.min(80, Math.round(mid + hw));
      p.scout = {
        seen: Math.round(mid * 10) / 10,
        ceilLo: Math.max(20, bandHi - Math.round(2 * hw)),
        ceilHi: bandHi,
      };
    } else {
      const fuzz = 8;
      p.scout = {
        ceilLo: Math.round(best - fuzz - rand() * 3),
        ceilHi: Math.round(best + fuzz + rand() * 3),
      };
    }
    p.ask = askFor(rank);
    return p;
  }

  // ---- Pool budgets (6.10) -------------------------------------------------

  // Reverse-standings tiers from the archived season (or a flat baseline
  // in season 1, when no season has finished yet).
  function computeBudgets(state) {
    const teams = state.league.teams;
    const seasons = (state.history && state.history.seasons) || [];
    const last = seasons.length ? seasons[seasons.length - 1] : null;
    const pct = (r) => (r.w + r.l) > 0 ? r.w / (r.w + r.l) : 0.5;
    let ordered;
    if (last && last.records) {
      ordered = teams.slice().sort((a, b) =>
        pct(last.records[a.id] || { w: 0, l: 0 }) - pct(last.records[b.id] || { w: 0, l: 0 }));
    } else {
      ordered = teams.slice(); // season 1: flat-ish (tier by list order noise)
    }
    const budgets = {};
    ordered.forEach((t, i) => {
      let pool;
      if (!last) pool = 6.5; // season 1 baseline
      else if (i < 5) pool = 9.0;
      else if (i < 10) pool = 7.5;
      else if (i < 20) pool = 6.0;
      else if (i < 25) pool = 5.0;
      else pool = 4.0;
      if (t.market === 'small') pool += 0.5;
      else if (t.market === 'large') pool -= 0.5;

      // Carryover (14.6): up to 25% of last window's unspent pool.
      const prev = state.intlLedger && state.intlLedger[t.id];
      let carry = 0;
      if (prev) {
        carry = Math.min(Math.max(0, prev.pool - prev.spent), prev.pool * 0.25);
        // Overspend penalties (6.10.4).
        if (prev.penaltyMul) pool *= prev.penaltyMul;
      }
      budgets[t.id] = {
        pool: Math.round((pool + carry) * 10) / 10,
        // base/acquired (0.36.0): pool-space trades cap acquisitions at
        // +60% of the base pool per class.
        base: Math.round((pool + carry) * 10) / 10,
        acquired: 0,
        spent: 0,
        restricted: !!(prev && prev.restrictedYears > 0),
      };
    });
    return budgets;
  }

  // Consensus board (0.62.1): rank what the scouts SEE, not the
  // generation slot. The generation loop hands each slot a ceiling
  // target, but the archetype clamp (quad-A cap, overachiever squash)
  // pulls some kids' ceilings straight back down — and leaving them at
  // their slot leaked identity: a top-5 "prospect" showing a 27-45 band
  // was a GUARANTEED quad-A/overachiever, with a top-5 ask to boot.
  // Same recipe as the draft board, with wider noise (teenagers, thin
  // data) so the crapshoot stays alive. Asks re-derive from the new
  // consensus order — the squashed kid now signs for pennies, which is
  // the whole point of him.
  function consensusScore(p) {
    const keys = talentKeys(p);
    // §23.18.1: rank on the internal center when it exists — wall-slid
    // bands read alike at the top, but the consensus still knows which
    // kid it believes in more.
    const seen = p.scout.seen != null ? p.scout.seen
      : (p.scout.ceilLo + p.scout.ceilHi) / 2;
    const avgCur = keys.reduce((s, k) => s + p.ratings[k], 0) / keys.length;
    if (window.BBGM_CONSTANTS.CONE && window.BBGM_CONSTANTS.CONE.ENABLED) {
      // §23.6: rank on belief + the observable, never true ceilings.
      // §23.16: the list agrees with its own grades (the σ4 dice were
      // a pre-cone holdover — see draft.js scoreOf). July 2 chases the
      // top edge hardest of anybody: the 16yo freak whose band runs
      // from out-of-baseball to All-Star goes early and costs money.
      const seenUp = seen + Math.max(0, p.scout.ceilHi - seen) * 0.3;
      return seenUp * 0.65 + avgCur * 0.15 + rnorm(0, 1);
    }
    const avgCeil = keys.reduce((s, k) => s + p.hidden.ceiling[k], 0) / keys.length;
    return seen * 0.5 + avgCeil * 0.2 + avgCur * 0.1 + rnorm(0, 4);
  }
  function rankBoard(intl) {
    intl.board = intl.board
      .map((id) => ({ id, s: consensusScore(intl.prospects[id]) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.id);
    intl.board.forEach((id, i) => { intl.prospects[id].ask = askFor(i + 1); });
  }

  function generateClass(state, year) {
    const prospects = {};
    const board = [];
    for (let rank = 1; rank <= CLASS_SIZE; rank++) {
      const p = makeProspect(state, year, rank);
      prospects[p.id] = p;
      board.push(p.id);
    }
    // The generational talent (0.66.0): the July 2 mirror of the draft
    // roll — ~11% of classes carry one, drawn from the top of the
    // board (the Soto case: the 16-year-old everyone already knows
    // about). Band recomputed loud BEFORE rankBoard, so the consensus
    // and his ask price the card the industry actually sees. The flag
    // stays hidden; a bust in the same slot shows the same kind of
    // card.
    if (rand() < 0.11) {
      const star = prospects[board[Math.floor(rand() * 8)]];
      window.BBGM_PLAYER_GEN.anointGenerational(star, rand);
      const bandK = star.isPitcher ? talentKeys(star)
        : talentKeys(star).filter((k) => k !== 'speed');
      const bk = Math.max(...bandK.map((k) => star.hidden.ceiling[k]));
      const CO = window.BBGM_CONSTANTS.CONE;
      if (CO && CO.ENABLED && star.hidden.cone) {
        // §23.6/23.17: even the kid everyone knows about wears his TRUE
        // window — the consensus just barely misses his center.
        let bestK = bandK[0];
        for (const k of bandK) if (star.hidden.ceiling[k] > star.hidden.ceiling[bestK]) bestK = k;
        const chw = (star.hidden.cone.hi[bestK] - star.hidden.cone.lo[bestK]) / 2;
        const err = rnorm(0, 2.5);
        const umid = bk + err;
        const uhi = Math.min(80, Math.round(umid + chw));
        star.scout = {
          seen: Math.round(umid * 10) / 10,
          ceilLo: Math.max(20, uhi - Math.round(2 * chw)),
          ceilHi: uhi,
        };
      } else {
        star.scout = {
          ceilLo: Math.round(bk - 8 - rand() * 3),
          ceilHi: Math.round(bk + 8 + rand() * 3),
        };
      }
    }
    state.intl = {
      year,
      prospects, board,
      budgets: computeBudgets(state),
      phase: 'scouting',        // scouting -> window -> complete
      windowStep: 1,            // 1 top tier, 2 mid tier, 3 bulk
      signings: [],
      userOffers: {},           // prospectId -> $M offer (top tier)
      userTargets: [],
      recap: null,
      userFocus: null,          // region key the head scout works (0.47.0)
      tripSpend: 0,             // pool $ the user burned on extra trips
    };
    rankBoard(state.intl);
    // The deep-pool miracle gets a body (§23.19, mirrors the draft's
    // hidden-gem economy): AFTER the board is ranked, a thin tail of
    // deep-pool kids (31+) carries real talent the whole industry
    // missed — the $300K flyer who becomes a franchise player. Bands
    // and rank stay where the consensus put them; the talent is what
    // it is. ~0.4 minted/yr, most bust — a true deep miracle roughly
    // once a decade, which is what makes the story legendary when it
    // lands (and what the hunch letters exist to sniff out).
    for (let ri = 30; ri < state.intl.board.length; ri++) {
      if (rand() >= 0.006) continue;
      const gem = state.intl.prospects[state.intl.board[ri]];
      if (!gem) continue;
      const gkeys = talentKeys(gem);
      const anchorKeys = gem.isPitcher ? gkeys : gkeys.filter((k) => k !== 'speed');
      let bk = anchorKeys[0];
      for (const k of anchorKeys) if (gem.hidden.ceiling[k] > gem.hidden.ceiling[bk]) bk = k;
      const target = rfloat(60, 70);
      const delta = Math.max(0, target - gem.hidden.ceiling[bk]);
      for (const k of gkeys) {
        if (!gem.isPitcher && k === 'speed' && bk !== 'speed') {
          gem.hidden.ceiling.speed = Math.round(clamp(gem.hidden.ceiling.speed + delta * 0.15, 25, 80) * 10) / 10;
          continue;
        }
        const spread = k === bk ? 0 : rfloat(0, 7);
        const lifted = clamp(gem.hidden.ceiling[k] + delta - spread, 25, 80);
        gem.hidden.ceiling[k] = Math.round(Math.max(gem.hidden.ceiling[k], lifted) * 10) / 10;
      }
      GEN().applyArchetypeCap(gem);
      GEN().syncBornSpeed(gem, rand);
    }
    // AI scouting economics (0.47.0): information is bought with signing
    // money. Each AI club diverts an archetype-driven slice of its pool to
    // trips up front — analytics clubs buy sharp reads and bid with thin
    // wallets; cheap clubs keep the cash and bid the consensus board.
    const SPEND_FRAC = { analytics: 0.08, patient: 0.06, aggressive: 0.04, win_now: 0.03, old_school: 0.03, cheap: 0 };
    for (const t of state.league.teams) {
      if (t.id === state.meta.userTeamId) continue;
      const b = state.intl.budgets[t.id];
      const frac = SPEND_FRAC[t.owner] != null ? SPEND_FRAC[t.owner] : 0.03;
      const spend = Math.round(b.pool * frac * 100) / 100;
      b.pool = Math.round((b.pool - spend) * 10) / 10;
      b.scouted = spend;
    }
    return state.intl;
  }

  // Paid extra trip (0.47.0): past the free tier allowance, the user buys
  // additional looks with pool money at an escalating price. Returns
  // {ok} or {ok:false, reason}. `second` (1.1.0) routes the trip to the
  // second-look ledger — a return visit to a covered kid.
  function buyExtraLook(state, prospectId, second) {
    const intl = state.intl;
    if (!intl || intl.phase === 'complete') return { ok: false, reason: 'No open class.' };
    const SC = window.BBGM_SCOUT;
    const looks = SC.targetedLooks(state, 'intl');
    if (looks.remaining > 0) return { ok: false, reason: 'Free trips remain — no purchase needed.' };
    if (looks.extraRemaining <= 0) return { ok: false, reason: 'The department is at its travel limit for this class.' };
    const b = intl.budgets[state.meta.userTeamId];
    const cost = looks.nextExtraCost;
    if (!b || poolRoom(state, state.meta.userTeamId).remaining < cost) return { ok: false, reason: 'Not enough pool money left.' };
    b.pool = Math.round((b.pool - cost) * 100) / 100;
    intl.tripSpend = Math.round(((intl.tripSpend || 0) + cost) * 100) / 100;
    const ledger = second ? 'userSecondLooks' : 'userLooks';
    if (!intl[ledger]) intl[ledger] = [];
    intl[ledger].push(prospectId);
    return { ok: true, cost };
  }

  // Which January 15 the calendar is marching toward: this year's (Jan
  // 1-15) or next year's (any later date).
  function signingYearFor(today) {
    return (today.month > 1 || today.day > 15) ? today.year + 1 : today.year;
  }

  // Daily hook — the PRIMARY generation point since v2.15.0: once last
  // winter's window is done, the next January's class posts on the next
  // simmed day (in practice the first day of the new season, or day one
  // of a brand-new save), giving a season-long scouting runway. Never
  // clobbers a class whose window hasn't run.
  function ensureClass(state, today) {
    const target = signingYearFor(today);
    if (state.intl && (state.intl.year >= target || state.intl.phase !== 'complete')) return null;
    return generateClass(state, target);
  }

  // The window is due from January 15 until it's worked. No upper date
  // bound: the offseason calendar moves in 12-day free-agency hops (and
  // Part B jumps straight to spring), so an exact-day match would sail
  // past signing day — "on or after" is the only honest predicate, and
  // it doubles as the heal for any save that skipped the window.
  function windowPending(state, today) {
    if (!state.intl || state.intl.phase === 'complete') return false;
    if (today.year !== state.intl.year) return today.year > state.intl.year;
    return today.month > 1 || (today.month === 1 && today.day >= 15);
  }

  // opts.force (v2.18.0): the rollover backstop opens the window from
  // whatever date the user jumped to spring from; every other caller
  // only gets in on or after signing day (hostile QA: advanceWindow
  // could resolve a fresh class eleven months early).
  function openWindow(state, opts = {}) {
    if (!state.intl || state.intl.phase === 'complete') return state.intl;
    if (state.intl.phase === 'scouting' && !opts.force &&
        !windowPending(state, state.meta.currentDate)) {
      return state.intl;
    }
    if (state.intl.phase === 'scouting') {
      state.intl.phase = 'window';
      state.intl.windowStep = 1;
    }
    buildAiViews(state);
    return state.intl;
  }

  // ---- AI perceived boards (0.47.0) ----------------------------------------
  // Pre-0.47 AI bid blind on consensus rank. Now each club sees the class
  // through ITS OWN head scout: true ceiling talent + the scout's bias
  // shift + noise that shrinks with his reputation and the pool money the
  // club diverted to trips. Views are built once per window (stable), and
  // deleted at close (transient — no save growth).
  function aiHash(teamId, pid) {
    let h = 2166136261;
    const s = `${teamId}|${pid}`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function scoutShiftFor(sc, p) {
    if (!sc) return 0;
    const ceil = (p.hidden && p.hidden.ceiling) || {};
    const avg = (ks) => ks.reduce((a, k) => a + (ceil[k] != null ? ceil[k] : 50), 0) / ks.length;
    const tools = p.isPitcher
      ? avg(['velocity', 'stuff']) - avg(['control', 'movement'])
      : avg(['powerVsR', 'powerVsL', 'speed', 'arm']) - avg(['contactVsR', 'contactVsL', 'discipline']);
    if (sc.bias === 'tools') return clamp(tools * 0.35, -4, 4);
    if (sc.bias === 'polish') return clamp(-tools * 0.35, -4, 4);
    if (sc.bias === 'projection') return p.age === 16 ? 3 : p.age >= 18 ? -2 : 0;
    if (sc.bias === 'skeptic') return -2.5;
    return 0;
  }

  function buildAiViews(state) {
    const intl = state.intl;
    if (!intl || intl.aiViews) return intl && intl.aiViews;
    const STAFF = window.BBGM_STAFF;
    const views = {};
    for (const t of state.league.teams) {
      if (t.id === state.meta.userTeamId) continue;
      const sc = STAFF && STAFF.scoutFor ? STAFF.scoutFor(state, t) : null;
      const rep = sc ? (sc.reputation || 5) : 5;
      const spend = (intl.budgets[t.id] && intl.budgets[t.id].scouted) || 0;
      // Read noise: a rep-8 scout with real trip money sees ±3ish; a
      // rep-3 scout on a cheap owner's budget sees ±8.
      const sd = clamp(9 - rep * 0.5 - spend * 4, 2.5, 9);
      const v = {};
      for (const pid of intl.board) {
        const p = intl.prospects[pid];
        const keys = talentKeys(p);
        let talent = 0;
        for (const k of keys) talent += p.hidden.ceiling[k];
        talent /= keys.length;
        const h = aiHash(t.id, pid);
        const noise = (((h % 2001) / 1000) - 1) * sd;
        v[pid] = Math.round((talent + scoutShiftFor(sc, p) + noise) * 10) / 10;
      }
      views[t.id] = v;
    }
    intl.aiViews = views;
    return views;
  }

  // Consensus expectation at a class rank — the baseline an AI club's
  // perceived read is measured against ("do we believe more or less than
  // the industry?").
  function expectedByRank(rank) {
    return rank <= 5 ? 76 : rank <= 15 ? 70 : rank <= 30 ? 60 : 48;
  }

  // ---- Window resolution (14.3) ---------------------------------------------

  // Reserve live bids for trips, trades and new offers. During resolution
  // the winning bonus moves into spent, so auctions use remainingFor instead.
  function poolRoom(state, teamId, replacingId) {
    const intl = state.intl;
    const b = intl.budgets[teamId] || { pool: 0, spent: 0 };
    let committed = 0;
    if (teamId === state.meta.userTeamId && intl.phase === 'window' && intl.windowStep === 1) {
      for (const [id, amount] of Object.entries(intl.userOffers || {})) {
        if (id !== replacingId) committed += Math.round(amount * 100);
      }
    }
    const remaining = Math.round(b.pool * 100) - Math.round(b.spent * 100) - committed;
    return { b, committed: committed / 100, remaining: remaining / 100 };
  }

  function remainingFor(intl, teamId) {
    const b = intl.budgets[teamId];
    return b ? Math.max(0, b.pool - b.spent) : 0;
  }

  function unsignedBoard(intl) {
    const taken = new Set(intl.signings.map((s) => s.prospectId));
    return intl.board.filter((id) => !taken.has(id));
  }

  function signProspect(state, prospectId, teamId, bonus) {
    const intl = state.intl;
    const p = intl.prospects[prospectId];
    const team = state.league.teams.find((t) => t.id === teamId);
    if (!p || !team) return null;
    const rank = intl.board.indexOf(prospectId) + 1;
    intl.budgets[teamId].spent = Math.round((intl.budgets[teamId].spent + bonus) * 100) / 100;

    // Development reality on signing — wider AND more bust-heavy than the
    // draft (14.5/6.7: teenage projection is the riskiest bet in the
    // sport; the mean sits lower so two star pipelines don't overstock
    // the league's talent pyramid).
    const keys = talentKeys(p);
    const swing = rnorm(-3.5, 7);
    for (const k of keys) {
      p.hidden.ceiling[k] = Math.round(clamp(p.hidden.ceiling[k] + swing, 25, 80) * 10) / 10;
      p.ratings[k] = Math.min(p.ratings[k], Math.max(20, p.hidden.ceiling[k] - 4));
    }
    // Audit W1 (0.67.1): the signing-day swing honors the archetype cap,
    // mirroring the draft (0.53.1) — a positive swing was breaking a
    // third of quad-A/overachiever signees out of their identity caps.
    GEN().applyArchetypeCap(p);
    GEN().syncBornSpeed(p, rand); // the swing moves his legs with it (1.3.0)

    p.status = 'minors';
    p.teamId = teamId;
    // Rookie ball for the teenagers (14.5); the rare 19-22 signee slots by
    // the placement read, capped at A.
    p.rosterStatus = p.age >= 19
      ? (MIN().ORDER.indexOf(MIN().recommendedLevel(p)) >= 1 ? 'A' : 'Rookie')
      : 'Rookie';
    p.contract = { years: 1, annualSalary: 0.74, totalValue: 0.74, signedAt: 'intl' };
    p.intl = { year: intl.year, country: p.origin, rank, bonus };
    state.players[p.id] = p;
    team.minors.push(p.id);
    window.BBGM_ROSTER.logTx(state, p,
      `Signed int'l with ${team.abbr} — ${p.origin} (#${rank}), $${bonus}M bonus`);

    const rec = { prospectId, teamId, bonus, rank, name: p.name, pos: p.primaryPosition, age: p.age, country: p.origin };
    intl.signings.push(rec);
    return rec;
  }

  // AI interest weight for a team spending pool money.
  function aiAppetite(team) {
    return ({ patient: 1.3, analytics: 1.25, aggressive: 1.0, win_now: 0.8, old_school: 0.8, cheap: 0.7 })[team.owner] || 1;
  }

  // Phase 1: ranks 1-10 go to the highest bidder (user offers from
  // intl.userOffers compete against AI bids).
  function resolveTopTier(state) {
    const intl = state.intl;
    const results = [];
    const top = unsignedBoard(intl).filter((id) => intl.board.indexOf(id) < 10);
    for (const pid of top) {
      const p = intl.prospects[pid];
      const rank = intl.board.indexOf(pid) + 1;
      const bids = [];
      const userOffer = intl.userOffers[pid];
      if (userOffer && !intl.budgets[state.meta.userTeamId].restricted) {
        // v2.18.0: the user's bid is bounded by his remaining pool exactly
        // as every AI bid is (hostile QA: "blow him away" on all ten top
        // names with a $6M pool won them all).
        const userRemaining = remainingFor(intl, state.meta.userTeamId);
        const amount = Math.min(userOffer, Math.round(userRemaining * 100) / 100);
        if (amount > 0) bids.push({ teamId: state.meta.userTeamId, amount, user: true });
      }
      for (const t of state.league.teams) {
        if (t.id === state.meta.userTeamId) continue;
        const b = intl.budgets[t.id];
        if (b.restricted) continue;
        const remaining = remainingFor(intl, t.id);
        if (remaining < p.ask * 0.8) continue;
        // Belief (0.47.0): what this club's own scout sees vs the
        // consensus at this rank. Believers show up more and stretch;
        // skeptics stay home or lowball. Mean belief across the league is
        // ~0, so the aggregate market (and the user's offer-ladder odds
        // from 0.32.0) stays calibrated.
        const view = intl.aiViews && intl.aiViews[t.id];
        const belief = view && view[pid] != null
          ? clamp((view[pid] - expectedByRank(rank)) / 15, -0.5, 0.5) : 0;
        // 0.32.0: participation cut 0.28 → 0.12. Real July 2 classes run
        // on long-standing handshake deals — each elite kid draws 3-4
        // serious suitors, not nine. With ~9 bidders the old market made
        // every user offer below a max-raise a ~3% lottery, which read
        // as "I can never win" (it nearly was). The offer ladder now has
        // legible odds: ask ~5%, +15% ~25%, +30% ~90%, +50% a lock.
        if (rand() > (0.12 + belief * 0.10) * aiAppetite(t)) continue;
        // Most clubs bid inside the expected range; a few chase hard —
        // the aggressive tail keeps a +30% offer from being a guarantee.
        const mul = (rand() < 0.15 ? rfloat(0.85, 1.35) : rfloat(0.85, 1.3)) + belief * 0.25;
        const amount = Math.min(remaining, p.ask * mul);
        bids.push({ teamId: t.id, amount: Math.floor(amount * 100) / 100 });
      }
      if (!bids.length) continue; // stays on the board for phase 2
      bids.sort((a, b) => b.amount - a.amount);
      const win = bids[0];
      // userOffer rides along so the UI can show honest outbid feedback
      // ("SFG paid $7.1M — your $5.5M") on kids the user bid on and lost.
      results.push({ ...signProspect(state, pid, win.teamId, win.amount),
        user: !!win.user, bidders: bids.length, userOffer: userOffer || null });
    }
    // Winning and losing bids are now historical. Results retain the
    // original offer for outbid feedback. Spent already includes wins.
    intl.userOffers = {};
    intl.windowStep = 2;
    return results;
  }

  // Phase 2/3 AI pass: distribute remaining prospects to teams with pool
  // money. maxRank bounds the tier (50 for phase 2, 100 for phase 3).
  function resolveAiTier(state, maxRank) {
    const intl = state.intl;
    const results = [];
    for (const pid of unsignedBoard(intl)) {
      const rank = intl.board.indexOf(pid) + 1;
      if (rank > maxRank) continue;
      const p = intl.prospects[pid];
      const cands = state.league.teams.filter((t) => {
        if (t.id === state.meta.userTeamId) return false;
        const b = intl.budgets[t.id];
        if (b.restricted && p.ask > 0.3) return false;
        return remainingFor(intl, t.id) >= p.ask;
      });
      if (!cands.length) continue; // unsigned — pool money ran dry
      // Weight by remaining pool, archetype appetite, and belief (0.47.0):
      // a club whose scout likes this kid more than his rank suggests
      // tilts toward him — well-scouted clubs quietly collect the
      // under-ranked prospects.
      const weights = cands.map((t) => {
        const view = intl.aiViews && intl.aiViews[t.id];
        const beliefW = view && view[pid] != null
          ? clamp(1 + (view[pid] - expectedByRank(rank)) / 12, 0.3, 2.2) : 1;
        return remainingFor(intl, t.id) * aiAppetite(t) * beliefW;
      });
      let r = rand() * weights.reduce((a, b) => a + b, 0);
      let pick = cands[0];
      for (let i = 0; i < cands.length; i++) {
        if (r < weights[i]) { pick = cands[i]; break; }
        r -= weights[i];
      }
      // Never bid an AI team past its remaining pool (overspending is a
      // user-only strategic choice with penalties attached).
      const bonus = Math.min(
        Math.round(p.ask * rfloat(0.9, 1.1) * 100) / 100,
        Math.floor(remainingFor(intl, pick.id) * 100) / 100);
      results.push(signProspect(state, pid, pick.id, bonus));
    }
    return results;
  }

  function advanceWindow(state) {
    const intl = openWindow(state);
    // Date-gated (v2.18.0): a class whose window isn't open never resolves.
    if (!intl || intl.phase !== 'window') return { step: 0, results: [], blocked: true };
    if (intl.windowStep === 1) return { step: 1, results: resolveTopTier(state) };
    if (intl.windowStep === 2) {
      const results = resolveAiTier(state, 50);
      intl.windowStep = 3;
      return { step: 2, results };
    }
    const results = resolveAiTier(state, CLASS_SIZE);
    return { step: 3, results, done: true, recap: closeWindow(state) };
  }

  // User signs a specific prospect at ask during phases 2-3 (14.3: "target
  // specific players and usually land them at slot value").
  function userSign(state, prospectId) {
    const intl = state.intl;
    const p = intl.prospects[prospectId];
    if (!p || intl.phase !== 'window') return { error: 'window closed' };
    // v2.18.0 (hostile QA): the engine used to trust the hub's buttons.
    if (intl.windowStep < 2) return { error: 'Top-tier names go through the bidding phase first.' };
    if ((intl.signings || []).some((x) => x.prospectId === prospectId)) return { error: 'He has already signed.' };
    const userTeamId = state.meta.userTeamId;
    if (intl.budgets[userTeamId].restricted && p.ask > 0.3) {
      return { error: 'Signing restrictions: nothing over $300K this year.' };
    }
    // Overspending the pool is allowed (6.10.4 penalties exist for it) but
    // not without limit: past 30% over, the league office blocks the deal.
    // Before this, the whole 100-man class could be signed on a $6M pool
    // for a one-time penalty.
    const b = intl.budgets[userTeamId];
    const bonus = Math.round(p.ask * 100) / 100;
    if (b && exceedsPool(b.spent + bonus, b.pool, 30)) {
      return { error: `The league office blocks it — $${(b.spent + bonus).toFixed(2)}M would run more than 30% over your $${b.pool.toFixed(1)}M pool.` };
    }
    return { signing: signProspect(state, prospectId, userTeamId, bonus) };
  }

  // Compare in $10,000 units. Equality stays in the lower tier (§6.10.4).
  function exceedsPool(spent, pool, percent) {
    return Math.round(spent * 100) * 100 > Math.round(pool * 100) * (100 + percent);
  }

  // Overspend penalties (6.10.4), assessed when the window closes. The
  // ledger carries pool/spent into next year's budget computation (25%
  // carryover for everyone under pool; penalties for anyone over).
  function closeWindow(state) {
    const intl = state.intl;
    intl.phase = 'complete';
    delete intl.aiViews; // transient perception maps (0.47.0) — no save growth
    if (!state.intlLedger) state.intlLedger = {};
    const penalties = [];
    for (const t of state.league.teams) {
      const b = intl.budgets[t.id];
      const over = pct => b.pool > 0 && exceedsPool(b.spent, b.pool, pct);
      let penaltyMul = null, restrictedYears = 0;
      if (over(30)) { restrictedYears = 2; penaltyMul = 0.5; }
      else if (over(15)) { penaltyMul = 0.5; }
      else if (over(5)) { penaltyMul = 0.85; }
      if (penaltyMul || restrictedYears) {
        const overPct = Math.round((b.spent - b.pool) * 10000 / b.pool) / 100;
        penalties.push({ teamId: t.id, overPct, penaltyMul, restrictedYears });
      }
      const prevRestricted = (state.intlLedger[t.id] && state.intlLedger[t.id].restrictedYears) || 0;
      state.intlLedger[t.id] = {
        pool: b.pool, spent: b.spent,
        penaltyMul,
        restrictedYears: Math.max(restrictedYears, Math.max(0, prevRestricted - 1)),
      };
    }

    const userTeamId = state.meta.userTeamId;
    const userBudget = intl.budgets[userTeamId] || { spent: 0, pool: 0 };
    const userSignings = intl.signings.filter((s) => s.teamId === userTeamId);
    intl.recap = {
      year: intl.year,
      signedCount: intl.signings.length,
      top5: intl.signings.filter((s) => s.rank <= 5),
      userSignings,
      userSpent: userBudget.spent,
      userPool: userBudget.pool,
      penalties,
    };
    if (!state.intlHistory) state.intlHistory = [];
    state.intlHistory.push({
      year: intl.year,
      signings: intl.signings.map((s) => ({ ...s })),
    });

    // Headlines.
    if (!state.news) state.news = [];
    const date = { ...state.meta.currentDate };
    const top = intl.signings.filter((s) => s.rank === 1)[0] || intl.signings[0];
    if (top) {
      const t = state.league.teams.find((x) => x.id === top.teamId);
      state.news.push({
        date,
        body: `International signing day: <strong>${top.name}</strong> (${top.pos}, ${top.country}, ${top.age}) ` +
              `signs with the ${t ? t.name : '?'} for $${top.bonus}M.`,
      });
    }
    for (const s of userSignings.slice(0, 3)) {
      if (top && s.prospectId === top.prospectId) continue;
      state.news.push({
        date,
        body: `You sign <strong>${s.name}</strong> (${s.pos}, ${s.country}, ${s.age}) for $${s.bonus}M.`,
      });
    }
    // Name the user's penalty the moment it's assessed (0.36.1) — the
    // pool cut lands next class and was invisible without this.
    const userPen = penalties.find((x) => x.teamId === userTeamId);
    if (userPen) {
      state.news.push({
        date,
        body: `<strong>League office:</strong> your international program ran ${userPen.overPct}% over pool. ` +
              `Next class's allotment is ${userPen.penaltyMul === 0.5 ? 'HALVED' : 'cut 15%'}` +
              (userPen.restrictedYears
                ? `, with signing restrictions for ${userPen.restrictedYears} classes (nothing over $300K)` : '') + '.',
      });
    }

    // Free the 100-player pool from the save; signees live in players now.
    intl.prospects = {};
    intl.board = [];
    intl.userOffers = {};
    intl.userTargets = [];
    return intl.recap;
  }

  // One-shot: AI works the whole window, including the user's team (auto
  // and harness path). The user's team behaves like a mid-appetite AI.
  function autoRunWindow(state) {
    const intl = openWindow(state, { force: true });
    if (!intl || intl.phase !== 'window') return intl && intl.recap;
    // Resolve an explicit bid under its real owner before the automatic
    // passes temporarily remove the user (who has no budget as __none__).
    if (intl.windowStep === 1 && Object.keys(intl.userOffers || {}).length) advanceWindow(state);
    // Let the user's team compete in the AI passes.
    const userTeamId = state.meta.userTeamId;
    const realUser = userTeamId;
    // Temporarily unset user so resolve passes treat the team as AI.
    state.meta.userTeamId = '__none__';
    try {
      let guard = 0;
      while (state.intl.phase !== 'complete' && guard++ < 5) advanceWindow(state);
    } finally {
      state.meta.userTeamId = realUser;
    }
    // Recap was computed with no "user" — rebuild the user slice.
    const r = intl.recap;
    if (r) {
      r.userSignings = (state.intlHistory[state.intlHistory.length - 1].signings || [])
        .filter((s) => s.teamId === realUser);
      r.userSpent = intl.budgets[realUser] ? intl.budgets[realUser].spent : 0;
      r.userPool = intl.budgets[realUser] ? intl.budgets[realUser].pool : 0;
    }
    return r;
  }

  // ---- Special events (14.7) — created at rollover, sold through FA ----------

  function makeEventPlayer(state, opts) {
    // Persisted counter, not rand(): the module RNG reseeds per load, so
    // two same-year rollovers (or an error-retried offseason) could mint
    // colliding random ids and silently overwrite a player.
    if (!state.meta.nextGenId) state.meta.nextGenId = 1;
    const id = `iev${state.meta.currentDate.year}_${state.meta.nextGenId++}`;
    const p = GEN().generateNewPlayer(rand, { id: null }, {
      slotPos: opts.slotPos, tier: opts.tier, isProspect: false,
      ageRange: { min: opts.age, max: opts.age },
      status: 'FA', rosterStatus: 'FA',
      id,
    });
    p.age = opts.age;
    window.BBGM_PROGRESSION.alignBirthdate(p, state.meta.currentDate);
    p.teamId = null;
    p.origin = opts.country;
    p.intlEvent = opts.event;
    applyOriginName(p);
    p.serviceTime = { years: opts.serviceYears, days: 0 };
    p.contract = { years: 0, annualSalary: 0, totalValue: 0, signedAt: 'intl-event' };
    state.players[p.id] = p;
    if (!state.freeAgents) state.freeAgents = [];
    state.freeAgents.push(p.id);
    p.faSeasons = 0;
    window.BBGM_ROSTER.logTx(state, p,
      opts.event === 'posting' ? 'Posted from NPB — entered NABL free agency'
        : opts.event === 'defector' ? 'Defected from Cuba — entered NABL free agency'
          : 'Left the KBO — entered NABL free agency');
    return p;
  }

  const EVENT_POS = () => (rand() < 0.5 ? (rand() < 0.7 ? 'SP' : 'RP')
    : ['C', '1B', '2B', '3B', 'SS', 'OF'][rint(0, 5)]);

  // Rolled once per rollover (before the FA market is built, so these
  // names headline it). Returns news-ready event records.
  function rollOffseasonEvents(state) {
    const events = [];
    const rollCount = (weights) => {
      let r = rand();
      for (let n = 0; n < weights.length; n++) {
        if (r < weights[n]) return n;
        r -= weights[n];
      }
      return 0;
    };

    // Japanese postings: 0-3 MLB-ready NPB stars (25-30). Rates raised
    // 0.77.0 (user report: barely saw any) — with the July 2 class now
    // realistically Latin (0.76.1), the posting system IS the Asian
    // talent channel; most winters should carry at least one name.
    const postings = rollCount([0.15, 0.40, 0.30, 0.15]);
    for (let i = 0; i < postings; i++) {
      const p = makeEventPlayer(state, {
        event: 'posting', country: 'Japan', age: rint(25, 30),
        tier: rand() < 0.4 ? 'star' : 'plus', slotPos: EVENT_POS(),
        serviceYears: 0, // real MLB service starts at zero (v2.13.1) —
        // FA-style negotiation now keys off p.intlEvent, not a fake clock
      });
      events.push({ kind: 'posting', playerId: p.id, name: p.name, pos: p.primaryPosition, age: p.age,
        fee: rint(20, 50) });
    }

    // Cuban defectors: 0-2, high variance (the Abreu/Chapman lineage).
    const defectors = rollCount([0.55, 0.35, 0.10]);
    for (let i = 0; i < defectors; i++) {
      const p = makeEventPlayer(state, {
        event: 'defector', country: 'Cuba', age: rint(22, 27),
        tier: rand() < 0.35 ? 'plus' : 'avg', slotPos: EVENT_POS(),
        serviceYears: 0,
      });
      // Extra uncertainty: a hidden swing either way on the whole profile.
      const keys = talentKeys(p);
      const swing = rnorm(0, 6);
      for (const k of keys) {
        p.hidden.ceiling[k] = Math.round(clamp(p.hidden.ceiling[k] + swing, 25, 80) * 10) / 10;
        p.ratings[k] = Math.min(p.ratings[k], Math.max(20, p.hidden.ceiling[k] - 2));
      }
      GEN().applyArchetypeCap(p); // the swing honors the cap (0.67.1)
      GEN().syncBornSpeed(p, rand); // the swing moves his legs with it (1.3.0)
      events.push({ kind: 'defector', playerId: p.id, name: p.name, pos: p.primaryPosition, age: p.age });
    }

    // KBO declarations: 0-2, older and more affordable (0-1 pre-0.77.0).
    const kbos = rollCount([0.45, 0.40, 0.15]);
    for (let i = 0; i < kbos; i++) {
      const p = makeEventPlayer(state, {
        event: 'kbo', country: 'South Korea', age: rint(28, 32),
        tier: rand() < 0.5 ? 'plus' : 'avg', slotPos: EVENT_POS(),
        serviceYears: 0,
      });
      events.push({ kind: 'kbo', playerId: p.id, name: p.name, pos: p.primaryPosition, age: p.age });
    }
    return events;
  }

  // The scout's hunch (0.52.0): once a class, the head scout flags a
  // deep-pool kid he wants another look at. His nose is calibrated by
  // REPUTATION — a sharper scout's flyers are real more often — but the
  // pick reads only TRUE CEILING vs rank expectation (never archetype
  // or development curve, per the crapshoot invariant), and funding the
  // look still leaves the rank-noise floor intact: even a great report
  // on a #45 kid stays a wide band. Might be something, might be nothing.
  function pickHunch(state) {
    const intl = state.intl;
    if (!intl || intl.phase !== 'scouting' || !intl.board) return null;
    const SC = window.BBGM_SCOUT;
    const flagged = new Set(intl.hunchIds || []);
    const cands = [];
    for (let i = 30; i < Math.min(intl.board.length, 80); i++) {
      const p = intl.prospects[intl.board[i]];
      if (!p || p.teamId) continue;
      if (SC.hasTargetedLook(state, 'intl', p.id)) continue;
      // The shortlist (1.1.0): the scout writes about several kids a
      // winter — never the same one twice.
      if (flagged.has(p.id)) continue;
      cands.push({ p, rank: i + 1 });
    }
    if (!cands.length) return null;
    const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
    const sc = window.BBGM_STAFF.scoutFor ? window.BBGM_STAFF.scoutFor(state, ut) : null;
    const rep = sc ? sc.reputation : 5;
    // The notebook is about TALENT (1.3.1): the scout never falls in
    // love with a runner — anyone can time the sixty.
    const best = (p) => {
      const keys = p.isPitcher ? talentKeys(p) : talentKeys(p).filter((k) => k !== 'speed');
      return Math.max(...keys.map((k) => p.hidden.ceiling[k]));
    };
    const hitOdds = 0.30 + rep * 0.04; // rep 3 ≈ 42%, rep 8 ≈ 62%
    if (rand() < hitOdds) {
      cands.sort((a, b) =>
        (best(b.p) - expectedByRank(b.rank)) - (best(a.p) - expectedByRank(a.rank)));
      return cands[Math.floor(rand() * Math.min(3, cands.length))];
    }
    return cands[Math.floor(rand() * cands.length)];
  }

  // Migration aid (v2.15.0, July 2 → January 15): re-pin an existing
  // class's birthdays into the January window's shadow. Signed kids left
  // alone — only the open pool re-pins.
  function repinClassBirthdates(state, today) {
    const intl = state.intl;
    if (!intl || !intl.prospects) return 0;
    const signed = new Set((intl.signings || []).map((s) => s.prospectId));
    let n = 0;
    for (const id in intl.prospects) {
      if (signed.has(id)) continue;
      const p = intl.prospects[id];
      const before = `${p.birthYear}-${p.birthMonth}-${p.birthDay}`;
      pinBirthdatePostWindow(p, today, intl.year);
      if (`${p.birthYear}-${p.birthMonth}-${p.birthDay}` !== before) n++;
    }
    return n;
  }

  return {
    CLASS_SIZE,
    generateClass, ensureClass, windowPending, rankBoard,
    signingYearFor, repinClassBirthdates,
    openWindow, advanceWindow, userSign, autoRunWindow, closeWindow,
    unsignedBoard, remainingFor, poolRoom, computeBudgets,
    rollOffseasonEvents,
    REGIONS, regionOf, regionLabel, regionStrengths, buyExtraLook, pickHunch,
  };
})();
