// Dashboard / Home view
window.BBGM_UI_DASHBOARD = (function () {
  const U = window.BBGM_UI;
  const D = window.BBGM_DATES;
  const S = window.BBGM_STATS;
  const STAND = window.BBGM_STANDINGS;

  function render(container, state) {
    U.clearChildren(container);
    const team = state.league.teams.find((t) => t.id === state.meta.userTeamId);

    // Team strip
    const strip = U.el('div', {
      class: 'team-strip',
      style: U.teamColorVars(team),
    });
    strip.appendChild(U.teamCap(team, { size: 'lg' }));
    const info = U.el('div');
    info.appendChild(U.el('div', { class: 'team-strip-name' }, team.name));
    info.appendChild(U.el('div', { class: 'team-strip-meta' },
      `${U.divisionLabel(team)} • ${team.market[0].toUpperCase() + team.market.slice(1)} Market`));
    // Broadcast form guide (0.42.0): last-10 as tiny squares under the meta.
    if ((team.seasonRecord.lastTen || []).length) {
      const formLine = U.el('div', { style: { 'margin-top': '4px' } });
      formLine.appendChild(U.formStrip(team.seasonRecord.lastTen));
      info.appendChild(formLine);
    }
    strip.appendChild(info);
    const right = U.el('div', {
      style: { 'margin-left': 'auto', display: 'flex', 'align-items': 'center', gap: '8px' },
    });
    // Division rank plate, scorebug style.
    const rank = divisionRank(state, team);
    if (rank) right.appendChild(U.statPlate('DIV', rank));
    right.appendChild(U.el('div', { class: 'team-strip-record', style: { 'margin-left': '0' } },
      `${team.seasonRecord.w}-${team.seasonRecord.l}`));
    strip.appendChild(right);
    container.appendChild(strip);

    // Pending roster decisions (0.21.0): the calendar is frozen until the
    // GM makes these calls — surface them above everything else.
    const pending = (state.pendingDecisions || []).length;
    if (pending) {
      const card = U.el('div', { class: 'card', style: { 'border-left': '3px solid var(--danger, #f85149)' } });
      card.appendChild(U.el('div', { class: 'card-title' },
        `⚠ Roster decision${pending !== 1 ? 's' : ''} required (${pending})`));
      card.appendChild(U.el('p', { class: 'muted', style: { 'font-size': '12px', 'margin-bottom': '8px' } },
        'The season is paused until these are resolved — IL moves are waiting on your call.'));
      card.appendChild(U.el('button', {
        class: 'btn-primary', style: { width: '100%' },
        on: { click: () => window.BBGM_MAIN.showPendingDecisions(state) },
      }, 'Make the Call'));
      container.appendChild(card);
    }

    // Draft callouts (bible 13/18.12): a hero card on draft day, a quieter
    // nudge while the class is scoutable in May-June.
    const draftCard = renderDraftCallout(state);
    if (draftCard) container.appendChild(draftCard);

    // Offseason free-agency card replaces the game-day cards (bible 18.8).
    if (state.meta.offseasonPhase === 'freeAgency') {
      container.appendChild(renderOffseasonCard(state, team));
    } else if (state.postseason) {
      // October: the live bracket drives the dashboard.
      container.appendChild(renderPostseasonCard(state, team));
    } else {
      // Today's status card
      const today = renderTodayCard(state, team);
      today.appendChild(renderQuickActions(state));
      container.appendChild(today);
    }

    const letter = (state.inbox || []).find(m => !m.read);
    if (letter) {
      container.appendChild(U.el('button', {
        class: 'desk-letter',
        on: { click: () => window.BBGM_MAIN.showInboxMessage(letter.id) },
      }, [
        U.el('span', { class: 'wire-dot' }),
        U.el('span', { class: 'wire-info' }, [
          U.el('span', { class: 'desk-kicker' }, 'Unread · ' + letter.from),
          U.el('strong', {}, letter.subject),
        ]),
        U.el('span', { 'aria-hidden': 'true' }, '›'),
      ]));
    }

    const choices = [['recent', 'Recent Games'], ['division', team.division + ' Division']];
    if (state.news && state.news.length) choices.push(['news', 'League News']);
    const initial = updateView || (team.seasonRecord.w + team.seasonRecord.l ? 'recent' : 'division');
    U.sections(container, 'Club updates', choices, initial, (panel, key) => {
      updateView = key;
      if (key === 'recent') panel.appendChild(renderRecentResults(state, team));
      else if (key === 'division') panel.appendChild(renderDivisionSnippet(state, team));
      else panel.appendChild(renderNewsFeed(state));
    });
  }

  let updateView;

  function renderTodayCard(state, team) {
    const today = state.meta.currentDate;
    const games = state.league.schedule.games || [];

    const schedule = games.filter(g => g.homeId === team.id || g.awayId === team.id);
    const next = schedule.find(g => !g.played);
    const card = U.el('div', { class: 'card game-desk' });
    if (next) {
      const home = next.homeId === team.id;
      const opp = state.league.teams.find(t => t.id === (home ? next.awayId : next.homeId));
      const when = D.eq(next.date, today) ? 'Today' : 'Next · ' + D.format(next.date, 'date');
      const record = opp.seasonRecord;
      card.appendChild(U.el('div', { class: 'desk-matchup' }, [
        U.teamCap(opp),
        U.el('div', {}, [
          U.el('div', { class: 'desk-kicker' }, when + (home ? ' · Home' : ' · Away')),
          U.el('strong', {}, opp.name),
        ]),
        U.el('div', { class: 'desk-record' }, [
          U.el('span', {}, 'Game ' + (schedule.indexOf(next) + 1) + '/' + schedule.length),
          U.el('strong', {}, record.w + '–' + record.l),
        ]),
      ]));
    } else if (isAfterSeason(state)) {
      card.appendChild(U.el('p', {}, 'Regular season is over.'));
    } else if (isOffseason(state)) {
      card.appendChild(U.el('p', {}, 'Spring training opens soon.'));
    } else {
      card.appendChild(U.el('p', {}, 'No game scheduled today.'));
    }
    return card;
  }

  function renderDraftCallout(state) {
    const DRAFT = window.BBGM_DRAFT;
    const today = state.meta.currentDate;
    // Rule 5 day (v2.17.0, §26): the December tentpole halts the winter
    // until the draft is run — the card is the front door.
    if (window.BBGM_RULE5 && window.BBGM_RULE5.pending(state, today)) {
      const card = U.el('div', { class: 'card' });
      card.appendChild(U.el('div', { class: 'card-title' }, `📋 Rule 5 Draft — December ${window.BBGM_RULE5.winterYearFor(today)}`));
      card.appendChild(U.el('p', { style: { 'font-size': '13px', 'margin-bottom': '8px' } },
        'The winter meetings. Unprotected farmhands are on the board — yours included. ' +
        'The market resumes once the draft is run.'));
      card.appendChild(U.el('button', {
        class: 'btn-primary btn-sm', style: { width: '100%' },
        on: { click: () => window.BBGM_MAIN.openRule5() },
      }, 'Open the Draft Room'));
      return card;
    }
    // International signing day outranks everything (Jan 15 calendar halt).
    if (window.BBGM_INTL.windowPending(state, today)) {
      const card = U.el('div', { class: 'card' });
      card.appendChild(U.el('div', { class: 'card-title' }, `🌎 International Signing Day — ${today.year}`));
      card.appendChild(U.el('p', { style: { 'font-size': '13px', 'margin-bottom': '8px' } },
        'The January 15 window is open. The calendar resumes once it closes.'));
      card.appendChild(U.el('button', {
        class: 'btn-primary btn-sm', style: { width: '100%' },
        on: { click: () => window.BBGM_MAIN.navigate('draft', { tab: 'intl' }) },
      }, 'Open the Signing Window'));
      return card;
    }
    const draft = state.draft;
    if (!draft || draft.year !== today.year || draft.phase === 'complete') return null;
    const card = U.el('div', { class: 'card' });
    if (DRAFT.draftDayPending(state, today)) {
      card.appendChild(U.el('div', { class: 'card-title' }, `⚾ Draft Day — ${draft.year}`));
      card.appendChild(U.el('p', { style: { 'font-size': '13px', 'margin-bottom': '8px' } },
        'The NABL Amateur Draft is today. The season resumes once the draft is complete.'));
      card.appendChild(U.el('button', {
        class: 'btn-primary btn-sm', style: { width: '100%' },
        on: { click: () => window.BBGM_MAIN.navigate('draft') },
      }, 'Go to the Draft Hub'));
    } else {
      const daysOut = D.diffDays(today, D.fromYMD(draft.year, 6, 30));
      card.appendChild(U.el('div', { class: 'card-title' }, `${draft.year} Draft — ${daysOut} days out`));
      card.appendChild(U.el('button', {
        class: 'btn-secondary btn-sm', style: { width: '100%' },
        on: { click: () => window.BBGM_MAIN.navigate('draft') },
      }, 'Scout the Class in the Draft Hub'));
    }
    return card;
  }

  // Live postseason (bible 3.4, day-by-day since 0.13.1).
  function renderPostseasonCard(state, team) {
    const ps = state.postseason;
    const card = U.el('div', { class: 'card' });
    const done = ps.phase === 'complete';
    card.appendChild(U.el('div', { class: 'card-title' },
      done ? `${ps.year} Postseason — Complete` : `${ps.year} Postseason`));

    if (done) {
      const ws = ps.series.find((s) => s.tag === 'ws');
      const champ = state.league.teams.find((t) => t.id === ws.winnerId);
      card.appendChild(U.el('p', { style: { 'font-size': '13px', 'margin-bottom': '10px' } },
        `The ${champ ? champ.name : '?'} are World Series champions. Begin the offseason when ready.`));
      card.appendChild(U.el('button', {
        class: 'btn-primary btn-sm', style: { width: '100%', 'margin-bottom': '8px' },
        on: { click: () => window.BBGM_MAIN.advanceDay() },
      }, 'Begin the Offseason'));
    } else {
      // User's live series, if they're still playing.
      const mine = ps.series.find((s) => !s.winnerId &&
        (s.highId === team.id || s.lowId === team.id));
      const wasIn = ps.seeds.east.concat(ps.seeds.west).includes(team.id);
      let line;
      if (mine) {
        const opp = state.league.teams.find((t) => t.id === (mine.highId === team.id ? mine.lowId : mine.highId));
        const ourWins = mine.highId === team.id ? mine.hw : mine.lw;
        const theirWins = mine.highId === team.id ? mine.lw : mine.hw;
        line = opp
          ? `Your series: ${ourWins}-${theirWins} vs ${opp.name}.`
          : 'Awaiting your next opponent.';
        // Series diamond (0.42.0): your series wins as filled bases —
        // "up 2-1" rendered as runners on first and second.
        const filled = 'var(--field-bright, #3fb950)';
        const open = 'none';
        const baseAt = (cx, cy, on) =>
          `<rect x="${cx - 5}" y="${cy - 5}" width="10" height="10" transform="rotate(45 ${cx} ${cy})" ` +
          `fill="${on ? filled : open}" stroke="${on ? filled : 'var(--border-strong, #3a4358)'}" stroke-width="1.6"/>`;
        const w = Math.max(0, Math.min(4, ourWins));
        const diamondSvg =
          '<svg viewBox="0 0 64 48" width="56" height="42" aria-hidden="true">' +
          baseAt(50, 30, w >= 1) +  // first
          baseAt(32, 12, w >= 2) +  // second
          baseAt(14, 30, w >= 3) +  // third
          `<path d="M27 40h10v4l-5 4-5-4z" fill="${w >= 4 ? filled : 'none'}" ` +
          `stroke="${w >= 4 ? filled : 'var(--border-strong, #3a4358)'}" stroke-width="1.6"/>` + // home
          '</svg>';
        const seriesRow = U.el('div', {
          style: { display: 'flex', 'align-items': 'center', gap: '10px', 'margin-bottom': '8px' },
        });
        seriesRow.appendChild(U.el('span', { class: 'icon', html: diamondSvg }));
        seriesRow.appendChild(U.el('span', { class: 'num', style: { 'font-size': '18px', 'font-weight': '700' } },
          `${ourWins}-${theirWins}`));
        card.appendChild(seriesRow);
      } else if (wasIn) {
        const lost = ps.series.find((s) => s.loserId === team.id);
        line = lost ? 'Your season is over — eliminated. October plays on.' : 'You have a first-round bye — next round soon.';
      } else {
        line = 'You missed the field — scoreboard-watch October and plan the winter.';
      }
      card.appendChild(U.el('p', { style: { 'font-size': '13px', 'margin-bottom': '10px' } }, line));
      const grid = U.el('div', { style: { display: 'flex', gap: '8px', 'flex-wrap': 'wrap' } });
      grid.appendChild(U.el('button', {
        class: 'btn-secondary btn-sm', style: { flex: '1 1 calc(50% - 4px)' },
        on: { click: () => window.BBGM_MAIN.navigate('league', { tab: 'playoffs' }) },
      }, 'View Bracket'));
      grid.appendChild(U.el('button', {
        class: 'btn-primary btn-sm', style: { flex: '1 1 calc(50% - 4px)' },
        on: { click: () => window.BBGM_MAIN.simToSeasonEnd() },
      }, 'Sim Rest of Postseason ▶▶'));
      card.appendChild(grid);
    }
    return card;
  }

  function renderOffseasonCard(state, team) {
    const card = U.el('div', { class: 'card winter-card' });
    const market = state.faMarket || { round: 0, totalRounds: 8, entries: [], userOffers: [] };
    const year = (state.arb && state.arb.year) || state.meta.currentDate.year;
    card.appendChild(U.el('div', { class: 'card-title' },
      `Offseason ${year}-${String((year + 1) % 100).padStart(2, '0')}`));

    // The offseason calendar (18.1): done, live, and upcoming phases.
    const season = (state.history.seasons || [])[state.history.seasons.length - 1];
    const champ = season && state.league.teams.find((t) => t.id === season.championId);
    const aw = state.history.awards && state.history.awards[year];
    const mvps = aw ? ['east', 'west']
      .map((lg) => (aw[lg] && aw[lg].mvp ? aw[lg].mvp.winner.name : null))
      .filter(Boolean).join(' / ') : null;
    const hof = state.history.hof && state.history.hof[year];
    const arb = (state.arb && state.arb.year === year && state.arb.cases.length) ? state.arb : null;
    const tendered = arb ? arb.cases.filter((c) => c.decision === 'tendered').length : 0;
    const unsigned = market.entries.filter((e) => !e.signedTeamId).length;

    const calRow = (mark, label, detail, onClick) => {
      const row = U.el(onClick ? 'button' : 'div', {
        class: 'inset-row cal', style: { width: '100%', 'text-align': 'left' },
        ...(onClick ? { on: { click: onClick } } : {}),
      });
      row.appendChild(U.el('span', { class: 'label' }, `${mark} ${label}`));
      row.appendChild(U.el('span', { class: 'value', style: { 'font-size': '12px' } }, detail));
      return row;
    };
    const cal = U.el('div', { class: 'inset-list', style: { 'margin-bottom': '10px' } });
    if (champ) cal.appendChild(calRow('✓', 'World Series', champ.abbr + ' win it all'));
    cal.appendChild(calRow('✓', 'Awards week', mvps ? `MVPs: ${mvps}` : '—',
      () => window.BBGM_MAIN.navigate('players', { tab: 'awards' })));
    cal.appendChild(calRow('✓', 'Hall of Fame vote',
      hof ? (hof.inducted.length ? hof.inducted.map((i) => i.name).join(', ') : 'no one elected') : '—',
      () => window.BBGM_MAIN.navigate('players', { tab: 'awards' })));
    cal.appendChild(calRow('✓', 'Winter meetings', 'staff & scouting decisions open',
      () => window.BBGM_MAIN.navigate('gm', { tab: 'staff' })));
    if (arb) {
      cal.appendChild(calRow('◆', 'Arbitration',
        `${tendered} tendered${arb.cases.length - tendered ? `, ${arb.cases.length - tendered} non-tendered` : ''}`,
        () => showArbModal(state)));
    }
    cal.appendChild(calRow('◆', 'Free agency',
      `period ${market.round}/${market.totalRounds} • ${unsigned} unsigned`,
      () => window.BBGM_MAIN.navigate('gm', { tab: 'freeagents' })));
    cal.appendChild(calRow('○', 'Spring training', 'position battles resolve at Opening Day'));
    const calendar = U.el('details', { class: 'desk-details' }, [
      U.el('summary', {}, 'Offseason calendar'), cal,
    ]);

    const payroll = window.BBGM_FA.computePayroll(team, window.BBGM_STATE.get().players);
    card.appendChild(U.el('p', { style: { 'font-size': '13px', 'margin-bottom': '10px' } },
      `Period ${market.round}/${market.totalRounds} • ${unsigned} available • ${market.userOffers.length} offer${market.userOffers.length !== 1 ? 's' : ''} out • ` +
      `payroll $${payroll.toFixed(1)}M of $${team.payrollBase}M`));

    if (arb && tendered > 0) {
      card.appendChild(U.el('button', {
        class: 'btn-secondary btn-sm', style: { width: '100%', 'margin-bottom': '8px' },
        on: { click: () => showArbModal(state) },
      }, `Review Arbitration (${arb.cases.length})`));
    }

    card.appendChild(U.el('button', {
      class: 'btn-primary btn-sm', style: { width: '100%', 'margin-bottom': '8px' },
      on: { click: () => window.BBGM_MAIN.navigate('team', { tab: 'freeagents' }) },
    }, 'Browse Free Agents'));
    // Sim to Next Event (v2.14.0): the winter's main gear. One period
    // at a time stays available for the deliberate.
    card.appendChild(U.el('button', {
      class: 'btn-primary btn-sm', style: { width: '100%', 'margin-bottom': '8px' },
      on: { click: () => window.BBGM_MAIN.advanceFAToEvent() },
    }, 'Sim to Next Event ▶▶'));
    const grid = U.el('div', { class: 'winter-actions' });
    grid.appendChild(U.el('button', {
      class: 'btn-secondary btn-sm', style: { flex: '1 1 calc(50% - 4px)' },
      on: { click: () => window.BBGM_MAIN.advanceFAPeriod() },
    }, 'One Period ▶'));
    grid.appendChild(U.el('button', {
      class: 'btn-secondary btn-sm', style: { flex: '1 1 calc(50% - 4px)' },
      on: { click: () => window.BBGM_MAIN.navigate('team', { tab: 'trades' }) },
    }, 'Trade Center'));
    grid.appendChild(U.el('button', {
      class: 'btn-secondary btn-sm', style: { flex: '1 1 100%' },
      on: { click: () => {
        U.showModal({
          title: 'Start the Season?',
          body: 'Any remaining free agents resolve automatically, spring training sets lineups, and Opening Day arrives.',
          actions: [
            { label: 'Cancel', kind: 'secondary', onClick: () => true },
            { label: 'Start Season', kind: 'primary', onClick: () => {
              setTimeout(() => window.BBGM_MAIN.startSeasonFlow(window.BBGM_STATE.get()), 50);
              return true;
            }},
          ],
        });
      }},
    }, 'Finish Offseason & Start Season'));
    card.appendChild(grid);
    card.appendChild(calendar);
    return card;
  }

  // Arbitration review (18.7): every case is tendered by default; the
  // user can non-tender a raise he doesn't want to pay — the player joins
  // the open FA market immediately.
  function showArbModal(state) {
    const S = window.BBGM_STATS;
    const arb = state.arb;
    if (!arb || !arb.cases.length) return;
    const year = arb.year;
    const body = U.el('div');
    body.appendChild(U.el('p', { class: 'muted', style: { 'font-size': '12px', 'margin-bottom': '10px' } },
      'Players with 3-5 years of service get automatic arbitration raises. ' +
      'Tendered contracts stand unless you non-tender — the player becomes a free agent immediately.'));
    const list = U.el('div', { class: 'roster-list' });
    for (const c of arb.cases) {
      const p = state.players[c.playerId];
      if (!p) continue;
      // .roster-row is a 32px/1fr/auto grid — rows need badge/info/action
      // children in that order or the info block gets crushed into the
      // 32px badge column (the 0.22.1 IL-modal bug, same pathology).
      const row = U.el('div', { class: 'roster-row' });
      row.appendChild(U.posBadge(p));
      const info = U.el('div', { class: 'player-row-info' });
      info.appendChild(U.el('div', { class: 'player-row-name' },
        `${p.name} (${p.age})`));
      const s = p.stats && p.stats[year];
      let line = '';
      if (s && p.isPitcher && (s.ipOuts || 0) > 0) {
        line = `${s.w}-${s.l}, ${S.era(s).toFixed(2)} ERA, ${S.fmtIP(s.ipOuts)} IP`;
      } else if (s && !p.isPitcher && (s.pa || 0) > 0) {
        line = `${S.fmtAvg(S.avg(s))}, ${s.hr} HR, ${s.rbi} RBI`;
      }
      info.appendChild(U.el('div', { class: 'player-row-meta' },
        `${line ? line + ' • ' : ''}arb $${c.salary}M`));
      row.appendChild(info);
      if (c.decision === 'tendered') {
        row.appendChild(U.el('button', {
          class: 'btn-secondary btn-sm',
          style: { color: 'var(--danger, #e25c5c)', 'white-space': 'nowrap' },
          on: { click: () => {
            const result = window.BBGM_OFFSEASON.nonTenderPlayer(state, c.playerId);
            if (!result) { U.showToast('Non-tender window has closed.', 'warning'); return; }
            if (!state.news) state.news = [];
            state.news.push({
              date: { ...state.meta.currentDate },
              body: `You non-tender <strong>${result.player.name}</strong> — ` +
                    `he joins the free-agent market` +
                    (result.entry ? ` seeking ${result.entry.askYears} yr / $${window.BBGM_FA.offerAsk(result.entry)}M` : '') + `.`,
            });
            window.BBGM_STATE.set(state);
            U.showToast(`${result.player.name} non-tendered.`, 'info');
            showArbModal(state); // re-render with the updated decision
          }},
        }, 'Non-Tender'));
      } else {
        row.appendChild(U.el('span', {
          class: 'player-row-meta',
          style: { 'text-align': 'right', 'white-space': 'pre-line' },
        }, 'Non-tendered\non the market'));
      }
      list.appendChild(row);
    }
    body.appendChild(list);
    U.showModal({
      title: `Arbitration — ${arb.cases.length} case${arb.cases.length !== 1 ? 's' : ''}`,
      body,
      actions: [{ label: 'Done', kind: 'primary', onClick: () => { window.BBGM_MAIN.refresh(); return true; } }],
    });
  }

  function renderQuickActions(state) {
    const main = window.BBGM_MAIN;
    const wrap = U.el('div');
    const action = (label, click, primary = false) => U.el('button', {
      class: (primary ? 'btn-primary' : 'btn-secondary') + ' btn-sm', on: { click },
    }, label);
    const paused = state.pendingDecisions?.length ||
      window.BBGM_DRAFT.draftDayPending(state, state.meta.currentDate) ||
      window.BBGM_INTL.windowPending(state, state.meta.currentDate);
    if (!paused && D.compare(state.meta.currentDate, state.league.schedule.seasonEnd) < 0) {
      wrap.appendChild(U.el('div', { class: 'home-actions sim-shortcuts', role: 'group', 'aria-label': 'Simulation' }, [
        action('Sim 7 Days', () => main.simToNextEvent(), true),
        action('Month End', () => main.simToEndOfMonth()),
      ]));
    }
    wrap.appendChild(U.el('div', { class: 'home-actions desk-links' }, [
      action('View Roster', () => main.navigate('team', { tab: 'roster' })),
      action('Standings', () => main.navigate('league', { tab: 'standings' })),
      action('Trade Center', () => main.navigate('gm', { tab: 'trades' })),
    ]));
    return wrap;
  }

  function renderRecentResults(state, team) {
    const games = (state.league.schedule.games || [])
      .filter((g) => g.played && (g.homeId === team.id || g.awayId === team.id))
      .slice(-5)
      .reverse();
    if (games.length === 0) {
      return U.el('div', { class: 'empty-state' }, 'No games played yet.');
    }
    const list = U.el('div', { class: 'roster-list' });
    for (const g of games) {
      const isHome = g.homeId === team.id;
      const opp = state.league.teams.find((t) => t.id === (isHome ? g.awayId : g.homeId));
      const ourRuns = isHome ? g.result.homeRuns : g.result.awayRuns;
      const oppRuns = isHome ? g.result.awayRuns : g.result.homeRuns;
      const won = ourRuns > oppRuns;
      const row = U.el('button', {
        class: 'roster-row',
        on: { click: () => window.BBGM_MAIN.navigate('games', { gameId: g.gameId }) },
      });
      // W/L on a home plate (0.42.0): green-family plate for a win,
      // red-family for a loss — the result reads before the score does.
      row.appendChild(U.el('span', {
        class: `pos-badge ${won ? 'pos-infield' : 'pos-catcher'}`,
      }, won ? 'W' : 'L'));
      const info = U.el('div', { class: 'player-row-info' });
      info.appendChild(U.el('div', { class: 'player-row-name' },
        `${isHome ? 'vs' : '@'} ${opp.name}`));
      info.appendChild(U.el('div', { class: 'player-row-meta' }, D.format(g.date, 'date')));
      row.appendChild(info);
      const stats = U.el('div', { class: 'player-row-stats' },
        `${ourRuns}-${oppRuns}`);
      row.appendChild(stats);
      list.appendChild(row);
    }
    return list;
  }

  function renderDivisionSnippet(state, team) {
    const standings = STAND.buildStandings(state);
    const myDiv = standings.find((s) => s.league === team.league && s.division === team.division);
    const card = U.el('div', { class: 'standings-card' });
    const head = U.el('div', { class: 'standings-row head' });
    head.appendChild(U.el('div', { class: 'col-team' }, 'Team'));
    head.appendChild(U.el('div', { class: 'col-num' }, 'W'));
    head.appendChild(U.el('div', { class: 'col-num' }, 'L'));
    head.appendChild(U.el('div', { class: 'col-num' }, 'PCT'));
    head.appendChild(U.el('div', { class: 'col-num' }, 'GB'));
    head.appendChild(U.el('div', { class: 'col-num' }, 'L10'));
    card.appendChild(head);

    for (const row of myDiv.teams) {
      const t = row.team;
      const tr = U.el('div', {
        class: `standings-row${t.id === team.id ? ' highlight' : ''}`,
        // Deep-link straight to the club's roster page.
        on: { click: () => window.BBGM_MAIN.navigate('league', { tab: 'standings', teamId: t.id }) },
      });
      const tc = U.el('div', { class: 'col-team' });
      tc.appendChild(U.teamCap(t));
      tc.appendChild(U.el('span', { class: 'name' }, t.abbr));
      tr.appendChild(tc);
      tr.appendChild(U.el('div', { class: 'col-num wins' }, String(t.seasonRecord.w)));
      tr.appendChild(U.el('div', { class: 'col-num' }, String(t.seasonRecord.l)));
      tr.appendChild(U.el('div', { class: 'col-num' }, fmtPct(row.wp)));
      tr.appendChild(U.el('div', { class: 'col-num' }, row.gb === 0 ? '—' : row.gb.toFixed(1)));
      const last10 = lastTenStr(t);
      tr.appendChild(U.el('div', { class: 'col-num' }, last10));
      card.appendChild(tr);
    }
    return card;
  }

  function renderNewsFeed(state) {
    const list = U.el('div', { class: 'news-list' });
    const recent = state.news.slice(-12).reverse();
    for (const n of recent) {
      const item = U.el('div', { class: 'news-item' });
      item.appendChild(U.el('div', { class: 'date' }, D.format(n.date, 'date')));
      item.appendChild(U.el('div', { class: 'body', html: n.body }));
      // Tap-through (0.53.0): items tagged with a destination open the
      // player card, the box score, or a screen directly from the feed.
      if (n.go) {
        item.classList.add('tappable');
        item.style.cursor = 'pointer';
        item.appendChild(U.el('span', {
          class: 'muted', style: { float: 'right', 'margin-top': '-18px', 'font-size': '14px' },
        }, '›'));
        item.addEventListener('click', () => followNews(state, n.go));
      }
      list.appendChild(item);
    }
    return list;
  }

  function followNews(state, go) {
    if (go.type === 'player') {
      const p = state.players[go.id];
      if (p) { window.BBGM_UI_PLAYER.show(go.id); return; }
      U.showToast('That player is no longer in the league.', 'info', 3000);
    } else if (go.type === 'game') {
      const found = state.league.schedule.games.find((g) => g.gameId === go.id) ||
        (state.postseason && (state.postseason.games || []).find((g) => g.gameId === go.id));
      if (!found) { U.showToast('That box score has been archived.', 'info', 3000); return; }
      window.BBGM_MAIN.navigate('league', { tab: 'scores', gameId: go.id });
    } else if (go.type === 'nav') {
      window.BBGM_MAIN.navigate(go.tab, go.opts || {});
    }
  }

  function fmtPct(v) {
    return v.toFixed(3).replace(/^0/, '');
  }

  // "2nd" in the division, for the strip's scorebug plate.
  function divisionRank(state, team) {
    const standings = STAND.buildStandings(state);
    const myDiv = standings.find((s) => s.league === team.league && s.division === team.division);
    if (!myDiv) return null;
    const i = myDiv.teams.findIndex((r) => r.team.id === team.id);
    if (i < 0) return null;
    const n = i + 1;
    const suffix = n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th';
    return `${n}${suffix}`;
  }

  function lastTenStr(team) {
    const lt = team.seasonRecord.lastTen || [];
    const w = lt.filter((x) => x === 'W').length;
    const l = lt.filter((x) => x === 'L').length;
    return `${w}-${l}`;
  }

  function isOffseason(state) {
    const today = state.meta.currentDate;
    const month = today.month;
    return month >= 11 || month <= 2;
  }

  function isAfterSeason(state) {
    const today = state.meta.currentDate;
    const end = state.league.schedule.seasonEnd;
    return D.compare(today, end) > 0;
  }

  // showArbModal exported for the offseason calendar card (and tests).
  return { render, showArbModal };
})();
