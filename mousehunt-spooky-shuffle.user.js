// ==UserScript==
// @name         MouseHunt Spooky Shuffle Solver (Kane)
// @namespace    https://greasyfork.org/en/users/979741
// @version      1.0.0
// @description  Solves the Spooky Shuffle from a button in its window: remembers every card, takes known pairs first, and can play board after board until your tickets run out.
// @author       Kane
// @license      MIT
// @match        https://www.mousehuntgame.com/*
// @match        https://mousehuntgame.com/*
// @icon         https://www.mousehuntgame.com/favicon.ico
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 * Copyright (c) 2026 Kane. MIT License.
 *
 * Game rules (read from the game's SpookyShuffleView): 18 cards hide 9 prize pairs. Flip two; a match wins
 * the prize, a miss costs one Shuffle Ticket (the first flip of a pair is free). A cleared board adds SB+.
 * The server never sends a hidden card's name, so the solver remembers every card it has seen.
 */
(function () {
  'use strict';

  const SCRIPT = 'Spooky Shuffle Solver';
  const ENDPOINT = 'managers/ajax/events/spooky_shuffle.php';
  const CFG_KEY = 'mhSpookyShuffle.v1';
  const SEEN_KEY = 'mhSpookyShuffle.seen.v1';
  const BAR_ID = 'mhss-bar';
  const GAP_MS = 50;
  const TIMEOUT_MS = 15000;

  const DEFAULTS = { keepGoing: false, keep: 0, upgrades: false };

  const TIP = {
    solve: 'Flip cards for you until this board is cleared',
    stop: 'Stop after the current flip',
    keepGoing: 'When a board is cleared, start the next one and solve it too, until you reach Stop at',
    keep: 'Stop flipping when your tickets are down to this many. Free flips still go',
    upgrades: 'New boards use a Shuffle Upgrade for better prizes and 100 SB+, while you have any',
    noUpgrades: 'You have no Shuffle Upgrades: new boards are regular',
  };

  // #region decision

  // The first flip of a turn stays face up until the second: that card, or null.
  function upCard(game) {
    if (game.has_selected_testing_pair) return null;
    const c = game.cards.find((x) => x.is_tested_pair && x.is_revealed && !x.is_matched);
    return c ? c.id : null;
  }

  // Every prize name a response shows, kept by card id. A finished board, or a name that
  // disagrees with what was remembered (another board), starts over.
  function learn(seen, game) {
    if (game.is_complete) return {};
    const named = game.cards.filter((c) => c.name);
    const other = named.some((c) => seen[c.id] && seen[c.id] !== c.name);
    const next = other ? {} : Object.assign({}, seen);
    for (const c of named) next[c.id] = c.name;
    return next;
  }

  // The next card to flip: a known pair first (free), the up card's known twin, else an unseen card.
  // Never a known card that can't match: that is a sure miss that shows nothing new.
  function nextPick(game, seen) {
    const open = game.cards.filter((c) => !c.is_matched).map((c) => c.id);
    const up = upCard(game);
    const twin = (id) => open.find((o) => o !== id && seen[o] && seen[o] === seen[id]);
    const unseen = open.filter((id) => id !== up && !seen[id]);
    if (up !== null) {
      const t = twin(up);
      if (t !== undefined) return t;
      return unseen.length ? unseen[0] : null;
    }
    for (const id of open) if (seen[id] && twin(id) !== undefined) return id;
    return unseen.length ? unseen[0] : null;
  }

  // Flipping this card can't miss: its twin is known and still on the board.
  function isSure(game, seen, id) {
    return !!seen[id] && game.cards.some((c) => !c.is_matched && c.id !== id && seen[c.id] === seen[id]);
  }

  // #endregion decision

  // #region storage

  function load(key, fallback) {
    try { return Object.assign({}, fallback, JSON.parse(localStorage.getItem(key) || '{}')); } catch (e) { return Object.assign({}, fallback); }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage full or blocked */ }
  }

  const cfg = load(CFG_KEY, DEFAULTS);
  let seen = load(SEEN_KEY, {});

  // #endregion storage

  // Learn from every Shuffle response, the game's own clicks included.
  let game = null;
  function onResponse(data) {
    if (!data || !data.memory_game) return;
    game = data.memory_game;
    seen = learn(seen, game);
    save(SEEN_KEY, seen);
    render();
  }

  // One request, the way the game's own view sends it; the game's listener then redraws the window.
  function post(params) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no answer from the server')), TIMEOUT_MS);
      window.$.ajax({
        url: (window.callbackurl || '/') + ENDPOINT,
        type: 'post',
        dataType: 'json',
        data: Object.assign({ sn: 'Hitgrab', hg_is_ajax: 1, uh: window.user.unique_hash }, params),
        success(data) {
          clearTimeout(timer);
          try { window.eventRegistry.doEvent('ajax_response', data); } catch (e) { onResponse(data); }
          if (data && data.spooky_shuffle_status === 'inactive') reject(new Error('the Shuffle is closed'));
          else if (!data || !data.success || !data.memory_game) reject(new Error((data && data.memory_game_message) || 'the server said no'));
          else resolve(data.memory_game);
        },
        error(xhr, status) {
          clearTimeout(timer);
          reject(new Error(status || 'request failed'));
        },
      });
    });
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // #region runner

  let running = false;
  let note = '';
  let stopAsked = false;
  const run = { boards: 0, misses: 0, ms: 0 };
  let board = null;

  // A board's flips, misses and solving time; kept across Stop and Solve so a resumed board counts whole.
  function startBoard(g) {
    board = { flips: 0, misses: 0, ms: 0, t0: performance.now(), upgraded: !!(g && g.is_upgraded) };
  }

  function pauseBoard() {
    if (board) { board.ms += performance.now() - board.t0; board.t0 = performance.now(); }
  }

  function finishBoard() {
    if (!board) return;
    pauseBoard();
    const ms = board.ms;
    run.boards += 1;
    run.misses += board.misses;
    run.ms += ms;
    console.info(`[${SCRIPT}] board ${run.boards}: ${board.flips} flips, ${board.misses} misses, ${(ms / 1000).toFixed(1)} s`);
    board = null;
  }

  async function solve() {
    if (running) return;
    running = true;
    stopAsked = false;
    run.boards = 0; run.misses = 0; run.ms = 0;
    note = '';
    render();
    let why = '';
    try {
      let g = await post({ action: 'show_cards' });
      if (g.is_complete) board = null;
      if (board) board.t0 = performance.now(); else startBoard(g);
      for (;;) {
        if (stopAsked) { why = 'Stopped'; break; }
        if (!document.getElementById(BAR_ID)) { why = 'Window closed'; break; }
        if (g.is_complete) {
          if (board && board.flips) finishBoard();
          if (run.boards && !cfg.keepGoing) { why = 'Board cleared'; break; }
          if (Number(g.num_tickets) <= cfg.keep) { why = 'Reached Stop at'; break; }
          const upgraded = cfg.upgrades && Number(g.num_upgrade) > 0;
          const params = { action: 'new_game', title_range: g.title_range };
          if (upgraded) params.is_upgraded = true;
          g = await post(params);
          startBoard(g);
          continue;
        }
        const id = nextPick(g, seen);
        if (id === null) { why = 'Nothing to flip'; break; }
        // At Stop at, flips that can't cost a ticket still go: any first flip, and a second flip that is a known match.
        const tickets = Number(g.num_tickets);
        const second = upCard(g) !== null;
        if (tickets <= cfg.keep && !(tickets > 0 && (!second || isSure(g, seen, id)))) { why = tickets ? 'Reached Stop at' : 'Out of tickets'; break; }
        g = await post({ action: 'select_card', card_id: id });
        board.flips += 1;
        if (second) {
          const c = g.cards.find((x) => x.id === id);
          if (!c || !c.is_matched) board.misses += 1;
        }
        render();
        await sleep(GAP_MS);
      }
    } catch (e) {
      why = `Error: ${e.message}`;
    }
    if (board && board.flips && game && game.is_complete) finishBoard();
    pauseBoard();
    running = false;
    note = why;
    render();
  }

  // #endregion runner

  // #region panel

  // Pairs claimed on the board now, 0 to 9 (a finished board shows all 9).
  function pairsDone() {
    if (!game) return 0;
    if (game.is_complete) return 9;
    return game.cards.filter((c) => c.is_matched).length / 2;
  }

  // The dot and its meaning: green solving, red error, amber stopped with a reason, grey ready.
  function mood() {
    if (running) return 'run';
    if (/^Error/.test(note)) return 'err';
    return note ? 'stop' : 'idle';
  }

  function summary() {
    if (!run.boards) return '';
    const b = run.boards === 1 ? '1 board' : `${run.boards} boards`;
    return `${b}, avg ${(run.misses / run.boards).toFixed(1)} missed, ${(run.ms / run.boards / 1000).toFixed(1)} s`;
  }

  function render() {
    const bar = document.getElementById(BAR_ID);
    if (!bar) return;
    bar.dataset.mood = mood();
    const go = bar.querySelector('[data-a="go"]');
    go.textContent = running ? 'Stop' : 'Solve';
    go.dataset.tip = running ? TIP.stop : TIP.solve;
    go.setAttribute('aria-label', go.dataset.tip);

    // The 9 pips and the board line.
    const done = pairsDone();
    bar.querySelectorAll('.mhss-pip').forEach((p, i) => p.classList.toggle('mhss-on', i < done));
    const misses = board ? board.misses : 0;
    const kind = board && board.upgraded ? ', upgraded' : '';
    bar.querySelector('[data-a="pairs"]').textContent = game ? `${done} of 9 pairs, ${misses} missed${kind}` : 'Open a board to start';

    // Upgrade board: how many Shuffle Upgrades are held, greyed with none.
    const held = game ? Number(game.num_upgrade) || 0 : null;
    const upg = bar.querySelector('[data-a="upg"]');
    bar.querySelector('[data-a="upgN"]').textContent = `(${held === null ? '?' : held})`;
    upg.classList.toggle('mhss-none', held === 0);
    upg.dataset.tip = held === 0 ? TIP.noUpgrades : TIP.upgrades;
    upg.querySelector('input').setAttribute('aria-label', upg.dataset.tip);

    const popup = bar.closest('#overlayPopup');
    if (popup) popup.classList.toggle('mhss-busy', running);
    const text = [note, summary()].filter(Boolean).join(' · ');
    bar.querySelector('[data-a="status"]').textContent = text || 'Remembers every card it sees. Only a miss costs a ticket.';
  }

  function addStyle() {
    if (document.getElementById(`${BAR_ID}-style`)) return;
    const st = document.createElement('style');
    st.id = `${BAR_ID}-style`;
    st.textContent = `
#${BAR_ID}{--plum:#241330;--plum2:#33203f;--gold:#d9a441;--pumpkin:#f29a2e;--cream:#f3e6c4;--lilac:#b9a3c9;
  --ok:#56d364;--stop:#e3b341;--err:#ff7b72;--idle:#8b7a99;
  position:relative;margin:8px 10px 4px;padding:8px 10px;background:var(--plum);color:var(--cream);
  border:1px solid var(--gold);border-radius:8px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.35),0 2px 8px rgba(0,0,0,.35);
  font:12px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;text-align:left;}
#${BAR_ID} .mhss-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
#${BAR_ID} .mhss-row + .mhss-row{margin-top:7px;}
#${BAR_ID} .mhss-title{display:inline-flex;align-items:center;gap:7px;font-weight:600;white-space:nowrap;}
#${BAR_ID} .mhss-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--c);box-shadow:0 0 0 3px color-mix(in srgb,var(--c) 22%,transparent);}
#${BAR_ID}{--c:var(--idle);}
#${BAR_ID}[data-mood=run]{--c:var(--ok);}
#${BAR_ID}[data-mood=stop]{--c:var(--stop);}
#${BAR_ID}[data-mood=err]{--c:var(--err);}
#${BAR_ID} .mhss-pips{display:inline-flex;gap:3px;}
#${BAR_ID} .mhss-pip{width:7px;height:10px;border-radius:2px;border:1px solid color-mix(in srgb,var(--gold) 55%,transparent);background:var(--plum2);transition:background-color .25s,border-color .25s;}
#${BAR_ID} .mhss-pip.mhss-on{background:var(--gold);border-color:var(--gold);}
#${BAR_ID} [data-a=pairs]{color:var(--lilac);white-space:nowrap;}
#${BAR_ID} .mhss-go{margin-left:auto;min-width:64px;height:24px;padding:0 14px;border-radius:999px;cursor:pointer;
  font:600 12px/22px -apple-system,Segoe UI,Roboto,Arial,sans-serif;border:1px solid var(--pumpkin);background:var(--pumpkin);color:var(--plum);}
#${BAR_ID} .mhss-go:hover{background:color-mix(in srgb,var(--pumpkin) 85%,#fff);}
#${BAR_ID}[data-mood=run] .mhss-go{border-color:color-mix(in srgb,var(--ok) 60%,transparent);background:color-mix(in srgb,var(--ok) 14%,transparent);color:var(--ok);}
#${BAR_ID}[data-mood=run] .mhss-go:hover{background:color-mix(in srgb,var(--ok) 24%,transparent);}
#${BAR_ID} label{display:inline-flex;align-items:center;gap:5px;margin:0;white-space:nowrap;cursor:pointer;color:var(--cream);font:inherit;}
#${BAR_ID} input[type=checkbox]{margin:0;accent-color:var(--pumpkin);cursor:pointer;}
#${BAR_ID} input[type=number]{width:46px;box-sizing:border-box;padding:2px 4px 2px 7px;background:var(--plum2);color:var(--cream);
  border:1px solid color-mix(in srgb,var(--gold) 45%,transparent);border-radius:4px;font:inherit;font-weight:600;color-scheme:dark;}
#${BAR_ID} label.mhss-none{color:var(--idle);}
#${BAR_ID} :focus-visible{outline:2px solid var(--gold);outline-offset:1px;}
#${BAR_ID} [data-a=status]{margin-top:7px;padding-top:6px;border-top:1px solid color-mix(in srgb,var(--gold) 25%,transparent);color:var(--lilac);font-size:11px;}
#${BAR_ID} .mhss-tip{position:absolute;z-index:5;display:none;max-width:260px;pointer-events:none;padding:6px 8px;border-radius:6px;
  background:#170b1f;color:var(--cream);border:1px solid color-mix(in srgb,var(--gold) 50%,transparent);font-size:11px;line-height:1.4;box-shadow:0 4px 12px rgba(0,0,0,.5);}
@media (prefers-reduced-motion: reduce){#${BAR_ID} .mhss-pip{transition:none;}}
#overlayPopup.mhss-busy .halloweenMemoryGame-card-container{pointer-events:none;}`;
    document.head.appendChild(st);
  }

  // Tooltips in the same dark box as the other Kane panels, above whatever is hovered or focused.
  function wireTips(bar) {
    const tip = bar.querySelector('.mhss-tip');
    const show = (e) => {
      const el = e.target.closest('[data-tip]');
      if (!el || !bar.contains(el)) return;
      tip.textContent = el.dataset.tip;
      tip.style.display = 'block';
      const b = bar.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const left = Math.min(Math.max(0, r.left - b.left), b.width - tip.offsetWidth);
      tip.style.left = `${left}px`;
      tip.style.top = `${r.top - b.top - tip.offsetHeight - 6}px`;
    };
    const hide = () => { tip.style.display = 'none'; };
    bar.addEventListener('mouseover', show);
    bar.addEventListener('focusin', show);
    bar.addEventListener('mouseout', (e) => { if (!bar.contains(e.relatedTarget) || !e.relatedTarget.closest('[data-tip]')) hide(); });
    bar.addEventListener('focusout', hide);
  }

  function addBar(popup) {
    if (document.getElementById(BAR_ID)) return;
    const host = popup.querySelector('.halloweenMemoryGame-container');
    if (!host) return;
    addStyle();
    const bar = document.createElement('div');
    bar.id = BAR_ID;
    bar.innerHTML = `
<div class="mhss-row">
  <span class="mhss-title"><span class="mhss-dot"></span>Shuffle Solver</span>
  <span class="mhss-pips" aria-hidden="true">${'<span class="mhss-pip"></span>'.repeat(9)}</span>
  <span data-a="pairs"></span>
  <button type="button" class="mhss-go" data-a="go">Solve</button>
</div>
<div class="mhss-row">
  <label data-tip="${TIP.keepGoing}"><input type="checkbox" data-c="keepGoing" aria-label="${TIP.keepGoing}"> Auto next board</label>
  <label data-tip="${TIP.keep}">Stop at <input type="number" min="0" step="1" data-c="keep" aria-label="${TIP.keep}"> tickets</label>
  <label data-a="upg"><input type="checkbox" data-c="upgrades"> Upgrade board <span data-a="upgN">(?)</span></label>
</div>
<div data-a="status" aria-live="polite"></div>
<div class="mhss-tip" role="tooltip"></div>`;
    host.after(bar);
    bar.querySelector('[data-c="keepGoing"]').checked = cfg.keepGoing;
    bar.querySelector('[data-c="upgrades"]').checked = cfg.upgrades;
    bar.querySelector('[data-c="keep"]').value = cfg.keep;
    bar.addEventListener('change', (e) => {
      const k = e.target.dataset.c;
      if (!k) return;
      cfg[k] = e.target.type === 'checkbox' ? e.target.checked : Math.max(0, Math.floor(Number(e.target.value) || 0));
      if (k === 'keep') e.target.value = cfg.keep;
      save(CFG_KEY, cfg);
    });
    bar.querySelector('[data-a="go"]').addEventListener('click', () => {
      if (running) { stopAsked = true; return; }
      solve();
    });
    wireTips(bar);
    render();
  }

  // #endregion panel

  function init() {
    if (!window.eventRegistry || !window.$ || !window.user) return;
    window.eventRegistry.addEventListener('ajax_response', onResponse);
    const find = () => {
      const popup = document.querySelector('#overlayPopup.halloweenMemoryGame');
      if (popup) addBar(popup);
    };
    new MutationObserver(find).observe(document.body, { childList: true, subtree: true });
    find();
  }

  init();
})();
