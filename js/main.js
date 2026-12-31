// Application entry point and orchestrator.
window.BBGM_MAIN = (function () {
  const U = window.BBGM_UI;
  const D = window.BBGM_DATES;
  const C = window.BBGM_CONSTANTS;

  let currentTab = 'home';
  let viewOptions = {};

  function init() {
    // Register service worker (fail silently)
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./service-worker.js').catch(() => {});
    }

    // Surface persistence failures loudly. A save that silently stops
    // persisting (quota, private-browsing eviction, IDB corruption) is the
    // worst failure mode this app has — the user keeps playing and loses
    // everything on refresh. Toast on every failure, full modal once.
    let saveErrorModalShown = false;
    window.BBGM_STATE.onSaveError((err) => {
      U.showToast('SAVE FAILED — your progress is not being saved.', 'danger', 6000);
      if (saveErrorModalShown) return;
      saveErrorModalShown = true;
      U.showModal({
        title: err.name === 'SaveConflict' ? 'Save changed in another tab' : 'Save Failure',
        body: err.name === 'SaveConflict' ? err.message : 'The game could not write your save (' + ((err && err.name) || 'unknown error') + '). ' +
              'Your progress since the last successful save will be lost if you close this page. ' +
              'Export your save now as a backup, then try freeing storage space or restarting the browser.',
        actions: [
          { label: 'Export Save', kind: 'primary', onClick: () => { window.BBGM_STATE.exportToFile(); return true; } },
          { label: 'OK', kind: 'secondary', onClick: () => true },
        ],
      });
    });

    // Unknown storage is never an empty slot. Wait for the lookup before
    // enabling any splash action that could replace a franchise.
    const loadBtn = document.getElementById('btnLoadGame');
    const newBtn = document.getElementById('btnNewGame');
    const importBtn = document.getElementById('btnImportGame');
    let saveExists = null;
    async function discoverSave() {
      loadBtn.disabled = newBtn.disabled = importBtn.disabled = true;
      loadBtn.classList.add('hidden');
      try {
        saveExists = await window.BBGM_STATE.hasSave();
        loadBtn.disabled = !saveExists;
        loadBtn.classList.toggle('hidden', !saveExists);
        newBtn.disabled = importBtn.disabled = false;
      } catch (e) {
        U.showModal({
          title: 'Could not check your save',
          body: 'Storage could not be read. Your save has not been changed. ' + e.message,
          actions: [{ label: 'Retry', kind: 'primary', onClick: () => { discoverSave(); return true; } }],
        });
      }
    }
    discoverSave();

    newBtn.addEventListener('click', () => {
      if (saveExists === null) return;
      if (saveExists) {
        U.showModal({
          title: 'Start a New Game?',
          body: 'You have an existing save. Starting a new game will erase it.',
          actions: [
            { label: 'Cancel', kind: 'secondary', onClick: () => true },
            { label: 'Erase & New', kind: 'danger', onClick: () => { startNewGameFlow(true); return true; } },
          ],
        });
      } else {
        startNewGameFlow(false);
      }
    });
    loadBtn.addEventListener('click', () => {
      window.BBGM_STATE.load().then((s) => {
        if (s) startGame(s);
        else U.showToast('No save found.', 'warning');
      }).catch((e) => {
        U.showToast('Load failed: ' + e.message, 'danger');
      });
    });
    importBtn.addEventListener('click', () => {
      const input = document.getElementById('fileImport');
      input.value = '';
      input.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        window.BBGM_STATE.importFromFile(file).then((s) => {
          U.showToast('Save imported.', 'success');
          startGame(s);
        }).catch((err) => {
          U.showToast('Import failed: ' + err.message, 'danger');
        });
      };
      input.click();
    });

    // Wire bottom nav
    const navBtns = document.querySelectorAll('.nav-btn');
    navBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        navigate(btn.dataset.tab);
      });
    });

    // Wire advance day
    document.getElementById('btnAdvance').addEventListener('click', () => advanceDay());

    // Menu lives in the header's top-right (0.16.2), not the bottom nav.
    document.getElementById('btnMenu').addEventListener('click', () => navigate('menu'));
    document.getElementById('btnInbox').addEventListener('click', () => showInbox());

    // Modal close on backdrop click
    document.getElementById('modalRoot').addEventListener('click', (e) => {
      if (e.target.id === 'modalRoot') U.closeModal();
    });

    // Flush the debounced save when the page goes away. The 400ms save
    // debounce means a user who makes a move and immediately backgrounds
    // or closes the tab (routine on mobile PWAs) could lose that move —
    // pagehide/visibilitychange are the last reliable moments to write.
    window.addEventListener('pagehide', () => { window.BBGM_STATE.flushPending(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') window.BBGM_STATE.flushPending();
    });
  }

  // ------- New game flow -------
  function startNewGameFlow(overwrite) {
    showProgressForGen();
    setTimeout(async () => {
      try {
        const seed = Math.floor(Math.random() * 0xffffffff);
        const rng = window.BBGM_RNG.makeRng(seed);
        const league = window.BBGM_LEAGUE_GEN.generate(rng);
        const players = window.BBGM_PLAYER_GEN.generate(rng, league);

        // Validate league readiness BEFORE schedule generation. If any team
        // is malformed (missing rotation, lineup too short, etc.) we fail
        // fast — never write a save we can't simulate.
        try {
          window.BBGM_PLAYER_GEN.validateLeagueReadiness(league, players);
        } catch (e) {
          console.error('League readiness validation failed:', e);
          U.hideProgress();
          U.showModal({
            title: 'Team Generation Failed',
            body: 'One or more generated teams are not ready to play: ' + e.message,
            actions: [
              { label: 'Cancel', kind: 'secondary', onClick: () => true },
              { label: 'Try Again', kind: 'primary', onClick: () => startNewGameFlow(overwrite) },
            ],
          });
          return;
        }

        // Generate schedule with hard guarantee. Throws on failure.
        let schedule;
        try {
          schedule = window.BBGM_SCHEDULE.generate(rng, league, C.START_YEAR);
        } catch (e) {
          console.error('Schedule generation failed:', e, e.lastIssues || []);
          U.hideProgress();
          U.showModal({
            title: 'Schedule Generation Failed',
            body: 'The schedule generator could not produce a valid 162-game season for ' +
                  'every team. This is rare. Try generating again with a new random seed.',
            actions: [
              { label: 'Cancel', kind: 'secondary', onClick: () => true },
              { label: 'Try Again', kind: 'primary', onClick: () => startNewGameFlow(overwrite) },
            ],
          });
          return;
        }

        // Belt-and-suspenders: validate the returned schedule before saving.
        const result = window.BBGM_SCHEDULE.validate(schedule, league);
        if (!result.valid) {
          console.error('Schedule passed generate() but failed validate():', result.issues);
          U.hideProgress();
          U.showModal({
            title: 'Schedule Validation Failed',
            body: 'The schedule generator returned a schedule that does not pass validation. ' +
                  'This should not happen. Try again.',
            actions: [
              { label: 'Cancel', kind: 'secondary', onClick: () => true },
              { label: 'Try Again', kind: 'primary', onClick: () => startNewGameFlow(overwrite) },
            ],
          });
          return;
        }

        // Birthday-consistent cards from day one (0.66.2): pin every
        // genesis player's birth year to his age as of opening day, so
        // the daily birthday tick and the card's birth line agree.
        for (const id in players) {
          window.BBGM_PROGRESSION.alignBirthdate(players[id], { year: C.START_YEAR, month: 3, day: 28 });
        }

        const state = {
          version: C.VERSION,
          meta: {
            seed,
            created: new Date().toISOString(),
            currentDate: D.fromYMD(C.START_YEAR, 3, 28), // Opening day
            userTeamId: null, // chosen on team-select screen
            gamesPlayedByTeam: {},
          },
          league: { teams: league.teams, schedule },
          players,
          news: [],
          freeAgents: [],
          history: { seasons: [] },
        };
        // Staff the league (bible 17): every team gets a manager + coaches,
        // plus the standing unemployed pool. Then each manager sets his
        // team's lineups per his own style (Pillar 4).
        window.BBGM_STAFF.ensureStaff(state);
        window.BBGM_SCOUT.ensureTiers(state);
        for (const t of state.league.teams) {
          window.BBGM_ROSTER.safeRebuild(state, t);
        }
        await window.BBGM_STATE.createGame(state, overwrite);
        U.hideProgress();
        showTeamSelect();
      } catch (e) {
        console.error(e);
        U.hideProgress();
        U.showToast('Generation failed: ' + e.message, 'danger');
      }
    }, 50);
  }

  function showProgressForGen() {
    U.showProgress('Generating league…');
  }

  function showTeamSelect() {
    document.getElementById('splash').classList.add('hidden');
    document.getElementById('app').classList.add('hidden');
    const screen = document.getElementById('teamSelect');
    screen.classList.remove('hidden');
    const list = document.getElementById('teamSelectList');
    U.clearChildren(list);
    const state = window.BBGM_STATE.get();

    // Sort teams by canonical NABL ordering, then by team name within each
    // division so the team-select grid follows the bible's structural order.
    const teams = state.league.teams.slice().sort((a, b) => {
      const byDiv = U.compareTeamsByDivision(a, b);
      if (byDiv !== 0) return byDiv;
      return a.name.localeCompare(b.name);
    });

    let lastGroup = '';
    for (const t of teams) {
      const grp = `${t.league} ${t.division}`;
      if (grp !== lastGroup) {
        list.appendChild(U.el('div', { class: 'card-title', style: { 'margin-top': '12px' } }, grp));
        lastGroup = grp;
      }
      const btn = U.el('button', {
        class: 'team-pick',
        on: { click: () => chooseTeam(t.id) }
      });
      btn.appendChild(U.teamCap(t, { size: 'lg' }));
      const info = U.el('div', { class: 'team-pick-info' });
      info.appendChild(U.el('div', { class: 'team-pick-name' }, t.name));
      info.appendChild(U.el('div', { class: 'team-pick-meta' },
        `${t.market[0].toUpperCase() + t.market.slice(1)} Market • ${t.ownerName} • ${t.competitiveWindow}`));
      btn.appendChild(info);
      list.appendChild(btn);
    }

    document.getElementById('btnRegenerate').onclick = () => {
      startNewGameFlow(true);
    };
  }

  function chooseTeam(teamId) {
    const state = window.BBGM_STATE.get();
    state.meta.userTeamId = teamId;
    window.BBGM_STATE.set(state);
    document.getElementById('teamSelect').classList.add('hidden');
    document.getElementById('splash').classList.add('hidden');
    document.getElementById('app').classList.remove('hidden');
    currentTab = 'home';
    refresh();
    const team = state.league.teams.find((t) => t.id === teamId);
    U.showToast(`Welcome to the ${team.name}.`, 'success');
  }

  function startGame(state) {
    document.getElementById('splash').classList.add('hidden');

    // Pre-NABL saves used randomly generated team names and the 'A' / 'B'
    // league naming. Those identities are no longer in the codebase, so
    // continuing such a save would produce broken renders and bad league
    // membership. Reject them with a clear message.
    if (savePreNABL(state)) {
      // Keep the splash visible behind the modal — hiding it leaves the
      // rejection dialog floating over a blank page.
      document.getElementById('splash').classList.remove('hidden');
      U.showModal({
        title: 'Old Save Not Supported',
        body: 'This save was created with the old random-team system. The game now uses ' +
              'the fixed NABL 30-team league, so older saves cannot be continued. ' +
              'Start a new game to use the NABL teams. Your old save will be erased.',
        actions: [
          { label: 'Start New Game', kind: 'danger', onClick: () => {
            window.BBGM_STATE.reset().then(() => location.reload())
              .catch(err => U.showToast('Reset failed: ' + err.message, 'danger'));
            return false; // keep modal up until reload
          }},
        ],
      });
      return;
    }

    // Migrations below are gated on the version the save last ran under.
    // Captured BEFORE the stamp at the end of this block — 0.19.1 is the
    // first release that moves state.version forward on load (previously
    // it only ever recorded the version the save was created at, which is
    // why ungated migrations re-ran forever).
    const saveVersion = state.version || '0.1.0';

    // Audit W3 (0.68.1): detect a rolled-back app — old code (a stale
    // service-worker cache or a reverted deploy) opening a save last run
    // under NEWER code. The chain below is harmless in that case (every
    // gate is versionLt(saveVersion, ...), all false), but the stamp at
    // the end must never move the save's version BACKWARD: that would
    // re-arm every one-shot gate, and the next forward update would
    // re-run the whole chain against already-migrated data.
    const saveFromFuture = versionLt(C.VERSION, saveVersion);

    // Audit W1 (0.67.1): the chain is exception-safe. Saves are BLOCKED
    // for the whole run — the per-migration set() calls below become
    // no-ops — and one persist happens after the version stamp. If any
    // migration throws, nothing mutated ever reaches disk (the debounced
    // writer used to fire mid-chain and persist half-migrated state
    // UNSTAMPED, so the gates re-ran on the next load and non-idempotent
    // migrations like the 0.66.1 rewind compounded). The chain keeps its
    // original indentation; try/catch bounds are marked BEGIN/END.
    window.BBGM_STATE.setSaveBlocked(true);
    try { // BEGIN migration chain

    // Migration: pre-0.10 saves have no staff — hire the league out of a
    // fresh pool so managers exist mid-save (Pillar 4).
    if (!state.staff) {
      window.BBGM_STAFF.ensureStaff(state);
      window.BBGM_STATE.set(state);
    }

    // Migration: pre-0.15 saves have no scouting tiers (Phase 13).
    if (state.league.teams.some((t) => !t.scoutingTier)) {
      window.BBGM_SCOUT.ensureTiers(state);
      window.BBGM_STATE.set(state);
    }

    // Migration: 0.14.0 shipped a bad weight formula (everyone pinned at
    // the 160 lb clamp). Rebuild implausibly light persisted weights on
    // the corrected scale (~197 lb at 6'0", +6/inch). Version-gated: the
    // predicate overlaps ~5% of legitimately light modern players, so it
    // must not re-run on every load.
    let fixedWeights = false;
    if (versionLt(saveVersion, '0.15.0'))
    for (const id in state.players) {
      const pl = state.players[id];
      if (pl.weightLb != null && pl.heightIn != null &&
          pl.weightLb < (pl.heightIn - 60) * 6 + 105) {
        let h = 0;
        for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
        pl.weightLb = Math.max(165, Math.min(270,
          Math.round((pl.heightIn - 60) * 6 + 125 + (h % 30) - 15)));
        fixedWeights = true;
      }
    }
    if (fixedWeights) window.BBGM_STATE.set(state);

    // Migration: 0.12 merged A+ into A (four-level ladder).
    let mergedAPlus = false;
    for (const id in state.players) {
      if (state.players[id].rosterStatus === 'A+') {
        state.players[id].rosterStatus = 'A';
        mergedAPlus = true;
      }
    }
    if (mergedAPlus) window.BBGM_STATE.set(state);

    // Migration: 0.17.1 added country name pools for international
    // prospects. Rename the UNSIGNED pending pool in place (they have no
    // game history yet); signed players and past classes keep the names
    // they made their history under. Version-gated: pre-0.19.1 saves never
    // stamped their version forward, so this ran on EVERY load and
    // re-rolled the pool's names each time the game opened.
    if (versionLt(saveVersion, '0.17.1') &&
        state.intl && state.intl.prospects && window.BBGM_INTL_NAMES) {
      let renamed = false;
      for (const id in state.intl.prospects) {
        const pr = state.intl.prospects[id];
        // Signed pool entries share their object with state.players —
        // only rename prospects still on the open market.
        if (pr.teamId || pr.status !== 'intl') continue;
        const drawn = window.BBGM_INTL_NAMES.nameFor(pr.origin || pr.country, Math.random);
        if (!drawn) continue;
        pr.firstName = drawn.first;
        pr.lastName = drawn.last;
        pr.name = `${drawn.first} ${drawn.last}`;
        renamed = true;
      }
      if (renamed) window.BBGM_STATE.set(state);
    }

    // Migration: 0.19.2 backfills full birthdates (and any missing
    // height/weight) onto players and pool prospects created by builds
    // that predate the bio fields — persisted once so the profile and the
    // new prospect cards never fall back at render time. Values use the
    // same unsigned id-hash the card fallback uses, so nothing the user
    // has already seen (post-fix) changes.
    if (versionLt(saveVersion, '0.19.2')) {
      let stamped = false;
      const stampBio = (p) => {
        if (!p || !p.id) return;
        if (p.birthMonth != null && p.birthDay != null && p.heightIn != null && p.weightLb != null) return;
        let h = 0;
        for (let i = 0; i < p.id.length; i++) h = (h * 31 + p.id.charCodeAt(i)) >>> 0;
        if (p.heightIn == null) p.heightIn = 70 + (h % 9);
        if (p.weightLb == null) {
          p.weightLb = Math.max(165, Math.min(270,
            Math.round((p.heightIn - 60) * 6 + 125 + ((h >>> 4) % 30) - 15)));
        }
        if (p.birthMonth == null) p.birthMonth = 1 + ((h >>> 8) % 12);
        if (p.birthDay == null) p.birthDay = 1 + ((h >>> 12) % 28);
        stamped = true;
      };
      for (const id in state.players) stampBio(state.players[id]);
      if (state.draft && state.draft.prospects) {
        for (const id in state.draft.prospects) stampBio(state.draft.prospects[id]);
      }
      if (state.intl && state.intl.prospects) {
        for (const id in state.intl.prospects) stampBio(state.intl.prospects[id]);
      }
      if (stamped) window.BBGM_STATE.set(state);
    }

    // Migration: 0.25.1 heals orphaned pitchers — roster arms belonging to
    // no rotation/bullpen/closer slot. Mid-IL-stint config rebuilds
    // (trades, swaps, conversions, claims) purged IL'd players from the
    // staff lists, and activation never re-added them: rostered but never
    // used. The activation path now guarantees reintegration; this one-shot
    // pass re-sorts any team already carrying an orphan.
    if (versionLt(saveVersion, '0.25.1')) {
      let healed = 0;
      for (const t of state.league.teams) {
        const orphaned = (t.roster || []).some((id) => {
          const p = state.players[id];
          return p && p.isPitcher &&
            !(t.rotation || []).includes(id) &&
            !(t.bullpen || []).includes(id) &&
            t.closer !== id;
        });
        if (!orphaned) continue;
        try {
          window.BBGM_ROSTER.safeRebuild(state, t);
          healed++;
        } catch (e) {
          console.error(`Orphan-heal rebuild failed for ${t.abbr}:`, e);
        }
      }
      if (healed) {
        console.log(`0.25.1 migration: rebuilt ${healed} team(s) carrying orphaned pitchers.`);
        window.BBGM_STATE.set(state);
      }
    }

    // Migration: 0.31.1 trims over-cap rosters. Two doors let a 27th man
    // on (FA signings and the rollover IL sweep, both since fixed); any
    // save already carrying an oversized roster gets the weakest men
    // demoted and the configs rebuilt.
    if (versionLt(saveVersion, '0.31.1')) {
      let trimmed = 0;
      const R = window.BBGM_ROSTER;
      for (const t of state.league.teams) {
        if (!Array.isArray(t.roster) || t.roster.length <= 26) continue;
        while (t.roster.length > 26) {
          const weakest = t.roster.map((id) => state.players[id]).filter(Boolean)
            .sort((a, b) => R.overall(a) - R.overall(b))[0];
          if (!weakest) break;
          t.roster.splice(t.roster.indexOf(weakest.id), 1);
          if (!Array.isArray(t.minors)) t.minors = []; // 0.67.1: chain must not throw
          t.minors.push(weakest.id);
          weakest.status = 'minors';
          weakest.rosterStatus = R.demotionLevel(weakest);
        }
        try { R.safeRebuild(state, t); } catch (e) {
          console.error(`Over-cap trim rebuild failed for ${t.abbr}:`, e);
        }
        trimmed++;
      }
      if (trimmed) {
        console.log(`0.31.1 migration: trimmed ${trimmed} over-cap roster(s) to 26.`);
        window.BBGM_STATE.set(state);
      }
    }

    // 0.47.1: head scouts (0.47.0) only generated at the season rollover,
    // so a save loaded mid-cycle had an empty scouting market and a
    // vacancy with nobody to interview. Stock the market and staff the AI
    // clubs now; the USER's chair deliberately stays open — their first
    // head scout is their hire (an empty seat still gets the standard
    // owner fill at Opening Day, same as coaches).
    if (versionLt(saveVersion, '0.47.1')) {
      const STAFF = window.BBGM_STAFF;
      if (!state.staff) state.staff = { managers: {}, coaches: {} };
      if (!state.staff.scouts) state.staff.scouts = {};
      let staffed = 0;
      for (const t of state.league.teams) {
        if (t.id === state.meta.userTeamId) continue;
        if (!t.scoutId || !state.staff.scouts[t.scoutId]) {
          const sc = STAFF.generateScout(state);
          state.staff.scouts[sc.id] = sc;
          sc.teamId = t.id;
          t.scoutId = sc.id;
          staffed++;
        }
      }
      while (STAFF.poolScouts(state).length < 6) {
        const sc = STAFF.generateScout(state);
        state.staff.scouts[sc.id] = sc;
      }
      if (staffed) {
        console.log(`0.47.1 migration: staffed ${staffed} AI scout chair(s), stocked the market.`);
        window.BBGM_STATE.set(state);
      }
    }

    // 0.49.0: body-model rebuild. The old generator handed everyone an
    // adult frame on a +6 lb/inch line off 6'3"-base pitcher heights —
    // nearly a third of each staff listed 6'4"+ AND 220+, and 16-year-old
    // intl signees could read 205 lb. Remap heights onto the tightened
    // bases (order-preserving, so the tall stay tallest), rebuild weights
    // on the ~197-at-6'2" line, and stamp the adult frame (frameLb) each
    // young player fills toward. Retired players keep the bodies they
    // made their history at. Signed intl prospects share their object
    // with state.players — the frameLb stamp doubles as the visited flag.
    if (versionLt(saveVersion, '0.49.0')) {
      const GENP = window.BBGM_PLAYER_GEN;
      let reshaped = 0;
      const reshape = (p) => {
        if (!p || p.retired || p.heightIn == null || p.frameLb != null) return;
        let h = 0;
        const idStr = String(p.id);
        for (let i = 0; i < idStr.length; i++) h = (h * 31 + idStr.charCodeAt(i)) >>> 0;
        const mid = ['2B', 'SS'].includes(p.primaryPosition);
        const oldBase = p.isPitcher ? 75 : (p.primaryPosition === 'C' ? 73 : mid ? 71.5 : 73.5);
        const newBase = p.isPitcher ? 74.4 : (p.primaryPosition === 'C' ? 73 : mid ? 71.5 : 73.2);
        p.heightIn = Math.max(68, Math.min(79,
          Math.round(newBase + (p.heightIn - oldBase) * (1.6 / 1.8))));
        p.frameLb = GENP.frameFor(p.heightIn,
          GENP.posFrameAdj(p.primaryPosition, p.isPitcher) + (h % 25) - 12);
        p.weightLb = Math.max(148, p.frameLb - GENP.youthDeficit(p.age));
        reshaped++;
      };
      for (const id in state.players) reshape(state.players[id]);
      if (state.draft && state.draft.prospects) {
        for (const id in state.draft.prospects) reshape(state.draft.prospects[id]);
      }
      if (state.intl && state.intl.prospects) {
        for (const id in state.intl.prospects) reshape(state.intl.prospects[id]);
      }
      if (reshaped) {
        console.log(`0.49.0 migration: rebuilt ${reshaped} player bodies on the new scale.`);
        window.BBGM_STATE.set(state);
      }
    }

    // 0.51.0: operating budgets. Scouting and staff now bill against
    // team.opsBase instead of player payroll — stamp one on every club
    // (sized by market and owner, floored so nobody is born unable to
    // fund the department they already run).
    if (versionLt(saveVersion, '0.51.0')) {
      const stamped = window.BBGM_SCOUT.ensureOps(state);
      if (stamped) {
        console.log(`0.51.0 migration: stamped operating budgets on ${stamped} club(s).`);
        window.BBGM_STATE.set(state);
      }
    }

    // 0.54.0: dynasty save slimming (one-shot catch-up — the rollover
    // applies the same trims every winter going forward). Historical
    // minors lines past a player's 5 newest stat-years, pitcher batting
    // lines past his 2 newest, and the attribute/salary/injury histories
    // of journeyman retirees are the measured top of save growth; MLB
    // lines, postseason rows, career totals and achievements are kept.
    if (versionLt(saveVersion, '0.54.0')) {
      const hofScore = window.BBGM_AWARDS.hofScore;
      let slimmed = 0;
      for (const id in state.players) {
        const p = state.players[id];
        let touched = false;
        const years = Object.keys(p.stats || {}).map(Number).sort((a, b) => b - a);
        years.forEach((y, i) => {
          const s = p.stats[y];
          if (!s) return;
          if (i >= 5 && s.minorsLine) { delete s.minorsLine; touched = true; }
          if (i >= 2 && s.batting) { delete s.batting; touched = true; }
        });
        if (p.retired && !p.hof && hofScore(p) < 6.0) {
          if (p.ratingsHistory || p.salaryHistory || p.injuryHistory) touched = true;
          delete p.ratingsHistory;
          delete p.salaryHistory;
          delete p.injuryHistory;
          for (const y of years) {
            const s = p.stats[y];
            if (s && (s.minorsLine || s.batting)) {
              delete s.minorsLine; delete s.batting; touched = true;
            }
          }
        }
        if (touched) slimmed++;
      }
      if (slimmed) {
        console.log(`0.54.0 migration: slimmed stat-line extras on ${slimmed} player(s).`);
        window.BBGM_STATE.set(state);
      }
    }

    // 0.55.0: record book. Backfold every stat-year still on surviving
    // players into state.history.records (careers already pruned are
    // honestly lost — the book freezes from here on).
    if (versionLt(saveVersion, '0.55.0')) {
      const n = window.BBGM_AWARDS.seedRecordBook(state);
      if (n) {
        console.log('0.55.0 migration: record book seeded.');
        window.BBGM_STATE.set(state);
      }
    }

    // 0.55.1: the DH Silver Slugger fallback double-awarded a position
    // winner (a 1B could collect 1B AND DH the same year). Scrub the
    // duplicates from profile stamps (keep the real-position one) and
    // from the award-history archive (the DH slot stays honestly vacant
    // those years).
    if (versionLt(saveVersion, '0.55.1')) {
      let cleaned = 0;
      const family = (name) => String(name).replace(/ \([^)]*\)$/, '');
      for (const id in state.players) {
        const ach = state.players[id].achievements;
        if (!ach || !ach.awards || ach.awards.length < 2) continue;
        const seen = {};
        const keep = [];
        const sorted = ach.awards.slice().sort((a, b) =>
          (String(a.name).includes('(DH)') ? 1 : 0) - (String(b.name).includes('(DH)') ? 1 : 0));
        for (const a of sorted) {
          const key = a.year + '|' + family(a.name);
          if (seen[key]) { cleaned++; continue; }
          seen[key] = true;
          keep.push(a);
        }
        if (keep.length !== ach.awards.length) {
          keep.sort((a, b) => a.year - b.year);
          ach.awards = keep;
        }
      }
      const hist = (state.history && state.history.awards) || {};
      for (const y in hist) {
        for (const lg of ['east', 'west']) {
          const entry = hist[y] && hist[y][lg];
          if (!entry || !entry.ss || !entry.ss.DH) continue;
          const dhId = entry.ss.DH.id;
          if (Object.keys(entry.ss).some((pos) => pos !== 'DH' && entry.ss[pos].id === dhId)) {
            delete entry.ss.DH;
            cleaned++;
          }
        }
      }
      if (cleaned) {
        console.log(`0.55.1 migration: scrubbed ${cleaned} duplicate Silver Slugger entries.`);
        window.BBGM_STATE.set(state);
      }
    }

    // 0.62.2: a stale deferred IL call-up decision (queued behind the
    // 0.21.0 injury sim stop) could execute after the vacancy had been
    // filled another way, running a 27-man roster with no validation on
    // that path (the door is now guarded in executeILCallUp). Heal any
    // save carrying an oversized roster with a floor-aware trim.
    if (versionLt(saveVersion, '0.62.2')) {
      let trimmed = 0;
      const R = window.BBGM_ROSTER;
      for (const t of state.league.teams) {
        if (!Array.isArray(t.roster) || t.roster.length <= 26) continue;
        while (t.roster.length > 26) {
          const weakest = R.weakestDemotable(t, state.players);
          if (!weakest) break;
          t.roster.splice(t.roster.indexOf(weakest.id), 1);
          if (!Array.isArray(t.minors)) t.minors = []; // 0.67.1: chain must not throw
          t.minors.push(weakest.id);
          weakest.status = 'minors';
          weakest.rosterStatus = R.demotionLevel(weakest);
          trimmed++;
        }
        try { R.safeRebuild(state, t); } catch (e) { /* best-effort */ }
      }
      if (trimmed) {
        console.log(`0.62.2 migration: demoted ${trimmed} player(s) from oversized rosters.`);
        window.BBGM_STATE.set(state);
      }
    }

    // 0.62.1: the intl board sat in generation-slot order, so a kid
    // whose ceilings the archetype clamp pulled down (quad-A cap,
    // overachiever squash) kept a top-5 rank AND ask over a 27-45 band
    // — a guaranteed identity leak. Re-rank any still-scouting class by
    // the same consensus the fixed generator now uses. A class already
    // in its signing window (or done) is left alone — bids are live.
    if (versionLt(saveVersion, '0.62.1') && state.intl &&
        state.intl.phase === 'scouting' && window.BBGM_INTL.rankBoard) {
      window.BBGM_INTL.rankBoard(state.intl);
      console.log('0.62.1 migration: re-ranked the international board by scouted consensus.');
      window.BBGM_STATE.set(state);
    }

    // 0.65.0: the draft big board replaced targeted scouting trips for
    // the domestic class (trips are intl-only now). Seed the board from
    // whatever the save already invested in: trip'd kids plus flagged
    // targets, capped at 30, all stamped as boarded today — the clock
    // on their reads starts now, nobody loses a report they'd earned.
    if (versionLt(saveVersion, '0.65.0') && state.draft) {
      const seeded = window.BBGM_SCOUT.draftBoardSeed(state);
      if (seeded) {
        console.log(`0.65.0 migration: seeded the draft big board with ${seeded} name(s).`);
      }
      window.BBGM_STATE.set(state);
    }

    // 0.65.2: season stat lines now carry the club the player finished
    // the year with (the card's career table shows a Tm column). Old
    // seasons predate the stamp — backfill best-effort from acquiredVia:
    // years since the last acquisition get the current club, the years
    // just before it get the club he came from, deeper history stays
    // blank rather than guessed.
    if (versionLt(saveVersion, '0.65.2')) {
      const stamped = window.BBGM_STATS.backfillSeasonTeams(state.players);
      if (stamped) console.log(`0.65.2 migration: stamped teams on ${stamped} archived season line(s).`);
      window.BBGM_STATE.set(state);
    }

    // 0.66.1: rewind the pre-ramp phenom generation (user approved).
    // Saves that ran under the old age-blind growth engine carry teens
    // who banked years of too-fast development; re-run those careers
    // under the youth ramp backwards (closed-form gap correction in
    // rampRewind). League-wide, downward only, ceilings untouched. One
    // letter explains the winter the industry corrected itself.
    if (versionLt(saveVersion, '0.66.1') && !state.meta.rampRewound) {
      // Belt and braces (0.67.1): the version gate is one-shot only if
      // the stamp lands; this marker makes the NON-IDEMPOTENT rewind
      // single-fire even if some future path re-enters the gate.
      state.meta.rampRewound = true;
      const n = window.BBGM_PROGRESSION.rampRewind(state.players, state.meta.currentDate.year);
      if (n) {
        console.log(`0.66.1 migration: rewound ${n} young career(s) onto the youth ramp.`);
        window.BBGM_INBOX.push(state, {
          from: 'Player Development',
          subject: 'The kids are still kids',
          body: 'Front offices across the league spent the winter re-running their development ' +
                'models, and the conclusion is the same everywhere: the industry got ahead of ' +
                'itself on teenagers. The tools are real and the projections stand — but the ' +
                'polish everyone thought had already arrived hasn\'t, not yet. Expect the young ' +
                'players in every system, ours included, to look a little rawer this spring ' +
                'than last year\'s scouting had them. They\'ll get there. It just takes the ' +
                'years it was always going to take.',
        });
      }
      window.BBGM_STATE.set(state);
    }

    // 0.66.2: birthdates and ages finally agree (user report). Ages
    // used to bump at the rollover regardless of birthday; now players
    // age ON the birthday (simOneDay's birthdayTick). Re-anchor every
    // living player's birth year — month and day stay exactly where
    // the card already showed them — so calendar age equals his age
    // today, and the tick keeps them in step forever after. Pool
    // prospects (draft/intl classes in progress) align too.
    if (versionLt(saveVersion, '0.66.2')) {
      const PR = window.BBGM_PROGRESSION;
      const today = state.meta.currentDate;
      let aligned = 0;
      for (const id in state.players) {
        const p = state.players[id];
        if (!p || p.retired) continue;
        PR.alignBirthdate(p, today);
        aligned++;
      }
      for (const pool of [state.draft && state.draft.prospects, state.intl && state.intl.prospects]) {
        if (!pool) continue;
        for (const id in pool) {
          const q = pool[id];
          if (q && q.age != null) { PR.alignBirthdate(q, today); aligned++; }
        }
      }
      console.log(`0.66.2 migration: aligned ${aligned} birthdates to the calendar.`);
      window.BBGM_STATE.set(state);
    }

    // 0.67.1 (audit W1): the intl signing-day ceiling swing skipped
    // applyArchetypeCap (the draft's has honored it since 0.53.1), so
    // quad-A July 2 signees could break their identity caps at signing.
    // Heal: re-clamp every living ceilingCap-archetype player (the cap
    // is static and no legitimate path crosses it — quad-A is
    // leap-blocked), plus growth-cap kids still inside their SIGNING
    // window (July-Oct of the class year, before the first rollover) —
    // older overachievers are skipped because their legitimate ceiling
    // creep is indistinguishable from the swing after a winter.
    if (versionLt(saveVersion, '0.67.1')) {
      let healed = 0;
      const y = state.meta.currentDate.year;
      const m = state.meta.currentDate.month;
      for (const id in state.players) {
        const p = state.players[id];
        if (!p || p.retired || !p.hidden || !p.hidden.ceiling) continue;
        const defs = p.isPitcher ? C.PITCHER_ARCHETYPES : C.HITTER_ARCHETYPES;
        const arch = defs.find((a) => a.key === p.hidden.archetype);
        const staticCap = arch && arch.ceilingCap &&
          Object.keys(p.hidden.ceiling).some((k) =>
            !(p.isPitcher && k === 'stamina') && p.hidden.ceiling[k] > arch.ceilingCap);
        const freshGrowth = p.hidden.growth && p.hidden.growth.cap &&
          p.intl && p.intl.year === y && m >= 7 && m <= 10;
        if (staticCap || freshGrowth) {
          window.BBGM_PLAYER_GEN.applyArchetypeCap(p);
          if (staticCap) healed++;
        }
      }
      if (healed) console.log(`0.67.1 migration: re-clamped ${healed} cap-broken signee(s).`);
      window.BBGM_STATE.set(state);
    }

    // Migration (0.71.3): sweep ghost config refs. A player who left a
    // club could linger in rotation/bullpen/closer — invisible in the UI
    // (row guards skip him) but counted by the roster-move floors, which
    // deadlocked legal call-ups ("rotation size 4, expected at least 5"
    // on a team whose Pitching tab honestly showed 4). Prune every
    // team's config to live, on-roster players; rebuild only the teams
    // that actually carried a ghost (a clean team's lineups are never
    // touched).
    if (versionLt(saveVersion, '0.71.3')) {
      let ghosts = 0, rebuilt = 0;
      for (const t of state.league.teams) {
        const onClub = (id) => state.players[id] && t.roster.includes(id);
        const r0 = (t.rotation || []).length, b0 = (t.bullpen || []).length;
        t.rotation = (t.rotation || []).filter(onClub);
        t.bullpen = (t.bullpen || []).filter(onClub);
        const closerGhost = t.closer && !onClub(t.closer);
        if (closerGhost) t.closer = null;
        const pruned = (r0 - t.rotation.length) + (b0 - t.bullpen.length) + (closerGhost ? 1 : 0);
        if (pruned) {
          ghosts += pruned;
          try { window.BBGM_ROSTER.safeRebuild(state, t); rebuilt++; } catch (e) {
            console.error('0.71.3 ghost-sweep rebuild failed for', t.abbr, e);
          }
        }
      }
      if (ghosts) console.log(`0.71.3 migration: swept ${ghosts} ghost config ref(s), rebuilt ${rebuilt} team(s).`);
      window.BBGM_STATE.set(state);
    }

    // Migration (0.71.4): any club running a short rotation (an SP on
    // the 60-day IL, a walked FA) gets a rebuild under the new
    // spot-starter rule — the manager stretches his best remaining arms
    // to five, so the roster-move floors and the rebuild finally agree.
    if (versionLt(saveVersion, '0.71.4')) {
      let padded = 0;
      for (const t of state.league.teams) {
        if ((t.rotation || []).length < 5 && (t.roster || []).length >= 10) {
          try { window.BBGM_ROSTER.safeRebuild(state, t); padded++; } catch (e) {
            console.error('0.71.4 rotation-pad rebuild failed for', t.abbr, e);
          }
        }
      }
      if (padded) console.log(`0.71.4 migration: stretched ${padded} short rotation(s) to five.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (0.71.6): one save's story repair. Kyle Tyson — the
    // pre-0.71.0 unsigned first-rounder who leaked into the FA pool and
    // resurfaced in indie ball — steps away from the game. His GM lost
    // him at the deadline, spent big replacing his impact, and getting
    // him back for the minimum broke the story. The fingerprint is the
    // full conjunction (name, school, role, birth month) so no
    // legitimately-generated namesake in any other save can match.
    if (versionLt(saveVersion, '0.71.6')) {
      for (const id of Object.keys(state.players)) {
        const p = state.players[id];
        if (!p || p.retired) continue;
        if (p.name !== 'Kyle Tyson' || p.school !== 'Boston Tech') continue;
        if (!p.isPitcher || p.primaryPosition !== 'SP') continue;
        if (p.birthYear !== 2009 || p.birthMonth !== 5) continue;
        if (p.draft) continue; // the real one was never signed out of a draft
        for (const t of state.league.teams) {
          const inConfig = (t.rotation || []).includes(id) ||
            (t.bullpen || []).includes(id) || t.closer === id;
          let held = false;
          for (const arr of [t.roster, t.minors, t.roster40, t.il]) {
            if (!arr) continue;
            const i = arr.indexOf(id);
            if (i >= 0) { arr.splice(i, 1); held = true; }
          }
          if (inConfig || held) {
            try { window.BBGM_ROSTER.safeRebuild(state, t); } catch (e) {}
          }
        }
        state.freeAgents = (state.freeAgents || []).filter((x) => x !== id);
        delete state.players[id];
        if (!state.news) state.news = [];
        state.news.push({
          date: { ...state.meta.currentDate },
          body: `<strong>Kyle Tyson</strong> is stepping away from baseball. The one-time ` +
                `first-round pick never signed, resurfaced in indie ball, and has decided ` +
                `the winding road ends here.`,
        });
        console.log('0.71.6 migration: Kyle Tyson steps away from the game.');
      }
      window.BBGM_STATE.set(state);
    }

    // Migration (0.74.0, user report: an unsigned senior first-rounder
    // was signable out of indie ball within the month): unsigned senior
    // picks from THIS year's draft who reached the open pool under the
    // 0.71.5 rule take the overseas deal they should have taken in June
    // — off the market until the winter rollover brings them home.
    // Older cases have already been market-visible for a winter or
    // more; yanking a known free agent now would read as a vanish, so
    // they stay.
    if (versionLt(saveVersion, '0.74.0')) {
      const hist = state.draftHistory || [];
      const last = hist[hist.length - 1];
      const today = state.meta.currentDate;
      if (last && last.year === today.year && !(state.meta && state.meta.offseasonPhase)) {
        const unsignedSr = new Set((last.picks || [])
          .filter((pk) => pk.signed === false && pk.background === 'Sr')
          .map((pk) => pk.name));
        let moved = 0;
        if (unsignedSr.size) {
          for (const id of (state.freeAgents || []).slice()) {
            const p = state.players[id];
            if (!p || p.retired || p.status !== 'FA') continue;
            if (p.background !== 'Sr' || p.draftClass !== last.year) continue;
            if (p.faReason !== 'undrafted' || !unsignedSr.has(p.name)) continue;
            if (p.serviceTime && p.serviceTime.years) continue;
            state.freeAgents = state.freeAgents.filter((x) => x !== id);
            p.faReason = 'wentAbroad';
            p.playsIn = Math.random() < 0.6 ? 'NPB' : 'KBO';
            p.playsInYear = today.year;
            p.abroadYear = last.year;
            if (!state.abroadIds) state.abroadIds = [];
            state.abroadIds.push(id);
            const lg = window.BBGM_FLAVOR ? window.BBGM_FLAVOR.leagueName(p.playsIn) : 'Asia';
            if (!state.news) state.news = [];
            state.news.push({
              date: { ...today },
              body: `<strong>${p.name}</strong> has signed a one-year deal in the ${lg}. The ` +
                    `unsigned draft pick is off the open market — back in free agency this winter.`,
            });
            moved++;
          }
        }
        if (moved) console.log(`0.74.0 migration: sent ${moved} unsigned senior pick(s) overseas.`);
        window.BBGM_STATE.set(state);
      }
    }

    // Migration (0.75.0): open the transaction file. Moves that were
    // never logged can't be reconstructed, but the origin story can:
    // draft day, the int'l signing, the overseas detour, and the most
    // recent acquisition seed each living player's file — everything
    // else records from here on.
    if (versionLt(saveVersion, '0.75.0')) {
      const abbrOf = (tid) => {
        const t = state.league.teams.find((x) => x.id === tid);
        return t ? t.abbr : null;
      };
      let seeded = 0;
      for (const id in state.players) {
        const p = state.players[id];
        if (!p || p.retired || Array.isArray(p.txLog)) continue;
        const log = [];
        if (p.draft) {
          const ab = abbrOf(p.draft.teamId);
          log.push({ y: p.draft.year,
            t: `Drafted R${p.draft.round} (#${p.draft.overall} overall)${ab ? ` by ${ab}` : ''} — signed, $${p.draft.bonus}M bonus` });
        }
        if (p.intl) {
          log.push({ y: p.intl.year,
            t: `Signed int'l — ${p.intl.country} (#${p.intl.rank}), $${p.intl.bonus}M bonus` });
        }
        if (p.faReason === 'wentAbroad' && p.abroadYear != null) {
          const lg = (window.BBGM_FLAVOR && window.BBGM_FLAVOR.leagueName(p.playsIn)) || 'NPB (Japan)';
          log.push({ y: p.abroadYear, t: `Went unsigned in the draft — one-year deal in the ${lg}` });
        }
        // The latest acquisition — only when he's still with that club
        // (acquiredVia doesn't remember the destination once he's gone).
        if (p.acquiredVia && p.acquiredVia.year != null && p.teamId != null) {
          const cur = abbrOf(p.teamId);
          const from = p.acquiredVia.fromTeamId != null ? abbrOf(p.acquiredVia.fromTeamId) : null;
          if (p.acquiredVia.type === 'trade') {
            log.push({ y: p.acquiredVia.year, t: `Traded to ${cur || '?'}${from ? ` by ${from}` : ''}` });
          } else if (p.acquiredVia.type === 'waiver') {
            log.push({ y: p.acquiredVia.year, t: `Claimed off waivers by ${cur || '?'}` });
          } else if (p.acquiredVia.type === 'fa') {
            log.push({ y: p.acquiredVia.year, t: `Signed with ${cur || '?'} as a free agent` });
          }
        }
        if (log.length) {
          log.sort((a, b) => a.y - b.y);
          p.txLog = log;
          seeded++;
        }
      }
      if (seeded) console.log(`0.75.0 migration: opened the transaction file on ${seeded} player(s).`);
      window.BBGM_STATE.set(state);
    }

    // Migration (0.69.0): open the Scout's Book — every young org player
    // gets his first stamped read so the trajectory starts now. History
    // that was never recorded can't be reconstructed; the book fills in
    // from this save forward.
    if (versionLt(saveVersion, '0.69.0') && state.meta.userTeamId &&
        window.BBGM_SCOUT.scoutBookFirstLooks) {
      const opened = window.BBGM_SCOUT.scoutBookFirstLooks(state);
      if (opened) console.log(`0.69.0 migration: opened the scout's book on ${opened} player(s).`);
      window.BBGM_STATE.set(state);
    }

    // Migration (1.3.0): legs are born, not developed. Players now
    // GENERATE roughly as fast as they'll ever be, so the save's young
    // hitters — minted under the old skill-style speed gap and facing
    // years of phantom "footspeed development" — get the gap closed
    // once. Young only (≤23): older gaps are the legs already going,
    // and aging must never be undone. Raise-only, never slows anyone.
    if (versionLt(saveVersion, '1.3.0')) {
      const gapFor = (age) => age <= 16 ? 5 : age <= 17 ? 4 : age <= 18 ? 3 : age <= 20 ? 1.5 : 1;
      let sped = 0;
      const heal = (p) => {
        if (!p || p.retired || p.isPitcher || p.age == null || p.age > 23) return;
        if (!p.hidden || !p.hidden.ceiling || p.hidden.ceiling.speed == null ||
            !p.ratings || p.ratings.speed == null) return;
        const target = Math.round((p.hidden.ceiling.speed - gapFor(p.age)) * 10) / 10;
        if (p.ratings.speed < target) { p.ratings.speed = target; sped++; }
      };
      for (const id in state.players) heal(state.players[id]);
      if (state.draft && state.draft.prospects) {
        for (const id in state.draft.prospects) heal(state.draft.prospects[id]);
      }
      if (state.intl && state.intl.prospects) {
        for (const id in state.intl.prospects) heal(state.intl.prospects[id]);
      }
      for (const e of state.draftReentry || []) heal(e.player);
      if (sped) console.log(`1.3.0 migration: closed the speed gap on ${sped} young hitter(s) — legs are born, not developed.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (1.3.1): re-anchor the stored pool bands. Scout bands
    // are minted into the save at class generation, so 1.3.0's
    // speed-blind minting only reached FUTURE classes — the draft and
    // int'l classes already being scouted kept speed-anchored bands
    // (user report: "still showing speed as the carrying tool in the
    // current international class").
    if (versionLt(saveVersion, '1.3.1') && window.BBGM_SCOUT.reanchorPoolBands) {
      const moved = window.BBGM_SCOUT.reanchorPoolBands(state);
      if (moved) console.log(`1.3.1 migration: re-anchored ${moved} pool band(s) off the legs.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (2.0.0, §23.10): the cone flip. Every live player's
    // fixed ceiling becomes the CENTER of a window minted at his age's
    // width — the save's teenagers get their mystery back, its
    // veterans are nearly what they are. Pool prospects mint cones too,
    // and their stored bands re-shape to true cone width around the
    // perceived center they already had (no new consensus error is
    // invented retroactively). Old bust/overachiever development state
    // simply stops being read — the §23.5 packs take over at the next
    // checkpoint.
    if (versionLt(saveVersion, '2.0.0') && C.CONE && C.CONE.ENABLED &&
        window.BBGM_PLAYER_GEN.mintCone) {
      const GENM = window.BBGM_PLAYER_GEN;
      const hw = (age) => {
        const T = C.CONE.HALF_WIDTH;
        return T[age] != null ? T[age] : (age < 16 ? T[16] : T.DEFAULT);
      };
      let minted = 0, rebanded = 0;
      const mint = (p) => {
        if (!p || p.retired || !p.hidden || !p.hidden.ceiling || p.hidden.cone) return;
        GENM.mintCone(p);
        if (p.hidden.cone) minted++;
      };
      for (const id in state.players) mint(state.players[id]);
      const reband = (p) => {
        if (!p || p.teamId || !p.scout || !p.hidden || !p.hidden.cone) return;
        const mid = (p.scout.ceilLo + p.scout.ceilHi) / 2;
        const w = hw(p.age);
        p.scout.ceilLo = Math.round(mid - w);
        p.scout.ceilHi = Math.round(mid + w);
        rebanded++;
      };
      if (state.draft && state.draft.prospects) {
        for (const id in state.draft.prospects) { mint(state.draft.prospects[id]); reband(state.draft.prospects[id]); }
      }
      if (state.intl && state.intl.prospects) {
        for (const id in state.intl.prospects) { mint(state.intl.prospects[id]); reband(state.intl.prospects[id]); }
      }
      for (const e of state.draftReentry || []) mint(e.player);
      if (minted) console.log(`2.0.0 migration: the cone opens — ${minted} window(s) minted, ${rebanded} pool band(s) re-shaped.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (2.1.0, §23.16): projectability. Teenage windows
    // re-mint at the width the kid's build earns — the athletic freak
    // with frame room gets the massive window (floor out of baseball,
    // ceiling All-Star), the polished filled-out kid narrows. Only
    // ages the FADE still touches (≤19) re-mint; everyone 20+ already
    // is who he is. Pool bands re-shape around their existing perceived
    // centers, same contract as the 2.0.0 reband.
    if (versionLt(saveVersion, '2.1.0') && C.CONE && C.CONE.ENABLED &&
        window.BBGM_PLAYER_GEN.mintCone) {
      const GENM = window.BBGM_PLAYER_GEN;
      let rewidened = 0, rebanded = 0;
      const remint = (p) => {
        if (!p || p.retired || !p.hidden || !p.hidden.ceiling || p.age > 19) return;
        GENM.mintCone(p);
        rewidened++;
      };
      const reband = (p) => {
        if (!p || p.teamId || !p.scout || !p.hidden || !p.hidden.cone || p.age > 19) return;
        const keys = p.isPitcher
          ? ['velocity', 'stuff', 'movement', 'control']
          : ['contactVsR', 'contactVsL', 'powerVsR', 'powerVsL', 'discipline', 'defense', 'arm'];
        let bestK = keys[0];
        for (const k of keys) {
          if ((p.hidden.ceiling[k] || 0) > (p.hidden.ceiling[bestK] || 0)) bestK = k;
        }
        const cone = p.hidden.cone;
        if (cone.hi[bestK] == null) return;
        const hw = (cone.hi[bestK] - cone.lo[bestK]) / 2;
        const mid = (p.scout.ceilLo + p.scout.ceilHi) / 2;
        p.scout.ceilLo = Math.round(mid - hw);
        p.scout.ceilHi = Math.round(mid + hw);
        rebanded++;
      };
      for (const id in state.players) remint(state.players[id]);
      if (state.draft && state.draft.prospects) {
        for (const id in state.draft.prospects) { remint(state.draft.prospects[id]); reband(state.draft.prospects[id]); }
      }
      if (state.intl && state.intl.prospects) {
        for (const id in state.intl.prospects) { remint(state.intl.prospects[id]); reband(state.intl.prospects[id]); }
      }
      for (const e of state.draftReentry || []) remint(e.player);
      if (rewidened) console.log(`2.1.0 migration: projectability — ${rewidened} teenage window(s) re-minted, ${rebanded} pool band(s) re-shaped.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (2.2.0, §23.17): regenerate the international pool
    // outright (owner's call). The migrated class carried three
    // pre-cone artifacts no reband could heal: stale band centers from
    // the fuzz era, top windows crushed by the old 82 mint wall, and an
    // age roll heavy on 17-18. A fresh class under current rules gets
    // honest ages (75/20/5, birthday pinned past July 2), honest wide
    // windows, and a coherent board. Winter focus survives; looks and
    // trip money reset with the new names (the old reads pointed at
    // kids who no longer exist). Only an untouched scouting-phase class
    // regenerates — mid-window or completed classes keep their history.
    if (versionLt(saveVersion, '2.2.0') && C.CONE && C.CONE.ENABLED &&
        state.intl && state.intl.phase === 'scouting' && state.intl.prospects &&
        !(state.intl.signings || []).length && window.BBGM_INTL.generateClass) {
      const keepYear = state.intl.year;
      const keepFocus = state.intl.userFocus;
      window.BBGM_INTL.generateClass(state, keepYear);
      state.intl.userFocus = keepFocus;
      console.log('2.2.0 migration: the international pool regenerates — honest ages, honest windows.');
      window.BBGM_STATE.set(state);
    }

    // Migration (2.3.0, §23.18): the 80 wall. Owner's law — the scale
    // ends at 80 and a true 80-grade tool is a two-hands count. Old
    // saves carry 81-84 ceilings (the 0.66.0 anoint, pre-wall targets)
    // and cone tops minted under the brief 84 lid; everything above the
    // wall clamps down to it, currents beneath their ceilings.
    if (versionLt(saveVersion, '2.3.0')) {
      let clamped = 0;
      const wall = (p) => {
        if (!p || p.retired) return;
        const cap = (obj) => {
          if (!obj) return;
          for (const k in obj) {
            if (typeof obj[k] === 'number' && obj[k] > 80) { obj[k] = 80; clamped++; }
          }
        };
        cap(p.ratings);
        if (p.hidden) {
          cap(p.hidden.ceiling);
          if (p.hidden.cone) {
            cap(p.hidden.cone.hi);
            cap(p.hidden.cone.lo);
          }
        }
      };
      for (const id in state.players) wall(state.players[id]);
      if (state.draft && state.draft.prospects) {
        for (const id in state.draft.prospects) wall(state.draft.prospects[id]);
      }
      if (state.intl && state.intl.prospects) {
        for (const id in state.intl.prospects) wall(state.intl.prospects[id]);
      }
      for (const e of state.draftReentry || []) wall(e.player);
      if (clamped) console.log(`2.3.0 migration: the 80 wall — ${clamped} value(s) above the scale clamped to it.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (2.3.1, §23.18.1): the wall never eats the width. Pool
    // bands stored with tops past 80 were being displayed amputated
    // (71-80 slivers on 16-year-olds with 26-point windows) — re-shape
    // each band to keep its full width UNDER the wall, and keep the
    // old unclipped midpoint as scout.seen so the board's order and
    // the consensus's conviction survive.
    if (versionLt(saveVersion, '2.3.1')) {
      let reshaped = 0;
      const reshape = (p) => {
        if (!p || !p.scout || p.scout.ceilLo == null || p.scout.ceilHi == null) return;
        if (p.scout.seen == null) p.scout.seen = Math.round((p.scout.ceilLo + p.scout.ceilHi) / 2 * 10) / 10;
        if (p.scout.ceilHi <= 80) return;
        const w = p.scout.ceilHi - p.scout.ceilLo;
        p.scout.ceilHi = 80;
        p.scout.ceilLo = Math.max(20, 80 - w);
        reshaped++;
      };
      if (state.draft && state.draft.prospects) {
        for (const id in state.draft.prospects) reshape(state.draft.prospects[id]);
      }
      if (state.intl && state.intl.prospects) {
        for (const id in state.intl.prospects) reshape(state.intl.prospects[id]);
      }
      for (const e of state.draftReentry || []) reshape(e.player);
      if (reshaped) console.log(`2.3.1 migration: ${reshaped} pool band(s) slid under the wall at full width.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (2.10.2): re-run the 80-wall clamp. Pen conversions
    // since 2.3.0 could lift velo/stuff ceilings to the old
    // ROLE_CEIL_CAP of 82 and the cone's window-follow mirrored them up
    // (the harness's WALL BREACH); the cap is 80 now, and this one-shot
    // heals any save that ran conversions under the leaky cap.
    if (versionLt(saveVersion, '2.10.2')) {
      let clamped = 0;
      const wall = (p) => {
        if (!p || p.retired) return;
        const cap = (obj) => {
          if (!obj) return;
          for (const k in obj) {
            if (typeof obj[k] === 'number' && obj[k] > 80) { obj[k] = 80; clamped++; }
          }
        };
        cap(p.ratings);
        if (p.hidden) {
          cap(p.hidden.ceiling);
          if (p.hidden.cone) {
            cap(p.hidden.cone.hi);
            cap(p.hidden.cone.lo);
          }
          if (p.hidden.growth && p.hidden.growth.dest) cap(p.hidden.growth.dest);
        }
      };
      for (const id in state.players) wall(state.players[id]);
      if (clamped) console.log(`2.10.2 migration: ${clamped} conversion-lifted value(s) clamped back to the 80 wall.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (2.10.3, owner request): regenerate the current draft
    // class under the 2.10.1 age balance (twin peaks at 18 and 21 —
    // the old class was 38% 22-23-year-olds). Runs ONLY while the
    // class is untouched (preview, no picks); a live or completed
    // draft keeps its history and next June rolls the new balance
    // naturally. Re-entry players (already aged and polished when the
    // old class minted) carry across into the new class at their
    // consensus slot; the user's big board resets with the class —
    // its members no longer exist to follow.
    if (versionLt(saveVersion, '2.10.3') &&
        state.draft && state.draft.phase === 'preview' &&
        (!state.draft.picks || !state.draft.picks.length)) {
      const oldDraft = state.draft;
      const reentries = Object.values(oldDraft.prospects || {}).filter((p) => p && p.reentry);
      state.draft = null;
      window.BBGM_DRAFT.generateClass(state, oldDraft.year);
      const d = state.draft;
      const mid = (q) => q && q.scout
        ? (q.scout.seen != null ? q.scout.seen : (q.scout.ceilLo + q.scout.ceilHi) / 2)
        : 40;
      for (const p of reentries) {
        if (d.prospects[p.id]) continue;
        d.prospects[p.id] = p;
        const m = mid(p);
        const idx = d.board.findIndex((id) => mid(d.prospects[id]) < m);
        if (idx === -1) d.board.push(p.id); else d.board.splice(idx, 0, p.id);
      }
      console.log(`2.10.3 migration: ${oldDraft.year} draft class regenerated under the new age balance` +
        (reentries.length ? ` (${reentries.length} re-entry player(s) carried over).` : '.'));
      window.BBGM_STATE.set(state);
    }

    // Migration (2.13.1): honest MLB service for international pros.
    // NPB postings / KBO expats / Cuban defectors were minted with a
    // fake 6-year service stamp so they'd negotiate like free agents;
    // negotiation now keys off p.intlEvent, and the visible clock should
    // be REAL service. Recompute from MLB seasons actually played.
    if (versionLt(saveVersion, '2.13.1')) {
      let fixed = 0;
      for (const id in state.players) {
        const p = state.players[id];
        if (!p || p.retired || !p.intlEvent || !p.serviceTime) continue;
        let played = 0;
        for (const y in (p.stats || {})) {
          const s = p.stats[y];
          if (s && ((s.g || 0) > 0 || (s.pa || 0) > 0 || (s.ipOuts || 0) > 0)) played++;
        }
        if (p.serviceTime.years !== played) {
          p.serviceTime.years = Math.min(20, played);
          fixed++;
        }
      }
      if (fixed) console.log(`2.13.1 migration: ${fixed} international pro(s) re-clocked to real MLB service.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (2.15.0): the signing calendar moves from July 2 to
    // January 15 (owner's call — "mirror real life"). A pending class
    // built for a July window needs two repairs: (1) a SCOUTING-phase
    // class re-tags to the next January 15 on the calendar (a mid-season
    // save's "this July" class becomes "this coming January's" — every
    // look, offer, focus and trip survives; only the date moves); (2)
    // every unsigned birthday re-pins into the January window's shadow
    // so board age is still signing age. A class caught MID-window keeps
    // its year — the new "on or after" pending check lets it finish
    // where it stands. Completed classes need nothing: the next class
    // posts on the next simmed day under the new cycle.
    if (versionLt(saveVersion, '2.15.0') && state.intl &&
        state.intl.phase !== 'complete' && window.BBGM_INTL.repinClassBirthdates) {
      const today = state.meta.currentDate;
      const oldYear = state.intl.year;
      // Re-tag ONLY the July-era mid-season class (this year's, past Jan
      // 15): its window silently moved into the past, so it slides to
      // the coming January. An offseason save's next-year class keeps
      // its year — if its January 15 has already passed on the calendar
      // (a late-January FA save), the window simply fires on the next
      // advance instead of waiting another year.
      if (state.intl.phase === 'scouting' && state.intl.year === today.year &&
          (today.month > 1 || today.day > 15)) {
        state.intl.year = today.year + 1;
        for (const pid in state.intl.prospects) {
          state.intl.prospects[pid].intlClass = state.intl.year;
        }
      }
      const repinned = window.BBGM_INTL.repinClassBirthdates(state, today);
      window.BBGM_INBOX.push(state, {
        from: 'League Office',
        subject: 'International signing day moves to January 15',
        body: `By owners' vote, the international signing period now opens January 15 — ` +
              `the winter's marquee date, landing mid-free-agency. ` +
              (state.intl.year !== oldYear
                ? `The class you've been scouting signs January 15, ${state.intl.year}; every report, look, and offer carries over. `
                : `Your current class now signs on the January calendar. `) +
              `The board and your bonus pool are unchanged in the Draft Hub.`,
        action: { type: 'navigate', tab: 'draft', opts: { tab: 'intl' } },
      });
      console.log(`2.15.0 migration: intl class ${oldYear} → January 15, ${state.intl.year}; ${repinned} birthday(s) re-pinned.`);
      window.BBGM_STATE.set(state);
    }

    // Migration (2.16.0, §25): personality traits arrive. Every living
    // player — rostered, farmhand, free agent, and the draft/intl pool
    // kids — rolls the same mint the generator uses (at most one trait,
    // ~40% carry any). Everything starts UNDISCOVERED: the save's
    // stories get to find these out the same way a new league would.
    // A head-scout letter tells the owner the department started
    // keeping character notes.
    if (versionLt(saveVersion, '2.16.0') && window.BBGM_PLAYER_GEN.rollTrait) {
      const mintFor = (p) => {
        if (!p || p.retired || !p.hidden || !p.hidden.archetype) return 0;
        if (p.hidden.trait !== undefined) return 0;
        const t = window.BBGM_PLAYER_GEN.rollTrait(Math.random, p.hidden.archetype, !!p.isPitcher);
        if (t) {
          p.hidden.trait = t;
          p.hidden.traitReveal = null;
          return 1;
        }
        return 0;
      };
      let minted = 0;
      for (const id in state.players) minted += mintFor(state.players[id]);
      if (state.draft && state.draft.prospects) {
        for (const id in state.draft.prospects) minted += mintFor(state.draft.prospects[id]);
      }
      if (state.intl && state.intl.prospects) {
        for (const id in state.intl.prospects) minted += mintFor(state.intl.prospects[id]);
      }
      window.BBGM_INBOX.push(state, {
        from: 'Head Scout',
        subject: 'We\'ve started keeping character notes',
        body: 'One more page in every file from now on: the person, not just the tools. ' +
              'Who takes less to stay and who chases the last dollar, who rises in October ' +
              'and who shrinks from it, who\'s the same player every day and who\'s a mystery ' +
              'until June. We won\'t guess — the notes get written when the man shows us. ' +
              'Watch the clubhouse letters, the October stories, and the signing wire.',
      });
      console.log(`2.16.0 migration: character notes open — ${minted} personality trait(s) minted, all undiscovered.`);
      window.BBGM_STATE.set(state);
    }

    // Stamp the save forward now that every migration has run. This is
    // what makes the versionLt gates above one-shot, and it makes the
    // Menu's "Save version" reflect the code the save actually runs under
    // rather than the release it was created in. FORWARD-only (W3): a
    // rolled-back app must not un-stamp a newer save.
    if (versionLt(saveVersion, C.VERSION)) {
      state.version = C.VERSION;
      window.BBGM_STATE.set(state);
    }

    if (saveFromFuture) {
      U.showModal({
        title: 'Newer Save, Older Game',
        body: `This save was last run under v${saveVersion}, but the game ` +
              `code loaded right now is v${C.VERSION}. This usually means a ` +
              'cached older version of the game is being served. Your save ' +
              'has not been changed. Reloading may pick up the newer version; ' +
              'you can also keep playing, but features from the newer ' +
              'version may misbehave.',
        actions: [
          { label: 'Reload', kind: 'primary', onClick: () => { location.reload(); return false; } },
          { label: 'Keep Playing', kind: 'secondary', onClick: () => true },
        ],
      });
    }
    // Keep persistence blocked until the imported save also renders.
    if (state.meta.userTeamId) {
      document.getElementById('app').classList.remove('hidden');
      refresh();
    } else {
      showTeamSelect();
    }
    window.BBGM_STATE.setSaveBlocked(false, { onlyIfChanged: true });
    } catch (e) { // END migration and initial render
      // Saves stay BLOCKED: the persisted save on disk is untouched, so
      // a reload retries the whole chain from clean state.
      console.error('Save startup failed:', e);
      document.getElementById('app').classList.add('hidden');
      document.getElementById('splash').classList.remove('hidden');
      // v2.18.5: if this save arrived by import, the one it replaced is
      // in the backup slot — offer it back right here.
      window.BBGM_STATE.hasBackup().then((hasBackup) => {
        const actions = [{ label: 'Reload', kind: 'primary', onClick: () => { location.reload(); return false; } }];
        if (hasBackup) {
          actions.unshift({ label: 'Restore Previous Save', kind: 'secondary', onClick: () => {
            window.BBGM_STATE.restoreBackup()
              .then(() => location.reload())
              .catch((err) => U.showToast('Restore failed: ' + err.message, 'danger'));
            return false;
          }});
        }
        U.showModal({
          title: 'Save Update Failed',
          body: 'The game hit an error while updating or opening your save. ' +
                'Your save on disk was NOT changed. Reload to try again — if this ' +
                'keeps happening, export your save from a previous version.' +
                (hasBackup ? ' The save this one replaced at import is still stored and can be restored.' : ''),
          actions,
        });
      });
      return;
    }
  }

  // Numeric semver comparison: is version a < version b? Plain string
  // comparison breaks at 0.10.0 ('0.10.0' < '0.3.0' lexicographically),
  // so components are compared as numbers.
  function versionLt(a, b) {
    const pa = String(a).split('.');
    const pb = String(b).split('.');
    for (let i = 0; i < 3; i++) {
      const x = parseInt(pa[i], 10) || 0;
      const y = parseInt(pb[i], 10) || 0;
      if (x !== y) return x < y;
    }
    return false;
  }

  // Pre-NABL saves either have version < '0.3.0' or contain teams with the
  // legacy 'A' / 'B' league values. Either condition flags the save as
  // unsupported. (This gate supersedes the older broken-schedule check —
  // every pre-0.3.0 save is rejected here before schedule quality matters.)
  function savePreNABL(state) {
    if (!state || !state.league || !Array.isArray(state.league.teams)) return false;
    const v = state.version || '0.1.0';
    if (versionLt(v, '0.3.0')) return true;
    for (const t of state.league.teams) {
      if (t.league === 'A' || t.league === 'B') return true;
    }
    return false;
  }

  // ------- Navigation -------
  function navigate(tab, options = {}) {
    // Back-compat: the Games view folded into League → Scores (0.13).
    if (tab === 'games') {
      tab = 'league';
      options = { tab: 'scores', ...options };
    }
    // Back-compat: stats / leaders / awards moved from League to the
    // Players nav tab (0.16.1) — old deep links keep working.
    if (tab === 'league' && ['stats', 'leaders', 'awards'].includes(options.tab)) {
      tab = 'players';
    }
    // Back-compat: staff / trades / free agents moved from Team to the
    // GM nav tab (0.16.2).
    if (tab === 'team' && ['staff', 'trades', 'freeagents'].includes(options.tab)) {
      tab = 'gm';
    }
    // 2.18.4: a real tab switch starts at the top. (The old
    // main.scrollTop = 0 in refresh() was a no-op — the window scrolls,
    // not #mainView — so the new tab opened wherever the last one sat.)
    const switched = tab !== currentTab;
    currentTab = tab;
    viewOptions = options;
    refresh();
    if (switched) window.scrollTo(0, 0);
    // Update nav buttons (+ the header menu button, which acts as the
    // Menu tab's nav entry).
    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    const menuBtn = document.getElementById('btnMenu');
    if (menuBtn) menuBtn.classList.toggle('active', tab === 'menu');
  }

  function refresh() {
    const state = window.BBGM_STATE.get();
    if (!state || !state.meta.userTeamId) return;
    updateHeader(state);
    const main = document.getElementById('mainView');
    const opts = viewOptions || {};
    viewOptions = {};
    switch (currentTab) {
      case 'home': window.BBGM_UI_DASHBOARD.render(main, state); break;
      case 'team': window.BBGM_UI_TEAM.render(main, state, opts); break;
      case 'league': window.BBGM_UI_LEAGUE.render(main, state, opts); break;
      case 'players': window.BBGM_UI_PLAYERS.render(main, state, opts); break;
      case 'gm': window.BBGM_UI_GM.render(main, state, opts); break;
      case 'draft': window.BBGM_UI_DRAFT.render(main, state, opts); break;
      case 'menu': window.BBGM_UI_MENU.render(main, state); break;
      default: window.BBGM_UI_DASHBOARD.render(main, state);
    }
  }

  function updateHeader(state) {
    const team = state.league.teams.find((t) => t.id === state.meta.userTeamId);
    document.getElementById('hdrDate').textContent = D.format(state.meta.currentDate);
    document.getElementById('hdrRecord').textContent =
      `${team.seasonRecord.w}-${team.seasonRecord.l}`;
    // "Night Game" chrome (0.42.0): key the broadcast package to the
    // franchise and light up the scorebug team chip.
    U.setChromeTeam(team);
    const chip = document.getElementById('hdrTeamChip');
    if (chip) {
      chip.textContent = team.abbr;
      chip.classList.add('on');
    }
    // Match the header's action to advanceDay's calendar gates.
    document.getElementById('btnAdvance').textContent =
      state.pendingDecisions?.length ? 'Decisions ▶' :
      state.meta.offseasonPhase === 'freeAgency' ? 'FA Period ▶' :
      state.postseason?.phase === 'complete' ? 'Offseason ▶' :
      window.BBGM_DRAFT.draftDayPending(state, state.meta.currentDate) ? 'Draft ▶' :
      !state.postseason && D.compare(state.meta.currentDate, state.league.schedule.seasonEnd) >= 0
        ? 'Playoffs ▶' : 'Advance Day ▶';
    // Inbox badge (0.37.0).
    const badge = document.getElementById('inboxBadge');
    if (badge) {
      const n = window.BBGM_INBOX.unread(state);
      badge.style.display = n ? 'block' : 'none';
      badge.textContent = n > 9 ? '9+' : String(n);
    }
  }

  // ------- Inbox (0.37.0) -------
  // The GM's mail: owner directives, scouting reports, rival GM pitches.
  function showInbox({ filter = 'all', page = 0 } = {}) {
    const state = window.BBGM_STATE.get();
    const box = state.inbox || [];
    const body = U.el('div', { class: 'inbox-view' });
    const unread = window.BBGM_INBOX.unread(state);
    const choices = [['all', 'All (' + box.length + ')'], ['unread', 'Unread (' + unread + ')'],
      ['actions', 'With actions']];
    U.sections(body, 'Mail filter', choices, filter, (panel, key) => {
      if (key !== filter) page = 0;
      filter = key;
      const messages = box.filter(m => filter === 'all' ||
        (filter === 'unread' ? !m.read : m.action || (m.about && state.players[m.about])));
      function draw() {
        U.clearChildren(panel);
        if (!messages.length) {
          panel.appendChild(U.el('div', { class: 'empty-state' }, !box.length
            ? "Nothing yet. The owner, your scouts, and rival GMs will write when there's something worth reading."
            : filter === 'unread' ? 'No unread mail.' : 'No messages with actions.'));
          return;
        }
        const visible = U.pageRows(panel, messages, 8, 'Message range', page, next => {
          page = next;
          draw();
        });
        const list = U.el('div', { class: 'wire-list' });
        for (const m of visible) {
          const row = U.el('button', {
            class: `wire-row${m.read ? ' read' : ''}`,
            on: { click: () => { U.closeModal(); setTimeout(() => showInboxMessage(m.id, { filter, page }), 0); } },
          });
          row.appendChild(U.el('span', { class: 'wire-dot' }));
          const info = U.el('div', { class: 'wire-info' });
          info.appendChild(U.el('div', { class: 'wire-subject' }, m.subject));
          const meta = U.el('div', { class: 'wire-meta' });
          meta.appendChild(U.el('span', { class: 'src' }, m.from));
          meta.appendChild(U.el('span', { class: 'when' }, `• ${D.format(m.date)}`));
          info.appendChild(meta);
          row.appendChild(info);
          list.appendChild(row);
        }
        panel.appendChild(list);
      }
      draw();
    });
    const actions = [];
    if (box.some((m) => !m.read)) {
      actions.push({ label: 'Mark All Read', kind: 'secondary', onClick: () => {
        const s = window.BBGM_STATE.get();
        window.BBGM_INBOX.markAllRead(s);
        window.BBGM_STATE.set(s);
        if (currentTab === 'home') refresh();
        else updateHeader(s);
        return true;
      }});
    }
    actions.push({ label: 'Close', kind: 'primary', onClick: () => true });
    U.showModal({ title: 'Inbox', body, actions, fullScreen: true });
  }

  function showInboxMessage(id, inboxView) {
    const state = window.BBGM_STATE.get();
    const m = window.BBGM_INBOX.markRead(state, id);
    if (!m) return;
    window.BBGM_STATE.set(state);
    if (currentTab === 'home') refresh();
    else updateHeader(state);
    const body = U.el('div');
    body.appendChild(U.el('div', { class: 'wire-dateline' },
      `${m.from} • ${D.format(m.date)}`));
    body.appendChild(U.el('p', { class: 'wire-body' }, m.body));
    const actions = [];
    if (m.action && m.action.type === 'trade') {
      actions.push({ label: 'Open Trade Talks', kind: 'primary', onClick: () => {
        const s = window.BBGM_STATE.get();
        const p = s.players[m.action.playerId];
        if (p && p.teamId === m.action.teamId && window.BBGM_UI_FRONTOFFICE.startTradeFor) {
          setTimeout(() => window.BBGM_UI_FRONTOFFICE.startTradeFor(s, p), 0);
        } else {
          U.showToast('That player has since moved — the offer is stale.', 'warning');
        }
        return true;
      }});
    } else if (m.action && m.action.type === 'navigate') {
      actions.push({ label: 'Take a Look', kind: 'primary', onClick: () => {
        setTimeout(() => navigate(m.action.tab, m.action.opts || {}), 0);
        return true;
      }});
    } else if (m.action && m.action.type === 'rule5protect') {
      // The Farm Director's exposure letter (v2.17.0, §26) opens the
      // protection modal directly — the three-shield decision.
      actions.push({ label: 'Set the Protection List', kind: 'primary', onClick: () => {
        setTimeout(() => openRule5Protection(window.BBGM_STATE.get()), 0);
        return true;
      }});
    } else if (m.action && m.action.type === 'viewPlayer') {
      // Open a player card straight from a letter (0.60.0 scout
      // re-grades). Guarded — the player may have left the game.
      actions.push({ label: 'Open the Card', kind: 'primary', onClick: () => {
        const s = window.BBGM_STATE.get();
        if (s.players[m.action.playerId]) {
          setTimeout(() => window.BBGM_UI_PLAYER.show(m.action.playerId), 0);
        } else {
          U.showToast('He\'s no longer in the game.', 'warning');
        }
        return true;
      }});
    } else if (m.action && m.action.type === 'coachProject') {
      // Approve a coach's personal project (0.48.0). Guarded: the player
      // must still be in the org, not already someone's project, and the
      // letter must be from THIS season (W3) — the proposal was "for the
      // year", and an old letter approved next spring would start a
      // project on a season the coach never scouted.
      actions.push({ label: 'Approve the Project', kind: 'primary', onClick: () => {
        const s = window.BBGM_STATE.get();
        const p = s.players[m.action.playerId];
        const team = s.league.teams.find((t) => t.id === s.meta.userTeamId);
        const inOrg = p && team && (team.roster.includes(p.id) ||
          team.minors.includes(p.id) || (team.il || []).includes(p.id));
        const stale = m.action.year != null && m.action.year !== s.meta.currentDate.year;
        if (!p || !inOrg || p.devProject || stale) {
          U.showToast('That project is no longer on the table.', 'warning', 4000);
          return true;
        }
        window.BBGM_STAFF.approveProject(s, p, m.action);
        window.BBGM_STATE.set(s);
        U.showToast(`${p.name} is the project — extra work starts now.`, 'success');
        return true;
      }});
    } else if (m.action && m.action.type === 'readPaper') {
      // The Ledger's letters (0.73.0): open the newest special edition.
      actions.push({ label: 'Read the Paper', kind: 'primary', onClick: () => {
        setTimeout(() => {
          const s = window.BBGM_STATE.get();
          const specials = (s.paper && s.paper.specials) || [];
          window.BBGM_PAPER.show(s, specials[specials.length - 1] || (s.paper && s.paper.current));
        }, 50);
        return true;
      }});
    } else if (m.action && m.action.type === 'scoutHunch') {
      // Fund the scout's flyer (0.52.0): free trip if the allowance has
      // room, pool money past it — same machinery as the intl hub.
      const sLive = window.BBGM_STATE.get();
      const looksNow = window.BBGM_SCOUT.targetedLooks(sLive, 'intl');
      const label = looksNow.remaining > 0
        ? 'Send Him — uses a trip'
        : `Fund the Trip — $${looksNow.nextExtraCost}M of pool`;
      actions.push({ label, kind: 'primary', onClick: () => {
        const s = window.BBGM_STATE.get();
        const intl = s.intl;
        const p = intl && intl.prospects && intl.prospects[m.action.prospectId];
        if (!p || p.teamId || !intl || intl.phase === 'complete') {
          U.showToast('That window has passed — the kid is off the board.', 'warning', 4000);
          return true;
        }
        if (window.BBGM_SCOUT.hasTargetedLook(s, 'intl', p.id)) {
          U.showToast('He already made that trip — the read is on the card.', 'info', 4000);
          return true;
        }
        const looks = window.BBGM_SCOUT.targetedLooks(s, 'intl');
        if (looks.remaining > 0) {
          if (!intl.userLooks) intl.userLooks = [];
          intl.userLooks.push(p.id);
          U.showToast(`He's on a plane — the report lands on ${p.name}'s card.`, 'success');
        } else {
          const r = window.BBGM_INTL.buyExtraLook(s, p.id);
          if (!r.ok) { U.showToast(r.reason, 'warning', 4000); return true; }
          U.showToast(`Trip funded ($${r.cost}M of pool) — the report lands on ${p.name}'s card.`, 'success');
        }
        window.BBGM_STATE.set(s);
        return true;
      }});
    } else if (m.action && m.action.type === 'moundConvert') {
      // The pitching coach's second-life project (0.62.0): move a
      // dead-bat cannon-arm farmhand to the pen. Guarded — he must
      // still be an org hitter who fits the profile.
      actions.push({ label: 'Move Him to the Mound', kind: 'primary', onClick: () => {
        const s = window.BBGM_STATE.get();
        const team = s.league.teams.find((t) => t.id === s.meta.userTeamId);
        const p = s.players[m.action.playerId];
        // Audit W1 (0.67.1): the letter is only ever written about a
        // FARMHAND. A stale letter tapped after he's been called up must
        // not convert an active 26-man hitter — convertToMound stamps a
        // minors level and flips isPitcher with no roster validation on
        // this path.
        const onFarm = p && team.minors.includes(p.id) && p.status === 'minors';
        if (!p || p.isPitcher || !onFarm || p.retired) {
          U.showToast('That window has passed — he\'s not available for the project.', 'warning', 4000);
          return true;
        }
        window.BBGM_ROSTER.convertToMound(p);
        U.showToast(`${p.name} reports to the pen — a raw arm with a real fastball.`, 'success', 4000);
        window.BBGM_STATE.set(s);
        window.BBGM_MAIN.refresh();
        return true;
      }});
    } else if (m.action && m.action.type === 'closerProposal') {
      // The manager's ninth-inning pick (0.48.0) — runs through the same
      // Name Closer path the pitching tab uses.
      actions.push({ label: 'Make Him the Closer', kind: 'primary', onClick: () => {
        const s = window.BBGM_STATE.get();
        const team = s.league.teams.find((t) => t.id === s.meta.userTeamId);
        const p = s.players[m.action.playerId];
        // Audit W1 (0.67.1): mirror the Pitching tab's guard — a stale
        // letter must not name a since-converted STARTER the closer
        // (nameCloser only converts RP→CP, so the same arm would sit in
        // the rotation and the ninth simultaneously).
        if (!p || !p.isPitcher || !team.roster.includes(p.id) || team.closer === p.id ||
            (team.rotation || []).includes(p.id) || p.primaryPosition === 'SP') {
          U.showToast('That arm is no longer available for the ninth.', 'warning', 4000);
          return true;
        }
        window.BBGM_UI_TEAM.nameCloser(s, team, p);
        return true;
      }});
    }
    // Any letter about a player opens his card (0.63.0): the `about`
    // stamp adds a guarded View tap WITHOUT displacing the letter's own
    // action — one letter, one decision, plus the man it concerns.
    // Skipped when the action already IS a view (0.60.0 re-grades).
    if (m.about && (!m.action || m.action.type !== 'viewPlayer')) {
      const aboutP = state.players[m.about];
      if (aboutP) {
        actions.push({ label: `View ${aboutP.name}`, kind: 'secondary', onClick: () => {
          setTimeout(() => window.BBGM_UI_PLAYER.show(m.about), 0);
          return true;
        }});
      }
    }
    actions.push({ label: 'Back to Inbox', kind: 'secondary', onClick: () => {
      setTimeout(() => showInbox(inboxView), 0);
      return true;
    }});
    actions.push({ label: 'Close', kind: 'primary', onClick: () => true });
    U.showModal({ title: m.subject, body, actions });
  }

  // ------- Sim stops & pending decisions (0.21.0) -------
  // Two mechanisms let the world wait for the GM instead of rolling on:
  //  - state.pendingDecisions: roster calls deferred to the user (IL
  //    call-up, IL-return send-down). These BLOCK further simming until
  //    resolved — the roster is genuinely in limbo.
  //  - simHalts: one-shot notices (new trade offer, deadline heads-up,
  //    day-to-day knocks) that stop the current run so the user can act,
  //    but don't block re-simming.
  // Which events stop the sim is configured in Menu → Simulation Stops.
  let simHalts = [];

  function queueDecision(state, dec) {
    if (!state.pendingDecisions) state.pendingDecisions = [];
    state.pendingDecisions.push(dec);
  }

  function queueHalt(h) { simHalts.push(h); }

  // Show queued one-shot notices, then flow into any pending decisions.
  function showSimHalts(state) {
    if (!simHalts.length) {
      if ((state.pendingDecisions || []).length) showPendingDecisions(state);
      return;
    }
    const h = simHalts.shift();
    U.showModal({
      title: h.title,
      body: h.body,
      actions: [
        ...(h.actions || []),
        { label: 'Continue', kind: h.actions && h.actions.length ? 'secondary' : 'primary', onClick: () => {
          setTimeout(() => showSimHalts(state), 0);
          return true;
        }},
      ],
    });
  }

  // Walk the decision queue, dropping entries that went stale (player
  // traded, released, or already handled), and show the first live one.
  function showPendingDecisions(state) {
    const team = state.league.teams.find((t) => t.id === state.meta.userTeamId);
    const queue = state.pendingDecisions || [];
    while (queue.length) {
      const dec = queue[0];
      const p = state.players[dec.playerId];
      if (p && dec.kind === 'il-callup' && (team.il || []).includes(p.id) && p.teamId === team.id) {
        showCallUpDecision(state, team, p);
        return;
      }
      if (p && dec.kind === 'il-return' && (team.il || []).includes(p.id) &&
          window.BBGM_INJURIES.isAvailable(p) && p.teamId === team.id) {
        showReturnDecision(state, team, p);
        return;
      }
      queue.shift();
    }
    window.BBGM_STATE.set(state);
    refresh();
  }

  function resolveDecision(state) {
    (state.pendingDecisions || []).shift();
    window.BBGM_STATE.set(state);
    refresh();
    setTimeout(() => showPendingDecisions(state), 0);
  }

  // Candidate row for decision modals. Must carry the full three-column
  // roster-row structure (badge / info / stats) — .roster-row is a grid
  // with a fixed 32px first column, so a row with only an info child gets
  // crushed into the badge slot.
  function decisionRow(p, note, meta, onPick) {
    const row = U.el('button', { class: 'roster-row', on: { click: onPick } });
    row.appendChild(U.posBadge(p));
    const info = U.el('div', { class: 'player-row-info' });
    info.appendChild(U.el('div', { class: 'player-row-name' }, p.name + (note ? ` ${note}` : '')));
    info.appendChild(U.el('div', { class: 'player-row-meta' }, meta));
    row.appendChild(info);
    const ovr = Math.round(window.BBGM_ROSTER.overall(p));
    const stats = U.el('div', { class: 'player-row-stats' });
    stats.appendChild(U.el('span', { class: U.gradeClass(ovr) }, String(U.gradeFor(ovr))));
    stats.appendChild(U.el('span', { class: 'key' }, 'OVR'));
    row.appendChild(stats);
    return row;
  }

  function showCallUpDecision(state, team, p) {
    const R = window.BBGM_ROSTER;
    const need = R.callUpNeedFor(team, p);
    const cands = R.callUpCandidates(team, state.players, p.isPitcher, need).slice(0, 8);
    const inj = p.currentInjury;
    const days = p.ilStatus ? p.ilStatus.daysRemaining : 0;
    const body = U.el('div');
    body.appendChild(U.el('p', { class: 'muted', style: { 'font-size': '12px', 'margin-bottom': '8px' } },
      `${p.name} (${p.primaryPosition}) is on the ${inj ? inj.ilType + ' IL — ' + inj.type.toLowerCase() : 'IL'}, ` +
      `out ~${days} days. Pick his replacement from the farm` +
      (need ? ` (scouts suggest a ${need === 'C' ? 'catcher' : 'starter'} to cover his spot)` : '') + ':'));
    const list = U.el('div', { class: 'roster-list' });
    for (const c of cands) {
      list.appendChild(decisionRow(c, '',
        `Age ${c.age} • ${c.rosterStatus}`,
        () => {
          U.closeModal();
          const done = R.executeILCallUp(state, team, p, c);
          if (done) {
            state.news.push({ date: { ...state.meta.currentDate },
              body: `<strong>${c.name}</strong> called up to cover ${p.name}'s IL stint.` });
          } else {
            U.showToast('The roster is already full — that spot got filled while this sat on your desk.', 'warning', 4500);
          }
          resolveDecision(state);
        }));
    }
    if (!cands.length) {
      list.appendChild(U.el('div', { class: 'empty-state' }, 'No healthy candidates in the system.'));
    }
    body.appendChild(list);
    const actions = [
      { label: 'Let the AI Decide', kind: 'secondary', onClick: () => {
        const pick = R.bestCallUp(team, state.players, p.isPitcher, need);
        if (pick && R.executeILCallUp(state, team, p, pick)) {
          state.news.push({ date: { ...state.meta.currentDate },
            body: `<strong>${pick.name}</strong> called up to cover ${p.name}'s IL stint.` });
        } else if (pick) {
          U.showToast('The roster is already full — that spot got filled while this sat on your desk.', 'warning', 4500);
        }
        resolveDecision(state);
        return true;
      }},
      { label: 'Play Short-Handed', kind: 'secondary', onClick: () => {
        resolveDecision(state);
        return true;
      }},
    ];
    U.showModal({ title: `Roster decision — ${p.name} to the IL`, body, actions });
  }

  function showReturnDecision(state, team, p) {
    const R = window.BBGM_ROSTER;
    const players = state.players;
    const body = U.el('div');
    body.appendChild(U.el('p', { class: 'muted', style: { 'font-size': '12px', 'margin-bottom': '8px' } },
      `${p.name} (${p.primaryPosition}) is healthy and ready to come off the IL. ` +
      `The 26-man is full — pick who goes down:`));
    const cands = R.returnCandidates(team, players, p).slice(0, 8);
    function activate(downId) {
      const { sentDown, blocked } = R.activateFromIL(state, team, p, { downId });
      if (blocked) {
        U.showToast('No eligible send-down. The player remains on the IL.', 'warning');
        return false;
      }
      state.news.push({ date: { ...state.meta.currentDate },
        body: `<strong>${p.name}</strong> activated from the IL.` +
          (sentDown ? ` <strong>${sentDown.name}</strong> optioned to ${sentDown.rosterStatus}.` : ''),
        go: { type: 'player', id: p.id } });
      resolveDecision(state);
      return true;
    }
    const list = U.el('div', { class: 'roster-list' });
    for (const c of cands) {
      list.appendChild(decisionRow(c,
        c.ilCallUpFor === p.id ? '· his IL cover' : '',
        `Age ${c.age}`,
        () => { if (activate(c.id)) U.closeModal(); }));
    }
    body.appendChild(list);
    const actions = [
      { label: 'Let the AI Decide', kind: 'secondary', onClick: () => activate() },
    ];
    U.showModal({ title: `Roster decision — ${p.name} returns`, body, actions });
  }

  // ------- Sim controls -------
  function advanceDay() {
    const state = window.BBGM_STATE.get();
    if (!state) return;
    // Unresolved roster decisions freeze the calendar (0.21.0) — the
    // roster is in limbo until the GM makes the call (or delegates it).
    if ((state.pendingDecisions || []).length) {
      showPendingDecisions(state);
      return;
    }
    if (state.meta.offseasonPhase === 'freeAgency') {
      advanceFAPeriod();
      return;
    }
    const today = state.meta.currentDate;
    const seasonEnd = state.league.schedule.seasonEnd;
    if (D.compare(today, seasonEnd) >= 0) {
      // October plays on the calendar: start the bracket, advance it day
      // by day, then open the offseason once the champion is crowned.
      const ps = state.postseason;
      if (!ps) {
        confirmPostseasonStart(state);
      } else if (ps.phase === 'complete') {
        confirmOffseason(state);
      } else {
        simDays(1);
      }
      return;
    }
    // Draft day (bible 13.1): June 30 halts the sim until the class is
    // drafted. The games resume the moment the draft wraps.
    if (window.BBGM_DRAFT.draftDayPending(state, today)) {
      showDraftDayModal(state);
      return;
    }
    // International signing day (bible 14.1, v2.15.0): January 15 halts
    // the calendar until the window is worked (or auto-run from the hub).
    // In-season this only fires as a heal for a save that skipped it.
    if (window.BBGM_INTL.windowPending(state, today)) {
      showIntlWindowModal(state);
      return;
    }
    simDays(1);
  }

  // ---- The Rule 5 draft room (v2.17.0, §26) --------------------------------
  // One modal, the whole event: the board (best available, with the
  // club each name comes from), your slot in the reverse-standings
  // order, and the obligation spelled out. Tap a name to draft him;
  // Pass runs the round without you. Either way the draft resolves in
  // one stroke and the recap tells you what December did to you.
  function showRule5Modal(state) {
    const R5 = window.BBGM_RULE5;
    const R = window.BBGM_ROSTER;
    const board = R5.draftBoard(state);
    const body = U.el('div');
    body.appendChild(U.el('p', { style: { 'font-size': '13px', 'margin-bottom': '8px' } },
      `Reverse standings — you select #${board.userSlot} of 30. A pick costs the $100K fee ` +
      `and must spend the ENTIRE season on your 26-man roster (IL time counts), or be ` +
      `offered back to his old club for $50K.`));
    if (!board.pool.length) {
      body.appendChild(U.el('p', { class: 'muted', style: { 'font-size': '12px' } },
        'Thin year — no unprotected name on the board is worth a roster spot.'));
    }
    const list = U.el('div', { class: 'roster-list',
      style: { 'max-height': '45vh', 'overflow-y': 'auto' } });
    for (const entry of board.pool) {
      const p = state.players[entry.playerId];
      const from = state.league.teams.find((t) => t.id === entry.fromTeamId);
      const row = U.el('button', { class: 'roster-row', style: { width: '100%', 'text-align': 'left' },
        on: { click: () => {
          U.showModal({
            title: `Draft ${p.name}?`,
            body: `${p.primaryPosition}, ${p.age}, from the ${from ? from.abbr : '?'} farm — ` +
                  `$100K fee. He joins your 26-man TODAY and stays there all season, ` +
                  `or goes back for $50K. No optioning him down.`,
            actions: [
              { label: 'Back to the Board', kind: 'secondary', onClick: () => {
                setTimeout(() => showRule5Modal(state), 0);
                return true;
              }},
              { label: 'Make the Pick', kind: 'primary', onClick: () => {
                setTimeout(() => resolveRule5(state, p.id), 0);
                return true;
              }},
            ],
          });
        }},
      });
      const info = U.el('div', { style: { flex: '1', 'min-width': 0 } });
      info.appendChild(U.el('div', { class: 'player-row-name' }, p.name));
      info.appendChild(U.el('div', { class: 'player-row-meta' },
        `${p.primaryPosition} • ${p.age} • ${U.gradeFor(Math.round(R.overall(p)))} now • ${from ? from.abbr : '?'} farm`));
      row.appendChild(info);
      list.appendChild(row);
    }
    body.appendChild(list);
    U.showModal({
      title: `Rule 5 Draft — December ${board.year}`,
      body,
      actions: [
        { label: 'Not Yet', kind: 'secondary', onClick: () => true },
        { label: 'Pass — Run the Draft', kind: 'primary', onClick: () => {
          setTimeout(() => resolveRule5(state, null), 0);
          return true;
        }},
      ],
    });
  }

  function resolveRule5(state, userChoice) {
    const res = window.BBGM_RULE5.runDraft(state, { userChoice });
    // Letters: what December took, and what it handed you.
    if (res.userLost.length) {
      const lines = res.userLost.map((k) => `${k.name} (${k.pos}, ${k.age}) → ${k.teamAbbr}`);
      window.BBGM_INBOX.push(state, {
        from: 'Farm Director',
        subject: `Rule 5: they took ${res.userLost.length} of ours`,
        body: `The December bill for a crowded reserve list: ${lines.join('. ')}. ` +
              `Cold comfort, but real: each one must hold their 26-man ALL season ` +
              `or he comes back to us for $50K. I'll be watching their box scores.`,
        action: { type: 'navigate', tab: 'team' },
      });
    }
    if (res.userResult && res.userResult.kind === 'picked') {
      const k = res.userResult.pick;
      window.BBGM_INBOX.push(state, {
        from: 'Farm Director',
        subject: `Rule 5: ${k.name} is on the 26-man — and stays there`,
        body: `We took ${k.name} (${k.pos}, ${k.age}) off the ${k.fromAbbr} farm. The rule is ` +
              `the rule: he spends the whole season on our active roster or goes back for ` +
              `half the fee. No options, no stashing him in AAA. Carry him with intent.`,
        about: k.playerId,
        action: { type: 'viewPlayer', playerId: k.playerId },
      });
    }
    window.BBGM_STATE.set(state);
    refresh();
    // The recap.
    const body = U.el('div');
    const ur = res.userResult || { kind: 'passed' };
    body.appendChild(U.el('p', { style: { 'font-size': '13px', 'font-weight': '600', 'margin-bottom': '8px' } },
      ur.kind === 'picked' ? `Your pick: ${ur.pick.name} (${ur.pick.pos}) from the ${ur.pick.fromAbbr} farm.` :
      ur.kind === 'sniped' ? `Sniped — ${ur.name} was gone before your slot came up.` :
      'You passed.'));
    if (res.userLost.length) {
      body.appendChild(U.el('p', { style: { 'font-size': '13px', 'margin-bottom': '8px', color: 'var(--danger, #f85149)' } },
        `From your farm: ${res.userLost.map((k) => `${k.name} → ${k.teamAbbr}`).join(', ')}.`));
    }
    body.appendChild(U.el('p', { class: 'muted', style: { 'font-size': '12px', 'margin-bottom': '6px' } },
      `${res.picks.length} selection${res.picks.length === 1 ? '' : 's'} league-wide:`));
    for (const k of res.picks) {
      body.appendChild(U.el('div', { style: { 'font-size': '12px', padding: '2px 0' } },
        `${k.teamAbbr} — ${k.name} (${k.pos}, ${k.age}) from ${k.fromAbbr}`));
    }
    U.showModal({
      title: 'Rule 5 Draft — Complete',
      body,
      actions: [{ label: 'Back to the Winter', kind: 'primary', onClick: () => true }],
    });
  }

  // The protection modal (§26): the Farm Director can squeeze three
  // extra names onto the reserve list — the user's one November lever.
  function openRule5Protection(state) {
    const R5 = window.BBGM_RULE5;
    const team = state.league.teams.find((t) => t.id === state.meta.userTeamId);
    const wy = R5.winterYearFor(state.meta.currentDate);
    if (!state.rule5Shield || state.rule5Shield.year !== wy) {
      state.rule5Shield = { year: wy, ids: [] };
    }
    const shield = state.rule5Shield;
    // Show the CURRENTLY exposed list plus anyone already shielded (so
    // un-shielding is possible without the name vanishing from the menu).
    const R = window.BBGM_ROSTER;
    const menu = R5.exposedFor(state, team)
      .concat((shield.ids || []).map((id) => state.players[id]).filter(Boolean))
      .filter((p, i, a) => a.findIndex((q) => q.id === p.id) === i);
    const body = U.el('div');
    body.appendChild(U.el('p', { style: { 'font-size': '13px', 'margin-bottom': '8px' } },
      'Exposed to December\'s Rule 5 draft. Shield up to THREE — everyone else rides on ' +
      'the hope that no rival thinks he can stick on a 26-man all year.'));
    const count = U.el('p', { style: { 'font-size': '12px', 'font-weight': '700', 'margin-bottom': '6px' } });
    const setCount = () => { count.textContent = `Shielded: ${shield.ids.length} of 3`; };
    setCount();
    body.appendChild(count);
    const list = U.el('div', { class: 'roster-list', style: { 'max-height': '45vh', 'overflow-y': 'auto' } });
    for (const p of menu) {
      const mark = U.el('span', { class: 'value', style: { 'font-weight': '700', 'margin-left': '10px', 'white-space': 'nowrap' } });
      const paint = () => {
        const on = shield.ids.includes(p.id);
        mark.textContent = on ? 'SHIELDED ●' : 'exposed ○';
        mark.style.color = on ? 'var(--success, #3fb950)' : 'var(--text-muted, #a3adbf)';
      };
      paint();
      const row = U.el('button', { class: 'roster-row', style: { width: '100%', 'text-align': 'left' },
        on: { click: () => {
          const i = shield.ids.indexOf(p.id);
          if (i >= 0) shield.ids.splice(i, 1);
          else if (shield.ids.length < 3) shield.ids.push(p.id);
          else { U.showToast('Three is the limit — un-shield someone first.', 'warning'); return; }
          paint();
          setCount();
        }},
      });
      const info = U.el('div', { style: { flex: '1', 'min-width': 0 } });
      info.appendChild(U.el('div', { class: 'player-row-name' }, p.name));
      info.appendChild(U.el('div', { class: 'player-row-meta' },
        `${p.primaryPosition} • ${p.age} • ${U.gradeFor(Math.round(R.overall(p)))} now`));
      row.appendChild(info);
      row.appendChild(mark);
      list.appendChild(row);
    }
    body.appendChild(list);
    U.showModal({
      title: 'Rule 5 Protection',
      body,
      actions: [{ label: 'Done', kind: 'primary', onClick: () => {
        window.BBGM_STATE.set(state);
        U.showToast(shield.ids.length
          ? `${shield.ids.length} name${shield.ids.length === 1 ? '' : 's'} shielded from the December draft.`
          : 'Nobody shielded — the list rides as-is.', 'info');
        return true;
      }}],
    });
  }

  function showIntlWindowModal(state) {
    const year = state.meta.currentDate.year;
    U.showModal({
      title: `International Signing Day — ${year}`,
      body: `The January 15 international signing window is open. ~100 prospects, ` +
            `your bonus pool, and 29 rival front offices. The calendar resumes ` +
            `once the window closes.`,
      actions: [
        { label: 'Not Yet', kind: 'secondary', onClick: () => true },
        { label: 'Open the Signing Window', kind: 'primary', onClick: () => {
          navigate('draft', { tab: 'intl' });
          return true;
        }},
      ],
    });
  }

  function showDraftDayModal(state) {
    const year = state.meta.currentDate.year;
    U.showModal({
      title: `Draft Day — ${year}`,
      body: `The ${year} NABL Amateur Draft is today. Ten rounds, 300 picks, ` +
            `and your scouting department is on the clock. The season resumes ` +
            `once the draft is complete.`,
      actions: [
        { label: 'Not Yet', kind: 'secondary', onClick: () => true },
        { label: 'Go to the Draft Hub', kind: 'primary', onClick: () => {
          navigate('draft');
          return true;
        }},
      ],
    });
  }

  // ------- Postseason (day-by-day) + interactive offseason -------

  function confirmPostseasonStart(state) {
    const year = state.meta.currentDate.year;
    U.showModal({
      title: `${year} Postseason`,
      body: `162 games are in the books and the seeds are locked. Twelve clubs, ` +
            `four rounds, one champion. Wild-card games start in three days — ` +
            `advance day by day, or sim the rest from the dashboard.`,
      actions: [
        { label: 'Not Yet', kind: 'secondary', onClick: () => true },
        { label: 'Start the Postseason', kind: 'primary', onClick: () => {
          const ps = window.BBGM_OFFSEASON.startPostseason(state);
          pushPostseasonStartNews(state, ps);
          window.BBGM_STATE.set(state);
          navigate('league', { tab: 'playoffs' });
          return true;
        }},
      ],
    });
  }

  function pushPostseasonStartNews(state, ps) {
    if (!state.news) state.news = [];
    const date = { ...state.meta.currentDate };
    const userTeamId = state.meta.userTeamId;
    const inField = ps.seeds.east.concat(ps.seeds.west).includes(userTeamId);
    const userTeam = state.league.teams.find((t) => t.id === userTeamId);
    state.news.push({
      date,
      body: `<strong>The ${ps.year} postseason field is set.</strong> ` +
            (inField
              ? `The ${userTeam.name} are in — seed #${(ps.seeds.east.indexOf(userTeamId) + 1) || (ps.seeds.west.indexOf(userTeamId) + 1)} in the ${userTeam.league === 'east' ? U.leagueName('east') : U.leagueName('west')} League.`
              : `The ${userTeam.name} missed the cut — scoreboard-watch October and plan the offseason.`),
    });
  }

  function showChampionModal(state) {
    const ps = state.postseason;
    if (!ps) return;
    const ws = ps.series.find((s) => s.tag === 'ws');
    const champ = state.league.teams.find((t) => t.id === ws.winnerId);
    const loser = state.league.teams.find((t) => t.id === ws.loserId);
    const score = ws.hw >= ws.lw ? `${ws.hw}-${ws.lw}` : `${ws.lw}-${ws.hw}`;
    U.showModal({
      title: `${ps.year} World Series`,
      body: `The ${champ.name} defeat the ${loser.name} ${score} to win the ${ps.year} ` +
            `World Series! Begin the offseason when you're ready.`,
      actions: [
        { label: 'View Bracket', kind: 'secondary', onClick: () => {
          navigate('league', { tab: 'playoffs' });
          return true;
        }},
        { label: 'Begin the Offseason', kind: 'primary', onClick: () => {
          setTimeout(() => runOffseasonPartAFlow(state), 50);
          return true;
        }},
      ],
    });
  }

  function confirmOffseason(state) {
    const year = state.meta.currentDate.year;
    U.showModal({
      title: 'Postseason Complete',
      body: `The ${year} season is fully in the books. Begin the offseason? ` +
            `Retirements and player development run, then free agency opens — you'll be able ` +
            `to bid on the market before Opening Day ${year + 1}.`,
      actions: [
        { label: 'Cancel', kind: 'secondary', onClick: () => true },
        { label: 'Begin the Offseason', kind: 'primary', onClick: () => {
          setTimeout(() => runOffseasonPartAFlow(state), 50);
          return true;
        }},
      ],
    });
  }

  // Deep snapshot of the whole save. The rollover mutates hundreds of
  // objects across many steps; if it throws partway, the ONLY safe state
  // to persist is the one from before it started. State is plain JSON
  // (it round-trips through export/import), so both clone paths are exact.
  // v2.18.5: a standing FA offer that stopped fitting the books (an
  // extension signed since it was placed ate the room) is withdrawn at
  // resolution — the GM hears it from the payroll desk, not from silence.
  function notifyWithdrawnOffers(state, withdrawn) {
    if (!withdrawn || !withdrawn.length) return;
    const names = withdrawn.map((w) => (state.players[w.playerId] || {}).name || 'a free agent');
    U.showToast(`Offer withdrawn — no payroll room for ${names.join(', ')}.`, 'warning', 6000);
    for (const w of withdrawn) {
      const p = state.players[w.playerId];
      if (!p) continue;
      window.BBGM_INBOX.push(state, {
        from: 'Front Office (Payroll)',
        subject: `Our offer to ${p.name} had to come off the table`,
        body: `When we tendered ${p.name} ${w.years} yr / $${w.total}M, it fit. Since then the books moved — ` +
              `we're at $${w.payroll}M against a $${w.cap}M budget, and the $${w.aav.toFixed(w.aav === 0.74 ? 2 : 1)}M ` +
              `a year he'd cost no longer clears it. The offer was withdrawn before the period resolved; ` +
              `his agent took the other calls. Clear money and we can go back to him if he's still on the market.`,
      });
    }
    window.BBGM_STATE.set(state);
    updateHeader(state);
  }

  function snapshotState(state) {
    try {
      if (typeof structuredClone === 'function') return structuredClone(state);
    } catch (e) { /* fall through to JSON */ }
    return JSON.parse(JSON.stringify(state));
  }

  // backup: the pre-rollover snapshot to restore. Never persist the
  // half-mutated state — an error mid-Part-A used to save a league with
  // the postseason consumed but awards/retirements/market incomplete,
  // which no retry could repair.
  function offseasonError(e, backup) {
    console.error('Offseason failed:', e);
    if (backup) window.BBGM_STATE.set(backup);
    window.BBGM_STATE.setSaveBlocked(false);
    window.BBGM_STATE.saveNow();
    U.hideProgress();
    refresh();
    U.showModal({
      title: 'Offseason Error',
      body: 'The offseason hit an error: ' + e.message +
            (backup ? '\n\nYour save was restored to the moment before the offseason started — nothing was lost. Trying again may succeed.' : '') +
            '\n\nOpen the browser console for details.',
      actions: [{ label: 'OK', kind: 'primary', onClick: () => true }],
    });
  }

  function runOffseasonPartAFlow(state) {
    U.showProgress('Opening the offseason…');
    window.BBGM_STATE.setSaveBlocked(true);
    const backup = snapshotState(state);
    setTimeout(() => {
      try {
        const summary = window.BBGM_OFFSEASON.runSeasonRolloverPartA(state);
        pushOffseasonNews(state, summary);
        // Coach-project verdicts (0.48.0): each coach reports out on his
        // personal project honestly — the good years and the wasted ones.
        for (const v of summary.coachProjects || []) {
          const coach = state.staff && state.staff.coaches[v.coachId];
          const up = v.delta >= 3;
          const flat = v.delta < 1;
          window.BBGM_INBOX.push(state, {
            from: coach ? `${coach.name} (${coach.role === 'pitching' ? 'Pitching' : 'Hitting'} Coach)` : 'Player Development',
            subject: `Project report: ${v.name}`,
            about: v.playerId,
            body: up
              ? `A year of extra work with ${v.name} and the results are on the card — up ${v.delta} grades where I teach. Give me another one next spring.`
              : flat
                ? `I'll be straight with you: ${v.name} didn't take the jump. ` +
                  `Sometimes the hands just aren't there. That one's on me.`
                : `${v.name} moved — up ${v.delta} grades in my program. Steady, not spectacular. The work continues.`,
          });
        }
        window.BBGM_STATE.setSaveBlocked(false);
        window.BBGM_STATE.saveNow();
        U.hideProgress();
        refresh();
        const champ = state.league.teams.find((t) => t.id === summary.postseason.champion.id);
        U.showModal({
          title: 'The Offseason Begins',
          body: `The ${champ.name} take home the ${summary.year} title. ` +
                `${summary.retirements.length} players retired and ${summary.newFAs} hit free agency. ` +
                `The market is open — work it from GM → Free Agents, advance the ` +
                `signing period from the dashboard, and start the season when you're done.`,
          actions: [{ label: 'To the Offseason', kind: 'primary', onClick: () => true }],
        });
      } catch (e) {
        offseasonError(e, backup);
      }
    }, 50);
  }

  function advanceFAPeriod() {
    const state = window.BBGM_STATE.get();
    if (!state || state.meta.offseasonPhase !== 'freeAgency') return;
    // December 10 (v2.17.0): the Rule 5 draft halts the market first —
    // it comes before January on the calendar, and the same overdue
    // heal applies if a save somehow skipped it.
    if (window.BBGM_RULE5.pending(state, state.meta.currentDate)) {
      showRule5Modal(state);
      return;
    }
    // January 15 (v2.15.0): the market doesn't move past an unworked
    // signing window — same halt the July draft-day sim used to enforce.
    if (window.BBGM_INTL.windowPending(state, state.meta.currentDate)) {
      showIntlWindowModal(state);
      return;
    }
    // Snapshot/restore (0.45.0): Part A and Part B both back up before
    // mutating, but the FA rounds between them didn't — a throw mid-round
    // left a half-resolved league-wide bidding round (contracts signed,
    // rosters touched, round counter ambiguous) as the live state.
    const backup = snapshotState(state);
    let result;
    try {
      result = window.BBGM_OFFSEASON.advanceFARound(state);
    } catch (e) {
      offseasonError(e, backup);
      return;
    }
    window.BBGM_STATE.set(state);
    refresh();
    notifyWithdrawnOffers(state, result.withdrawn);
    const userSignings = result.signings.filter((s) => s.isUser);
    if (userSignings.length) {
      const names = userSignings.map((s) => state.players[s.entry.playerId].name).join(', ');
      U.showToast(`Signed: ${names}!`, 'success', 5000);
    } else {
      U.showToast(`FA period ${result.round}/${state.faMarket.totalRounds} — ${result.signings.length} players signed league-wide.`, 'info');
    }
    // The round just crossed a tentpole: Rule 5 day (Dec 10) or signing
    // day (Jan 15) arrives before the market's wind-down moment.
    if (window.BBGM_RULE5.pending(state, state.meta.currentDate)) {
      showRule5Modal(state);
      return;
    }
    if (window.BBGM_INTL.windowPending(state, state.meta.currentDate)) {
      showIntlWindowModal(state);
      return;
    }
    if (result.done) marketWindDown(state);
  }

  // Shared market-close moment (v2.14.0): the Winter in Review letter
  // (once per winter) plus the start-the-season prompt.
  function marketWindDown(state) {
    if (state.faMarket && !state.faMarket.reviewed) {
      state.faMarket.reviewed = true;
      const R = window.BBGM_ROSTER;
      const signed = (state.faMarket.entries || [])
        .filter((e) => e.signedTeamId != null)
        .map((e) => ({ p: state.players[e.playerId], e }))
        .filter((x) => x.p)
        .sort((a, b) => R.overall(b.p) - R.overall(a.p))
        .slice(0, 10);
      const teamOf = (tid) => state.league.teams.find((t) => t.id === tid);
      if (signed.length) {
        const rows = signed.map((x) => {
          const t = teamOf(x.e.signedTeamId);
          return `${x.p.name} (${x.p.primaryPosition}) → ${t ? t.abbr : '?'}`;
        });
        const mine = signed.filter((x) => x.e.signedTeamId === state.meta.userTeamId).length;
        window.BBGM_INBOX.push(state, {
          from: 'The NABL Ledger',
          subject: 'Winter in review: how the market shook out',
          body: `The signings that mattered: ${rows.join('. ')}. ` +
                (mine ? `Your club landed ${mine} of the winter's top names. `
                      : `Your club sat out the top of the market. `) +
                `Camps open shortly — the rosters are what they are now.`,
          action: { type: 'navigate', tab: 'dashboard' },
        });
      }
    }
    U.showModal({
      title: 'Free Agency Winding Down',
      body: 'The market has run its course. Start the season?',
      actions: [
        { label: 'Not Yet', kind: 'secondary', onClick: () => true },
        { label: 'Start Season', kind: 'primary', onClick: () => {
          setTimeout(() => startSeasonFlow(state), 50);
          return true;
        }},
      ],
    });
  }

  // Sim to Next Event (v2.14.0, owner: "constantly moving toward the
  // next thing"). Runs FA periods back-to-back until something worth
  // stopping for: your signing lands, you get outbid on a target, a
  // star comes off the board, a decision hits the queue, or the market
  // closes. The skipped rounds arrive as one Transactions Wire letter
  // instead of a stack of vanishing toasts.
  function advanceFAToEvent() {
    const state = window.BBGM_STATE.get();
    if (!state || state.meta.offseasonPhase !== 'freeAgency') return;
    if (window.BBGM_RULE5.pending(state, state.meta.currentDate)) {
      showRule5Modal(state);
      return;
    }
    if (window.BBGM_INTL.windowPending(state, state.meta.currentDate)) {
      showIntlWindowModal(state);
      return;
    }
    const backup = snapshotState(state);
    const R = window.BBGM_ROSTER;
    const skipped = [];
    let stop = null;   // { kind, name, teamAbbr }
    let result = null;
    try {
      let guard = 0;
      while (guard++ < 20) {
        const offersBefore = (state.faMarket.userOffers || []).map((o) => o.playerId);
        result = window.BBGM_OFFSEASON.advanceFARound(state);
        skipped.push(...result.signings);
        if (result.withdrawn && result.withdrawn.length) {
          notifyWithdrawnOffers(state, result.withdrawn);
          stop = { kind: 'withdrawn', name: state.players[result.withdrawn[0].playerId].name };
          break;
        }
        const teamAbbrOf = (t) => (t && t.abbr) || '?';
        const userSig = result.signings.find((s) => s.isUser);
        if (userSig) {
          stop = { kind: 'signed', name: state.players[userSig.entry.playerId].name };
          break;
        }
        const offersNow = new Set((state.faMarket.userOffers || []).map((o) => o.playerId));
        const lostId = offersBefore.find((id) => !offersNow.has(id));
        if (lostId) {
          const lost = result.signings.find((s) => s.entry.playerId === lostId);
          stop = { kind: 'outbid', name: state.players[lostId] ? state.players[lostId].name : 'your target',
            teamAbbr: lost ? teamAbbrOf(lost.team) : '?' };
          break;
        }
        if ((state.pendingDecisions || []).length) { stop = { kind: 'decision' }; break; }
        // The tentpoles (v2.15.0/v2.17.0): Rule 5 day and signing day
        // are THE events of the winter — the fast-forward always stops.
        if (window.BBGM_RULE5.pending(state, state.meta.currentDate)) {
          stop = { kind: 'rule5' };
          break;
        }
        if (window.BBGM_INTL.windowPending(state, state.meta.currentDate)) {
          stop = { kind: 'intl' };
          break;
        }
        const star = result.signings
          .map((s) => ({ s, p: state.players[s.entry.playerId] }))
          .filter((x) => x.p && !x.s.isUser)
          .find((x) => R.overall(x.p) >= 57);
        if (star) {
          stop = { kind: 'star', name: star.p.name, teamAbbr: teamAbbrOf(star.s.team) };
          break;
        }
        if (result.done) { stop = { kind: 'done' }; break; }
      }
    } catch (e) {
      offseasonError(e, backup);
      return;
    }
    // The wire digest: everything that happened while the clock ran.
    if (skipped.length) {
      const rows = skipped
        .map((s) => ({ s, p: state.players[s.entry.playerId] }))
        .filter((x) => x.p)
        .sort((a, b) => R.overall(b.p) - R.overall(a.p))
        .slice(0, 8)
        .map((x) => `${x.p.name} (${x.p.primaryPosition}) → ${(x.s.team && x.s.team.abbr) || '?'}, $${(x.s.total || 0).toFixed(1)}M/${x.s.years}yr`);
      window.BBGM_INBOX.push(state, {
        from: 'Transactions Wire',
        subject: `FA wire: ${skipped.length} signing${skipped.length === 1 ? '' : 's'} league-wide`,
        body: `While the market ran — period ${state.faMarket.round}/${state.faMarket.totalRounds}: ` +
              rows.join('. ') + (skipped.length > 8 ? `. Plus ${skipped.length - 8} depth moves.` : '.'),
        action: { type: 'navigate', tab: 'team', opts: { tab: 'freeagents' } },
      });
    }
    window.BBGM_STATE.set(state);
    refresh();
    if (!stop) stop = { kind: 'idle' };
    if (stop.kind === 'signed') U.showToast(`Signed: ${stop.name}!`, 'success', 5000);
    else if (stop.kind === 'outbid') U.showToast(`Outbid — ${stop.name} signed with ${stop.teamAbbr}.`, 'warning', 6000);
    else if (stop.kind === 'withdrawn') { /* toast + letter already sent by notifyWithdrawnOffers */ }
    else if (stop.kind === 'star') U.showToast(`Big name off the board: ${stop.name} → ${stop.teamAbbr}.`, 'info', 6000);
    else if (stop.kind === 'decision') showPendingDecisions(state);
    else if (stop.kind === 'rule5') { showRule5Modal(state); return; }
    else if (stop.kind === 'intl') { showIntlWindowModal(state); return; }
    if (result && result.done) marketWindDown(state);
  }

  function startSeasonFlow(state) {
    U.showProgress('Spring training…');
    window.BBGM_STATE.setSaveBlocked(true);
    const backup = snapshotState(state);
    setTimeout(() => {
      try {
        const summary = window.BBGM_OFFSEASON.runSeasonRolloverPartB(state);
        if (!state.news) state.news = [];
        state.news.push({
          date: { ...state.meta.currentDate },
          body: `The ${summary.newYear} season begins — spring training set the lineups and rotations league-wide.`,
        });

        // ---- Opening Day report (18.13 / 11.8) --------------------------
        const players = state.players;
        const userTeam = state.league.teams.find((t) => t.id === state.meta.userTeamId);
        const ST = summary.springTraining || { battles: [], injuries: [], userLevelMoves: 0 };
        const myInjuries = ST.injuries.filter((i) => i.teamId === userTeam.id);

        // Season expectation: roster strength vs the league.
        const strengthOf = (t) => {
          const vals = t.roster.map((id) => players[id]).filter(Boolean)
            .map((p) => window.BBGM_ROSTER.overall(p)).sort((a, b) => b - a).slice(0, 18);
          return vals.reduce((sum, v) => sum + v, 0) / Math.max(1, vals.length);
        };
        const all = state.league.teams.map(strengthOf);
        const mean = all.reduce((s, v) => s + v, 0) / all.length;
        const sd = Math.sqrt(all.reduce((s, v) => s + (v - mean) * (v - mean), 0) / all.length) || 1;
        const projWins = Math.max(58, Math.min(104,
          Math.round(81 + ((strengthOf(userTeam) - mean) / sd) * 11)));
        const outlook = projWins >= 92 ? 'The projection says contender — October is the expectation.'
          : projWins >= 84 ? 'The projection has you in the race — a hot month could change everything.'
          : projWins >= 76 ? 'A scrappy season on paper — overachieve and sneak into the mix.'
          : 'The projection calls it a building year — develop the kids and keep the powder dry.';

        // Storylines: the big addition and the prospect to watch.
        let addition = null;
        if (state.faMarket) {
          const mine = state.faMarket.entries
            .filter((e) => e.signedTeamId === userTeam.id)
            .sort((a, b) => b.askTotal - a.askTotal)[0];
          if (mine && players[mine.playerId]) addition = players[mine.playerId];
        }
        let prospect = null, bestCeil = 0;
        for (const pid of userTeam.minors || []) {
          const p = players[pid];
          if (!p || !p.hidden || !p.hidden.ceiling) continue;
          const keys = Object.keys(p.hidden.ceiling)
            .filter((k) => k !== 'stamina' && k !== 'bunting' && k !== 'speed');
          const c = keys.length ? Math.max(...keys.map((k) => p.hidden.ceiling[k])) : 0;
          if (c > bestCeil) { bestCeil = c; prospect = p; }
        }

        // Owner's marching orders land in the inbox (0.37.0): the
        // projection sets the expectation, the budget sets the leash.
        const ownerFlavor = ({
          win_now: 'I didn\'t buy this club to develop prospects. Win.',
          patient: 'Build it right — I\'m not chasing headlines.',
          cheap: 'Mind the payroll. Every dollar you spend is mine.',
          analytics: 'Trust the numbers and the process holds up.',
          old_school: 'Play the game the right way and the wins follow.',
          aggressive: 'If a deal makes us better, make the call.',
        })[userTeam.owner] || 'Make me proud.';
        window.BBGM_INBOX.push(state, {
          from: `${userTeam.ownerPerson || userTeam.ownerName} (Owner)`,
          subject: `${summary.newYear} marching orders`,
          body: `The writers project us at ${projWins}-${162 - projWins}. ${outlook} ` +
                `The board has set the payroll budget at $${userTeam.payrollBase}M. ${ownerFlavor}`,
        });

        // Coach project proposals (0.48.0): each coach names ONE personal
        // project for the year — approving is a single tap on the letter.
        for (const pr of summary.userProjectProposals || []) {
          window.BBGM_INBOX.push(state, {
            from: `${pr.coachName} (${pr.domain === 'pitching' ? 'Pitching' : 'Hitting'} Coach)`,
            subject: `Give me ${pr.playerName} for the year`,
            about: pr.playerId,
            body: `${pr.playerName} (${pr.playerPos}, ${pr.playerAge}) is my guy. ` +
                  (pr.specialty ? `${pr.specialty} is what I do, and ` : '') +
                  `there's real headroom right where I teach. Sign off and he's my ` +
                  `personal project this season — extra hours, my program, my reputation on it.`,
            action: { type: 'coachProject', playerId: pr.playerId, coachId: pr.coachId,
              domain: pr.domain, attrs: pr.attrs, year: summary.newYear },
          });
        }

        // The manager's plan (0.48.0): his tendencies in his own words,
        // plus his ninth-inning pick when it differs from the current arm.
        {
          const mgr = window.BBGM_STAFF.managerFor(state, userTeam);
          if (mgr) {
            const t = mgr.tendencies || {};
            const lines = [];
            if ((t.smallBall || 5) >= 7) lines.push('we pressure defenses — bunts, steals, first-to-third');
            else if ((t.smallBall || 5) <= 3) lines.push('no giveaway outs — we sit back and slug');
            if ((t.quickHook || 5) >= 7) lines.push('starters get a short leash');
            else if ((t.quickHook || 5) <= 3) lines.push('my starters are trusted deep into games');
            if ((t.defSub || 5) >= 7) lines.push('late leads get the glove men');
            const planTxt = lines.length ? `Here's how we play: ${lines.join('; ')}. ` : '';
            const pen = (userTeam.roster || []).map((id) => players[id])
              .filter((p) => p && p.isPitcher && p.primaryPosition !== 'SP' && !p.currentInjury);
            let pick = null;
            if (pen.length) {
              pen.sort((a, b) => (t.leverage || 5) >= 6
                ? (b.ratings.stuff + b.ratings.velocity) - (a.ratings.stuff + a.ratings.velocity)
                : b.age - a.age);
              pick = pen[0];
            }
            if (pick && pick.id !== userTeam.closer) {
              window.BBGM_INBOX.push(state, {
                from: `${mgr.name} (Manager)`,
                subject: 'My plan for the season',
                about: pick.id,
                body: planTxt + `One change I want: ${pick.name} closing games for me` +
                      ((t.leverage || 5) >= 6
                        ? ' — the best stuff in the pen gets the ninth.'
                        : ' — I trust the veteran in the ninth.') +
                      ' Your call, but that\'s my recommendation.',
                action: { type: 'closerProposal', playerId: pick.id },
              });
            } else {
              window.BBGM_INBOX.push(state, {
                from: `${mgr.name} (Manager)`,
                subject: 'My plan for the season',
                body: (planTxt || 'We play it straight — solid baseball, no gimmicks. ') +
                      `The ninth inning is settled${pick ? ` — ${pick.name} is my guy too` : ''}. Let's have a season.`,
              });
            }
          }
        }

        const body = U.el('div');
        body.appendChild(U.el('p', { style: { 'font-size': '14px', 'margin-bottom': '8px' } },
          `The writers project the ${userTeam.name} at ` +
          `${projWins}-${162 - projWins}. ${outlook}`));
        const lines = [];
        if (addition) lines.push(`Key addition: ${addition.name} (${addition.primaryPosition}).`);
        if (prospect) lines.push(`Prospect to watch: ${prospect.name} (${prospect.primaryPosition}, ${prospect.rosterStatus}).`);
        for (const b of ST.battles) {
          lines.push(b.pos === 'SP5'
            ? `Camp battle: ${b.winner} holds the last rotation spot over ${b.runnerUp}.`
            : `Camp battle at ${b.pos}: ${b.winner} beats out ${b.runnerUp}.`);
        }
        for (const i of myInjuries) {
          lines.push(`Delayed start: ${i.name} (${i.type}, ~${i.days} days).`);
        }
        if (ST.userLevelMoves) lines.push(`${ST.userLevelMoves} farm assignment${ST.userLevelMoves !== 1 ? 's' : ''} confirmed for the season.`);
        if (lines.length) {
          const ul = U.el('div', { style: { 'font-size': '13px' } });
          for (const l of lines) ul.appendChild(U.el('p', { style: { margin: '4px 0' } }, `• ${l}`));
          body.appendChild(ul);
        }
        body.appendChild(U.el('p', { class: 'muted', style: { 'font-size': '12px', 'margin-top': '8px' } },
          'Lineups and rotations are set league-wide. Play ball!'));

        // Camp results land in the feed too (11.8's notifications).
        for (const b of ST.battles) {
          state.news.push({
            date: { ...state.meta.currentDate },
            body: b.pos === 'SP5'
              ? `Spring battle settled: <strong>${b.winner}</strong> wins the 5th-starter job over ${b.runnerUp}.`
              : `Spring battle settled at ${b.pos}: <strong>${b.winner}</strong> beats out ${b.runnerUp}.`,
          });
        }
        for (const i of myInjuries) {
          state.news.push({
            date: { ...state.meta.currentDate },
            body: `<strong>${i.name}</strong> tweaked something in camp (${i.type}) — ` +
                  `he'll miss roughly the first ${i.days} days.`,
          });
        }

        window.BBGM_STATE.setSaveBlocked(false);
        window.BBGM_STATE.saveNow();
        U.hideProgress();
        navigate('home');
        U.showModal({
          title: `Opening Day ${summary.newYear}`,
          body,
          actions: [{ label: 'Play Ball', kind: 'primary', onClick: () => true }],
        });
      } catch (e) {
        offseasonError(e, backup);
      }
    }, 50);
  }

  function pushOffseasonNews(state, summary) {
    if (!state.news) state.news = [];
    const date = { ...state.meta.currentDate };
    // The offseason calendar (18.1): news items carry the dates the real
    // calendar would put them on — awards week in early November, the
    // non-tender deadline in December, the HoF vote in January — so the
    // feed reads like a winter, not a single dump.
    const nov = (day) => ({ year: summary.year, month: 11, day });
    const dec = (day) => ({ year: summary.year, month: 12, day });
    const jan = (day) => ({ year: summary.year + 1, month: 1, day });
    const teamOf = (id) => state.league.teams.find((t) => t.id === id);
    const userTeamId = state.meta.userTeamId;

    const champ = teamOf(summary.postseason.champion.id);
    const runnerUp = teamOf(summary.postseason.runnerUp.id);
    const ws = summary.postseason.worldSeries;
    state.news.push({
      date: { year: summary.year, month: 10, day: 30 },
      body: `<strong>${champ.name}</strong> defeat the ${runnerUp.name} ${ws.score[0]}-${ws.score[1]} ` +
            `to win the ${summary.year} World Series.`,
    });

    // Awards week (18.3): the marquee hardware, both leagues.
    if (summary.awards) {
      for (const lg of ['east', 'west']) {
        const a = summary.awards[lg];
        if (!a) continue;
        const lgName = U.leagueName(lg);
        const line = (label, w) => w ? `${label}: <strong>${w.winner.name}</strong> (${teamOf(w.winner.teamId) ? teamOf(w.winner.teamId).abbr : '—'})` : null;
        const parts = [line('MVP', a.mvp), line('Cy Young', a.cy), line('Rookie of the Year', a.roy),
          line('Manager of the Year', a.moy)].filter(Boolean);
        if (parts.length) {
          state.news.push({
            date: nov(lg === 'east' ? 3 : 4),
            body: `<strong>🏅 ${lgName} League awards:</strong> ${parts.join(' • ')}. ` +
                  `Full results and voting in Players → Awards.`,
          });
        }
      }
      // The Ledger's Hot Stove Special (0.73.0): awards, the FA class,
      // and the winter's goodbyes — delivered as a letter so it's
      // waiting whenever the GM comes up for air from the market.
      {
        const awardItems = [];
        for (const lg of ['east', 'west']) {
          const a = summary.awards[lg];
          if (!a) continue;
          for (const [label, w] of [['MVP', a.mvp], ['Cy Young', a.cy], ['Rookie of the Year', a.roy]]) {
            if (w) awardItems.push(`${U.leagueName(lg)} ${label}: ${w.winner.name}`);
          }
        }
        const hsEd = window.BBGM_PAPER.composeSpecial(state, 'offseason', {
          awards: awardItems, retired: (summary.retirements || []).length,
        });
        window.BBGM_PAPER.storeSpecial(state, hsEd);
        window.BBGM_INBOX.push(state, {
          from: 'The NABL Ledger',
          subject: 'Hot Stove Special: the market opens',
          body: `"${hsEd.headline}" — the winter edition is on the newsstand: the hardware, ` +
                `the free-agent class, and the men who hung them up. Tap through to read it, ` +
                `or find it any time in the Menu.`,
          action: { type: 'readPaper' },
        });
      }
      // User-team winners get their own headline.
      for (const lg of ['east', 'west']) {
        const a = summary.awards[lg];
        if (!a) continue;
        const userWins = [];
        for (const [label, w] of [['MVP', a.mvp], ['Cy Young', a.cy], ['Rookie of the Year', a.roy],
          ['Reliever of the Year', a.reliever], ['Comeback Player of the Year', a.comeback]]) {
          if (w && w.winner.teamId === userTeamId) userWins.push(`${w.winner.name} wins ${label}`);
        }
        for (const pos in a.gg || {}) if (a.gg[pos].teamId === userTeamId) userWins.push(`${a.gg[pos].name} wins the Gold Glove (${pos})`);
        for (const pos in a.ss || {}) if (a.ss[pos].teamId === userTeamId) userWins.push(`${a.ss[pos].name} wins the Silver Slugger (${pos})`);
        userWins.forEach((w, i) => {
          state.news.push({ date: nov(5 + (i % 4)), body: `<strong>🏅 ${w}!</strong>` });
        });
      }
    }

    // Hall of Fame class (19.6).
    if (summary.hof && summary.hof.inducted.length) {
      const names = summary.hof.inducted.map((i) =>
        `<strong>${i.name}</strong> (${i.pos}${i.method === 'veterans' ? ', Veterans Committee' : `, ${i.pct}%`})`);
      state.news.push({
        date: jan(15),
        body: `🏛 <strong>Hall of Fame Class of ${summary.year + 1}:</strong> ${names.join(', ')}.`,
      });
    }

    // Retirements: every user-team player, plus league-wide notables.
    for (const r of summary.retirements) {
      const notable = r.overall >= 55 || r.age >= 39;
      if (r.teamId !== userTeamId && !notable) continue;
      const t = teamOf(r.teamId);
      // Career retrospective for user-team retirees (18.4): the news line
      // carries the career summary; the profile keeps the full ledger.
      let retro = '';
      if (r.teamId === userTeamId) {
        const p = state.players[r.playerId];
        const c = p && p.careerStats;
        if (c && !p.isPitcher && c.g > 0) {
          retro = ` Career: ${c.g.toLocaleString()} games, ${c.h.toLocaleString()} hits, ` +
                  `${c.hr} HR, ${window.BBGM_STATS.fmtAvg(window.BBGM_STATS.avg(c))} average.`;
        } else if (c && p.isPitcher && c.g > 0) {
          retro = ` Career: ${c.w}-${c.l}, ${window.BBGM_STATS.era(c).toFixed(2)} ERA, ` +
                  `${c.k.toLocaleString()} strikeouts${c.sv >= 50 ? `, ${c.sv} saves` : ''}.`;
        }
        const ach = p && p.achievements;
        if (ach) {
          const extras = [];
          if ((ach.allStarSelections || []).length) extras.push(`${ach.allStarSelections.length}× All-Star`);
          const mvps = (ach.awards || []).filter((aw) => aw.name === 'MVP').length;
          if (mvps) extras.push(`${mvps}× MVP`);
          if ((ach.championships || []).length) extras.push(`${ach.championships.length}× champion`);
          if (extras.length) retro += ` ${extras.join(', ')}.`;
        }
      }
      state.news.push({
        date: nov(10),
        body: `<strong>${r.name}</strong> (${t ? t.abbr : 'FA'}) retires at age ${r.age}.` + retro +
              (r.openToCoaching ? ' Word is he wants to stay in the game as a coach.' : ''),
      });
    }

    // Ceiling breakouts (0.25.0): your org's winter development stories.
    // Phrased by tool family, never numbers — the fog holds; the potential
    // band will simply read higher next time the scouts update it.
    const BREAKOUT_PHRASES = {
      velocity: 'added real velocity this winter — the development staff sees another gear',
      stuff: 'sharpened his out-pitch this winter — the swing-and-miss ceiling just moved',
      movement: 'found new life on his pitches this winter',
      control: 'overhauled his delivery this winter — the command projection jumped',
      stamina: 'built up his arm this winter — a starter\'s workload looks possible now',
      contactVsR: 'reworked his swing this winter — the hit tool projects higher',
      contactVsL: 'reworked his swing this winter — the hit tool projects higher',
      powerVsR: 'transformed his body this winter — the raw power ceiling moved',
      powerVsL: 'transformed his body this winter — the raw power ceiling moved',
      discipline: 'rebuilt his approach this winter — the strike-zone judgment projects higher',
      speed: 'came back visibly faster this winter',
      defense: 'took a defensive leap this winter — the glove projects higher',
      arm: 'showed a stronger arm this winter',
    };
    const myBreakouts = [];
    for (const bo of summary.breakouts || []) {
      if (bo.teamId !== userTeamId) continue;
      myBreakouts.push(bo);
      state.news.push({
        date: jan(20 + (Math.abs(bo.playerId.length) % 8)),
        body: `<strong>${bo.name}</strong> ${BREAKOUT_PHRASES[bo.key] || 'made a developmental leap this winter'}.`,
      });
    }
    // Development staff writes it up for the inbox too (0.37.0).
    if (myBreakouts.length) {
      window.BBGM_INBOX.push(state, {
        from: 'Player Development',
        subject: `Winter development report — ${myBreakouts.length} name${myBreakouts.length !== 1 ? 's' : ''} to know`,
        body: myBreakouts.map((bo) =>
          `${bo.name} ${BREAKOUT_PHRASES[bo.key] || 'made a developmental leap this winter'}.`).join(' '),
      });
    }

    // Generational leaps (0.57.0): rare enough that every one is
    // league-wide news — the whole sport talks about it. The fog holds
    // even here: no numbers, just the fact that he's a different player.
    for (const lp of summary.leaps || []) {
      const t = teamOf(lp.teamId);
      state.news.push({
        date: jan(12 + (Math.abs(lp.playerId.length) % 6)),
        body: `<strong>${lp.name}</strong>${t ? ` (${t.abbr})` : ''} has stunned evaluators across ` +
              `the league this winter. Scouts who saw him in camp say he looks like a different ` +
              `player entirely — ${lp.isPitcher ? 'the stuff, the command, all of it' : 'the swing, the body, all of it'} ` +
              `has jumped a full class. Every projection on him is being torn up.`,
        go: { type: 'player', id: lp.playerId },
      });
      if (lp.teamId === userTeamId) {
        const coach = lp.coachId && state.staff && state.staff.coaches[lp.coachId];
        window.BBGM_INBOX.push(state, {
          from: coach ? `${coach.name} (${coach.role === 'pitching' ? 'Pitching' : 'Hitting'} Coach)` : 'Player Development',
          subject: `You need to see ${lp.name}`,
          about: lp.playerId,
          body: `I've been doing this a long time and I don't say this lightly: I have never seen ` +
                `a winter like the one ${lp.name} just had. Whatever ceiling we had on him, throw ` +
                `it out. This isn't a kid taking a step — this is a player becoming somebody ` +
                `else. Get to camp early and watch him yourself.`,
        });
      }
    }

    // The Scout's Book (0.69.0): stamp this winter's read on every young
    // org player BEFORE the re-grade letters, so a letter can cite the
    // trend the book now preserves.
    if (window.BBGM_SCOUT.stampScoutBook) window.BBGM_SCOUT.stampScoutBook(state);

    // Scout re-grades (0.60.0): the head scout re-reads the org's young
    // players each winter and writes when a projection has genuinely
    // moved since his last look — the overachiever's climbing card, the
    // bust's dying dream. Direction only; the numbers stay in the fog.
    const regrades = (window.BBGM_SCOUT && window.BBGM_SCOUT.pickRegrades)
      ? window.BBGM_SCOUT.pickRegrades(state) : [];
    if (regrades.length) {
      const ut = teamOf(userTeamId);
      const sc = window.BBGM_STAFF.scoutFor ? window.BBGM_STAFF.scoutFor(state, ut) : null;
      for (const rg of regrades) {
        // If the book shows the same direction two winters running, the
        // scout says so — the letter points at the evidence trail.
        let streak = '';
        const book = (state.players[rg.playerId] || {}).scoutBook || [];
        if (book.length >= 3) {
          const m = book.slice(-3).map((e) => (e.lo + e.hi) / 2);
          if (rg.up && m[2] > m[1] && m[1] > m[0]) {
            streak = ' That\'s two winters straight moving up — the book doesn\'t lie.';
          } else if (!rg.up && m[2] < m[1] && m[1] < m[0]) {
            streak = ' His card in the book has been sliding two winters straight now.';
          }
        }
        window.BBGM_INBOX.push(state, {
          from: sc ? `${sc.name} (Head Scout)` : 'Scouting Department',
          subject: rg.up ? `Raising my grade on ${rg.name}` : `Taking ${rg.name} off my list`,
          body: (rg.up
            ? `I re-graded the org this winter and ${rg.name} (${rg.pos}, ${rg.age}) is not the ` +
              `player I filed last time. Whatever he's doing, it's working — the projection is ` +
              `meaningfully up, and I don't move a grade without being sure. Worth your attention this spring.`
            : `Honest winter read: I'm coming down on ${rg.name} (${rg.pos}, ${rg.age}). I keep ` +
              `waiting for the card to show up and it hasn't. The projection I filed is dead — ` +
              `what you see now is close to what he is. Plan the depth chart accordingly.`) + streak,
          action: { type: 'viewPlayer', playerId: rg.playerId },
        });
      }
    }

    // Mound conversions (0.62.0): AI second-life projects make the
    // wire; the user's own candidate arrives as a pitching-coach
    // proposal with a one-tap approval. Asked once per player, ever.
    for (const mc of summary.moundConversions || []) {
      const t = teamOf(mc.teamId);
      state.news.push({
        date: nov(14 + (Math.abs(mc.playerId.length) % 6)),
        body: `<strong>${mc.name}</strong>${t ? ` (${t.abbr})` : ''} is moving to the mound. ` +
              `The bat never came, but the organization believes the arm plays in relief.`,
        go: { type: 'player', id: mc.playerId },
      });
    }
    {
      const ut = teamOf(userTeamId);
      const cands = (ut.minors || []).map((id) => state.players[id])
        .filter((p) => p && window.BBGM_ROSTER.moundCandidate(p) && !(p.hidden && p.hidden.moundAsked))
        .sort((a, b) => (b.ratings.arm || 0) - (a.ratings.arm || 0));
      if (cands.length) {
        const p = cands[0];
        p.hidden.moundAsked = true;
        const coach = ut.pitchingCoachId && state.staff && state.staff.coaches[ut.pitchingCoachId];
        window.BBGM_INBOX.push(state, {
          from: coach ? `${coach.name} (Pitching Coach)` : 'Player Development',
          subject: `A second life for ${p.name}`,
          about: p.id,
          body: `Straight talk: ${p.name} (${p.primaryPosition}, ${p.age}) isn't going to hit ` +
                `his way out of the minors — everybody in the building knows it. But I've watched ` +
                `his throws across the diamond for two years and that arm is REAL. Give him to me ` +
                `as a relief project. He'll be raw — the fastball shows up long before the ` +
                `command does — but arms like that don't grow on trees.`,
          action: { type: 'moundConvert', playerId: p.id },
        });
      }
    }

    // Milestones crossed this season.
    for (const m of summary.milestones) {
      const p = state.players[m.playerId];
      const t = p && teamOf(p.teamId);
      state.news.push({
        date: nov(2),
        body: `Milestone: <strong>${m.name}</strong>${t ? ` (${t.abbr})` : ''} reached ` +
              `${m.threshold.toLocaleString()} career ${m.label}.`,
      });
    }

    // Scouting budget cuts (6.9.3) — the user should hear about rivals
    // gutting their departments (and feel it if it's their own owner).
    for (const ev of summary.scoutingEvents || []) {
      const t = teamOf(ev.teamId);
      if (!t) continue;
      const tierName = window.BBGM_SCOUT.tierDef(ev.to).name;
      state.news.push({
        date: nov(12),
        body: ev.teamId === userTeamId
          ? `<strong>Ownership cuts the scouting budget</strong> to ${tierName} after the losing season.`
          : `${t.abbr} slash their scouting department to ${tierName}.`,
      });
    }

    // Staff moves (17.6/17.9): firings, hirings, notable career changes.
    for (const ev of summary.staffEvents || []) {
      const t = ev.teamId && teamOf(ev.teamId);
      let body = null;
      if (ev.kind === 'mgr-fired') {
        body = `${t.abbr} fire manager <strong>${ev.name}</strong> after a ${ev.wins}-win season.`;
      } else if (ev.kind === 'mgr-retired') {
        body = `${t.abbr} manager <strong>${ev.name}</strong> announces his retirement.`;
      } else if (ev.kind === 'mgr-hired') {
        body = `${t.abbr} hire <strong>${ev.name}</strong> (${ev.archetype}) as manager.`;
      } else if (ev.kind === 'coach-enters') {
        body = `Former player <strong>${ev.name}</strong> joins the coaching ranks as a ${ev.domain} coach.`;
      } else if (ev.kind === 'coach-to-manager') {
        body = `<strong>${ev.name}</strong> leaves the coaching ranks to pursue managing.`;
      }
      if (body) state.news.push({ date: nov(13), body });
    }
    // Non-tender deadline (18.7): notable AI cuts hit the wire in early
    // December alongside the user's own decisions.
    for (const nt of summary.nonTenders || []) {
      if (nt.ovr < 48 && nt.salary < 4) continue;
      const t = teamOf(nt.teamId);
      state.news.push({
        date: dec(2),
        body: `Non-tendered: ${t ? t.abbr : '—'} cut <strong>${nt.name}</strong> loose ` +
              `rather than pay a $${nt.salary}M arbitration raise.`,
      });
    }
    // Expiring-contracts ledger (0.71.1): one letter each winter from
    // your own front office listing EVERY player entering his final
    // contract season — the full picture the individual agent letters
    // don't give. Extend them, shop them by July, or watch them walk.
    if ((summary.expiring || []).length) {
      const list = summary.expiring.slice()
        .sort((a, b) => b.ovr - a.ovr)
        .map((e) => `${e.name} (${e.pos}, ${e.age}) — ${U.gradeFor(e.ovr)} OVR, $${e.salary}M`);
      const n = list.length;
      window.BBGM_INBOX.push(state, {
        from: 'Front Office (Contracts)',
        subject: `Expiring deals: ${n} player${n === 1 ? '' : 's'} in a walk year`,
        body: `The ledger for the coming season: ${n === 1 ? 'this deal expires' : 'these deals expire'} ` +
              `in November, and ${n === 1 ? 'he walks' : 'they all walk'} to free agency. ` +
              list.join('. ') + '. ' +
              `Anyone we want to keep, this winter is the cheap conversation — and anyone we ` +
              `don't should be on the phone lines before the deadline, not walking for nothing.`,
        action: { type: 'navigate', tab: 'team' },
      });
    }
    // ---- The winter briefing (v2.14.0, owner: "there's a lack of
    // information in the offseason... the inbox should be super
    // active") — the front office opens the winter with a full desk:
    // the arbitration docket, the shape of the FA market, and which
    // clubs are quietly selling.
    if (state.arb && state.arb.cases && state.arb.cases.length) {
      const rows = state.arb.cases.map((c) => {
        const p = state.players[c.playerId];
        return p ? `${p.name} (${p.primaryPosition}, ${p.age}) — projected $${(c.salary || 0.74).toFixed(1)}M` : null;
      }).filter(Boolean);
      if (rows.length) {
        window.BBGM_INBOX.push(state, {
          from: 'Front Office (Payroll)',
          subject: `Arbitration docket: ${rows.length} case${rows.length === 1 ? '' : 's'} this winter`,
          body: `The players with the service time to file, and what the hearings ` +
                `will likely cost: ${rows.join('. ')}. Tender them and pay, or ` +
                `non-tender and watch them walk — the review is on your desk.`,
          action: { type: 'navigate', tab: 'dashboard' },
        });
      }
    }
    {
      const R = window.BBGM_ROSTER;
      const topFAs = (state.freeAgents || []).map((id) => state.players[id])
        .filter((p) => p && !p.retired)
        .sort((a, b) => R.overall(b) - R.overall(a))
        .slice(0, 12);
      if (topFAs.length >= 3) {
        const rows = topFAs.map((p) => {
          const aav = window.BBGM_TRADES.expectedAAV(R.overall(p), p.age, p);
          return `${p.name} (${p.primaryPosition}, ${p.age}) — ${U.gradeFor(R.overall(p))} OVR, market ~$${aav.toFixed(1)}M/yr`;
        });
        window.BBGM_INBOX.push(state, {
          from: 'Pro Scouting',
          subject: `The free agent market: this winter's class`,
          body: `The board as the market opens, best first: ${rows.join('. ')}. ` +
                `The top of the class goes early and over asking — if one of ` +
                `these names fixes us, the first period is the time to bid.`,
          action: { type: 'navigate', tab: 'team', opts: { tab: 'freeagents' } },
        });
      }
    }
    {
      const R = window.BBGM_ROSTER;
      const sellers = state.league.teams
        .filter((t) => t.id !== userTeamId &&
          (t.competitiveWindow === 'rebuilding' || t.competitiveWindow === 'retooling'))
        .map((t) => {
          const names = t.roster.map((id) => state.players[id])
            .filter((p) => p && !p.retired && p.age >= 27 && R.overall(p) >= 52 &&
              p.contract && p.contract.years <= 2)
            .sort((a, b) => R.overall(b) - R.overall(a))
            .slice(0, 2)
            .map((p) => `${p.name} (${p.primaryPosition}, ${U.gradeFor(R.overall(p))})`);
          return names.length ? `${t.abbr} — ${names.join(', ')}` : null;
        })
        .filter(Boolean)
        .slice(0, 6);
      if (sellers.length) {
        window.BBGM_INBOX.push(state, {
          from: 'Pro Scouting',
          subject: `Clubs listening on veterans this winter`,
          body: `Front offices in a rebuild take calls — and these are the ` +
                `names our guys believe could move for the right package: ` +
                `${sellers.join('. ')}. Short deals on selling clubs are the ` +
                `cheapest wins on the trade market all year.`,
          action: { type: 'navigate', tab: 'team', opts: { tab: 'trades' } },
        });
      }
    }

    // Rule 5 exposure (v2.17.0, §26): the Farm Director flags who the
    // December draft can take, and offers the three-shield lever. Fires
    // at rollover so there's a month of winter to think about it.
    if (window.BBGM_RULE5) {
      const utR5 = state.league.teams.find((t) => t.id === state.meta.userTeamId);
      const exposed = window.BBGM_RULE5.exposedFor(state, utR5);
      if (exposed.length) {
        const names = exposed.slice(0, 6)
          .map((p) => `${p.name} (${p.primaryPosition}, ${p.age})`);
        window.BBGM_INBOX.push(state, {
          from: 'Farm Director',
          subject: `Rule 5 exposure: ${exposed.length} unprotected name${exposed.length === 1 ? '' : 's'}`,
          body: `The December 10 draft is coming and our reserve list is full. Exposed as of ` +
                `today: ${names.join('. ')}${exposed.length > 6 ? `. Plus ${exposed.length - 6} deeper names` : ''}. ` +
                `Any club can take one for $100K — though a pick has to stick on their 26-man ` +
                `ALL season or come back to us for half that. I can squeeze THREE more names ` +
                `under protection. Tell me who.`,
          action: { type: 'rule5protect' },
        });
      }
      // Graduations: the picks that survived last season, both directions.
      for (const s of summary.rule5Survivors || []) {
        if (s.teamId === state.meta.userTeamId) {
          window.BBGM_INBOX.push(state, {
            from: 'Farm Director',
            subject: `${s.name} made it — he's ours now`,
            body: `A full season on the 26-man and the Rule 5 handcuffs come off: ${s.name} is ` +
                  `our player outright now. Options, assignments, the lot. The $100K might be ` +
                  `the best money we've spent.`,
            about: s.playerId,
            action: { type: 'viewPlayer', playerId: s.playerId },
          });
        } else if (s.fromTeamId === state.meta.userTeamId) {
          const toTeam = state.league.teams.find((t) => t.id === s.teamId);
          window.BBGM_INBOX.push(state, {
            from: 'Farm Director',
            subject: `${s.name} stuck all year — he's gone for good`,
            body: `The one that got away: ${s.name} held ${toTeam ? `the ${toTeam.abbr}` : 'their'} ` +
                  `26-man the entire season, so the Rule 5 claim is permanent now. That's the ` +
                  `December tax on a deep system. The protection list matters.`,
            about: s.playerId,
          });
        }
      }
    }
    // The clubhouse letter (v2.16.0, §25): each winter the manager
    // names a few of the characters he's lived with all season — the
    // org-level trait reveal. Public reveals (October, the signing
    // wire) go through the news; this one is house knowledge.
    if (summary.traitReveals && summary.traitReveals.clubhouse.length) {
      const VOICE = {
        loyal: 'wears the uniform like it means something — my read is he\'d take less to stay here',
        mercenary: 'a pro\'s pro, but let\'s not kid ourselves: when the money calls, he\'ll answer it',
        big_game: 'lives for the big spot — when October comes, I want him on the field',
        shrinker: 'I hate to write it, but when the moment gets big, he gets small',
        inconsistent: 'which version of him shows up in April is anyone\'s guess, and he proves it every year',
        steady: 'the same player every single day — you could set your watch by him',
      };
      const lines = summary.traitReveals.clubhouse
        .map((r) => `${r.name}: ${VOICE[r.trait] || r.trait}`);
      window.BBGM_INBOX.push(state, {
        from: 'The Manager',
        subject: 'Clubhouse notes from the season',
        body: `A few things a year in the room has taught me about our guys — the kind of thing ` +
              `that doesn't show on a scouting card. ${lines.join('. ')}. ` +
              `File it away; it'll matter at a contract table or in October.`,
        action: { type: 'navigate', tab: 'team' },
      });
    }
    // Farm director's washout list (v2.12.0): the hard 30-cap that
    // silently deleted the user's farmhands is dead. AI orgs release
    // their stalled players at rollover; for YOUR club nobody is
    // touched — the same list arrives as a recommendation letter and
    // every release is your call, made from the player's card.
    if ((summary.farmWashouts || []).length) {
      const list = summary.farmWashouts.slice()
        .sort((a, b) => b.age - a.age)
        .map((w) => `${w.name} (${w.pos}, ${w.age}) — ${U.gradeFor(w.ovr)} now, ceiling ${U.gradeFor(w.ceil)}`);
      const n = list.length;
      window.BBGM_INBOX.push(state, {
        from: 'Farm Director',
        subject: `The washout list: ${n} name${n === 1 ? '' : 's'} the system has passed by`,
        body: `My winter review of the farm. ${n === 1 ? 'This player has' : 'These players have'} ` +
              `stalled — the age has caught the ceiling and the development staff sees nothing ` +
              `left to unlock: ${list.join('. ')}. Around the league, organizations release ` +
              `players like these to clear the roster board for the next class. I haven't touched ` +
              `anyone — every release is your call, from the player's card. Keeping a few organizational ` +
              `soldiers is fine too; somebody has to catch the bullpens in Rookie ball.`,
        action: { type: 'navigate', tab: 'team' },
      });
    }
    // Walk-year letters (0.70.0): the agent of a user-team regular
    // entering his final control season opens the door — tap through to
    // the extension table before November does the negotiating for you.
    for (const wy of summary.walkYears || []) {
      window.BBGM_INBOX.push(state, {
        from: `${wy.name}'s agent`,
        subject: `${wy.name} enters his walk year`,
        about: wy.playerId,
        body: `This is ${wy.name}'s (${wy.pos}, ${wy.age}) last season under contract with your ` +
              `club. My client loves it here — but come November, thirty teams get a phone call. ` +
              `If you want to talk extension, this winter is the time. The longer you wait, the ` +
              `closer the open market gets, and the market sets a different kind of price.`,
        action: { type: 'viewPlayer', playerId: wy.playerId },
      });
    }
    // International headline events (bible 14.7).
    for (const ev of summary.intlEvents || []) {
      let body = null;
      if (ev.kind === 'posting') {
        body = `NPB star <strong>${ev.name}</strong> (${ev.pos}, ${ev.age}) has been posted — ` +
               `posting fee around $${ev.fee}M. All 30 clubs can bid on the free-agent market.`;
      } else if (ev.kind === 'defector') {
        body = `Cuban standout <strong>${ev.name}</strong> (${ev.pos}, ${ev.age}) has defected and ` +
               `is on the open market. Scouts are split — the upside is real, the data is thin.`;
      } else if (ev.kind === 'kbo') {
        body = `KBO veteran <strong>${ev.name}</strong> (${ev.pos}, ${ev.age}) declares for free agency.`;
      }
      if (body) state.news.push({ date, body });
    }
    // The winter arrivals letter (0.77.0, user request): one inbox item
    // at the start of every offseason cataloging the international names
    // on the market — postings, defectors, KBO free agents — so the Hot
    // Stove's imported storylines never slip past unnoticed.
    if ((summary.intlEvents || []).length) {
      const evs = summary.intlEvents;
      const line = (ev) => `${ev.name} (${ev.pos}, ${ev.age}) — ` +
        (ev.kind === 'posting' ? `posted from NPB, fee around $${ev.fee}M`
          : ev.kind === 'defector' ? 'defected from Cuba, big upside and thin data'
            : 'out of the KBO, proven and affordable');
      const headliner = evs.find((e) => e.kind === 'posting') || evs[0];
      window.BBGM_INBOX.push(state, {
        from: 'Front Office (International)',
        subject: `International arrivals: ${evs.length} name${evs.length === 1 ? '' : 's'} on the winter market`,
        about: headliner.playerId,
        body: `The winter market has an imported flavor this year. ${evs.map(line).join('. ')}. ` +
              `Every one of them negotiates like a free agent — all thirty clubs can bid, and ` +
              `the ones who wait for the price to settle usually watch someone else's press conference.`,
        action: { type: 'viewPlayer', playerId: headliner.playerId },
      });
    }
    // Back stateside (0.74.0): the unsigned senior picks who took the
    // one-year deal in Japan/Korea after June rejoin the open market at
    // the rollover — the wire remembers who they are and who passed.
    for (const ar of summary.abroadReturns || []) {
      state.news.push({
        date,
        body: `<strong>${ar.name}</strong> (${ar.pos}, ${ar.age}) is back stateside — his one-year ` +
              `deal in ${ar.from || 'Asia'} is up, and this time he's a free agent for real. ` +
              `Every club that let him walk in June gets another look.`,
      });
    }

    const userTeamObj = teamOf(userTeamId);
    if (userTeamObj && !userTeamObj.managerId) {
      state.news.push({
        date,
        body: `<strong>Your manager's seat is empty.</strong> Hire a new skipper from GM → Staff before Opening Day (the owner will pick one for you otherwise).`,
      });
    }

    // User-team departures to free agency.
    const market = state.faMarket;
    if (market) {
      for (const e of market.entries) {
        if (e.formerTeamId !== userTeamId) continue;
        const p = state.players[e.playerId];
        if (p) {
          state.news.push({
            date,
            body: `<strong>${p.name}</strong>'s contract expired — he's a free agent seeking ` +
                  `${e.askYears} yr / $${window.BBGM_FA.offerAsk(e)}M.`,
          });
        }
      }
    }
    if (state.news.length > 200) state.news = state.news.slice(-200);
  }

  function simToNextEvent() {
    simDays(7);
  }

  function simToEndOfMonth() {
    const state = window.BBGM_STATE.get();
    const today = state.meta.currentDate;
    const month = today.month;
    let days = 0;
    let cursor = today;
    while (cursor.month === month) {
      cursor = D.addDays(cursor, 1);
      days++;
      if (days > 60) break;
    }
    simDays(days);
  }

  // Sim through to the end of the regular season. simDays() already halts
  // once currentDate reaches seasonEnd, so passing the diff (plus a 1-day
  // buffer) is safe even on the last day of the season.
  function simToSeasonEnd() {
    const state = window.BBGM_STATE.get();
    if (!state) return;
    const today = state.meta.currentDate;
    const seasonEnd = state.league.schedule.seasonEnd;
    if (D.compare(today, seasonEnd) >= 0) {
      // October: "sim to the end" means the rest of the bracket (the
      // champion-crowned halt in simDays stops the run).
      if (state.postseason && state.postseason.phase === 'active') {
        simDays(40);
      } else {
        U.showToast('Season is already complete.', 'info');
      }
      return;
    }
    const days = Math.max(1, D.diffDays(today, seasonEnd) + 1);
    simDays(days);
  }

  function simDays(numDays) {
    const state = window.BBGM_STATE.get();
    if (!state) return;
    if ((state.pendingDecisions || []).length) {
      showPendingDecisions(state);
      return;
    }
    if (state.meta.offseasonPhase) {
      U.showToast('It\'s the offseason — advance the free-agency period instead.', 'info');
      return;
    }
    simHalts = []; // stale notices from an interrupted run don't replay
    if (numDays > 1) U.showProgress(`Simulating ${numDays} days…`);
    document.getElementById('btnAdvance').disabled = true;

    // Block frequent saves during multi-day sim
    window.BBGM_STATE.setSaveBlocked(true);

    const simStep = (remaining) => {
      if (remaining <= 0) { finish(); return; }
      // Never sim past a pending draft day or signing window (Sim 7 Days /
      // Sim Season land here without going through advanceDay's check).
      if (window.BBGM_DRAFT.draftDayPending(state, state.meta.currentDate)) {
        finish();
        showDraftDayModal(state);
        return;
      }
      if (window.BBGM_INTL.windowPending(state, state.meta.currentDate)) {
        finish();
        showIntlWindowModal(state);
        return;
      }
      // Season over, bracket not started: don't burn empty calendar days
      // (each one used to advance the date and could strand the bracket's
      // scheduled dates in the past — the 0.44.1 softlock). Route every
      // sim button to the same start-the-postseason prompt advanceDay uses.
      if (D.compare(state.meta.currentDate, state.league.schedule.seasonEnd) >= 0 &&
          !state.postseason && !state.meta.offseasonPhase) {
        finish();
        confirmPostseasonStart(state);
        return;
      }
      try {
        simOneDay(state);
      } catch (e) {
        finishWithError(e);
        return;
      }
      // Sim stops (0.21.0): a queued roster decision or one-shot notice
      // ends the run here — the rest of the requested days are dropped,
      // the world waits for the GM.
      if (simHalts.length || (state.pendingDecisions || []).length) {
        finish();
        showSimHalts(state);
        return;
      }
      // Champion crowned mid-run: stop and celebrate.
      if (state.postseason && state.postseason.phase === 'complete') {
        finish();
        showChampionModal(state);
        return;
      }
      // Season-end halt — unless an active postseason is playing out on
      // the calendar (October days sim like any other).
      const today = state.meta.currentDate;
      const seasonEnd = state.league.schedule.seasonEnd;
      if (D.compare(today, seasonEnd) >= 0 && !state.postseason) {
        finish();
        return;
      }
      // Draft day halts multi-day sims: the user (or auto-draft) has to
      // run the draft before July baseball is played.
      if (window.BBGM_DRAFT.draftDayPending(state, today)) {
        finish();
        showDraftDayModal(state);
        return;
      }
      if (window.BBGM_INTL.windowPending(state, today)) {
        finish();
        showIntlWindowModal(state);
        return;
      }
      if (numDays > 5 && remaining % 7 === 0) {
        // yield to UI
        setTimeout(() => simStep(remaining - 1), 0);
      } else {
        simStep(remaining - 1);
      }
    };

    function finish() {
      window.BBGM_STATE.setSaveBlocked(false);
      window.BBGM_STATE.saveNow();
      U.hideProgress();
      document.getElementById('btnAdvance').disabled = false;
      refresh();
    }

    function finishWithError(e) {
      console.error('Sim halted:', e);
      window.BBGM_STATE.setSaveBlocked(false);
      window.BBGM_STATE.saveNow();
      U.hideProgress();
      document.getElementById('btnAdvance').disabled = false;
      refresh();
      U.showModal({
        title: 'Simulation Error',
        body: e.message + '\n\nThe sim has been halted. ' +
              'Open the browser console for details, or run ' +
              'BBGM_MAIN.validateCurrentSave() to inspect state.',
        actions: [{ label: 'OK', kind: 'primary', onClick: () => true }],
      });
    }

    simStep(numDays);
  }

  // ---- Rival GM pitches (0.37.0, rebuilt 0.49.1) --------------------------
  // The original only wrote when a user starter graded under 46 OVR — a
  // well-built club never heard from a rival GM at all (user report).
  // Three doors now, all on the Trade Finder's availability math so the
  // pitch is always genuine:
  //  - need:     a real hole (the classic "you're looking for help")
  //  - upgrade:  no holes, so a club pitches its available player at the
  //    weakest chair in the lineup/rotation — only if he out-grades the
  //    incumbent
  //  - deadline: July — sellers shop whoever's on the block, fit be damned
  // maybeRivalPitch rolls the dice (10-day cooldown, then ~5%/day);
  // sendRivalPitch writes the letter. Split so tests can skip the dice.
  function maybeRivalPitch(state, today) {
    if (!window.BBGM_TRADES.tradesAllowed(state) || state.postseason) return null;
    const last = state.meta.lastRivalPitch;
    const daysSince = last ? D.diffDays(D.fromYMD(last.year, last.month, last.day), today) : 99;
    if (daysSince < 10 || Math.random() >= 0.05) return null;
    return sendRivalPitch(state, today);
  }

  function sendRivalPitch(state, today) {
    const TR = window.BBGM_TRADES;
    const R = window.BBGM_ROSTER;
    const players = state.players;
    const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
    if (!ut) return null;

    // Incumbent grade per position: lineup starters plus the back of the
    // rotation (4th starter, same slot teamNeeds reads).
    const incumbent = {};
    for (const spot of ut.lineupRH || []) {
      const p = players[spot.playerId];
      if (p && spot.position !== 'DH') incumbent[spot.position] = R.overall(p);
    }
    const rot = (ut.rotation || []).map((id) => players[id]).filter(Boolean)
      .map((p) => R.overall(p)).sort((a, b) => b - a);
    if (rot.length) incumbent.SP = rot[Math.min(3, rot.length - 1)];

    const needs = TR.teamNeeds(ut, players);
    const july = today.month === 7 && !state.meta.offseasonPhase;

    let pos = null, mode = null;
    if (needs.length) {
      pos = needs[Math.floor(Math.random() * needs.length)];
      mode = 'need';
    } else if (july && Math.random() < 0.5) {
      const all = Object.keys(incumbent);
      pos = all[Math.floor(Math.random() * all.length)];
      mode = 'deadline';
    } else {
      for (const k in incumbent) if (pos === null || incumbent[k] < incumbent[pos]) pos = k;
      mode = 'upgrade';
    }
    if (!pos) return null;

    let avail = TR.findAvailable(state, pos).slice(0, 10);
    if (mode !== 'need') {
      // An unsolicited pitch has to actually beat what's on the field.
      const bar = (incumbent[pos] || 0) + 2;
      avail = avail.filter((a) => R.overall(players[a.playerId]) >= bar);
    }
    if (!avail.length) return null;
    const pick = avail[Math.floor(Math.random() * avail.length)];
    const p = players[pick.playerId];
    const t = state.league.teams.find((x) => x.id === pick.teamId);
    const shopLine = pick.label === 'shopping him' ? 'frankly, we\'re shopping him'
      : pick.label === 'open to moving him' ? 'we\'re open to moving him'
      : 'we\'ll listen on him';
    const opener = mode === 'need'
      ? `Word is you're looking for ${pos} help.`
      : mode === 'deadline'
        ? 'Deadline\'s coming and we\'re open for business.'
        : `No knock on what you're running out at ${pos} — we just think this makes you better.`;
    state.meta.lastRivalPitch = { ...today };
    window.BBGM_INBOX.push(state, {
      from: t.gmName ? `${t.gmName} (${t.abbr} GM)` : `${t.abbr} Front Office`,
      subject: `Interested in ${p.name}?`,
      about: p.id,
      body: `${opener} We'd move ${p.name} ` +
            `(${pos}, ${p.age}, $${((p.contract && p.contract.annualSalary) || 0).toFixed(1)}M) ` +
            `for the right return — ${shopLine}. Call us.`,
      action: { type: 'trade', teamId: t.id, playerId: p.id },
    });
    return { mode, pos, playerId: p.id, teamId: t.id };
  }

  function simOneDay(state) {
    const today = state.meta.currentDate;
    // Birthday aging (0.66.2, pools included 0.68.0): players AND pool
    // prospects turn a year older ON the birthday, not en masse at the
    // rollover. Catch-up sync, so any calendar jump self-heals the next
    // simulated day.
    window.BBGM_PROGRESSION.birthdayTickAll(state, today);
    // Scout's Book first looks (0.69.0): a young player who entered the
    // org without a book page (drafted, traded for, claimed, signed) gets
    // his opening read. Idempotent — only players with NO book stamp.
    if (window.BBGM_SCOUT.scoutBookFirstLooks) window.BBGM_SCOUT.scoutBookFirstLooks(state);
    // Mail stop (0.63.0): snapshot the inbox so any letter written
    // during this day can halt a sim run (Menu → Simulation Stops →
    // New mail). Newest-id check catches the cap-pruned edge where a
    // letter arrives but the box length doesn't grow.
    const mailBefore = (state.inbox || []).length;
    const mailTopBefore = state.inbox && state.inbox[0] ? state.inbox[0].id : null;

    // One-shot latches for the day's league ticks (W3, 0.68.1). A mid-day
    // sim error leaves the date unadvanced, so the next Advance Day
    // re-runs this SAME day — games and injuries already carry their own
    // idempotence flags (played / injProcessed), but the league ticks
    // below did not, so a retry double-fired AI signings, AI trades,
    // waiver movement, and the day's news digest.
    const dayKey = `${today.year}-${today.month}-${today.day}`;
    if (!state.meta.dayTicks || state.meta.dayTicks.day !== dayKey) {
      state.meta.dayTicks = { day: dayKey };
    }
    const dayTicks = state.meta.dayTicks;

    // Postseason days (bible 3.4): October plays on the calendar. Series
    // results land in the news; the champion modal fires from simDays.
    if (state.postseason && state.postseason.phase === 'active') {
      const psr = window.BBGM_OFFSEASON.simPostseasonDay(state, today);
      if (!state.news) state.news = [];
      for (const s of psr.completed) {
        const w = state.league.teams.find((t) => t.id === s.winnerId);
        const l = state.league.teams.find((t) => t.id === s.loserId);
        const score = s.hw >= s.lw ? `${s.hw}-${s.lw}` : `${s.lw}-${s.hw}`;
        const label = s.tag === 'ws' ? 'the World Series'
          : s.tag.endsWith('lcs') ? `the ${U.leagueName(s.league)} League Championship Series`
          : s.tag.includes('ds') ? 'their Division Series'
          : 'their Wild Card series';
        state.news.push({
          date: { ...today },
          body: s.tag === 'ws'
            ? `<strong>${w.name}</strong> win ${label}, defeating the ${l.name} ${score}!`
            : `<strong>${w.abbr}</strong> take ${label} over ${l.abbr}, ${score}.`,
        });
        // The Ledger's World Series Special (0.73.0): the wrap edition
        // prints the morning after the final out.
        if (s.tag === 'ws') {
          const wsEd = window.BBGM_PAPER.composeSpecial(state, 'endseason', {
            championId: s.winnerId,
            seriesLine: `${score} over the ${l.name}.`,
          });
          window.BBGM_PAPER.storeSpecial(state, wsEd);
          if (window.BBGM_STATE.simStops(state).weeklyPaper) {
            queueHalt({
              title: 'The World Series Special is out',
              body: `"${wsEd.headline}" — The NABL Ledger.`,
              actions: [{ label: 'Read the Paper', kind: 'primary', onClick: () => {
                setTimeout(() => window.BBGM_PAPER.show(window.BBGM_STATE.get(), wsEd), 50);
                return true;
              }}],
            });
          }
        }
      }
    }

    // All-Star Game (bible 19.4): fires on the schedule's mid-July break
    // date. Pure exhibition — no season stats, standings, or fatigue.
    if (window.BBGM_AWARDS.allStarPending(state, today)) {
      const as = window.BBGM_AWARDS.runAllStar(state);
      if (!state.news) state.news = [];
      const winName = U.leagueName(as.winner);
      const loseName = U.leagueName(as.winner === 'east' ? 'west' : 'east');
      const score = `${Math.max(as.eastRuns, as.westRuns)}-${Math.min(as.eastRuns, as.westRuns)}`;
      state.news.push({
        date: { ...today },
        body: `<strong>⭐ ${winName} League wins the All-Star Game ${score}.</strong> ` +
              `${as.mvp.name} takes home All-Star MVP honors.`,
      });
      const userTeamId = state.meta.userTeamId;
      const mine = [];
      for (const lg of ['east', 'west']) {
        const r = as.rosters[lg];
        for (const sel of r.starters.concat(r.pitchers, r.bench)) {
          if (sel.teamId === userTeamId) mine.push(sel.name);
        }
      }
      if (mine.length) {
        state.news.push({
          date: { ...today },
          body: `<strong>${mine.length} of your players made the All-Star team:</strong> ${mine.join(', ')}.`,
        });
      }
      // The Ledger's All-Star Special (0.73.0): the break-week edition
      // prints the moment the exhibition ends.
      const asEd = window.BBGM_PAPER.composeSpecial(state, 'midseason', {
        asgLine: `${winName} League takes it ${score} over the ${loseName} League; ` +
                 `${as.mvp.name} is your All-Star MVP.`,
      });
      window.BBGM_PAPER.storeSpecial(state, asEd);
      if (window.BBGM_STATE.simStops(state).weeklyPaper) {
        queueHalt({
          title: 'The All-Star Special is out',
          body: `"${asEd.headline}" — The NABL Ledger.`,
          actions: [{ label: 'Read the Paper', kind: 'primary', onClick: () => {
            setTimeout(() => window.BBGM_PAPER.show(window.BBGM_STATE.get(), asEd), 50);
            return true;
          }}],
        });
      }
    }

    // Retry catch-up (0.45.0): a mid-day error used to leave games simmed
    // but their injuries unprocessed — on resume the !g.played filter
    // excluded them and the injuries silently vanished (player played on
    // hurt). Injuries now apply per game the moment it's simmed, each game
    // stamped injProcessed, and any played-but-unstamped game from an
    // interrupted run is picked up here first.
    for (const g of state.league.schedule.games) {
      if (g.played && !g.injProcessed && D.eq(g.date, today)) {
        applyInjuriesFromGames(state, today, [g]);
        g.injProcessed = true;
      }
    }
    const games = state.league.schedule.games.filter((g) => !g.played && D.eq(g.date, today));
    for (const g of games) {
      try {
        // Rotation bookkeeping (gamesPlayedByTeam) is handled inside
        // simulateGame — the engine owns it.
        window.BBGM_SIM.simulateGame(state, g);
      } catch (e) {
        // Surface the failure with full context. Don't silently swallow.
        const home = state.league.teams.find((t) => t.id === g.homeId);
        const away = state.league.teams.find((t) => t.id === g.awayId);
        const ctx =
          `date=${D.format(today, 'iso')}, gameId=${g.gameId}, ` +
          `${away ? away.abbr : g.awayId}@${home ? home.abbr : g.homeId}`;
        console.error(`simulateGame failed (${ctx}):`, e);
        // Halt the sim run rather than continuing through a broken schedule.
        throw new Error(`simOneDay halted: ${ctx} — ${e.message}`);
      }
      // Injuries land immediately (IL move, cover call-up, news) so an
      // error later in the day can never orphan them.
      applyInjuriesFromGames(state, today, [g]);
      g.injProcessed = true;
    }
    // Tick recovery on every injured player, return them when the clock
    // runs out (and demote whoever's filling their slot).
    advanceInjuryRecovery(state, today);
    // Position-player fatigue (bible 10.8): players who didn't appear today
    // recover; rest-recommended notifications fire for user-team starters
    // who hit the very-high threshold. Pass ALL of today's played games —
    // on a retry the just-simmed `games` list omits games that completed
    // before the interruption, and their players must not double-recover.
    advanceFatigueRecovery(state,
      state.league.schedule.games.filter((g) => g.played && D.eq(g.date, today)));
    surfaceFatigueRestNotifications(state, today);

    const stops = window.BBGM_STATE.simStops(state);

    // In-season development ticks + merit-based roster moves (0.38.0).
    devTickAndMoves(state, today, stops);

    // AI mid-season FA sweep (0.50.0): clubs scoop stranded pool talent
    // a few times a month — a star free agent no longer sits all year.
    if (!dayTicks.fa) {
      dayTicks.fa = true;
      window.BBGM_FA.aiMidSeasonTick(state, today);
    }

    // AI trade activity (bible 15.7): AI-AI deals and occasional
    // unsolicited offers to the user, up to the July 31 deadline.
    // A NEW offer to the user is a sim-stop event when the toggle is on.
    const offersBefore = (state.pendingTradeOffers || []).length;
    if (!dayTicks.trades) {
      dayTicks.trades = true;
      window.BBGM_TRADES.aiTradeTick(state, today);
    }
    if (stops.tradeOffer && (state.pendingTradeOffers || []).length > offersBefore) {
      const offer = state.pendingTradeOffers[state.pendingTradeOffers.length - 1];
      const from = state.league.teams.find((t) => t.id === offer.fromTeamId);
      queueHalt({
        title: 'Trade Offer Received',
        body: `${from ? from.name : 'A rival club'} sent your front office a trade proposal. ` +
              `Offers expire after 7 days.`,
        actions: [{ label: 'Review Offer', kind: 'primary', onClick: () => {
          navigate('gm', { tab: 'trades' });
          return true;
        }}],
      });
    }

    // Waiver wire (0.22.0): AI clubs occasionally DFA a squeezed-out vet,
    // and entries that have sat their 2 days resolve — worst record
    // claims first, unclaimed players clear to free agency.
    let wvEvents = [];
    if (!dayTicks.waivers) {
      dayTicks.waivers = true;
      wvEvents = window.BBGM_WAIVERS.dailyTick(state, today);
    }
    if (wvEvents.length && !state.news) state.news = [];
    for (const ev of wvEvents) {
      const p = state.players[ev.playerId];
      const from = state.league.teams.find((t) => t.id === ev.fromTeamId);
      if (!p) continue;
      if (ev.kind === 'waived') {
        state.news.push({ date: { ...today },
          body: `${from ? from.abbr : '?'} designate <strong>${p.name}</strong> (${p.primaryPosition}) ` +
                `for assignment — on waivers for 2 days.` });
        if (stops.waiverWire && ev.ovr >= 48) {
          queueHalt({
            title: 'Waiver Wire',
            body: `${from ? from.name : 'A rival club'} just waived ${p.name} ` +
                  `(${p.primaryPosition}, ${U.gradeFor(ev.ovr)} OVR). Worst record claims first — ` +
                  `you have 2 days to put in a claim.`,
            actions: [{ label: 'View the Wire', kind: 'primary', onClick: () => {
              navigate('gm', { tab: 'waivers' });
              return true;
            }}],
          });
        }
      } else if (ev.kind === 'claimed') {
        const by = state.league.teams.find((t) => t.id === ev.byTeamId);
        const demoted = ev.demotedId ? state.players[ev.demotedId] : null;
        state.news.push({ date: { ...today },
          body: `<strong>${by ? by.abbr : '?'}</strong> claim <strong>${p.name}</strong> off waivers` +
                (from ? ` from ${from.abbr}` : '') + '.' });
        if (ev.userWon) {
          queueHalt({
            title: 'Claim Awarded',
            body: `${p.name} is yours — your claim had priority. He takes on his existing contract` +
                  (demoted ? `; ${demoted.name} was optioned to ${demoted.rosterStatus} to make room.` : '.'),
          });
        } else if (ev.userLost) {
          state.news.push({ date: { ...today },
            body: `You lost the claim on <strong>${p.name}</strong> to ${by ? by.name : 'a rival'} — ` +
                  `the worse record claims first.` });
        }
      } else if (ev.kind === 'cleared') {
        state.news.push({ date: { ...today },
          body: `<strong>${p.name}</strong> clears waivers and is a free agent.` });
      }
    }

    // Trade-deadline heads-up (0.21.0): one stop per season, three days
    // out, so a deadline never slides past mid-sim.
    if (stops.deadline && today.month === 7 && today.day === 28 &&
        state.meta.deadlineNoticeYear !== today.year && !state.postseason) {
      state.meta.deadlineNoticeYear = today.year;
      // Owner's deadline stance (0.37.0): buy or sell, in writing.
      {
        const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
        const pct = ut.seasonRecord.w / Math.max(1, ut.seasonRecord.w + ut.seasonRecord.l);
        window.BBGM_INBOX.push(state, {
          from: `${ut.ownerPerson || ut.ownerName} (Owner)`,
          subject: 'The deadline is Thursday',
          body: pct >= 0.54
            ? 'We\'re in this. If a piece puts us over the top, you have my blessing to move prospects — within reason.'
            : pct >= 0.47
              ? 'We\'re on the fence. I won\'t tell you which way to jump, but don\'t stand still — pick a direction.'
              : 'Let\'s be honest about where we are. Move the veterans, stock the farm, and let\'s build toward next year.',
          action: { type: 'navigate', tab: 'gm', opts: { tab: 'trades' } },
        });
      }
      queueHalt({
        title: 'Trade Deadline — 3 Days Out',
        body: 'The July 31 trade deadline is three days away. After that, rosters are locked into October — last chance to buy or sell.',
        actions: [{ label: 'Open Trade Center', kind: 'primary', onClick: () => {
          navigate('gm', { tab: 'trades' });
          return true;
        }}],
      });
    }

    // International class post (bible 14.1, v2.15.0): the next January's
    // class posts here once last winter's window is done — in practice
    // the first simmed day of each season (and day one of a new save).
    const intlClass = window.BBGM_INTL.ensureClass(state, today);
    if (intlClass) {
      if (!state.news) state.news = [];
      state.news.push({
        date: { ...today },
        body: `<strong>The ${intlClass.year} international class is posted.</strong> ` +
              `~100 prospects sign January 15 — scout the pool and your bonus budget in the Draft Hub.`,
        go: { type: 'nav', tab: 'draft', opts: { tab: 'intl' } },
      });
      window.BBGM_INBOX.push(state, {
        from: 'International Scouting',
        subject: `${intlClass.year} int'l board is up`,
        body: 'The class is posted — roughly a hundred names, signing day January 15. ' +
              'We\'ve filed first reads on the top of the board; say the word and we\'ll send targeted looks at anyone unscouted.',
        action: { type: 'navigate', tab: 'draft', opts: { tab: 'intl' } },
      });
    }

    // Head scout's season letter (0.47.0): once per class — he proposes a
    // winter focus region; the GM answers from the intl hub's scout card.
    // Fires for rollover-generated classes (first simmed day of the new
    // season) and the season-1 fallback alike.
    if (state.intl && state.intl.phase === 'scouting' && !state.intl.scoutLetterSent) {
      state.intl.scoutLetterSent = true;
      const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
      const sc = window.BBGM_STAFF.scoutFor ? window.BBGM_STAFF.scoutFor(state, ut) : null;
      const regions = window.BBGM_INTL.regionStrengths(state.intl);
      const r1 = regions[0], r2 = regions[1];
      window.BBGM_INBOX.push(state, {
        from: sc ? `${sc.name} (Head Scout)` : 'International Scouting',
        subject: 'Where do you want me this winter?',
        body: `Early looks at the ${state.intl.year} class: the talent is concentrated in ` +
              `${r1.label} — ${r1.top30} of my top 30 — ` +
              (r2 && r2.top30 ? `with ${r2.label} close behind (${r2.top30}). ` : '. ') +
              'Give me a region and I\'ll live there until signing day; my reads on those kids will be a lot sharper. ' +
              'Set my focus from the international hub whenever you\'ve decided.',
        action: { type: 'navigate', tab: 'draft', opts: { tab: 'intl' } },
      });
    }

    // The scout's hunches (0.52.0, shortlist 1.1.0): over the winter the
    // head scout writes in about the deep-pool kids he likes — one kid
    // per letter, a few letters a class, never the same name twice. A
    // sharper scout carries more names in his notebook. Funding a trip
    // is one tap on the letter (free allowance first, then pool money).
    if (state.intl && state.intl.phase === 'scouting' &&
        (today.month === 12 || today.month <= 5) && Math.random() < 0.025) {
      const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
      const sc = window.BBGM_STAFF.scoutFor ? window.BBGM_STAFF.scoutFor(state, ut) : null;
      const hunchMax = sc && sc.reputation >= 7 ? 3 : 2;
      // Old saves carried a boolean hunchSent — honor it as one letter.
      const sent = state.intl.hunchCount != null ? state.intl.hunchCount
        : (state.intl.hunchSent ? 1 : 0);
      if (sent < hunchMax) {
        const hunch = window.BBGM_INTL.pickHunch(state);
        if (hunch) {
          state.intl.hunchCount = sent + 1;
          if (!state.intl.hunchIds) state.intl.hunchIds = [];
          state.intl.hunchIds.push(hunch.p.id);
          const p = hunch.p;
          const region = window.BBGM_INTL.regionLabel(window.BBGM_INTL.regionOf(p.origin));
          const opener = sent === 0
            ? `Kid sitting at #${hunch.rank} on the board — ${p.name}, ${p.age}, out of ${region}. `
            : `Another one from the notebook: #${hunch.rank}, ${p.name}, ${p.age}, out of ${region}. `;
          window.BBGM_INBOX.push(state, {
            from: sc ? `${sc.name} (Head Scout)` : 'International Scouting',
            subject: `A flyer on ${p.name}`,
            body: opener +
                  `Something about him I can't put on the card from one viewing, and nobody else is on him. ` +
                  `Give me the trip and I'll get you a real read. Might be something, might be nothing.`,
            action: { type: 'scoutHunch', prospectId: p.id },
          });
        }
      }
    }

    // Amateur draft class (bible 13.3): generated May 1, scouted through
    // June 30 in the Draft Hub.
    const draftClass = window.BBGM_DRAFT.ensureClass(state, today);
    if (draftClass) {
      if (!state.news) state.news = [];
      const flavor = draftClass.strength >= 1 ? 'Scouts are calling it one of the deepest classes in years.'
        : draftClass.strength <= -1 ? 'Scouts consider it a thin class at the top.'
        : 'Scouts grade it an average class.';
      state.news.push({
        date: { ...today },
        body: `<strong>The ${draftClass.year} draft class rankings are out.</strong> ${flavor} ` +
              `Work the board in the Draft Hub before the June 30 draft.`,
        go: { type: 'nav', tab: 'draft', opts: { tab: 'board' } },
      });
      window.BBGM_INBOX.push(state, {
        from: 'Amateur Scouting',
        subject: `${draftClass.year} draft board is live`,
        body: `${flavor} The full board is in the Draft Hub. Give us thirty names to follow — ` +
              `every week a kid spends on your board, our book on him gets thicker. The earlier ` +
              `you point us, the better the read on draft day.`,
        action: { type: 'navigate', tab: 'draft', opts: { tab: 'board' } },
      });
    }

    // The scout's conviction letter (0.65.0): with a month of board work
    // behind him and draft day four weeks out, the head scout writes about
    // the boarded kids he believes in — or, if the board is still empty,
    // asks for names. Once per class either way.
    if (state.draft && state.draft.phase === 'preview' &&
        state.draft.year === today.year && !state.draft.convictionSent &&
        today.month === 6 && today.day <= 7) {
      state.draft.convictionSent = true;
      const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
      const sc = window.BBGM_STAFF.scoutFor ? window.BBGM_STAFF.scoutFor(state, ut) : null;
      const from = sc ? `${sc.name} (Head Scout)` : 'Amateur Scouting';
      const conv = window.BBGM_SCOUT.draftConvictions(state);
      if (conv.length) {
        const lines = conv.map((c) => {
          const p = c.p;
          const stance = c.rank > 15
            ? `the room has him #${c.rank} and the room is wrong`
            : `the industry sees it too (#${c.rank}), but our book runs deeper`;
          return `${p.name} (${p.primaryPosition}, ${p.age}, ${p.school}) — ${stance}.`;
        });
        window.BBGM_INBOX.push(state, {
          from,
          subject: 'Where I\'d pound the table',
          body: `Four weeks out, and the board work is paying off. If you're asking where my conviction is: ` +
                lines.join(' ') + ' The full book on every boarded kid is in the Draft Hub.',
          action: { type: 'navigate', tab: 'draft', opts: { tab: 'targets' } },
        });
      } else {
        window.BBGM_INBOX.push(state, {
          from,
          subject: 'Give me names',
          body: `Draft day is four weeks out and your board is empty — my guys are watching the same ` +
                `broadcasts as everyone else. Put names on the board and we'll start building real books ` +
                `on them. Thirty spots; every week counts.`,
          action: { type: 'navigate', tab: 'draft', opts: { tab: 'board' } },
        });
      }
    }

    // Can't be denied (0.66.0): the day a kid in the user's system is
    // both this young and this good, the coach says what the whole org
    // is thinking. Keyed on VISIBLE ability, not any hidden flag — a
    // fast-developing non-unicorn can absolutely earn this letter.
    // Once per player, ever.
    {
      const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
      const phenom = (ut.minors || []).map((id) => state.players[id])
        .find((p) => p && p.age <= 21 && !(p.hidden && p.hidden.deniedNoted) &&
          window.BBGM_ROSTER.overall(p) >= 55 && window.BBGM_INJURIES.isAvailable(p));
      if (phenom) {
        if (!phenom.hidden) phenom.hidden = {};
        phenom.hidden.deniedNoted = true;
        const coachId = phenom.isPitcher ? ut.pitchingCoachId : ut.hittingCoachId;
        const coach = coachId && state.staff && state.staff.coaches[coachId];
        window.BBGM_INBOX.push(state, {
          from: coach ? `${coach.name} (${phenom.isPitcher ? 'Pitching' : 'Hitting'} Coach)` : 'Player Development',
          subject: `${phenom.name} can't be denied`,
          about: phenom.id,
          body: `I've run out of things to teach ${phenom.name}. He's ${phenom.age}, he's the best ` +
                `player on the field every night, and the level he's at has nothing left for him. ` +
                `I know the book says bring him slow. Throw the book out — some kids only come ` +
                `along once. He's ready for whatever you'll give him.`,
        });
      }
    }

    // The indie radar, user side (0.67.0): a few times a month the head
    // scout flags the best unsigned kid with zero service time — the
    // undrafted college bat playing indie ball. Once per player, ever;
    // the AI's own stash lane (freeagency.js) is racing you to him.
    if (today.day === 3 || today.day === 13 || today.day === 23) {
      const R = window.BBGM_ROSTER;
      const find = (state.freeAgents || []).map((id) => state.players[id])
        .filter((p) => p && !p.retired && p.status === 'FA' && p.age <= 27 &&
          !(p.hidden && p.hidden.indieNoted) &&
          window.BBGM_FA.neverPlayedMLB(p) &&
          R.overall(p) >= 48)
        .sort((a, b) => R.overall(b) - R.overall(a))[0];
      if (find) {
        if (!find.hidden) find.hidden = {};
        find.hidden.indieNoted = true;
        const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
        const sc = window.BBGM_STAFF.scoutFor ? window.BBGM_STAFF.scoutFor(state, ut) : null;
        const lg = find.playsIn ? `the ${find.playsIn}` : 'independent ball';
        window.BBGM_INBOX.push(state, {
          from: sc ? `${sc.name} (Head Scout)` : 'Scouting',
          subject: `Unsigned kid worth a look: ${find.name}`,
          about: find.id,
          body: `My guys keep coming back from ${lg} talking about ${find.name} ` +
                `(${find.primaryPosition}, ${find.age}). Everybody passed on him in June and he's ` +
                `playing like it was everybody's mistake. No service time, no leverage — he'd take ` +
                `a minor-league deal today and cost us nothing but a roster card. Kids like this ` +
                `don't stay secrets; if we like him, we should move.`,
        });
      }
    }

    maybeRivalPitch(state, today);

    // The NABL Ledger (0.73.0): the Monday edition composes from the
    // week's box scores; the preseason special prints with the first
    // April sim day. Publishing is silent when the stop is off — the
    // newsstand in the Menu always carries the latest edition.
    if (!dayTicks.paper) {
      dayTicks.paper = true;
      const edition = window.BBGM_PAPER.dailyTick(state, today);
      if (edition && stops.weeklyPaper) {
        queueHalt({
          title: edition.kind === 'preseason' ? 'The Preseason Special is out' : 'The Monday paper is out',
          body: `"${edition.headline}" — The NABL Ledger.`,
          actions: [{ label: 'Read the Paper', kind: 'primary', onClick: () => {
            setTimeout(() => window.BBGM_PAPER.show(window.BBGM_STATE.get(), edition), 50);
            return true;
          }}],
        });
      }
    }

    // Generate news for any noteworthy results. Latched (W3): the digest
    // pushes headlines, so a same-day retry would double every story.
    if (!dayTicks.news) {
      dayTicks.news = true;
      generateDailyNews(state, today, games);
    }

    // AB-by-AB log retention guard (bible 8.7.1). Storage moved to
    // IndexedDB in 0.6.0 so quota is no longer the forcing constraint,
    // but full-season logs for every game measured ~6.6MB — still worth
    // pruning for save/export size and load time. Policy: keep AB logs
    // all season for the user's games, a rolling 14-day window for AI games.
    // Box scores and line scores are kept all season for every game, so
    // historical Game Detail views still render complete box scores; only
    // the at-bat narrative is pruned (the UI shows a "not retained" note).
    pruneOldGameLogs(state, today);

    // Mail stop (0.63.0): a letter landed today and the user asked the
    // world to wait for his mail.
    const mailStops = window.BBGM_STATE.simStops(state);
    if (mailStops.inboxMail && state.inbox && state.inbox.length &&
        (state.inbox.length > mailBefore ||
         (state.inbox[0] && state.inbox[0].id !== mailTopBefore))) {
      const newest = state.inbox[0];
      const extra = state.inbox.filter((mm) => !mm.read).length - 1;
      queueHalt({
        title: 'You Have Mail',
        body: `"${newest.subject}" — ${newest.from}.` +
              (extra > 0 ? ` (${extra} more unread.)` : ''),
        actions: [{ label: 'Open the Inbox', kind: 'primary', onClick: () => {
          setTimeout(() => showInbox(), 0);
          return true;
        }}],
      });
    }

    // Advance
    state.meta.currentDate = D.addDays(today, 1);
  }

  // ---- In-season development + merit moves (0.38.0) ------------------------
  // Monthly tick (1st of May–Sep): every unretired player takes a small
  // development step along his archetype curve — ~7% of the annual rates
  // per tick, with the offseason pass scaled to 65% so the yearly total is
  // unchanged. The visible difference: a breakout farmhand improves DURING
  // the season, and an aging vet visibly slips. Weekly, orgs act on it —
  // ROSTER.midSeasonMoves promotes the farmhands who've earned it.
  function devTickAndMoves(state, today, stops) {
    if (state.meta && state.meta.offseasonPhase) return;
    const R = window.BBGM_ROSTER;
    // Idempotence (0.45.0): the monthly block is NOT re-runnable —
    // inSeasonTick moves ratings and monthlyLine ADDS a month of stats on
    // every call. An error later in the day used to re-run the 1st on
    // retry: double development league-wide plus a duplicate month of
    // minors/flavor numbers. Stamp the month before running (at-most-once:
    // a missed 0.07-frac tick is noise, a doubled one isn't).
    const monthKey = today.year * 12 + today.month;
    const tickDay = today.day === 1 && today.month >= 5 && today.month <= 9 &&
      state.meta.lastDevTickMonth !== monthKey;
    if (tickDay) {
      state.meta.lastDevTickMonth = monthKey;
      // Flavor-league assignments refresh first (0.41.0) so a newly
      // released or undrafted FA catches on somewhere before the lines
      // are written.
      if (window.BBGM_FLAVOR) window.BBGM_FLAVOR.ensureAssignments(state, today.year);
      // Level-relative grading (v2.11.0): measure each level's actual
      // average talent once per tick; every farm line grades against it.
      const anchors = window.BBGM_MINORS.dynamicAnchors(state.players);
      for (const id in state.players) {
        const p = state.players[id];
        if (!p || p.retired || p.status === 'retired') continue;
        window.BBGM_PROGRESSION.inSeasonTick(p, today.year, 0.07);
        // Monthly stat lines (0.41.0): farmhands and flavor-league FAs
        // post a month of numbers on the 1st — immersion only, no sim.
        if (p.status === 'minors') {
          window.BBGM_MINORS.monthlyLine(p, today.year, { anchors });
        } else if (p.status === 'FA' && p.playsIn && window.BBGM_FLAVOR) {
          window.BBGM_MINORS.monthlyLine(p, today.year, window.BBGM_FLAVOR.lineOpts(p) || {});
        }
      }
      monthlyDevDigest(state, today);
      // Coach-project midpoint report (0.48.0): on July 1 each coach with
      // an approved project writes an honest progress note.
      if (today.month === 7) {
        const ut = state.league.teams.find((t) => t.id === state.meta.userTeamId);
        for (const id of [...(ut.roster || []), ...(ut.minors || [])]) {
          const p = state.players[id];
          if (!p || !p.devProject || p.devProject.year !== today.year) continue;
          const dv = p.devProject;
          const coach = state.staff && state.staff.coaches[dv.coachId];
          let delta = 0, n = 0;
          for (const k of dv.attrs) {
            if (dv.startVals[k] != null && p.ratings[k] != null) {
              delta += p.ratings[k] - dv.startVals[k];
              n++;
            }
          }
          const d = n ? Math.round((delta / n) * 10) / 10 : 0;
          window.BBGM_INBOX.push(state, {
            from: coach ? `${coach.name} (${coach.role === 'pitching' ? 'Pitching' : 'Hitting'} Coach)` : 'Player Development',
            subject: `Midseason check-in: ${p.name}`,
            about: p.id,
            body: d >= 1.5
              ? `The project is working — ${p.name} is up ${d} grades where I teach since spring. The second half is where it sticks.`
              : d > 0
                ? `${p.name} is moving, slowly — up ${d} so far. I'm not worried yet; the jump usually shows late.`
                : `Honest report: ${p.name} hasn't budged yet. We're reworking his routine over the break.`,
          });
        }
      }
    }

    // Pre-move Pipeline ranks for the news ticker — the promoted player
    // graduates off the list the moment he's active, so capture ranks
    // before the moves run. Only bother on days moves can actually fire.
    const moveDay = [1, 8, 15, 22, 29].includes(today.day) &&
      ((today.month === 4 && today.day >= 15) || (today.month >= 5 && today.month <= 8));
    let rankOf = null;
    if (moveDay) {
      rankOf = {};
      window.BBGM_SCOUT.prospectRankings(state).forEach((e, i) => { rankOf[e.id] = i + 1; });
    }

    const events = R.midSeasonMoves(state, today, { userAuto: !stops.promotion });
    if (!events.length) return;
    if (!state.news) state.news = [];
    const userId = state.meta.userTeamId;
    for (const ev of events) {
      const up = state.players[ev.upId];
      const down = ev.downId ? state.players[ev.downId] : null;
      const team = state.league.teams.find((t) => t.id === ev.teamId);
      if (!up || !team) continue;

      if (ev.type === 'suggestion') {
        // User club with the promotion stop ON: notify, don't act. At most
        // one halt per player per season, or a hot farmhand nags weekly.
        if (!state.meta.promoHalts || state.meta.promoHalts.year !== today.year) {
          state.meta.promoHalts = { year: today.year, ids: [] };
        }
        if (state.meta.promoHalts.ids.includes(up.id)) continue;
        state.meta.promoHalts.ids.push(up.id);
        // The manager's voice (0.48.0): the push for the kid comes from
        // the skipper by name, not an anonymous department.
        const promoMgr = window.BBGM_STAFF.managerFor(state, team);
        window.BBGM_INBOX.push(state, {
          from: promoMgr ? `${promoMgr.name} (Manager)` : 'Player Development',
          subject: `${up.name} is forcing the issue`,
          about: up.id,
          body: promoMgr
            ? `The kid's outplaying ${down ? down.name : 'the back of my roster'}. ` +
              `${up.name} (${up.primaryPosition}, ${up.rosterStatus}) has nothing left to prove down there — ` +
              `I want him in my lineup. Make the call and I'll find him the at-bats.`
            : `${up.name} (${up.primaryPosition}, ${up.rosterStatus}) has nothing left to prove down here — ` +
              `our staff grades him ahead of ${down ? down.name : 'the back of your roster'} right now. ` +
              `He's ready for the call whenever you are.`,
          action: { type: 'navigate', tab: 'team', opts: { tab: 'minors' } },
        });
        queueHalt({
          title: 'Promotion Push',
          body: `${up.name} (${up.primaryPosition}, ${up.rosterStatus}) is outplaying ` +
                `${down ? down.name : 'a big-league roster spot'} — player development says he's ready now.`,
          actions: [{ label: 'View Minors', kind: 'primary', onClick: () => {
            navigate('team', { tab: 'minors' });
            return true;
          }}],
        });
      } else if (ev.type === 'swap') {
        if (ev.teamId === userId) {
          state.news.push({ date: { ...today },
            body: `<strong>Front office move:</strong> ${up.name} (${up.primaryPosition}) earns the call-up` +
                  (down ? `; ${down.name} optioned to ${down.rosterStatus}.` : '.'),
            go: { type: 'player', id: up.id } });
        } else {
          const rank = rankOf ? rankOf[up.id] : null;
          if (rank) {
            state.news.push({ date: { ...today },
              body: `${team.abbr} call up <strong>#${rank} prospect ${up.name}</strong> (${up.primaryPosition})` +
                    (down ? `, optioning ${down.name}.` : '.'),
              go: { type: 'player', id: up.id } });
          }
        }
      } else if (ev.type === 'level' && ev.teamId === userId) {
        state.news.push({ date: { ...today },
          body: `${up.name} (${up.primaryPosition}) promoted to <strong>${ev.to}</strong> — ` +
                `he'd outgrown ${ev.from}.`,
          go: { type: 'player', id: up.id } });
      }
    }
  }

  // Monthly development digest (0.38.0): on the 1st, right after the dev
  // tick, the minor-league managers and scouts write in about who in the
  // org is moving. Compares each player's overall to last month's
  // snapshot; the May 1 tick seeds the baseline (no letter — nothing to
  // compare against yet).
  function monthlyDevDigest(state, today) {
    const R = window.BBGM_ROSTER;
    const team = state.league.teams.find((t) => t.id === state.meta.userTeamId);
    if (!team) return;
    const ids = (team.roster || []).concat(team.minors || [], team.il || []);
    const snap = {};
    for (const id of ids) {
      const p = state.players[id];
      if (p) snap[id] = Math.round(R.overall(p) * 10) / 10;
    }
    const prev = state.meta.devSnap;
    state.meta.devSnap = { year: today.year, month: today.month, ovrs: snap };
    if (!prev || prev.year !== today.year) return;

    const movers = [];
    for (const id in snap) {
      if (prev.ovrs[id] == null) continue;
      const d = Math.round((snap[id] - prev.ovrs[id]) * 10) / 10;
      if (Math.abs(d) < 0.4) continue;
      movers.push({ p: state.players[id], d });
    }
    if (!movers.length) return;
    movers.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
    const label = (p) => `${p.name} (${p.primaryPosition}, ${p.status === 'minors' ? p.rosterStatus : 'MLB'})`;
    const risers = movers.filter((m) => m.d > 0).slice(0, 4);
    const faders = movers.filter((m) => m.d < 0).slice(0, 4);
    const parts = [];
    if (risers.length) {
      parts.push('Trending up: ' + risers.map((m) => `${label(m.p)} +${m.d.toFixed(1)}`).join('; ') + '.');
    }
    if (faders.length) {
      parts.push('Trending down: ' + faders.map((m) => `${label(m.p)} ${m.d.toFixed(1)}`).join('; ') + '.');
    }
    window.BBGM_INBOX.push(state, {
      from: 'Player Development',
      subject: `${C.MONTHS[today.month - 1]} development report`,
      body: 'Monthly check-in from the minor-league staff. ' + parts.join(' '),
      action: { type: 'navigate', tab: 'team', opts: { tab: 'minors' } },
    });
  }

  function pruneOldGameLogs(state, today) {
    const userTeamId = state.meta.userTeamId;
    for (const g of state.league.schedule.games) {
      if (!g.played || !g.result || !g.result.gameLog) continue;
      if (g.homeId === userTeamId || g.awayId === userTeamId) continue;
      if (D.diffDays(g.date, today) > 14) {
        g.result.gameLog = null;
      }
    }
  }

  // ---- Injury handling (bible 10) ---------------------------------------
  // Stage 1 scope:
  //   - place injured players on day-to-day or IL with appropriate days
  //   - tick recovery daily and clear when the clock runs out
  //   - apply career-altering ceiling drops (10.6) right away
  //   - surface user-team incidents in the news feed
  //
  // Stage 1 deliberately does NOT make roster transactions (no call-ups,
  // no team.il list). The injured player stays on team.roster — counted
  // toward the 26-man — and the engine's getLineup / pickStarter / reliever
  // selection already skip unavailable players, so the team plays
  // effectively short-handed for the IL stint. Bible-correct IL transactions
  // (move to separate team.il list, call up minor leaguer) ship with the IL
  // management UI in stage 4.

  function applyInjuriesFromGames(state, today, games) {
    const INJ = window.BBGM_INJURIES;
    const R = window.BBGM_ROSTER;
    const userTeamId = state.meta.userTeamId;
    const stops = window.BBGM_STATE.simStops(state);
    for (const g of games) {
      if (!g.played || !g.result || !g.result.injuries) continue;
      for (const entry of g.result.injuries) {
        const p = state.players[entry.playerId];
        if (!p) continue;
        // Skip if the player is already injured (rare double-rolls).
        if (!INJ.isAvailable(p)) continue;
        INJ.placeOnIL(p, entry.injury, today);
        if (entry.injury.careerAltering && p.hidden && p.hidden.ceiling) {
          applyCareerAlteringCeiling(p, entry.injury);
        }
        // IL-type injuries trigger a real roster move (bible 11.5): the
        // player comes off the 26-man onto the team IL list and the best
        // minors fit is called up. Auto-handled for every team; the
        // user's moves are surfaced in the news feed. Day-to-day players
        // stay on the roster (no move needed).
        let callUpNote = '';
        if (entry.injury.ilType) {
          const team = state.league.teams.find((t) => t.id === p.teamId);
          if (team && team.roster.includes(p.id)) {
            if (p.teamId === userTeamId && stops.injury) {
              // Sim stop (0.21.0): the player hits the IL now, but the
              // call-up is the GM's decision — queued, sim frozen.
              R.placeOnILWithMove(state, team, p, { skipCallUp: true });
              queueDecision(state, { kind: 'il-callup', playerId: p.id, date: { ...today } });
              callUpNote = ' <strong>Roster decision required</strong> — choose his replacement.';
            } else {
              const { callUp } = R.placeOnILWithMove(state, team, p);
              if (callUp) callUpNote = ` <strong>${callUp.name}</strong> called up from ${callUp.ilCallUpFor ? 'AAA' : 'the minors'}.`;
            }
          }
        } else if (p.teamId === userTeamId && stops.dayToDay) {
          // Day-to-day knock: no roster move to make, but the user asked
          // to be interrupted for these.
          queueHalt({
            title: 'Injury Update',
            body: `${p.name} is day-to-day with a ${entry.injury.type.toLowerCase()} — expected back in ` +
                  `${entry.injury.daysOut} day${entry.injury.daysOut !== 1 ? 's' : ''}. The manager will sub around him.`,
          });
        }
        if (p.teamId === userTeamId) {
          if (!state.news) state.news = [];
          const team = state.league.teams.find((t) => t.id === p.teamId);
          state.news.push({
            date: { ...today },
            body: `<strong>${p.name}</strong> (${team ? team.abbr : '?'}) suffered a ${entry.injury.type.toLowerCase()} — ` +
              (entry.injury.ilType ? `placed on the ${entry.injury.ilType} IL (out ~${entry.injury.daysOut} days)` :
                `day-to-day, expected back in ${entry.injury.daysOut} day${entry.injury.daysOut !== 1 ? 's' : ''}`) +
              (entry.injury.careerAltering ? ' — career-altering' : '') + '.' + callUpNote,
            go: { type: 'player', id: p.id },
          });
        }
      }
    }
  }

  function advanceInjuryRecovery(state, today) {
    const INJ = window.BBGM_INJURIES;
    const R = window.BBGM_ROSTER;
    const userTeamId = state.meta.userTeamId;
    // Idempotence (0.45.0): an error later in the day makes the user retry
    // the same calendar date — IL clocks must not tick twice for one day.
    if (state.meta.lastRecoveryTick && D.eq(state.meta.lastRecoveryTick, today)) return;
    // Part B heals IL clocks on calendar time from the last ticked day to
    // Opening Day — this stamp is what keeps October days played on the
    // calendar from being counted twice.
    state.meta.lastRecoveryTick = { ...today };
    for (const id in state.players) {
      const p = state.players[id];
      if (!p) continue;
      // Tick recovery for every player whose clock is running. tickRecovery
      // returns true on the transition day, false otherwise.
      const wasInjured = !INJ.isAvailable(p);
      if (!wasInjured) continue;
      const came = INJ.tickRecovery(p);
      if (!came) continue;
      // If the player was on the team IL list, run the activation move:
      // back onto the 26-man, call-up cover goes back down.
      let sentDownNote = '';
      const team = state.league.teams.find((t) => t.id === p.teamId);
      if (team && (team.il || []).includes(p.id)) {
        const stops = window.BBGM_STATE.simStops(state);
        if (p.teamId === userTeamId && stops.ilReturn && team.roster.length >= 26) {
          // Sim stop (0.21.0): the send-down is the GM's call. The healthy
          // player waits on the IL until the decision resolves (the queue
          // freezes the calendar, so he never rots there).
          queueDecision(state, { kind: 'il-return', playerId: p.id, date: { ...today } });
          if (!state.news) state.news = [];
          state.news.push({
            date: { ...today },
            body: `<strong>${p.name}</strong> is ready to return from the IL — <strong>roster decision required</strong>.`,
          });
          continue;
        }
        const { sentDown, blocked } = R.activateFromIL(state, team, p);
        if (blocked) continue;
        if (sentDown) sentDownNote = ` <strong>${sentDown.name}</strong> optioned to AAA.`;
      }
      if (p.teamId === userTeamId) {
        if (!state.news) state.news = [];
        state.news.push({
          date: { ...today },
          body: `<strong>${p.name}</strong> activated from the IL.` + sentDownNote,
          go: { type: 'player', id: p.id },
        });
      }
    }
  }

  // ---- Position-player fatigue (bible 10.8) ----------------------------
  // Accumulation happens at game end inside simulation.js. The two daily
  // hooks here are: (1) recover anyone who DIDN'T play today, (2) surface
  // a one-time "rest recommended" news entry for user-team starters who
  // cross the very-high threshold.

  function advanceFatigueRecovery(state, games) {
    const FAT = window.BBGM_FATIGUE;
    if (!FAT) return;
    // Idempotence (0.45.0): same retry story as the IL clocks — one
    // overnight recovery per calendar day, no matter how many times the
    // day is re-entered after an error.
    const today = state.meta.currentDate;
    if (state.meta.lastFatigueTick && D.eq(state.meta.lastFatigueTick, today)) return;
    state.meta.lastFatigueTick = { ...today };
    const playedToday = new Set();
    for (const g of games) {
      if (!g.played || !g.result || !g.result.box) continue;
      for (const side of ['home', 'away']) {
        for (const row of g.result.box[side].batters) playedToday.add(row[0]);
      }
    }
    // Two-tier recovery: game days still get a partial overnight bump down
    // (otherwise fatigue saturates by mid-May since starters play ~6 of 7
    // days). Off days recover at the full rate.
    for (const id in state.players) {
      const p = state.players[id];
      if (!p || p.isPitcher) continue;
      if (playedToday.has(id)) FAT.partialRecover(p);
      else FAT.recover(p);
    }
  }

  function surfaceFatigueRestNotifications(state, today) {
    const FAT = window.BBGM_FATIGUE;
    if (!FAT) return;
    const userTeamId = state.meta.userTeamId;
    const userTeam = state.league.teams.find((t) => t.id === userTeamId);
    if (!userTeam) return;
    if (!state.news) state.news = [];
    for (const id of userTeam.roster) {
      const p = state.players[id];
      if (!p || p.isPitcher) continue;
      // Reset the once-per-stretch latch when the player cools off.
      if (!FAT.isModerate(p)) {
        if (p._restNotified) p._restNotified = false;
        continue;
      }
      if (FAT.isVeryHigh(p) && !p._restNotified) {
        // Bible 10.8 example UI language — verbatim.
        state.news.push({
          date: { ...today },
          body: `<strong>${p.name}</strong> is fatigued. Suggested rest: 1 day.`,
        });
        p._restNotified = true;
      }
    }
  }

  // Career-altering injuries cut a chunk off the relevant ceiling (10.6).
  function applyCareerAlteringCeiling(p, injury) {
    const c = p.hidden.ceiling;
    const drop = (key, n) => { if (c[key] != null) c[key] = Math.max(20, c[key] - n); };
    if (p.isPitcher) {
      if (injury.type === 'UCL tear') { drop('velocity', 5); drop('stuff', 3); }
      else if (injury.type === 'Shoulder inflammation') { drop('velocity', 4); }
      else if (injury.type === 'Lat strain') { drop('velocity', 3); }
      else { drop('stuff', 3); }
    } else {
      if (injury.type === 'Knee injury') { drop('speed', 6); drop('defense', 3); }
      else if (injury.type === 'Shoulder issue') { drop('arm', 5); drop('powerVsR', 2); drop('powerVsL', 2); }
      else if (injury.type === 'Wrist injury') { drop('powerVsR', 4); drop('powerVsL', 4); }
      else if (injury.type === 'Back injury') { drop('powerVsR', 3); drop('powerVsL', 3); drop('speed', 2); }
      else { drop('contactVsR', 2); drop('contactVsL', 2); }
    }
  }

  function generateDailyNews(state, date, games) {
    if (!state.news) state.news = [];
    const userTeamId = state.meta.userTeamId;

    for (const g of games) {
      if (!g.played || !g.result) continue;
      // Notable: blowout, walkoff, no-hitter
      const home = state.league.teams.find((t) => t.id === g.homeId);
      const away = state.league.teams.find((t) => t.id === g.awayId);
      const margin = Math.abs(g.result.homeRuns - g.result.awayRuns);
      const involvesUser = g.homeId === userTeamId || g.awayId === userTeamId;
      if (margin >= 10 && !involvesUser) {
        const winner = g.result.homeRuns > g.result.awayRuns ? home : away;
        const loser = g.result.homeRuns > g.result.awayRuns ? away : home;
        state.news.push({
          date: { ...date },
          body: `<strong>${winner.abbr}</strong> beat ${loser.abbr} ${Math.max(g.result.homeRuns, g.result.awayRuns)}-${Math.min(g.result.homeRuns, g.result.awayRuns)} in a rout.`,
          go: { type: 'game', id: g.gameId },
        });
      }
      if (g.result.innings && g.result.innings >= 12 && involvesUser) {
        state.news.push({
          date: { ...date },
          body: `Marathon game: ${away.abbr} @ ${home.abbr} went ${g.result.innings} innings.`,
          go: { type: 'game', id: g.gameId },
        });
      }
    }

    // Trim news
    if (state.news.length > 200) state.news = state.news.slice(-200);
  }

  // Initialize on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // ------- Debug helpers -------
  // Inspects the current save and returns an object describing schedule and
  // team readiness. Safe to call from the browser console:
  //   BBGM_MAIN.validateCurrentSave()
  function validateCurrentSave() {
    const state = window.BBGM_STATE.get();
    if (!state || !state.league) {
      const r = { ok: false, reason: 'no save loaded' };
      console.log(r);
      return r;
    }
    const league = state.league;
    const players = state.players;
    const report = {
      version: state.version,
      currentDate: D.format(state.meta.currentDate, 'iso'),
      schedule: null,
      readiness: { ok: true, errors: [] },
      perTeam: [],
    };

    // Schedule validation
    if (league.schedule) {
      try {
        report.schedule = window.BBGM_SCHEDULE.validate(league.schedule, league);
      } catch (e) {
        report.schedule = { valid: false, error: e.message };
      }
    }

    // Per-team scheduled vs record game counts.
    const scheduledByTeam = {};
    for (const t of league.teams) scheduledByTeam[t.id] = { scheduled: 0, played: 0 };
    for (const g of (league.schedule && league.schedule.games) || []) {
      scheduledByTeam[g.homeId].scheduled++;
      scheduledByTeam[g.awayId].scheduled++;
      if (g.played) {
        scheduledByTeam[g.homeId].played++;
        scheduledByTeam[g.awayId].played++;
      }
    }

    for (const t of league.teams) {
      const sched = scheduledByTeam[t.id];
      const recordGames = (t.seasonRecord.w || 0) + (t.seasonRecord.l || 0);
      const row = {
        team: t.abbr,
        teamId: t.id,
        scheduled: sched.scheduled,
        played: sched.played,
        record: recordGames,
        rosterSize: t.roster ? t.roster.length : 0,
        rotationSize: t.rotation ? t.rotation.length : 0,
        bullpenSize: t.bullpen ? t.bullpen.length : 0,
        closer: t.closer ? (players[t.closer] ? players[t.closer].name : `MISSING(${t.closer})`) : null,
        lineupRH: t.lineupRH ? t.lineupRH.length : 0,
        lineupLH: t.lineupLH ? t.lineupLH.length : 0,
        missingPlayerIds: [],
      };

      // Verify all referenced player IDs exist.
      const allIds = []
        .concat(t.roster || [])
        .concat(t.rotation || [])
        .concat(t.bullpen || [])
        .concat(t.closer ? [t.closer] : [])
        .concat((t.lineupRH || []).map((s) => s.playerId))
        .concat((t.lineupLH || []).map((s) => s.playerId));
      for (const id of allIds) {
        if (!players[id] && !row.missingPlayerIds.includes(id)) row.missingPlayerIds.push(id);
      }

      report.perTeam.push(row);
    }

    // Run readiness validation (catch-throw to populate report.readiness).
    try {
      window.BBGM_PLAYER_GEN.validateLeagueReadiness(league, players);
    } catch (e) {
      report.readiness.ok = false;
      report.readiness.errors.push(e.message);
    }

    console.log('=== BBGM_MAIN.validateCurrentSave() ===');
    console.log('Version:', report.version, '| Date:', report.currentDate);
    if (report.schedule) {
      console.log(`Schedule: ${report.schedule.valid ? 'VALID' : 'INVALID'} ` +
        `(${report.schedule.totalGames}/2430 games, ${report.schedule.teamsAt162}/30 at 162)`);
      if (!report.schedule.valid) console.log('  issues:', report.schedule.issues);
    } else {
      console.log('Schedule: (none)');
    }
    console.log(`Readiness: ${report.readiness.ok ? 'OK' : 'FAIL'}`);
    for (const e of report.readiness.errors) console.log(`  ${e}`);
    console.log('Per-team:');
    for (const row of report.perTeam) {
      const flag = (row.scheduled === 162 && row.played === row.record && row.missingPlayerIds.length === 0) ? '✓' : '✗';
      console.log(
        `  ${flag} ${row.team.padEnd(4)} sched=${row.scheduled} played=${row.played} ` +
        `record=${row.record} | roster=${row.rosterSize} rot=${row.rotationSize} ` +
        `bp=${row.bullpenSize} lineupRH=${row.lineupRH} lineupLH=${row.lineupLH}` +
        (row.missingPlayerIds.length ? ` MISSING_IDS=${row.missingPlayerIds.join(',')}` : '')
      );
    }
    return report;
  }

  return {
    navigate, refresh, advanceDay, simToNextEvent, simToEndOfMonth, simToSeasonEnd,
    advanceFAPeriod, advanceFAToEvent, startSeasonFlow, validateCurrentSave,
    openRule5: () => showRule5Modal(window.BBGM_STATE.get()), // v2.17.0 dashboard card
    showPendingDecisions, showInboxMessage,
    // 0.49.1: exposed for the rival-pitch regression tests (dice-free).
    sendRivalPitch,
  };
})();

// Dev-only namespace alias. Lets users run `BBGM_DEBUG.validateCurrentSave()`
// from the browser console without having to remember the BBGM_MAIN namespace.
window.BBGM_DEBUG = {
  validateCurrentSave: () => window.BBGM_MAIN.validateCurrentSave(),
};
