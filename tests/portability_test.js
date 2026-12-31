// Load the archival QA tools from a working directory outside the checkout.
'use strict';
const assert = require('node:assert/strict');
const os = require('node:os');
const cwd = process.cwd();
try {
  process.chdir(os.tmpdir());
  const league = require('./hostile/load').newSeasonState().league;
  assert.equal(league.teams.length, 30);
  require('./hostile/soak/mint_probe');
} finally {
  process.chdir(cwd);
}
console.log('QA league loader and mint probe passed outside the checkout');
