// Roster transaction engine (bible 11.5, simplified). Owns the mechanical
// moves shared by the daily sim loop (IL placements / activations) and the
// offseason rollover (retirement backfill, promotions).
//
// Scope notes (interim, pre-Phase-8/9): no options tracking, no DFA/waivers,
// no 40-man enforcement beyond list membership, no September expansion.
// Moves are auto-handled for every team (user's included) with news surfaced
// — consistent with Pillar 4's front-office framing until the dedicated
// roster-decision UI grows richer.
window.BBGM_ROSTER = (function () {
  const INJ = () => window.BBGM_INJURIES;

  function overall(p) {
    const r = p.ratings;
    if (p.isPitcher) {
      return r.stuff * 0.3 + r.control * 0.25 + r.movement * 0.2 + r.velocity * 0.15 + r.stamina * 0.1;
    }
    return (r.contactVsR + r.contactVsL) / 2 * 0.3 + (r.powerVsR + r.powerVsL) / 2 * 0.3 +
      r.discipline * 0.15 + r.speed * 0.1 + (r.defense || 50) * 0.1 + (r.arm || 50) * 0.05;
  }

  // Replace every team-config reference to outId with inId (rotation,
  // closer, bullpen roles, both lineups). Used when a player leaves the
  // 26-man for good (demotion, retirement) — NOT for IL stints, where the
  // engine's daily substitution covers the absence and the player slots
  // back in on return.
  function replaceRefs(team, players, outId, inId) {
    const GEN = window.BBGM_PLAYER_GEN;
    const inP = inId ? players[inId] : null;
    const ri = team.rotation.indexOf(outId);
    if (ri >= 0) {
      if (inP && inP.isPitcher) {
        team.rotation[ri] = inId;
      } else {
        // Backfill from the roster rather than shrinking — a rotation that
        // quietly drops to 4 arms hands its survivors 40-start seasons.
        // Best SP-primary arm not already in the rotation (never the
        // closer); he leaves his pen role, since he now starts.
        const cand = team.roster
          .map((id) => players[id])
          .filter((p) => p && p.isPitcher && p.id !== outId &&
            p.id !== team.closer && !team.rotation.includes(p.id))
          .sort((a, b) => {
            const sa = a.primaryPosition === 'SP' ? 0 : 1;
            const sb = b.primaryPosition === 'SP' ? 0 : 1;
            if (sa !== sb) return sa - sb;
            return (b.ratings.stamina || 0) - (a.ratings.stamina || 0);
          })[0];
        if (cand) {
          team.rotation[ri] = cand.id;
          const cbi = (team.bullpen || []).indexOf(cand.id);
          if (cbi >= 0) team.bullpen.splice(cbi, 1);
          const cRoles = team.bullpenRoles || {};
          for (const role in cRoles) {
            const cx = cRoles[role].indexOf(cand.id);
            if (cx >= 0) cRoles[role].splice(cx, 1);
          }
        } else {
          team.rotation.splice(ri, 1);
        }
      }
    }
    if (team.closer === outId) team.closer = (inP && inP.isPitcher) ? inId : null;
    const bi = (team.bullpen || []).indexOf(outId);
    if (bi >= 0) {
      if (inP && inP.isPitcher) team.bullpen[bi] = inId;
      else team.bullpen.splice(bi, 1);
    }
    const roles = team.bullpenRoles || {};
    for (const role in roles) {
      const ix = roles[role].indexOf(outId);
      if (ix >= 0) {
        if (inP && inP.isPitcher) roles[role][ix] = inId;
        else roles[role].splice(ix, 1);
      }
    }
    for (const key of ['lineupRH', 'lineupLH']) {
      for (const spot of team[key] || []) {
        if (spot.playerId !== outId) continue;
        if (inP && !inP.isPitcher && GEN.canPlay(inP, spot.position)) {
          spot.playerId = inId;
        } else {
          // Best eligible roster bat takes the slot; if nobody eligible is
          // free, ANY free roster bat does — an out-of-position stopgap
          // beats a stale reference to a player who left the roster (the
          // engine treats healthy lineup-spec players as playable, so a
          // stale ref would field a minors/traded player).
          const inLineup = new Set(team[key].map((s) => s.playerId));
          const free = team.roster
            .map((id) => players[id])
            .filter((q) => q && !q.isPitcher && !inLineup.has(q.id))
            .sort((a, b) => overall(b) - overall(a));
          const sub = free.find((q) => GEN.canPlay(q, spot.position)) || free[0];
          if (sub) spot.playerId = sub.id;
        }
      }
    }
  }

  // Demotion landing level: the scouts' recommended level, which honors
  // rating, age floors, AND the youth ceiling (12.4 / 0.17.0) — a
  // 20-year-old sent down goes to AA, not AAA, no matter how good he is.
  function demotionLevel(p) {
    const MIN = window.BBGM_MINORS;
    return MIN ? MIN.recommendedLevel(p) : 'AAA';
  }

  // Weakest 26-man player who can be demoted without breaching the
  // roster floors: never the closer, never a catcher when only two are
  // rostered, never an SP-primary when only five are (0.44.1 — shared by
  // the trade trim and waiver claims so every path enforces the same
  // protections). The fallback may relax composition floors, never
  // the explicit exclusions or the Rule 5 obligation.
  function weakestDemotable(team, players, excludeIds = []) {
    const roster = team.roster.map((id) => players[id]).filter(Boolean);
    const cCount = roster.filter((q) => !q.isPitcher && q.primaryPosition === 'C').length;
    const spCount = roster.filter((q) => q.isPitcher && q.primaryPosition === 'SP').length;
    // Composition floors (0.75.2, soak finding): trade trims and waiver
    // claims picked the weakest by OVR with no side-of-the-roster guard,
    // so clubs bled position players one trim at a time until a 26-man
    // carried 17 arms and 9 bats — one day-to-day knock from a lineup
    // the sim cannot field (the "hitters 7 < 8" crash). A hitter is
    // untouchable at 12 bats, an arm at 11.
    const hitCount = roster.filter((q) => !q.isPitcher).length;
    const pitCount = roster.length - hitCount;
    const byOverall = (a, b) => overall(a) - overall(b);
    const eligible = roster.filter((q) => !excludeIds.includes(q.id) && q.id !== team.closer &&
        !q.rule5 &&  // Rule 5 picks can't be trimmed to the farm (§26)
        !(q.primaryPosition === 'C' && cCount <= 2) &&
        !(q.primaryPosition === 'SP' && spCount <= 5) &&
        !(!q.isPitcher && hitCount <= 12) &&
        !(q.isPitcher && pitCount <= 11))
      .sort(byOverall);
    if (eligible.length) return eligible[0];
    const anyone = roster.filter((q) => !q.rule5 && !excludeIds.includes(q.id)).sort(byOverall);
    return anyone[0] || null;
  }

  // Healthy minor leaguers of the given type, ranked: position need first
  // (a catcher for a catcher), then level (AAA preferred), then talent.
  // The full list feeds the user's call-up decision modal (0.21.0);
  // bestCallUp keeps returning the AI's top pick.
  function callUpCandidates(team, players, isPitcher, positionNeed) {
    const inj = INJ();
    // 'A+' kept for saves loaded mid-migration (merged into A in 0.12).
    const levelRank = { AAA: 0, AA: 1, 'A+': 2, A: 2, Rookie: 3 };
    const cands = (team.minors || [])
      .map((id) => players[id])
      .filter((p) => p && p.isPitcher === isPitcher && inj.isAvailable(p));
    cands.sort((a, b) => {
      if (positionNeed) {
        const an = a.primaryPosition === positionNeed ? 0 : 1;
        const bn = b.primaryPosition === positionNeed ? 0 : 1;
        if (an !== bn) return an - bn;
      }
      const la = levelRank[a.rosterStatus] != null ? levelRank[a.rosterStatus] : 5;
      const lb = levelRank[b.rosterStatus] != null ? levelRank[b.rosterStatus] : 5;
      if (la !== lb) return la - lb;
      return overall(b) - overall(a);
    });
    return cands;
  }

  function bestCallUp(team, players, isPitcher, positionNeed) {
    return callUpCandidates(team, players, isPitcher, positionNeed)[0] || null;
  }

  // Move an injured player from the 26-man to the team IL list and call up
  // a replacement so the roster stays at strength. Returns { callUp } (the
  // promoted player or null). Only for IL-type injuries — day-to-day
  // players stay on the roster.
  // What the injured player's absence needs covered: his catcher spot, or
  // his rotation turn if he holds a slot. Shared by the AI move and the
  // user's decision modal so both rank candidates the same way.
  function callUpNeedFor(team, player) {
    const rSlot = (team.rotation || []).indexOf(player.id);
    return player.primaryPosition === 'C' ? 'C' : (rSlot >= 0 ? 'SP' : null);
  }

  // Promote a specific minors player to cover an IL'd player's spot. The
  // second half of placeOnILWithMove, factored out so the user's deferred
  // call-up decision (0.21.0) executes through the same code as the AI's.
  function executeILCallUp(state, team, injured, callUp) {
    if (!callUp) return null;
    // Stale-decision guard (0.62.2): the user's deferred call-up choice
    // (0.21.0 sim stop) can sit queued for days while the vacancy fills
    // another way — the Team tab's fill button, a waiver claim, an FA
    // signing. Executing the stale pick then ran a 27-man roster with no
    // validation on this path. The same-tick AI flow always runs right
    // after the injured man vacates (25), so this never blocks it.
    if (team.roster.length >= 26) return null;
    const rSlot = (team.rotation || []).indexOf(injured.id);
    const mi = team.minors.indexOf(callUp.id);
    if (mi >= 0) team.minors.splice(mi, 1);
    team.roster.push(callUp.id);
    callUp.status = 'active';
    callUp.rosterStatus = '26-man';
    // Remember who this call-up covers, so activation reverses it.
    callUp.ilCallUpFor = injured.id;
    if (callUp.isPitcher && rSlot >= 0) {
      // Cover the rotation hole directly.
      team.rotation[rSlot] = callUp.id;
    } else if (callUp.isPitcher) {
      // A called-up reliever slots into the pen as depth.
      if (!team.bullpen.includes(callUp.id)) team.bullpen.push(callUp.id);
      const roles = team.bullpenRoles || (team.bullpenRoles = { setup: [], middle: [], long: [], mopup: [] });
      if (!Object.values(roles).some((arr) => arr.includes(callUp.id))) roles.middle.push(callUp.id);
    }
    return callUp;
  }

  // opts.skipCallUp (0.21.0): move the player to the IL but leave the
  // roster spot open — the user has a sim-stop set and will choose the
  // call-up himself (executeILCallUp), or elect to play short.
  function placeOnILWithMove(state, team, player, opts = {}) {
    const players = state.players;
    const ri = team.roster.indexOf(player.id);
    if (ri >= 0) team.roster.splice(ri, 1);
    if (!Array.isArray(team.il)) team.il = [];
    if (!team.il.includes(player.id)) team.il.push(player.id);
    player.rosterStatus = 'IL';

    if (opts.skipCallUp) return { callUp: null };

    // A rotation starter's IL stint used to leave his slot in place, and
    // pickStarter's "first available arm" walk funneled every one of those
    // starts to the adjacent healthy starters — 50-start seasons when a
    // rotation carried two long-term holes. The call-up takes the injured
    // starter's rotation turn instead, like a real team.
    const need = callUpNeedFor(team, player);
    const callUp = executeILCallUp(state, team, player,
      bestCallUp(team, players, player.isPitcher, need));
    return { callUp };
  }

  // A healthy roster pitcher must belong to SOMETHING — rotation, pen, or
  // the closer's chair — or the engine never uses him (pickStarter and
  // chooseReliever read only those lists). A returning IL pitcher's config
  // spots normally survive his stint untouched, but any mid-stint rebuild
  // (trade, roster swap, role conversion, waiver claim — every safeRebuild
  // path) rebuilds configs from the 26-man only and purges IL'd players.
  // This was a real bug: an activated starter sat on the roster for weeks
  // belonging to no staff list. Called at every activateFromIL exit.
  function ensureStaffIntegration(state, team, p) {
    if (!p.isPitcher) return; // bench hitters are used via subs/rest — fine
    const players = state.players;
    if ((team.rotation || []).includes(p.id) ||
        (team.bullpen || []).includes(p.id) || team.closer === p.id) return;
    // Best case: his stint cover still holds his old rotation slot.
    const slot = (team.rotation || []).findIndex((id) => {
      const q = players[id];
      return q && q.ilCallUpFor === p.id;
    });
    if (slot >= 0 && p.primaryPosition === 'SP') {
      const cover = players[team.rotation[slot]];
      team.rotation[slot] = p.id;
      delete cover.ilCallUpFor;
      if (team.roster.includes(cover.id) && !team.bullpen.includes(cover.id) &&
          !(team.rotation || []).includes(cover.id)) {
        team.bullpen.push(cover.id);
        const roles = team.bullpenRoles || (team.bullpenRoles = { setup: [], middle: [], long: [], mopup: [] });
        if (!Object.values(roles).some((arr) => arr.includes(cover.id))) roles.middle.push(cover.id);
      }
      return;
    }
    if (p.primaryPosition === 'SP') {
      // A purged starter with no cover slot to reclaim: the manager
      // re-sorts the whole staff around him (top-5 SPs take the rotation).
      safeRebuild(state, team);
      return;
    }
    // A returning relief arm always has a pen chair — unless he is a
    // rotation arm (v2.18.0 soak catch: an activated starter listed in
    // both starved his own rest clock → the 40-start season).
    if (!team.bullpen.includes(p.id) && !(team.rotation || []).includes(p.id)) team.bullpen.push(p.id);
    const roles = team.bullpenRoles || (team.bullpenRoles = { setup: [], middle: [], long: [], mopup: [] });
    if (!Object.values(roles).some((arr) => arr.includes(p.id))) roles.middle.push(p.id);
  }

  // Use the same choices for the decision dialog and delegated returns.
  // A Rule 5 pick is protected even if an old save marks him as IL cover.
  function returnCandidates(team, players, player) {
    const inj = INJ();
    return team.roster.map(id => players[id])
      .filter(p => p && !p.rule5 && p.id !== player.id &&
        p.isPitcher === player.isPitcher && inj.isAvailable(p))
      .sort((a, b) => Number(b.ilCallUpFor === player.id) - Number(a.ilCallUpFor === player.id) ||
        overall(a) - overall(b));
  }

  // Return a recovered player from the IL. A blocked choice leaves the
  // entire move pending. Otherwise sentDown names the demotion, if any.
  // opts.downId (0.21.0): the user picked who goes down — honor it instead
  // of the default (the stint's cover, else the weakest same-type player).
  function activateFromIL(state, team, player, opts = {}) {
    const players = state.players;
    // Decide before moving either player. A stale explicit choice must
    // never silently option a different player.
    let down = null;
    if (team.roster.length >= 26 && !team.roster.includes(player.id)) {
      const choices = returnCandidates(team, players, player);
      down = opts.downId ? choices.find(p => p.id === opts.downId)
        : choices[0] || weakestDemotable(team, players);
      if (!down) return { sentDown: null, blocked: true };
    }
    function finish(sentDown) {
      // Staff integration needs the cover marker to reclaim a rotation
      // slot. Afterwards a retained cover is a normal roster member.
      ensureStaffIntegration(state, team, player);
      for (const id of team.roster) {
        if (players[id]?.ilCallUpFor === player.id) delete players[id].ilCallUpFor;
      }
      return { sentDown };
    }
    const ii = (team.il || []).indexOf(player.id);
    if (ii >= 0) team.il.splice(ii, 1);
    if (!team.roster.includes(player.id)) team.roster.push(player.id);
    player.rosterStatus = '26-man';
    player.status = 'active';

    if (team.roster.length <= 26) {
      // Played short — no demotion needed. But if the stint's cover still
      // holds the returning starter's rotation slot, reclaim it here too:
      // skipping the reclaim left the healed starter on the roster but
      // never starting again (and the cover flagged first-out forever).
      if (player.isPitcher && !(team.rotation || []).includes(player.id)) {
        const cover = team.roster
          .map((id) => players[id])
          .find((p) => p && p.ilCallUpFor === player.id);
        if (cover) {
          const cSlot = (team.rotation || []).indexOf(cover.id);
          if (cSlot >= 0) {
            team.rotation[cSlot] = player.id;
            // The cover stays up as pen depth.
            if (!team.bullpen.includes(cover.id) && !(team.rotation || []).includes(cover.id)) team.bullpen.push(cover.id);
            const roles = team.bullpenRoles || (team.bullpenRoles = { setup: [], middle: [], long: [], mopup: [] });
            if (!Object.values(roles).some((arr) => arr.includes(cover.id))) roles.middle.push(cover.id);
          }
          delete cover.ilCallUpFor;
        }
      }
      return finish(null);
    }

    if (!down) return { sentDown: null };
    const ri = team.roster.indexOf(down.id);
    if (ri >= 0) team.roster.splice(ri, 1);
    team.minors.push(down.id);
    down.status = 'minors';
    down.rosterStatus = demotionLevel(down);
    delete down.ilCallUpFor;
    // If the demoted cover held a rotation slot (a call-up covering an
    // IL'd starter's turn), the returning pitcher reclaims it BEFORE the
    // scrub below — replaceRefs(…, null) would splice the slot and shrink
    // the rotation permanently.
    const rSlot = (team.rotation || []).indexOf(down.id);
    if (rSlot >= 0 && player.isPitcher && !team.rotation.includes(player.id)) {
      team.rotation[rSlot] = player.id;
    }
    // Scrub the demoted player from any remaining team config (he may have
    // been slotted into the bullpen as call-up depth). The returning
    // player's lineup/bullpen ids USUALLY survived the stint — but a
    // mid-stint rebuild purges IL'd players, so verify he's back in the
    // staff before finishing (ensureStaffIntegration).
    replaceRefs(team, players, down.id, null);
    return finish(down);
  }

  // Collision-safe id for players generated into an existing save (the
  // generation module's counter resets on reload). Shared by the offseason
  // backfill and emergency in-season signings.
  function newPlayerId(state) {
    if (!state.meta.nextGenId) state.meta.nextGenId = 1;
    return `g${state.meta.currentDate.year}_${state.meta.nextGenId++}`;
  }

  // Guaranteed-convergent team config rebuild. assignLineupsAndPitching can
  // fail on solvable-looking rosters (greedy lineup matching) or on rosters
  // that roster churn left short somewhere. Each retry fixes the named
  // deficiency with a promotion or a generated depth signing whose PRIMARY
  // position is the missing one, so every attempt strictly reduces the
  // failure space. Throws (fail loud) only if ten repairs somehow don't
  // converge — which would indicate a real bug, not an unlucky roster.
  function safeRebuild(state, team, rebuildOpts) {
    const GEN = window.BBGM_PLAYER_GEN;
    const players = state.players;
    // The team's manager shapes the batting order (17.7). League-average
    // style when unstaffed.
    const STAFF = window.BBGM_STAFF;
    const tendencies = STAFF ? STAFF.tendenciesFor(state, team) : null;
    const opts = { lineupStyle: tendencies ? tendencies.lineupStyle : undefined };
    let lastErr = null;
    // Patches added on earlier attempts are protected from make-room
    // demotion — without this, "add an RF, demote the weakest hitter"
    // can demote the RF added one attempt ago and loop forever.
    const protectedIds = new Set(team.roster.filter(id => players[id]?.rule5));
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        GEN.assignLineupsAndPitching(Math.random, team, players, opts);
        // 0.75.2's mirror for the mound (2.2.0, STL soak crash): assign
        // "succeeds" with an 11-arm org — 5 SP + closer + 5 pen — and
        // the readiness validator rightly refuses it at rollover. A real
        // club promotes its best farm arm, or signs a depth journeyman
        // when the org is truly dry. Patch and re-run. OPT-IN (the
        // rollover site): mid-season and offseason legitimately play
        // short, and the daily flows expect no silent promotions.
        if (!rebuildOpts || !rebuildOpts.enforcePitchingFloor) return;
        const rotShort = !Array.isArray(team.rotation) || team.rotation.length < 5;
        const penShort = !Array.isArray(team.bullpen) || team.bullpen.length < 6;
        if (!rotShort && !penShort) return;
        // Grown arms only — a thin org signs a journeyman before it
        // rushes its teenage prospects into mop-up work.
        let arm = (team.minors || []).map((id) => players[id])
          .filter((p) => p && p.isPitcher && p.age >= 22 && !protectedIds.has(p.id))
          .sort((a, b) => overall(b) - overall(a))[0];
        if (arm) {
          team.minors.splice(team.minors.indexOf(arm.id), 1);
        } else {
          arm = GEN.generateNewPlayer(Math.random, team, {
            slotPos: rotShort ? 'SP' : 'RP', tier: 'depth', isProspect: false,
            ageRange: { mean: 27, stdev: 2, min: 23, max: 32 },
            status: 'active', rosterStatus: '26-man',
            id: newPlayerId(state),
          });
          window.BBGM_PROGRESSION.alignBirthdate(arm, state.meta.currentDate);
          players[arm.id] = arm;
        }
        team.roster.push(arm.id);
        arm.status = 'active';
        arm.rosterStatus = '26-man';
        protectedIds.add(arm.id);
        if (team.roster.length > 26) {
          const roster = team.roster.map((id) => players[id]).filter(Boolean);
          const cCount = roster.filter((q) => !q.isPitcher && q.primaryPosition === 'C').length;
          const down = roster
            .filter((q) => !q.isPitcher && !protectedIds.has(q.id) &&
              !(q.primaryPosition === 'C' && cCount <= 2))
            .sort((a, b) => overall(a) - overall(b))[0];
          if (down) {
            team.roster.splice(team.roster.indexOf(down.id), 1);
            team.minors.push(down.id);
            down.status = 'minors';
            down.rosterStatus = demotionLevel(down);
            replaceRefs(team, players, down.id, null);
          }
        }
        lastErr = lastErr || new Error(`${team.abbr || team.id}: pitching floor repair did not converge`);
        continue;
      } catch (e) {
        lastErr = e;
        const m = /position (\w+)/.exec(e.message || '');
        const isLineupHole = !!m;
        const pos = m ? m[1] : null;

        if (isLineupHole) {
          // Prefer an org player whose PRIMARY is the missing position —
          // secondary-eligible players can be re-consumed by the greedy
          // matcher. Otherwise generate one.
          let patch = (team.minors || []).map((id) => players[id])
            .filter((p) => p && !p.isPitcher && p.primaryPosition === pos)
            .sort((a, b) => overall(b) - overall(a))[0];
          if (patch) {
            team.minors.splice(team.minors.indexOf(patch.id), 1);
          } else {
            patch = GEN.generateNewPlayer(Math.random, team, {
              slotPos: pos, tier: 'depth', isProspect: false,
              ageRange: { mean: 27, stdev: 2, min: 23, max: 32 },
              status: 'active', rosterStatus: '26-man',
              id: newPlayerId(state),
            });
            // Audit W1 (0.67.1): makePlayer stamps a START_YEAR birth
            // year; without re-anchoring, the birthday tick ages this
            // patch by the save's entire elapsed years the next morning.
            window.BBGM_PROGRESSION.alignBirthdate(patch, state.meta.currentDate);
            players[patch.id] = patch;
          }
          team.roster.push(patch.id);
          patch.status = 'active';
          patch.rosterStatus = '26-man';
          protectedIds.add(patch.id);
          // Make room: weakest hitter who isn't a needed catcher, isn't
          // the patch itself, and isn't a previous attempt's patch.
          if (team.roster.length > 26) {
            const roster = team.roster.map((id) => players[id]).filter(Boolean);
            const cCount = roster.filter((p) => !p.isPitcher && p.primaryPosition === 'C').length;
            const down = roster
              .filter((p) => !p.isPitcher && !protectedIds.has(p.id) &&
                !(p.primaryPosition === 'C' && cCount <= 2))
              .sort((a, b) => overall(a) - overall(b))[0];
            if (down) {
              team.roster.splice(team.roster.indexOf(down.id), 1);
              team.minors.push(down.id);
              down.status = 'minors';
              down.rosterStatus = demotionLevel(down);
              replaceRefs(team, players, down.id, null);
            }
          }
        } else {
          // Pitching-side failure (e.g. no closer candidate / empty staff):
          // add an arm.
          const p = GEN.generateNewPlayer(Math.random, team, {
            slotPos: 'RP', tier: 'depth', isProspect: false,
            ageRange: { mean: 27, stdev: 2, min: 23, max: 32 },
            status: 'active', rosterStatus: '26-man',
            id: newPlayerId(state),
          });
          window.BBGM_PROGRESSION.alignBirthdate(p, state.meta.currentDate); // 0.67.1
          players[p.id] = p;
          team.roster.push(p.id);
          protectedIds.add(p.id);
          // Make room like the lineup-hole branch does — without this,
          // repeated pitching-side repairs left rosters above 26.
          if (team.roster.length > 26) {
            const roster = team.roster.map((id) => players[id]).filter(Boolean);
            const spCount = roster.filter((q) => q.isPitcher && q.primaryPosition === 'SP').length;
            const down = roster
              .filter((q) => q.isPitcher && !protectedIds.has(q.id) &&
                q.id !== team.closer &&
                !(q.primaryPosition === 'SP' && spCount <= 5))
              .sort((a, b) => overall(a) - overall(b))[0];
            if (down) {
              team.roster.splice(team.roster.indexOf(down.id), 1);
              team.minors.push(down.id);
              down.status = 'minors';
              down.rosterStatus = demotionLevel(down);
              replaceRefs(team, players, down.id, null);
            }
          }
        }
      }
    }
    throw lastErr;
  }

  // ---- Role-conversion attribute shift (0.39.0, reworked 0.40.0) ---------
  // The real-baseball trade behind an SP↔RP conversion. Out of the pen a
  // pitcher airs it out in one-inning bursts — velocity +2, stuff +1,
  // live rating AND hidden ceiling (progression clamps live to ceiling;
  // the lift caps at 82 like ceiling breakouts). His long-outing
  // conditioning is NOT docked up front — it fades season by season in
  // the pen instead (progression.js pen-stamina erosion toward ~55).
  //
  // Rotation-ward there is no eligibility gate (0.40.0): ANY arm can be
  // stretched out, but the cost scales with how much stamina he has to
  // build toward a starter's ~60 — the pen bump comes back off (−2
  // velocity / −1 stuff) plus 0.15 velocity and 0.10 stuff per point of
  // stamina shortfall. A 58-stamina swingman pays about the base; a
  // 30-grade-stamina flamethrower pays velocity −6.5 / stuff −4 — ruinous
  // unless the arm is so talented the wreckage still starts. Flip-
  // flopping strictly loses: the return leg always costs at least what
  // the pen leg gave, and pen years erode the stamina that prices it.
  // Returns { velocity: [from, to], stuff: [from, to] } (the applied
  // pairs) for the caller's toast.
  const ROLE_SHIFT = { velocity: 2, stuff: 1 };
  const SP_STAMINA_PAR = 60;                       // a starter's baseline
  const STRETCH_RATE = { velocity: 0.15, stuff: 0.10 }; // per point short
  // ROLE_CEIL_CAP was 82 before the 80 wall (§23.18) — the pen bump
  // could lift a high-70s velo/stuff ceiling past 80, the cone's
  // window-follow mirrored it up, and a rating could ride the raised
  // ceiling over the wall (the harness's WALL BREACH sighting). The
  // scale ends at 80 for conversions like everything else.
  const ROLE_HARD_MIN = 20, ROLE_CEIL_CAP = 80;

  // The would-be deltas of converting `p` to `toPos`, WITHOUT mutating —
  // feeds the UI note so the price is on the sticker before the tap.
  // null when no shift applies (same pen family, hitters).
  function roleShiftPreview(p, toPos) {
    if (!p.isPitcher || !p.hidden || !p.hidden.ceiling) return null;
    const penWard = toPos !== 'SP';
    if (penWard === (p.primaryPosition !== 'SP')) return null;
    if (penWard) return { velocity: ROLE_SHIFT.velocity, stuff: ROLE_SHIFT.stuff };
    const short = Math.max(0, SP_STAMINA_PAR - (p.ratings.stamina != null ? p.ratings.stamina : SP_STAMINA_PAR));
    return {
      velocity: -Math.round((ROLE_SHIFT.velocity + STRETCH_RATE.velocity * short) * 10) / 10,
      stuff: -Math.round((ROLE_SHIFT.stuff + STRETCH_RATE.stuff * short) * 10) / 10,
      staminaShort: Math.round(short * 10) / 10,
    };
  }

  function applyRoleShift(p, toPos) {
    const deltas = roleShiftPreview(p, toPos);
    if (!deltas) return null;
    const clamp01 = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const out = {};
    for (const k of ['velocity', 'stuff']) {
      const d = deltas[k];
      const c = p.hidden.ceiling[k];
      if (c != null) {
        p.hidden.ceiling[k] = Math.round(clamp01(c + d, ROLE_HARD_MIN, ROLE_CEIL_CAP) * 10) / 10;
      }
      // Overachiever (0.58.0): a role shift moves the hidden destiny by
      // the same amount, or the ceiling creep would quietly refund a
      // stretch-out's cost / double-pay the pen bump.
      const g = p.hidden.growth;
      if (g && g.dest && g.dest[k] != null) {
        g.dest[k] = Math.round(clamp01(g.dest[k] + d, ROLE_HARD_MIN, ROLE_CEIL_CAP) * 10) / 10;
      }
      const cur = p.ratings[k];
      if (cur != null) {
        const ceil = p.hidden.ceiling[k] != null ? p.hidden.ceiling[k] : ROLE_CEIL_CAP;
        p.ratings[k] = Math.round(clamp01(cur + d, ROLE_HARD_MIN, ceil) * 10) / 10;
        out[k] = [cur, p.ratings[k]];
      }
    }
    return out;
  }

  // ---- Merit-based mid-season moves (0.38.0 — bible 12.5 amendment) ------
  // In-season development ticks mean a farmhand's big year now shows up in
  // his ratings DURING the season, so orgs act on it in-season too. Called
  // daily by the sim loop; gates itself internally:
  //  - WEEKLY (days 1/8/15/22/29, Apr 15 – Aug 31): for each org, if the
  //    best healthy AAA/AA farmhand clearly outplays the weakest same-side
  //    26-man regular (overall gap ≥ MS_GAP), swap them.
  //  - MONTHLY (1st of Jun/Jul/Aug): farmhands who have badly outgrown
  //    their level (levelFitDelta ≥ 2) climb the ladder mid-season.
  // The user's club executes swaps only when opts.userAuto (promotion sim
  // stop OFF); otherwise a qualifying swap comes back as a 'suggestion'
  // event for the UI to surface without touching the roster.
  const MS_GAP = 3;        // farmhand must beat the incumbent by this much
  const MS_COOLDOWN = 21;  // days before the same player can move again

  function dayIndex(d) { return d.year * 372 + d.month * 31 + d.day; }

  // Veteran assignment consent (0.72.0, user request: "not all veterans
  // would accept the move to the minors"). Five years of MLB service buy
  // the right to refuse an assignment — a man with a resume doesn't
  // report to Toledo, he makes you cut him. Fringe vets (sub-48 OVR)
  // sometimes swallow their pride and take the uniform anyway (~40%),
  // deterministic per (player, year) so a reload can't change his mind.
  function acceptsMinors(p, year) {
    // Rule 5 (v2.17.0, §26): a pick can't be optioned down, period —
    // the doors say no before the veteran-consent rules even look.
    // Flags clear at the rollover, so presence means the obligation is
    // live. (The user's send-down flow shows the offer-back modal
    // instead of the vet-refusal copy — team.js branches first.)
    if (p.rule5) return false;
    if (((p.serviceTime && p.serviceTime.years) || 0) < 5) return true;
    if (overall(p) >= 48) return false;
    let h = (year || 0) >>> 0;
    const s = String(p.id);
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return (h % 10) < 4;
  }

  function msSwapForTeam(state, team, today, execute) {
    const players = state.players;
    const inj = INJ();
    const idx = dayIndex(today);
    const farm = (team.minors || [])
      .map((id) => players[id])
      .filter((p) => p && (p.rosterStatus === 'AAA' || p.rosterStatus === 'AA') &&
        inj.isAvailable(p) && !(p.msMoved && idx - p.msMoved < MS_COOLDOWN));
    if (!farm.length) return null;
    const roster = team.roster.map((id) => players[id]).filter(Boolean);
    const cCount = roster.filter((p) => !p.isPitcher && p.primaryPosition === 'C').length;
    const spCount = roster.filter((p) => p.isPitcher && p.primaryPosition === 'SP').length;

    let best = null;
    for (const side of [false, true]) {
      const up = farm.filter((p) => p.isPitcher === side)
        .sort((a, b) => overall(b) - overall(a))[0];
      if (!up) continue;
      const down = roster.filter((p) => {
        if (p.isPitcher !== side) return false;
        if (!inj.isAvailable(p)) return false;    // never demote the hurt
        if (p.ilCallUpFor) return false;          // stint covers leave via activation
        if (p.msMoved && idx - p.msMoved < MS_COOLDOWN) return false;
        if (!acceptsMinors(p, today.year)) return false; // the vet says no (0.72.0)
        if (side) {
          if (p.id === team.closer) return false;
          if (p.primaryPosition === 'SP' && spCount <= 5 && up.primaryPosition !== 'SP') return false;
        } else if (p.primaryPosition === 'C' && cCount <= 2 && up.primaryPosition !== 'C') {
          return false;
        }
        return true;
      }).sort((a, b) => overall(a) - overall(b))[0];
      if (!down) continue;
      const gap = overall(up) - overall(down);
      if (gap < MS_GAP) continue;
      if (!best || gap > best.gap) best = { up, down, gap };
    }
    if (!best) return null;
    if (!execute) return { type: 'suggestion', teamId: team.id, upId: best.up.id, downId: best.down.id };

    const { up, down } = best;
    const ri = team.roster.indexOf(down.id);
    if (ri >= 0) team.roster.splice(ri, 1);
    down.status = 'minors';
    down.rosterStatus = demotionLevel(down);
    down.msMoved = idx;
    const mi = team.minors.indexOf(up.id);
    if (mi >= 0) team.minors.splice(mi, 1);
    team.minors.push(down.id);
    team.roster.push(up.id);
    up.status = 'active';
    up.rosterStatus = '26-man';
    up.msMoved = idx;
    // Hand the departing player's lineup/staff spots to the arrival where
    // legal; the fallbacks inside replaceRefs cover the rest, and
    // ensureStaffIntegration guarantees a promoted arm belongs to a staff
    // list even when the demoted player held none.
    replaceRefs(team, players, down.id, up.id);
    ensureStaffIntegration(state, team, up);
    return { type: 'swap', teamId: team.id, upId: up.id, downId: down.id };
  }

  // Composition repair (0.75.2): the weekly cure for the drifted 26-man
  // the floors above can no longer prevent (rosters inherited from old
  // saves, IL churn, degenerate trades). A club short of 12 bats or 11
  // arms promotes the best healthy farmhand of the missing type and
  // sends down the weakest consenting player from the surplus side —
  // repeatedly, until the roster can survive a bad week. Merit gaps and
  // swap cooldowns don't apply: this is triage, not development.
  function msCompositionRepair(state, team, today) {
    const players = state.players;
    const inj = INJ();
    const idx = dayIndex(today);
    const events = [];
    let guard = 0;
    while (guard++ < 4) {
      const roster = team.roster.map((id) => players[id]).filter(Boolean);
      const hitCount = roster.filter((p) => !p.isPitcher).length;
      const pitCount = roster.length - hitCount;
      const needPitcher = pitCount < 11;
      const needHitter = hitCount < 12;
      if (!needHitter && !needPitcher) return events;
      const wantPitcher = needPitcher; // the missing type comes up
      const up = (team.minors || []).map((id) => players[id])
        .filter((p) => p && p.isPitcher === wantPitcher && inj.isAvailable(p) &&
          (p.rosterStatus === 'AAA' || p.rosterStatus === 'AA' || p.rosterStatus === 'A'))
        .sort((a, b) => overall(b) - overall(a))[0];
      if (!up) { // barren farm — nothing to promote
        events.push({ type: 'compStall', teamId: team.id, reason: 'noFarm', hit: hitCount, pit: pitCount });
        return events;
      }
      const down = roster.filter((p) => {
        if (p.isPitcher === wantPitcher) return false; // surplus side only
        if (!inj.isAvailable(p)) return false;
        if (p.ilCallUpFor) return false;
        if (p.id === team.closer) return false;
        if (p.isPitcher && p.primaryPosition === 'SP' &&
            roster.filter((q) => q.isPitcher && q.primaryPosition === 'SP').length <= 5) return false;
        if (!p.isPitcher && p.primaryPosition === 'C' &&
            roster.filter((q) => !q.isPitcher && q.primaryPosition === 'C').length <= 2) return false;
        if (!acceptsMinors(p, today.year)) return false; // the vet says no (0.72.0)
        return true;
      }).sort((a, b) => overall(a) - overall(b))[0];
      if (!down) { // everybody on the surplus side is protected or refused
        // Crisis fallback: below a fieldable margin (fewer than 10 bats
        // or 9 arms) every excuse expires. The real-world move when the
        // veteran refuses assignment is a DFA — 0.72.0's own rule — so
        // the weakest unprotected surplus player hits the wire and the
        // farmhand comes up anyway.
        const critical = wantPitcher ? pitCount < 9 : hitCount < 10;
        const WV = window.BBGM_WAIVERS;
        const victim = !critical || !WV || !WV.place ? null : roster.filter((p) => {
          if (p.isPitcher === wantPitcher) return false;
          if (!inj.isAvailable(p)) return false;
          if (p.ilCallUpFor || p.rule5) return false;
          if (p.id === team.closer) return false;
          if (p.isPitcher && p.primaryPosition === 'SP' &&
              roster.filter((q) => q.isPitcher && q.primaryPosition === 'SP').length <= 5) return false;
          if (!p.isPitcher && p.primaryPosition === 'C' &&
              roster.filter((q) => !q.isPitcher && q.primaryPosition === 'C').length <= 2) return false;
          return true;
        }).sort((a, b) => overall(a) - overall(b))[0];
        if (victim) {
          WV.place(state, team, victim);
          const vi = team.minors.indexOf(up.id);
          if (vi >= 0) team.minors.splice(vi, 1);
          team.roster.push(up.id);
          up.status = 'active';
          up.rosterStatus = '26-man';
          up.msMoved = idx;
          ensureStaffIntegration(state, team, up);
          events.push({ type: 'compFix', teamId: team.id, upId: up.id, downId: victim.id, dfa: true });
          continue;
        }
        const surplus = roster.filter((p) => p.isPitcher !== wantPitcher);
        const refusals = surplus.filter((p) => inj.isAvailable(p) && !p.ilCallUpFor &&
          p.id !== team.closer && !acceptsMinors(p, today.year)).length;
        events.push({ type: 'compStall', teamId: team.id,
          reason: refusals ? `refusals:${refusals}` : 'protected', hit: hitCount, pit: pitCount });
        return events;
      }
      const ri = team.roster.indexOf(down.id);
      if (ri >= 0) team.roster.splice(ri, 1);
      down.status = 'minors';
      down.rosterStatus = demotionLevel(down);
      down.msMoved = idx;
      const mi = team.minors.indexOf(up.id);
      if (mi >= 0) team.minors.splice(mi, 1);
      team.minors.push(down.id);
      team.roster.push(up.id);
      up.status = 'active';
      up.rosterStatus = '26-man';
      up.msMoved = idx;
      replaceRefs(team, players, down.id, up.id);
      ensureStaffIntegration(state, team, up);
      events.push({ type: 'compFix', teamId: team.id, upId: up.id, downId: down.id });
    }
    return events;
  }

  // League minimum on the active roster (v2.18.0, hostile QA): a farmhand
  // called up on a minor-league deal kept his $0.3M on the 26-man.
  function enforceMinimumPay(state, team) {
    let fixed = 0;
    for (const id of team.roster || []) {
      const p = state.players[id];
      if (!p || !p.contract) continue;
      if ((p.contract.annualSalary || 0) < 0.74) {
        const yrs = Math.max(1, p.contract.years || 1);
        p.contract.annualSalary = 0.74;
        p.contract.totalValue = Math.round(0.74 * yrs * 100) / 100;
        fixed++;
      }
    }
    return fixed;
  }

  function midSeasonMoves(state, today, opts = {}) {
    const events = [];
    if (state.meta && state.meta.offseasonPhase) return events;
    if (today.day === 1 || today.day === 15) for (const t of state.league.teams) enforceMinimumPay(state, t);
    const m = today.month, d = today.day;
    if (!((m === 4 && d >= 15) || (m >= 5 && m <= 8))) return events;
    const weekly = d === 1 || d === 8 || d === 15 || d === 22 || d === 29;
    const levelDay = d === 1 && m >= 6 && m <= 8;
    if (!weekly && !levelDay) return events;
    const MIN = window.BBGM_MINORS;
    const userId = state.meta.userTeamId;

    for (const team of state.league.teams) {
      if (weekly) {
        const isUser = team.id === userId;
        // Rule 5 conscience + self-heal (v2.17.0, §26): shared here so
        // the harness and the app enforce the stick rule identically.
        if (window.BBGM_RULE5) {
          events.push(...window.BBGM_RULE5.aiStickTick(state, team, today));
        }
        // Composition triage first (0.75.2) — AI clubs only; the user's
        // roster is the user's to shape, and the engine-side floors
        // already stop drift on every path the user doesn't drive.
        if (!isUser) {
          const fixes = msCompositionRepair(state, team, today);
          if (fixes.length) events.push(...fixes);
        }
        const ev = msSwapForTeam(state, team, today, !isUser || !!opts.userAuto);
        if (ev) events.push(ev);
      }
      if (levelDay && MIN) {
        for (const id of (team.minors || []).slice()) {
          const p = state.players[id];
          if (!p || p.status !== 'minors') continue;
          if (MIN.levelFitDelta(p) < 2) continue;
          const from = p.rosterStatus;
          MIN.reassignLevel(p);
          if (p.rosterStatus !== from) {
            events.push({ type: 'level', teamId: team.id, upId: p.id, from, to: p.rosterStatus });
          }
        }
      }
    }
    return events;
  }

  // ---- Failed-hitter-to-mound conversion (0.62.0) --------------------------
  // The Kenley Jansen / Sean Doolittle path: a minors position player
  // whose bat has died but whose arm hasn't gets a second life as a
  // relief project. Rare by construction — the candidate needs a dead
  // bat AND a cannon in the prospect window.
  function moundCandidate(p) {
    if (!p || p.retired || p.isPitcher) return false;
    if (p.status !== 'minors') return false;
    if (p.age < 23 || p.age > 27) return false;
    if (overall(p) >= 42) return false;                 // the bat is dead
    const arm = p.ratings.arm || 0;
    const armCeil = (p.hidden && p.hidden.ceiling && p.hidden.ceiling.arm) || arm;
    return arm >= 58 && armCeil >= 60;                  // the arm isn't
  }

  // Rebuilds the player as a raw relief arm: velocity inherits the
  // cannon, everything else starts raw with real-but-modest ceilings
  // (control is the classic conversion problem). Hidden identity resets
  // to reliever_conv — curve state, growth destiny, and scout stamps
  // from his hitter life are wiped so every downstream system re-reads
  // him fresh. Old hitter stat lines stay: the career happened.
  function convertToMound(p) {
    const r1 = (x) => Math.round(x * 10) / 10;
    const cl = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const arm = p.ratings.arm || 55;
    const armCeil = (p.hidden && p.hidden.ceiling && p.hidden.ceiling.arm) || arm;
    p.isPitcher = true;
    p.primaryPosition = 'RP';
    p.secondaryPositions = [];
    p.ratings = {
      stamina: r1(28 + Math.random() * 8),
      velocity: r1(cl(arm - 8 + Math.random() * 8, 40, 72)),
      movement: r1(26 + Math.random() * 10),
      control: r1(24 + Math.random() * 10),
      stuff: r1(28 + Math.random() * 12),
    };
    const h = p.hidden || (p.hidden = {});
    h.archetype = 'reliever_conv';
    delete h.growth;
    delete h.scoutGrade;
    delete h.peakAge;
    delete h.breakoutAge;
    delete h.breakoutDone;
    delete h.spikeAmounts;
    delete h.spikeDone;
    h.ceiling = {
      stamina: r1(38 + Math.random() * 10),
      velocity: r1(cl(Math.max(armCeil - 2, p.ratings.velocity + 6), 50, 78)),
      movement: r1(40 + Math.random() * 14),
      control: r1(38 + Math.random() * 16),
      stuff: r1(44 + Math.random() * 16),
    };
    for (const k in p.ratings) {
      if (p.ratings[k] > h.ceiling[k]) p.ratings[k] = h.ceiling[k];
    }
    p.rosterStatus = demotionLevel(p);
    return p;
  }

  // The transaction log (0.75.0): every acquisition and disposition
  // stamps a line on the player's file — drafted, signed, traded,
  // claimed, released, extended, went overseas. The card's File tab
  // renders it. Small strings, hard cap; the retiree diet drops it
  // with the rest of the non-HoF archive.
  function logTx(state, p, text) {
    if (!p || !text) return;
    if (!Array.isArray(p.txLog)) p.txLog = [];
    p.txLog.push({ y: state.meta.currentDate.year, t: text });
    while (p.txLog.length > 40) p.txLog.shift();
  }

  return {
    placeOnILWithMove, activateFromIL, returnCandidates, replaceRefs, bestCallUp, overall, demotionLevel,
    weakestDemotable, acceptsMinors, enforceMinimumPay,
    newPlayerId, safeRebuild, midSeasonMoves, msDayIndex: dayIndex,
    applyRoleShift, roleShiftPreview,
    callUpCandidates, callUpNeedFor, executeILCallUp, ensureStaffIntegration,
    moundCandidate, convertToMound, logTx,
  };
})();
