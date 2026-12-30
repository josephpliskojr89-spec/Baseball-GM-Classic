# The verification battery

Every release adds a suite here that guards its feature forever — the
battery only grows, and it **lives in the repo** (lesson learned the hard
way: the original 48-suite battery and 147-check e2e lived in ephemeral
scratch storage and died with a container in September 2026; the suites
in this directory are the reborn, permanent base).

## Running

Unit suites (plain Node, vm-sandboxed module loads, exit code is the
verdict):

    for t in tests/*_test.js; do node "$t" || exit 1; done

The e2e smoke boots the real game in a real browser:

    npm i playwright   # anywhere; browsers are preinstalled under /opt/pw-browsers
    NODE_PATH=<that>/node_modules node tests/e2e_smoke.js

The long-horizon soak with the observatory (census bands, calibration
targets, invariant guards) is `node tools/season_harness.js <seed> <seasons>`.

## Rules

- Suites test **invariants**, not snapshots — they must survive
  rebalancing.
- A bug found in play ships its fix with a suite that reproduces it.
- Nothing here is ever deleted; a suite that goes stale gets updated to
  the current design, not removed.

## Current suites

- `module_load_test.js` — every script index.html ships evaluates in a
  bare sandbox and registers its global.
- `intlcal_test.js` — the January 15 international signing calendar
  (v2.15.0): signing-year math, window predicate, no-clobber class
  generation, birthday-pin invariants, headless resolution.
- `traits_test.js` — hidden personality traits (v2.16.0, §25): mint
  distribution and volatility-backed labels, October modifiers acting
  while hidden, negotiation behavior (asks, market testers,
  preferences), signing-wire discovery rules.
- `rule5_test.js` — the Rule 5 draft (v2.17.0, §26): the 4/5-year
  eligibility split, top-40-value + hand-shield protection, reverse
  standings, the on-the-26-man obligation, every demotion door, the
  AI conscience and the minors-leak self-heal, graduation.
- `balance_test.js` — mint side balance (v2.18.0): draft and intl classes
  reach equal OVR at the ceiling by side, nothing minted past the wall.
- `hardening_test.js` — every hostile-QA / soak finding pinned as an
  engine refusal or heal (v2.18.0): rotation∩bullpen, contract shape,
  offer stacking, injury-aware trade value, proposal validation, intl
  signing guards, draft double-pick, Rule 5 once-per-winter and doors,
  injured claims, minimum pay, FA-phase heal, import validation, the
  gzip save codec. v2.18.5 adds the offer → extension → resolve
  regression (a stale FA offer is withdrawn, never signed over budget).
- `import_safety_test.js` — the real importFromFile / restoreBackup path
  against a mocked Android Filesystem with a sentinel good save on disk
  (v2.18.5): thirteen broken candidates each refused with the sentinel
  byte-identical; a valid import copies the replaced save to the backup
  slot; restoreBackup() puts it back; a failed backup write aborts the
  import.
- `e2e_smoke.js` — browser walkthrough: boot, new game, team select,
  sim, player card, trait visibility tiers, the Rule 5 draft room,
  broken-import refusal, gzip codec, inbox, zero page errors.

## v2.18.6 release verification

Run the seven Node suites above. Both browser scripts accept an explicit
Chromium executable and serve the checkout on a temporary loopback port.

    CHROME_BIN=/usr/bin/chromium node tests/e2e_smoke.js
    CHROME_BIN=/usr/bin/chromium node tests/scroll_lock_check.js
    node tools/version_lockstep.js

- `import_safety_test.js` now checks 40 invalid candidates, native
  read and codec faults, rejected and partial writes, both save slots,
  legacy and winter imports, and an engine bracket through finalization.
- `hardening_test.js` uses controlled payroll and rival budgets to check
  stored offer totals, rounded commitments, same-round signings,
  withdrawal, exact equality and minimum salary.
- `e2e_smoke.js` runs `browser_recovery.js` in the same disposable browser
  context. It uses real IndexedDB and injects transaction aborts, an
  overlapping save, a migration exception and a first-render exception.
  It also exercises Menu restore, reload, legacy migration, October
  dashboards and both FA advance paths. The two startup errors are
  deliberately caught by the app. Uncaught page errors fail the suite.

The final run passed all seven suites (148 counted checks plus module
load), all 29 browser checks and lockstep. The scroll probe reported
no page errors. The pre-existing international balance check varied
across runs. See round 3 of `hostile/REPORT.md` for a fixed-seed repro.

## v2.18.7 save safety

Use the same seven Node suites and browser commands above. The smoke
runner also calls `browser_storage.js` in a separate, disposable context.
It opens two tabs on the same IndexedDB database and checks discovery,
Retry, conflicts, deletion and legacy migration. All saves are generated.

The import suite exercises 58 malformed candidates, a closed market
after a summer signing, delayed native writes, legacy-only storage and
failed deletion and replacement. Hardening checks ownership both when
bidding and at resolution. The scroll probe compares the restored position
to the click-time offset and exits nonzero on a lock or restore failure.

## v2.18.8 financial integrity

Run the seven Node suites, both browser commands and lockstep as above.
The smoke runner includes `browser_finance.js` in the disposable recovery
league. It clicks Meet ask for one to three years, compares the listing,
button, stored offer and confirmation, and checks a stale international
bid in a prior-version window.

`hardening_test.js` exercises one- through five-year minimum contracts,
IL salaries, trade cash, exact payroll equality and stale withdrawals.
International checks include a won and a lost auction, paid trips, pool
trades, automatic advancement, zero remaining funds and direct signing
at 130%. The penalty matrix checks $0.01M below, at and above each of
5%, 15% and 30% for seven pool sizes. See hostile/REPORT.md round 5.

## v2.18.9 roster integrity

Use the same Node, browser and lockstep commands. The Rule 5 suite uses
copies of an engine-drafted club for September IL choices, delegated
activation, temporary cover cleanup, emergency trims, graduation and
the late-season return ledger. Hardening checks winter release, re-release
and a closed market. The smoke runner calls `browser_roster.js` in a
disposable browser context for the decision dialog, AI delegation,
Rule 5 return option, release and waiver notices, payroll and FA listing.
