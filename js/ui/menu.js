// Menu / Settings view
window.BBGM_UI_MENU = (function () {
  const U = window.BBGM_UI;

  function render(container, state) {
    // Retain the section on an in-place refresh. A fresh visit opens Save.
    const active = container.querySelector('.menu-view [aria-pressed="true"]')?.dataset.key;
    U.clearChildren(container);
    const view = U.el('div', { class: 'menu-view' });
    container.appendChild(view);
    view.appendChild(U.el('h2', {}, 'Menu'));
    let firstDraw = true;
    U.sections(view, 'Menu sections', [
      ['save', 'Save'], ['sim', 'Simulation'], ['paper', 'Ledger'], ['guide', 'Guide'],
    ], active, (panel, key) => {
      if (!firstDraw) window.scrollTo(0, 0);
      firstDraw = false;
      if (key === 'sim') renderSimulation(panel, state);
      else if (key === 'paper') renderLedger(panel, state);
      else if (key === 'guide') renderGuide(panel);
      else renderSave(panel, state);
    });
  }

  function renderSave(container, state) {
    const team = state.league.teams.find(t => t.id === state.meta.userTeamId);
    const BUILD = 'v2.19.3-menu-1';
    const card = U.el('div', { class: 'card' }, [
      U.el('div', { class: 'menu-club' }, [
        U.teamCap(team),
        U.el('div', {}, [
          U.el('div', { class: 'desk-kicker' }, 'Current save'),
          U.el('h3', {}, team.name),
          U.el('span', { class: 'muted' }, window.BBGM_DATES.format(state.meta.currentDate)),
        ]),
      ]),
    ]);
    const actions = U.el('div', { class: 'save-actions' });
    actions.appendChild(U.el('button', {
      class: 'btn-secondary',
      on: { click: () => {
        window.BBGM_STATE.exportToFile();
        U.showToast('Save exported.', 'success');
      }}
    }, 'Export Save (.json)'));

    actions.appendChild(U.el('button', {
      class: 'btn-secondary',
      on: { click: () => {
        const input = document.getElementById('fileImport');
        input.value = '';
        input.onchange = (e) => {
          const file = e.target.files[0];
          if (!file) return;
          window.BBGM_STATE.importFromFile(file).then(() => {
            // Reload so the imported save goes through the same load-time
            // gates as a normal Continue (pre-NABL rejection in startGame).
            // Without this, importing an old-format save here would load
            // broken state directly.
            location.reload();
          }).catch((err) => {
            U.showToast('Import failed: ' + err.message, 'danger');
          });
        };
        input.click();
      }}
    }, 'Import Save (.json)'));

    // v2.18.5: the save the last import replaced, one tap away.
    const restoreBtn = U.el('button', {
      class: 'btn-secondary', style: { display: 'none' },
      on: { click: () => {
        U.showModal({
          title: 'Restore Previous Save?',
          body: 'This puts back the save that your last import replaced. The current save is overwritten — export it first if you want to keep it.',
          actions: [
            { label: 'Cancel', kind: 'secondary', onClick: () => true },
            { label: 'Restore', kind: 'danger', onClick: () => {
              window.BBGM_STATE.restoreBackup()
                .then(() => location.reload())
                .catch((err) => U.showToast('Restore failed: ' + err.message, 'danger'));
              return false;
            }},
          ],
        });
      }},
    }, 'Restore Previous Save');
    actions.appendChild(restoreBtn);
    window.BBGM_STATE.hasBackup().then((has) => { if (has) restoreBtn.style.display = ''; });

    card.appendChild(actions);
    card.appendChild(U.el('p', { class: 'menu-note' },
      'Export a copy to keep it. Import replaces your current save and keeps one previous save for recovery.'));
    container.appendChild(card);

    const restart = U.el('button', {
      class: 'btn-secondary menu-restart',
      on: { click: () => {
        U.showModal({
          title: 'Start a New Game?',
          body: 'This will erase your current save permanently.',
          actions: [
            { label: 'Cancel', kind: 'secondary', onClick: () => true },
            { label: 'Erase & Restart', kind: 'danger', onClick: () => {
              window.BBGM_STATE.reset().then(() => location.reload())
                .catch(err => U.showToast('Reset failed: ' + err.message, 'danger'));
              return false; // keep modal up until reload
            }},
          ],
        });
      }}
    }, 'New Game (erase save)');
    container.appendChild(U.el('div', { class: 'card menu-reset' }, [
      U.el('div', { class: 'card-title' }, 'Start over'),
      U.el('p', { class: 'menu-note' }, 'Starting a new franchise permanently erases this save.'),
      restart,
    ]));
    container.appendChild(U.el('div', { class: 'menu-version' }, [
      U.el('span', {}, 'Save version ' + (state.version || 'v0.1.0')),
      U.el('span', {}, 'Build ' + BUILD),
    ]));
  }

  function renderLedger(container, state) {
    const paper = window.BBGM_PAPER;
    const ps = state.paper || {};
    const entries = [ps.current, ...(ps.specials || []).slice().reverse()].filter(Boolean);
    const seen = new Set();
    const list = U.el('div', { class: 'ledger-issues' });
    container.appendChild(U.el('div', { class: 'ledger-name' }, 'The NABL Ledger'));
    if (!entries.length) {
      container.appendChild(U.el('p', { class: 'empty-state' },
        'No editions yet. The first issue arrives Monday morning.'));
      return;
    }
    for (const ed of entries) {
      const key = ed.kind + ':' + window.BBGM_DATES.format(ed.date);
      if (seen.has(key)) continue;
      seen.add(key);
      list.appendChild(U.el('button', {
        class: 'ledger-issue', on: { click: () => paper.show(state, ed) },
      }, [
        U.el('span', { class: 'desk-kicker' },
          (paper.KIND_LABEL[ed.kind] || 'Edition') + ' · ' + window.BBGM_DATES.format(ed.date)),
        U.el('strong', {}, ed.headline || 'Read edition'),
      ]));
    }
    container.appendChild(list);
  }

  function renderSimulation(container, state) {
    const simCard = U.el('div', { class: 'menu-sim' });
    const count = U.el('span', { class: 'desk-kicker', 'aria-live': 'polite' });
    simCard.appendChild(U.el('div', { class: 'stop-heading' }, [
      U.el('h3', {}, 'Simulation Stops'), count,
    ]));
    if (!state.postseason && !state.meta.offseasonPhase &&
        window.BBGM_DATES.compare(state.meta.currentDate, state.league.schedule.seasonEnd) < 0) {
      simCard.appendChild(U.el('button', {
        class: 'btn-secondary', style: { width: '100%', 'margin-bottom': '12px' },
        on: { click: () => U.showModal({
          title: 'Simulate Season?',
          body: 'Advance to the end of the regular season. Draft day, roster decisions and your simulation stops can pause the run.',
          actions: [
            { label: 'Cancel', kind: 'secondary', onClick: () => true },
            { label: 'Simulate Season', kind: 'primary', onClick: () => {
              // Release this dialog before the simulation can open its own.
              setTimeout(() => {
                window.BBGM_MAIN.navigate('home');
                window.BBGM_MAIN.simToSeasonEnd();
              }, 0);
              return true;
            } },
          ],
        }) },
      }, 'Simulate Season…'));
    }
    simCard.appendChild(U.el('p', { class: 'menu-note' }, 'Turn on an event to pause the simulation when it happens.'));
    const stops = window.BBGM_STATE.simStops(state);
    const events = [
      ['injury', 'Injury (IL move)', 'Choose a replacement from the farm'],
      ['ilReturn', 'IL return', 'Make room for a returning player'],
      ['tradeOffer', 'Trade offers', 'Review a rival club’s proposal'],
      ['deadline', 'Deadline heads-up', 'Three days before July 31'],
      ['waiverWire', 'Waiver wire', 'Claimable player with 48+ OVR'],
      ['promotion', 'Promotion push', 'Farmhand outplays a roster player'],
      ['dayToDay', 'Day-to-day knocks', 'Minor injury without a roster move'],
      ['inboxMail', 'New mail', 'A letter arrives in your inbox'],
      ['weeklyPaper', 'Monday paper', 'The weekly Ledger arrives'],
    ];
    const list = U.el('div', { class: 'inset-list' });
    const updateCount = () => {
      count.textContent = events.filter(([key]) => stops[key]).length + ' of ' + events.length + ' on';
    };
    for (const [key, label, desc] of events) {
      const row = U.el('button', {
        class: 'stop-row', role: 'switch', 'aria-checked': String(!!stops[key]),
        'aria-label': label, 'aria-describedby': 'stop-' + key,
        on: { click: () => {
          stops[key] = !stops[key];
          window.BBGM_STATE.setSimStop(state, key, stops[key]);
          window.BBGM_STATE.set(state);
          row.setAttribute('aria-checked', String(stops[key]));
          updateCount();
        }},
      }, [
        U.el('span', {}, [
          U.el('strong', {}, label),
          U.el('span', { class: 'muted', id: 'stop-' + key }, desc),
        ]),
        U.el('span', { class: 'stop-switch', 'aria-hidden': 'true' }),
      ]);
      list.appendChild(row);
    }
    updateCount();
    simCard.appendChild(list);
    container.appendChild(simCard);
  }

  // ---- Game Guide (0.56.0) --------------------------------------------------
  // Broad, player-facing explanations of how the systems work. By design
  // this stays at the "how to think about it" level — the hidden
  // machinery (development curves, scouting error models, exact rates)
  // is the game, and the guide never spoils it.
  const GUIDE = [
    ['Your Job', [
      'You are the general manager, not the manager. You build the organization — the roster, the farm, the staff, the budgets — and the manager runs the games with what you give him. Advance Day moves the world forward; everything that needs your signature will stop the calendar or land in your inbox.',
    ]],
    ['Character', [
      'Some players carry a personality trait — loyal, mercenary, a big-game player, an October shrinker, inconsistent, steady — and most carry none. Traits are hidden and always ACTING: a covert mercenary already negotiates like one. You discover them the way real front offices do — your manager\'s winter clubhouse notes name your own players\' characters, and the whole league learns from October performances and the signing wire. A discovered trait prints on the player card.',
    ]],
    ['The Rule 5 Draft', [
      'Every December 10, farmhands with four professional seasons (five if they signed at 18 or younger) who aren\'t protected go on the board — any club can take one for $100K. Your best forty by value are shielded automatically, and the Farm Director\'s November letter lets you hand-shield three more. The catch is the whole game: a pick must spend the ENTIRE season on the drafting club\'s 26-man roster or be offered back to his old club for $50K. Deep systems pay the December tax; thin rosters go treasure hunting.',
    ]],
    ['The 20-80 Scale', [
      'Every rating uses baseball\'s scouting scale: 50 is a solid everyday big-leaguer, not an average person — a lineup full of 48-52s is a normal team. 55+ is a plus player, 60+ is All-Star territory, and 65+ is the handful of true stars. 20-40 grades belong to depth pieces and developing kids.',
      'Potential is a projection, not a promise. Some players never become what the card said they could be — and a few become more.',
    ]],
    ['Scouting & the Fog', [
      'You almost never see a prospect\'s true ability — you see your scouting department\'s read: a band, not a number. Better departments cost more and read tighter. On the international side, targeted trips buy a sharper look at one kid.',
      'Your head scout is one man with one reputation. His reads have a personality — over a few classes you may learn how his misses lean. He\'ll write you each winter about where to focus, and occasionally about a deep-pool kid he has a hunch on. The deeper in the class you shop, the more of a crapshoot every read becomes — for everyone, at any budget.',
    ]],
    ['Player Development', [
      'Players develop along hidden career paths. Some rise steadily to a mid-career peak, some peak young and fade, some bloom late — and some never develop at all, no matter what the projection said. The most honest signal you have is the attribute history chart on the player card: watch whether the numbers actually move.',
      'Development is shaped by age, playing at the right minor-league level, work habits you can\'t see directly, injuries, and your coaches. A coach may ask to make one young player his personal project for a season — his specialty, worked hard. Rarely, a player finds a whole new gear in an offseason.',
      'Teenagers grow into their tools over calendar years — even the best kid in the sport usually needs his early twenties to put it all together, and the ladder gives him a level at a time. Once in a great while, one doesn\'t wait. When your coaches tell you a kid can\'t be denied, believe them.',
      'Pitchers can change roles: a starter can move to the pen (his stuff often plays up), and a reliever with the tank for it can be stretched out to start — at a cost while he builds up.',
    ]],
    ['The Season', [
      'A 162-game season runs day by day: a 26-man roster, a four-level farm (AAA down to Rookie ball), the injured list, call-ups and send-downs. Players get tired and need rest; the manager handles the daily lineup, but roster construction is yours.',
      'The farm develops players who play at the right level. Your staff will push you to promote a farmhand who has outgrown his level — listen, or don\'t. Simulation Stops (in this menu) control which events halt a sim run and hand you the decision.',
    ]],
    ['The Market', [
      'Trades run all season until the July 31 deadline, then all winter. The Trade Finder shows who\'s genuinely available at a position; the builder handles multi-player deals, cash, and international pool money. Rival GMs will call you with pitches — every one is a real, workable deal.',
      'Free agency runs in winter rounds: stars sign early, asks erode the longer the phone doesn\'t ring, and by spring the leftovers take short, cheap deals. In-season, clubs (yours included) can sign whoever\'s left. Arbitration raises for your young veterans arrive each winter — tender or walk away. Players you let reach the market remember the seat they came from.',
    ]],
    ['The Money', [
      'Two ledgers, visible under GM → Finances. The payroll budget pays players, full stop. The operating budget pays the scouting department and your staff — a bigger scouting operation or a famous manager has to fit inside it.',
      'International signing-pool money is its own pot, granted each year: it signs the January 15 class, and it pays for extra scouting trips on that class. Information competes with bidding power — every dollar spent learning about a kid is a dollar you can\'t offer him.',
    ]],
    ['Draft & International', [
      'The amateur draft runs June 30. Every club keeps a thirty-man board — the names your scouts actually follow. The longer a kid sits on your board, the better your book on him gets, so early conviction is worth more than a late scramble; drop a name and the book goes cold. A projection on a teenager still carries the widest error bars in the sport, and high-school picks are the boom-or-bust end.',
      'The international class signs January 15 — the winter\'s marquee date, mid-free-agency. It skews younger (16-17), rawer, and riskier than the draft: budgets are limited, the offer ladder decides contested kids, and the top of the class is fought over while the deep pool is a lottery. Your scout\'s winter focus region sharpens his reads there.',
    ]],
    ['Your Staff', [
      'A manager (his tendencies shape the on-field game — he\'ll write you his plan each spring), two coaches (they speed development on their side of the ball, and pitch personal projects), and a head scout. All hired from open markets, all paid from the operating budget, all with reputations that matter. They write letters; most letters carry a one-tap decision.',
    ]],
    ['History & Glory', [
      'Season awards, the All-Star Game, and the Hall of Fame run every year. The Players tab keeps the whole story: sortable stats, past seasons\' leaders, the all-time record book, and a search that finds any player who ever played — including the retired. The news feed is tappable: headlines open the player or the box score.',
    ]],
  ];

  function renderGuide(container) {
    const topics = U.el('div', { class: 'guide-topics' });
    container.appendChild(U.el('h3', { class: 'card-title' }, 'Game Guide'));
    GUIDE.forEach(([title, paragraphs], i) => {
      topics.appendChild(U.el('button', {
        class: 'guide-topic', 'aria-label': title,
        on: { click: () => U.showModal({
          title,
          body: U.el('div', { class: 'guide-copy' }, paragraphs.map(text => U.el('p', {}, text))),
          fullScreen: true,
          actions: [{ label: 'Back to Guide', kind: 'primary', onClick: () => true }],
        }) },
      }, [
        U.el('span', { class: 'desk-kicker' }, String(i + 1).padStart(2, '0')),
        U.el('strong', {}, title),
      ]));
    });
    container.appendChild(topics);
    container.appendChild(U.el('details', { class: 'desk-details' }, [
      U.el('summary', {}, 'About Baseball GM Classic'),
      U.el('p', {}, 'Baseball GM Classic — a single-player baseball franchise sim.'),
      U.el('p', {}, 'Modern framework, classic baseball.'),
    ]));
  }

  return { render };
})();
