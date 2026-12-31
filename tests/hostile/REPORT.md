# Hostile QA Report — Baseball GM Classic v2.17.0

Scratch dir: `/tmp/claude-0/-home-user-Baseball-GM-Classic/511dcbc2-24cc-5120-bec3-c424e16b754d/scratchpad/hostile/`
Harness: `load.js` (headless vm loader + cached season-end / offseason states + invariant audit), `browser_common.js` (Playwright boot).
Every attack script is re-runnable: `node attack_*.js`; browser ones need `NODE_PATH=<scratchpad>/node_modules`.

Reachability key: **UI** = doable by a normal player through the shipped UI; **console** = only via devtools / corrupted save (defense-in-depth gap, not a player exploit).

## Findings (most severe first)

| # | Sev | Reach | Finding | Repro | Observed vs expected / invariant |
|---|-----|-------|---------|-------|----------------------------------|
| 1 | **HIGH** (data loss) | UI | **Import overwrites the good save BEFORE the imported file is validated by startGame; a bad file destroys the previous save while the toast says "Import failed".** `state.js importFromFile` persists (`storePut`) after only shallow checks, then `main.js init` runs `startGame` which throws (e.g. `reading 'seasonRecord'`). The on-disk save is now the broken one; the old one is gone. | `browser_save.js` case "userTeamId bogus" — toast shows `Save imported.` then `Import failed: Cannot read properties of undefined (reading 'seasonRecord')`; app opens anyway, Advance throws `reading 'minors'`. | Expected: validation (or a dry-run of the migration chain/`validateCurrentSave`) before persisting; "Import failed" must mean the old save is untouched. Also accepted: `players = {}`, user `roster = []` → perpetual "Simulation Error" modal every Advance (no in-app recovery except New Game). |
| 2 | **HIGH** (exploit) | UI | **FA payroll budget bypass by offer stacking.** `freeagency.makeUserOffer` checks `payroll + aav > cap*1.05` against *current* payroll only; standing offers are not counted, and there is no limit on `userOffers`. Place "Meet ask" on every FA; they all sign. | `attack_inputs.js` §offer stacking: 93 offers → payroll **$102.5M → $479.4M vs $209M budget (2.29×)**. | Invariant: user payroll ≤ ~105% of `payrollBase`. Expected: cap check against payroll + sum of standing offers (or cancel/trim offers as signings land). |
| 3 | **HIGH** (exploit) | UI | **International signing has no money check at all (steps 2–3).** `intl.userSign` only checks the `restricted` flag; every "Sign for $X" button works regardless of pool. Overspend penalty is a one-time 50% pool cut + 2 restricted years — trivial next to a 100-prospect haul. | `attack_inputs.js` §intl: signed the **entire 100-man class, $73.88M spent on a $6M pool (1231%)**, farm grows to 134. Next year (restricted) still signed 52 ≤$0.3M prospects, 7.68 of a 2.8 pool. | Expected: refuse when `spent + ask > pool` (or a hard overage ceiling like the 60% rule used for pool trades). |
| 4 | **HIGH** (exploit) | UI | **Step-1 bidding: user offers are not capped by pool money, AI bids are** (`resolveTopTier`: `amount = min(remaining, ask*mul)` for AI; user offer used raw). "Blow him away" (1.5× ask) on all ten top-10 prospects wins all ten. | `attack_money.js` §3: $99M bids (engine) won 10/10; via UI 1.5× offers on all ten with a $6M pool wins essentially the whole top-10 (each AI stops at `remaining`). | Expected: user offers clamped to remaining pool, or sum of standing offers ≤ pool. |
| 5 | **HIGH** (soft-lock, corrupted-save only) | console | `meta.offseasonPhase='freeAgency'` with `faMarket` missing → `advanceFARound` throws `reading 'round'`; `offseasonError` restores the identical backup; every Advance re-throws forever. No in-app escape. | `browser_save.js` probe "FA phase with faMarket deleted": date never moves, modal "Offseason Error … Your save was restored". | Expected: `advanceFARound`/`advanceDay` to heal (`faMarket ??= buildMarket`) or route to Start Season. Not seen on natural paths (Part A always builds the market), so HIGH not CRITICAL. |
| 6 | **HIGH→MED** (exploit, narrow UI path) | UI (stale draft) / engine | **Trade valuation is injury-blind.** `tradeValue` ignores `ilStatus`; a player with a 400-day (season-ending) injury is worth exactly his healthy TV. IL players aren't listed in the builder, but a picked player who gets hurt during simmed days stays in `draft.give` (`orgOf` includes `team.il`) and `evaluateProposal`/`executeTrade` accept him. AI–AI valuation has the same hole. | `attack_misc.js` §(i): Felix Weir TV 44.5 healthy = 44.5 on 400-day IL; AI gives a TV 53.8 player for him. | Expected: TV discount by days remaining / career-altering flag. |
| 7 | MEDIUM | UI (cosmetic+accounting) | **322 contracts per winter stamped at $0.7M, below the $0.74M league minimum.** `offseason.js` ~line 745: `salary = Math.round(0.74*10)/10 = 0.7`. Shows as "$0.7M" on every pre-arb card. | `node -e` audit of `cache/offseason_777.json`: 322 `signedAt:'renewal'` contracts at 0.7. | Invariant: `annualSalary ≥ 0.74`. Round to 2 decimals or floor after rounding. |
| 8 | MEDIUM | UI | **Trade cash received offsets payroll THROUGH free agency.** `tradeCash` resets in Part B (after FA), so $20M cash-in deals in July shrink `computePayroll` for the winter cap check. | `attack_money.js` §1: 4 trades (+$80M) → payroll 127.8 → **16.0** in-season, **8.7 vs $138M budget** at the FA table; top FA offer accepted. | Expected: reset ledger at Part A (season close) or exclude it from the FA cap check. |
| 9 | MEDIUM | console | `evaluateProposal` never verifies ownership or uniqueness: giving a third club's star is **accepted** (the AI still hands over its player; `executeTrade` silently drops the phantom), and `[p, p]` is double-counted (ratio 1.02 → 2.05) and `executeTrade` pushes him onto the partner's roster **twice** (duplicate id in `team.roster`). | `attack_trades.js` §3/§4. | Expected: assert `give ⊂ userOrg`, `get ⊂ aiOrg`, no dups, in the engine (UI filter is the only guard). |
| 10 | MEDIUM | console | Cash/pool params unvalidated: `cashGive=1e9` and `Infinity` accepted (`tradeCash.out` → `null` via `Math.round(Infinity)`, payroll → `Infinity`). | `attack_trades.js` §5. | UI steppers clamp 0..20; engine should too. |
| 11 | MEDIUM | console | `makeUserOffer`/`offerExtension` accept garbage years/totals: ext `years 0` → `{years:0, annualSalary:null}`; `total Infinity` → nulls; `years 2.5` signs; FA `years 99` signs 99-year deal; `years 1e12` signs. | `attack_inputs.js` §FA/§ext. | Contract invariant: integer years 1..N, finite salary ≥ 0.74. |
| 12 | MEDIUM | console | `intl.userSign` signs the **same prospect twice** (double bonus, duplicate `minors` entry, two ledger rows) and works during step 1 (takes the #1 prospect at slot ask before bidding). | `attack_inputs.js` §intl. | Expected: refuse if `signings` already holds him / `windowStep < 2`. |
| 13 | MEDIUM | console | Draft `makePick` has no "already taken" check: the same prospect can be picked by two clubs (player ends up in two orgs, `teamId` of the second). UI's `availableBoard` filters, but a double-tap race on "Draft #N" → `afterUserPick` would hit this. | `attack_misc.js` §draft: Estevan Long in `BOS.minors` AND `ATL.minors`. | Expected: `if (taken.has(id)) return null`. |
| 14 | MEDIUM | console | Offseason tentpoles have no idempotency guards: `runSeasonRolloverPartA` ×2 double-archives (history `2026,2026`) and double-ticks contracts; `PartB` ×2 re-runs spring top-up (player count 1946→1919); `rule5.runDraft` ×2 double-ledgers the winter; `intl.advanceWindow` resolves a just-generated class 11 months early. | `attack_calendar.js`, `attack_roster.js` §6. | UI gates all of these on phase flags — a single mis-gate turns into a double rollover. |
| 15 | MEDIUM | console | Rule 5 pick through un-guarded doors: `releaseToPool` on a pick leaves `p.rule5` on a free agent (next signer inherits a flag pointing at the origin club; `aiStickTick` "returns" him day one). `waivers.place` likewise. An IL player placed on waivers is claimed onto the claimant's **26-man while still injured** (`ilStatus` set, not on `team.il`). | `attack_roster.js` §5, `attack_inputs.js` tail. | UI routes R5 to Return and hides moves for IL players; engine doors should enforce it. |
| 16 | MEDIUM | console | Mass DFA/release through the engine (no floor guard in `releaseToPool`/`waivers.place`) → `simulateGame: … has no starting pitcher` → "Simulation Error" modal, state saved mid-day. Any state that makes `simulateGame` throw is a permanent halt (`finishWithError` saves and the next Advance re-throws). | `attack_roster.js` §1–2. | UI `releaseBlocker` enforces floors; the sim-loop should skip/repair an unplayable club instead of halting forever. |
| 17 | MEDIUM | console | Part A archives the season under the **calendar** year, not the schedule year (date drifted to Feb → archived as 2027 for the 2026 season). | `attack_calendar.js` §E. | Use `schedule.year`. |
| 18 | LOW | UI | Called-up farmhands keep sub-minimum minor-league pay on the 26-man (4 players at $0.3–0.6M at season end). | `attack_misc.js` §(a). | Bible: $0.74M minimum on the active roster. |
| 19 | LOW | UI | `validateLeagueReadiness` fails on 14/24 weekly in-season checks (AI "bullpen size 5, expected ≥6") — config drift after IL moves. Sim tolerates it. | `attack_misc.js` §(a). | `validateCurrentSave()` reports FAIL on healthy saves; noise for support. |
| 20 | LOW | UI | No cap on farm size or on AI cash budgets: user farm reached 134 (intl spam); AI clubs pay $20M cash per trade with no budget check (`evaluateProposal` has none on the AI side). | `attack_inputs.js`, `attack_money.js`. | |
| 21 | LOW | console | Import accepts `currentDate: {year:'x', month:99, day:-1}` → header shows "undefined NaN, NaN" and the calendar is dead. | `browser_save.js`. | Type-check `meta.currentDate` in `importFromFile`. |

## Attacks that HELD (correctly rejected / survived)

Trades (`attack_trades.js`):
- 928 junk-for-star many-for-one dumps (1..4 of my worst for their top-8): **0 accepted**.
- Best 1-for-1 true-value gain found across all 29 clubs: +9.2 TV (ovr-59 31-year-old for an ovr-37 21-year-old) — a reasonable "upside" trade, not a fleece.
- Negative/NaN cash and all pool-space garbage (negative, NaN, 0.001) rejected; pool trades closed when no live class.
- Post-deadline (Aug 1) and postseason proposals rejected with the deadline message.
- 4 chained accepted 1-for-3 / 3-for-1 trades: rosters legal, next day sims.
- Winter dump of 29 trades (user 26-man gutted): spring top-up repairs, Opening Day sims clean.
- Acquiring a long-IL player keeps him on the IL (when the AI values it enough to deal — it rarely does for 445-day arms).
- `executeTrade` filters players not in the sending org (the phantom-give never moves the third club's player).

Roster / Rule 5 (`attack_roster.js`):
- 50× send-down/call-up ping-pong on one player: clean; sending the closer down + rebuild picks a new closer.
- Rule 5 `userChoice` = own farmhand / rival's 26-man player / bogus id / retired player → all degrade to "sniped", roster never overflows (26), nobody self-drafts.
- `returnPick` twice: no throw, no duplicate.
- User Rule 5 pick survives Part B spring compliance on the 26-man and 45 simmed days.
- User waiver claim with a full roster trims correctly.
- `signMidSeason` refuses already-signed, waived, abroad players.

Calendar (`attack_calendar.js`):
- Part B straight from Nov 15 backstops BOTH the Rule 5 draft and the Jan 15 window; next class regenerates once.
- `advanceFARound` out of phase is a no-op; `autoRunWindow` on a completed class is a no-op.
- Rollover tolerates ghost `pendingDecisions`, ghost waiver entries, ghost trade offers, and 40 unplayed games.
- Rollover with NaN/null/negative contracts and NaN service time does not throw (but NaN survives untouched — see #11).
- Part B in-season (no history) throws early (`reading 'seasons'`) rather than corrupting.

Save / browser (`browser_save.js`, 17 import mutations + soft-lock probes):
- Rejected cleanly: truncated JSON, version 9.9.9 (newer-version guard), version 0.1.0 (pre-NABL guard), version "garbage".
- Version 0.3.0 → full migration chain ran from the oldest supported version without error.
- Opened and advanced without errors: rosters referencing deleted players, null ratings, missing `intl`/`staff`/`history`/`freeAgents`/`news`, empty schedule, age 300 everywhere, NaN contracts.
- `faMarket` entries referencing deleted players: FA rounds advance.
- Stale `pendingDecisions` (ghost ids, non-IL player, unknown kind) are dropped; the IL call-up modal with zero farm candidates offers "Play Short-Handed" (my auto-clicker only pressed primary buttons — not a soft-lock).

Monkey (`browser_monkey.js`, 3 min, viewport 390×844): **1022 random actions (nav taps, roster rows, modal buttons, Advance double-clicks, Sim-to-Next-Event with Advance spam mid-sim, rapid 5-tap bursts, random player cards, inbox) → 0 page errors, 0 console errors.** Ended on Jun 30 draft day, which halts Advance by design until the Draft Hub is used (not a soft-lock).

## Notes for the fixer
- #1 is the one to fix before the store release: `importFromFile` should run `savePreNABL` + the migration chain + `validateCurrentSave`-style structural checks (teams exist, `userTeamId` resolves, every roster id resolves) on the parsed object *before* `storePut`.
- #2/#3/#4 are three faces of the same gap: money checks are per-action against the current ledger, never against outstanding commitments. One helper (`committed(team) = payroll + Σ standing offers`) fixes FA; `spent + Σ userOffers + ask ≤ pool` fixes both intl paths.
- Most console-only items (#9–#17) are "engine trusts the UI". Given the migration/soft-lock story, cheap engine-side asserts would turn future UI slips into refusals instead of corrupted saves.

## Remaining probe output (browser_save.js was still running at report time)
       ok  import "schedule games []" handled (opened and advanced)
    !! [HIGH] Import of mutated save (user roster [] (empty)) is accepted and then throws
       ok  import "contract years negative + salary NaN" handled (opened and advanced)
       ok  import "age 300 / retired flags everywhere" handled (opened and advanced)
    FA phase with faMarket deleted: date Mar 29, 2026 -> Mar 29, 2026; last modal: Offseason ErrorThe offseason hit an error: Cannot read properties of null (reading 'round') Your save was restored to th; errors: Offseason failed: TypeError: Cannot read properties of null (reading 'round')
    !! [CRITICAL] SOFT-LOCK candidate: FA phase with faMarket deleted — calendar stuck and errors thrown
    FA phase, faMarket present, entries referencing deleted players: date Mar 29, 2026 -> Apr 10, 2026; last modal: -; errors: none
       ok  FA phase, faMarket present, entries referencing deleted players: calendar moved
    pendingDecisions with ghost + non-IL player: date Mar 29, 2026 -> Mar 31, 2026; last modal: The Monday paper is out"MARATHON in the week's wildest game" — The NABL Ledger.Read the PaperContinue; errors: none
       ok  pendingDecisions with ghost + non-IL player: calendar moved
    pendingDecisions il-callup for IL player with EMPTY minors: date Mar 29, 2026 -> Mar 29, 2026; last modal: Roster decision — Brandon Bryant to the ILBrandon Bryant (CP) is on the 10-day IL — hamstring strain, out ~10 days. Pick; errors: none
    !! [HIGH] SOFT-LOCK candidate: pendingDecisions il-callup for IL player with EMPTY minors — calendar never moves after 4 advances

    (Correction to the last line above: the IL call-up modal offers "Play Short-Handed" / "Let the AI Decide" — the probe's auto-clicker only pressed primary buttons, so this is NOT a soft-lock; moved to the HELD list.)
    (Probe "date past seasonEnd + postseason {phase:'ds', series:[], games:[]}": the harness crashed with `page.evaluate: TypeError: Cannot read properties of undefined (reading 'east')` — `BBGM_MAIN.refresh()` throws when `state.postseason` lacks `rounds`/series, i.e. the dashboard render has no guard for a malformed bracket. Console/corrupted-save only → LOW (#22). The 8 later probes (2 months past seasonEnd with no postseason, Dec 10 Rule 5 with empty pool, intl window with empty board, draft day with missing/empty class, 0 pitchers on the 26-man, every user player on the IL, ghost waiver claim, ghost trade offers) did not run before the time box; the script is in place to run them: `node browser_save.js`.)

## Addendum from the agent's final hand-back

| # | Sev | Reach | Finding | Repro |
|---|-----|-------|---------|-------|
| 22 | LOW | console | `BBGM_MAIN.refresh()` throws `reading 'east'` when `state.postseason` lacks `rounds`/series — the dashboard render has no guard for a malformed bracket. | `browser_save.js` probe (crashed the harness). |

Not completed within the agent's time box — 8 in-session soft-lock probes in
`browser_save.js` (the script is in place to run them): 2 months past
seasonEnd with no postseason; Dec 10 Rule 5 with an empty pool; intl window
with an empty board; draft day with a missing/empty class; 0 pitchers on the
26-man; every user player on the IL; a ghost waiver claim; ghost trade offers.


## Round 2 (owner's second-opinion agent, v2.18.4 → fixed in v2.18.5)

A second agent re-reviewed v2.18.4 against this report. Verdict: most
hardening fixes verified (F2 rotation, #2 direct stacking, #3-4/#12 intl,
#6/#9-10 trades, #5/#13-15/#17 doors, #7-8 money, F3 codec); two blockers
remained and are now closed:

1. **Import could still destroy the good save** (original #1, partially
   open). A `null` player entry, a shapeless record, a pitcherless
   in-season roster and a malformed postseason all passed
   `structuralSaveError`; the import wrote the file, then startup died in
   the migration chain reading `rosterStatus` — "Save Update Failed" with
   the good save already gone.
   Fix (v2.18.5): validation now checks every player record (object,
   name, ratings, pitcher flag), every team list shape, in-season
   simmability (a pitcher and nine men), postseason/series shape, inbox/
   news/history/faMarket shapes. Behind validation sits the guarantee:
   the save an import replaces is copied to a **backup slot** first
   (native file or IndexedDB key); the startup failure dialog and the
   Menu offer *Restore Previous Save*. A failed backup write aborts the
   import. `tests/import_safety_test.js` runs the real import path
   against mocked native storage with a sentinel save and checks it is
   byte-identical after each of 13 refusals, then exercises backup and
   restore.
2. **Stale FA offer signed over budget.** An offer cleared against the
   payroll of the day it was placed; an extension signed afterwards ate
   the room; resolution never re-checked. Fix: `resolveRound` re-checks
   the same rule as `makeUserOffer` against today's books before the
   user's bid competes; an offer that no longer fits is withdrawn
   (`faMarket.withdrawn`), the rivals' bids stand, and the GM gets a
   toast plus a payroll-desk letter. The FA fast-forward stops on a
   withdrawal. Regression in `hardening_test.js` §2.

Still open from round 2, lower priority, not claimed closed: promotion
minimum pay is swept (days 1/15 and Part B) rather than enforced at the
promotion; repeated `returnPick` on an already-returned pick throws
instead of no-op'ing; an engine-only mass DFA can leave a roster the sim
cannot field (no UI path reaches it). Device-side: Android Auto Backup
restore of a gzip save is untested on hardware. Pipeline balance holds
inside the 2.5 guard (worst observed 2.0–2.4) but not the original ±1
aim.

## Round 3 — v2.18.6 release hardening

Baseline HEAD was v2.18.5 at `15e4b296c9f836af6806fd793c45ae9efb16352b`.
The expanded native suite against that source passed 13 checks and failed
17. Only 14 of 40 malformed candidates were refused. Subsequent sentinel
checks also failed once an accepted candidate had changed disk. The
baseline diagnostic run used Node's `--unhandled-rejections=warn` to
continue past a rejected gzip writer. The fixed suite runs with default
rejection handling. Hardening passed 29 and failed 6 on the baseline.

1. **Critical, import read failure (#1).** A rejected read became an
   absent save. A transient I/O error or permission denial let a new
   import replace the sentinel. Empty data, JSON null, broken JSON and a
   truncated gzip stream also failed open. Native import now distinguishes
   missing-file errors from read/decode failures and awaits the gzip
   writer as well as the reader. It copies exact bytes before replacing
   the main file. A failed main write previously displaced an older
   backup. Rollback now checks the main file first and restores the old
   backup only when the main file is safe. Interrupted writes to either
   file are covered. A second storage failure during rollback is reported.
   IndexedDB reads and writes both slots in a single transaction.
2. **High, malformed records (#22).** The empty-series ds, active and
   complete objects, null mail and null FA entries all persisted on
   v2.18.5. The live bracket uses active/complete, east/west seeds and
   eleven tagged series. Import checks participants, results, scheduling
   and the champion while allowing future opponents and dates to be null.
   It checks each inbox, news, decision, market and offer record before
   persistence. Engine-generated brackets round-trip through October.
3. **High, empty AI roster (#1).** An empty fourth roster bypassed the
   nonempty-list guard. Duplicate IDs also inflated the count. The sim
   returns an empty lineup when both cards are absent. Every in-season
   team now needs nine distinct players, a pitcher, a lineup card and
   enough hitters including emergency farm cover. Injuries do not remove
   players from this structural count. Winter rebuilding remains legal.
4. **Medium, rounded FA commitments (#2).** At a $99M base and $96.4M
   payroll, two years for $15.1M checked as $7.55M but signed at $7.6M,
   reaching $104M against $103.95M allowed. The normalized offer now
   uses the signing salary at placement, in standing commitments and at
   resolution. It fits at $96.3M and is withdrawn after a rise to $96.4M.
   The tests also reproduced rejection of a legal $50.1M + $32.2M +
   $22.7M commitment due to floating-point noise.

**Browser recovery.** On the baseline, malformed import and an aborted
IndexedDB read changed storage, and an injected dashboard throw left no
startup restore button. Verification also exposed two races. Calling
`saveNow()` during failed startup wrote partial state, and a flush queued
during replacement could write the outgoing object after the new main.
The save block now covers explicit flushes and first render. Replacement
waits for in-flight saves and excludes overlapping writes. The browser
test forces both cases and restores through the Menu and both startup
dialogs with full reloads.

**Results.** All seven Node suites passed in the final run. Balance 5,
hardening 35, import safety 30 (40/40 candidates refused before any
write), international calendar 27, Rule 5 31, traits 20, module load
45 scripts and 48 globals. Chromium smoke and recovery passed 29/29,
including the synthetic 0.3.0 migration and normal/fast-forward payroll
letters, with zero uncaught page errors. The mobile scroll probe restored
the original offset and released the lock with zero page errors. All
five version sites, 45 scripts, five stylesheets and boot guard agree.
A one-season harness run (4242) played 2,430 games without sim errors
or ties. Native storage used a mock. Android hardware, process death
during a native write and Android Auto Backup were not tested.

**Separate balance observation.** One repeat failed the international
ceiling-gap check. On Node 24.22.3, `node --random-seed=11 tests/balance_test.js`
gave identical results on both revisions (41.9 vs 40.2, gap 1.7 above
the 1.5 guard). Class generation uses Math.random. The one-season
observatory also flagged high counts for walks, .330 hitters, workhorse
aces, strikeout pitchers, wild flamethrowers and firemen. No thresholds,
player generation or simulation tuning changed.

## Round 4 — v2.18.7 save safety

The first audit follow-up covers findings 1–7 against the local v2.18.6
tree. The first new import run failed 14 checks, including cascading
sentinel failures. Only 40 of 57 malformed candidates were refused.
Both new FA ownership checks failed. Chromium failed four checks out of
35, covering stale writes and discovery. Subsequent probes also caught
a failed New Game write that changed disk, two legacy-only import failures
and a false rejection after a legitimate summer signing.

1. A pending or failed lookup enabled unconfirmed New Game. The splash
   waits, offers Retry on failure and checks again before an unconfirmed
   replacement. Generation runs before persistence.
2. Continue treated read failures as permission to migrate. Migration
   now requires confirmed absence. Imports back up legacy-only data too.
3. Stale tabs could overwrite newer progress. All browser mutations check
   a revision in the transaction that changes the save. Read-only startup
   and backgrounding an unchanged game no longer take a new revision.
4. Native writes raced each other and reset. Snapshots now commit in
   order, deletion errors propagate and failed replacement writes attempt
   to restore the previous bytes.
5. Missing checks allowed unusable schedules, duplicate clubs, missing
   records and invalid dates, history and phases. Import checks these
   fields before writing either slot.
6. The simulator excludes the closer from rotation padding. A lone
   closer now needs a rotation slot to qualify as a possible starter.
7. A market listing could sell a rostered player. Import checks ownership
   across clubs and the pool. Bidding and resolution recheck availability.
   Historical winter listings survive later depth signings. The waiver
   test now runs the placement step in isolation so its claim does not
   leave the same player on two clubs in the healthy control.

**Verification.** All seven Node suites passed. Balance 5, hardening 37,
import safety 44 (58/58 malformed candidates refused without writes),
international calendar 27, Rule 5 31, traits 20, module load 45 scripts
and 48 globals. Chromium smoke, recovery and storage passed 39/39 with
no uncaught errors. The scroll probe restored 700 px and released the
lock. A prior run showed 700 to 379 px using the requested offset. The
probe now captures the click-time offset after Playwright's scrolling.
Version lockstep passed. The five-season harness (31337, V8 seed 81)
played 12,150 games without simulation errors or ties. A three-season
sample found no structural refusals at weekly, October or winter checks.

Native storage was mocked. Interrupted processes, repeated device I/O
failure, physical Android and Auto Backup remain unverified. Older tabs
running pre-revision code cannot enforce the new browser checks. Audit
items 8–15 remain separate work, including the minimum-offer dialog,
payroll precision, Rule 5 demotions and international accounting.

## Round 5 — v2.18.8 financial integrity

The final regression set against v2.18.7 (915175b) produced 15 failures
in 56 hardening checks and four failures in 44 Chromium checks. The
first payroll fixture accidentally drew from a depleted roster. The
corrected fixture asserts its 25 salaries total $103.24M and reproduced
the defect on the unchanged baseline.

- Audit 8. Rounding before validation turned the $0.74M button into a
  $0.7M bid. Rounded multi-year asks could also raise the signed salary.
  The dialog now uses the precise minimum, submits the raw amount and
  confirms the stored bid. Minimum totals survive contract creation.
- Audit 9. Rounding $103.24M down to $103.2M allowed $103.98M against
  a $103.95M ceiling. Submission and resolution now use the full ledger.
  An exact-cap bid stays legal. A $0.01M increase withdraws it.
- Audit 11. Won and lost bids remained committed. Settlement preserves
  feedback and clears those bids. Older windows count only live offers.
  With $4.70M spent from $6M, $1.30M remains.
- Audit 12. Floating-point comparisons changed penalty tiers by pool
  size. Integer comparisons now keep equality in the lower tier under
  §6.10.4. News and owner mail use the assessed factor, avoiding a wrong
  cut just above 15%. All 63 threshold cases passed.

Related reproductions showed that $5.90M pending on a $6M pool still
allowed a $0.20M trip or $0.25M pool transfer. Both now check uncommitted
money. Automatic resolution with pending offers previously read a missing
budget after changing the user ID. Explicit bids now resolve first. An
exhausted legacy pool could also win a player for zero. A zero bid no
longer enters the auction.

**Results.** All seven Node suites passed. Balance 5, hardening 56, import
safety 44, international calendar 27, Rule 5 31, traits 20, module load
45 scripts and 48 globals. Chromium passed 44/44 without uncaught page
errors. Scroll restored 700 px and unlocked. Version lockstep and diff
checks passed. The five-season run (31337, V8 seed 81) completed 12,150
games with zero simulation errors or ties. It preceded the final zero-bid
guard, covered separately by the final suite. The observatory counted
two current 80-grade tools against a reference band of 4–18. No tuning
was attempted. Android hardware was not tested.

## Round 6 — v2.18.9 roster integrity

Against v2.18.8 (3b1ea20), the expanded suites failed eight of 41
Rule 5 checks, two of 59 hardening checks and six of 52 Chromium checks.
These counts include follow-on failures after the first illegal option.

**Audit 10.** An IL return could send a protected pick down in September.
The regular roster check ends in August and graduation trusted the flag
without checking placement. The engine now rejects protected manual
choices before mutating either list. The dialog and delegated choices
exclude those picks, including designated covers. A retained cover's
temporary assignment expires on activation. Emergency trims and FA
signings protect flagged players. Rollover credits active and IL players,
returns leaked picks to their original farm once, and removes stale
40-man membership. Repromotions before an old save was made cannot be
reconstructed from the current lists.

**Audit 13.** A $5.40M release immediately freed $5.40M while the dialog
promised a charge and the winter market omitted the player. Confirmation
now explains the actual payroll change. Open winter releases receive one
listing, including a release after an earlier signing. The earlier deal
remains in the player's transaction log. Closed markets stay closed.
Farm and waiver confirmations reflect the same existing payroll policy.

**Results.** Balance 5, hardening 59, import safety 44, international
calendar 27, Rule 5 41 and traits 20 all passed. Module loading passed
for 45 scripts and 48 globals. Ten additional Rule 5 runs passed under
V8 seeds 1–5, 11, 81, 101, 777 and 999. Chromium passed 52/52 with no
uncaught errors. Scroll restored 700 px and unlocked. Version lockstep
and diff checks passed. Five seasons (31337, V8 seed 81) completed
12,150 games without simulation errors or ties. All clubs were generated.
Android hardware was not tested.

## Round 7 — v2.18.10 infrastructure

**Audit 14.** On v2.18.9 (0715ac0), the worker activation callback
deleted another app's cache in both the Node fixture and Chromium.
The browser probe passed four of five checks. Cleanup now recognizes
only this game's versioned names. Static and offline navigation reads
also specify the active cache, so an earlier foreign cache containing
the same URL cannot supply either response. The Node test also covers a
failed precache and a similar but unrelated cache name.

**Audit 15.** The league loader and mint probe failed with ENOENT on a
checkout outside the original author's directory. Both loaders and the
instrumented harness now resolve their source paths from the script.
The shared Playwright setup serves only on loopback. The new read-only
workflow tests pushes, pull requests and manual runs independently of
Android packaging.

**Local verification.** The workflow's Node commands passed all nine
suites with V8 seed 31337 on Node 24.22.3. The seven prior suites covered
196 counted checks plus module loading (45 scripts and 48 globals).
Service worker and portability checks passed. The instrumented harness
completed 2,430 games without errors or ties from outside the checkout.
The hostile browser loader opened a new game with system Chromium.
Playwright 1.62.1 with its own Chromium headless shell passed 57/57,
including the offline launch. The scroll probe restored 700 px and
unlocked. Both reported zero uncaught errors. Lockstep passed.

The workflow YAML was parsed and its shell steps syntax-checked locally.
The hosted jobs and hosted dependency setup have not run. A control
run with seed 11 reproduced round 3's international gap (1.7 versus the
1.5 guard), continued through all nine suites and exited 1 as required.
The original threshold remains in force. Physical devices and updates
of an installed production PWA were not exercised.

## v2.19.0 — Mobile usability audit

Opening Day inspection covered all six navigation destinations and their
primary tabs. For the comparison below, a single generated Cleveland
franchise was rendered in isolated Chromium contexts on 51ce7ea and
v2.19.0. Heights are document pixels at 390 × 844, including fixed
navigation clearance. The viewport sets a minimum height of 844.
These values describe the default view. Full lists can still scroll.

| Screen | v2.18.10 | v2.19.0 | Default content |
| --- | ---: | ---: | --- |
| Home | 1088 | 844 | Opening Day actions and division |
| Team roster | 2940 | 1716 | All 26 active players |
| Lineup | 1864 | 1115 | Against RHP |
| Pitching | 1521 | 844 | Rotation |
| Minors | 2993 | 1595 | AAA |
| Scores | 2124 | 1543 | Today's full slate |
| Standings | 2769 | 844 | My division |
| Top 100 | 2581 | 1527 | First 20 prospects |

At 320 pixels the original four-across Home action row clipped the
Standings shortcut, the date truncated and five-tab labels crowded
together. The narrow layout wraps those controls and preserves the date.
The first full browser rerun also timed out clicking Team behind an
Opening Day modal. Its title was not captured. The smoke script now
logs and acts on ordinary simulation stops before navigating.

This review does not measure every offseason screen or late-career
data volume. Browser viewport emulation does not verify Android hardware.

Local verification passed all nine Node suites with seed 31337,
79 Chromium checks, the modal scroll restoration test and version
lockstep. The successful smoke rerun did not encounter the intermittent
dialog, so that specific branch remains unconfirmed in this run.

## v2.19.1 — Front-office usability and market coverage

In 31e6a14 the winter market used `open.slice(0, 80)`. With a synthetic
95-player market the unfiltered board ended at player 80 with no next
page. A position filter could expose some omitted players. Both markets
now filter before paging. Browser QA reached the last entry, met its
ask, checked the standing offer, withdrew it and reached the final
in-season page.

The same generated Cleveland franchise ran in separate Chromium contexts
at 390 × 844. Measurements are document heights in CSS pixels. The
winter fixture used November 25 and 95 released players. Selected groups
and collapsed panels change which content is visible on entry.

| Default view | v2.19.0 | v2.19.1 |
| --- | ---: | ---: |
| Trade targets | 4005 | 1893 |
| Your offer | 4290 | 1961 |
| Winter market | 5494 | 1003 |
| Winter Home | 1067 | 919 |

Propose Trade moved from y=4132 to y=718 and stays above the nav.
One Period moved from y=563 to y=338. The sampled player profile fit
both versions. The new Ratings tab also gives a direct path to grades
when season stats and history make the profile longer.

The mobile test covers selection and review and discards its proposal.
It does not exercise a negotiated signing or finalize a trade. Chromium
viewport tests do not validate physical Android, iOS or installed PWAs.

Local verification passed nine Node suites with seed 31337, 96 Chromium
checks, scroll restoration and version lockstep.

## v2.19.2 — Draft room, inbox and calendar controls

At 390 × 844 CSS pixels, Chromium rendered the same generated Cleveland
club, 60 synthetic letters and 350-player amateur class on 697ee54 and
v2.19.2. Both views used the same on-clock turn after at least 10 picks.
The board now shows ten players per page. The inbox shows eight letters
per page with an independently scrolling body and pinned actions.

| Measurement in CSS pixels | v2.19.1 | v2.19.2 |
| --- | ---: | ---: |
| Home document height | 844 | 844 |
| Big Board document height | 3479 | 915 |
| Live room document height | 4494 | 1107 |
| First available prospect, top from viewport edge | 1319 | 514 |
| Full inbox modal scroll height | 3443 | 844 |

The regular-season shortcut now lives in Menu under Simulation Stops.
Tests check both Cancel and confirmation, then run week, month and
season controls from June 29 through the June 30 draft stop. The
separate October simulation control remains on the postseason card.

The full smoke suite reproduced an Opening Day test failure when an
IL decision appeared. The browser returned the displayed uppercase
title through innerText. A case-sensitive matcher then looked for
Continue instead of Let the AI Decide. The test now reads textContent,
preserves the unexpected-dialog failure and forces an IL call-up on
every run to exercise this branch. No roster logic changed.

Local results were nine passing Node suites at seed 31337, 122 passing
Chromium checks, successful scroll restoration and version lockstep.
Physical Android and iOS devices were not tested.

## v2.19.3 Menu

In Chromium at 390 × 844, the same generated Cleveland save with a
preseason issue produced a 1,673 px Menu in v2.19.2. The Monday paper
control began at roughly 1,346 px and the Guide body was 2,955 px tall.
In v2.19.3 each of the four sections fit the 844 px viewport with this
fixture. Monday paper began at 692 px in Simulation. Larger archives
and smaller screens can still scroll.

The old five-row limit hid the oldest retained special when a weekly
edition was current. The new list exposes all six and deduplicates a
current special by kind and date. At 320 × 640, scrolling to the last
switch and opening Guide initially left the top of the section above
the viewport. A section change now resets window scroll. Both cases
have permanent coverage in browser_menu.js.

All nine Node suites passed at seed 31337. Chromium passed 137 checks
including 15 Menu checks, with no uncaught page errors. Scroll locking
and restoration and version lockstep passed. No physical Android or
iOS device was tested.
