// ==UserScript==
// @name         MouseHunt Winter Hunt Autopilot (Kane)
// @namespace    https://greasyfork.org/en/users/979741
// @version      1.0.0
// @description  Plays the Great Winter Hunt for you: travels between Cinnamon Hill, the Golem Workshop, the Ice Fortress and the Winter Sky Raid, picks the bait, runs forges and cannons, uses Festive Spirit where it pays most, and builds, sends, upgrades and claims your Snow Golems. Starts paused so you can check its plan first. Pairs with MouseHunt Auto Horn & KR Solver (Kane).
// @author       Kane
// @license      MIT
// @match        https://www.mousehuntgame.com/*
// @match        https://mousehuntgame.com/*
// @icon         https://www.mousehuntgame.com/favicon.ico
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 * Verified against the live game (Dec 2026):
 *   - Quests: QuestCinnamonTreeGrove (winter_hunt_grove), QuestGolemWorkshop (winter_hunt_workshop),
 *     QuestIceFortress (winter_hunt_fortress), QuestWinterSkyRaid (winter_hunt_sky_raid). Each carries items{},
 *     golems[3] {slot, level, state, hunts_remaining, can_claim, can_upgrade, paperdoll}, upgrades.cost_per_level,
 *     reward_track, destinations, is_fuel_enabled / can_enable_fuel (Festive Spirit), timer_bar_end_date,
 *     is_shutdown_enabled. Workshop: workshop.{head,torso,limb}.{is_active, progress}. Fortress: shield.{health,
 *     is_broken}, cannons.{snow_cannon, cinnamon_cannon, charm_cannon}.state.
 *   - POST managers/ajax/events/winter_hunt_region.php: build_golem (slot, head, arms, torso, legs, has_hat,
 *     has_scarf, environment), claim_reward (slot), upgrade_golem (slot), instant_return (slot, 1 Jingle Bell per
 *     hunt left), smash_part (item_type), claim_reward_track, toggle_fuel. winter_hunt_golem_workshop.php:
 *     toggle_maker (maker_type head|torso|limb). winter_hunt_ice_fortress.php: toggle_cannon (cannon_type
 *     snow|cinnamon|charm). Parts are crafted from Animated Snow with app.pages.ShopsPage.purchase(type, qty).
 *   - Travel: hg.utils.User.travel(environmentType, ok, err).
 */

(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Constants
   * ------------------------------------------------------------------ */
  const SCRIPT = 'Winter Hunt Autopilot';
  const STORE_KEY = 'mhWinterHunt.config.v1';
  const MEM_KEY = 'mhWinterHunt.mem.v1';
  const PANEL_ID = 'mhwh-panel';
  const COOLDOWN_MS = 2500;
  const HEARTBEAT_MS = 6000;
  const FAIL_BACKOFF_MS = 60000;
  const PENDING_MAX_MS = 20000;
  const SHIELD_MAX = 36;
  const FLEET_MAX = 10;              // Winter Sky Raid fleet health before the first visit (seen 10 / 10)
  const TRIP_HUNTS = 25;             // a golem's trip
  const HUNTS_PER_HOUR = 4;          // horn every 15 minutes
  const BELL_SNOW = 5;               // Animated Snow per crafted Jingle Bell
  const BELL_CIN = 6;                // Cinnamon per bell: a forged part smashed into Snow (limb 6 -> 5 Snow)
  const RECIPE = { head: 1, torso: 1, limb: 4 };
  const FORGE_STEPS = { head: 12, torso: 12, limb: 6 };   // progress per part
  const SNOW_COST = { head: 20, torso: 20, limb: 10 };    // crafting a part from Animated Snow
  const SNOW_SMASH = { head: 10, torso: 10, limb: 5 };    // smashing a part into Animated Snow
  const ENDPOINT = {
    region: 'managers/ajax/events/winter_hunt_region.php',
    workshop: 'managers/ajax/events/winter_hunt_golem_workshop.php',
    fortress: 'managers/ajax/events/winter_hunt_ice_fortress.php',
  };
  const AREAS = {
    grove: { env: 'winter_hunt_grove', quest: 'QuestCinnamonTreeGrove', label: 'Cinnamon Hill' },
    workshop: { env: 'winter_hunt_workshop', quest: 'QuestGolemWorkshop', label: 'Golem Workshop' },
    fortress: { env: 'winter_hunt_fortress', quest: 'QuestIceFortress', label: 'Ice Fortress' },
    sky: { env: 'winter_hunt_sky_raid', quest: 'QuestWinterSkyRaid', label: 'Winter Sky Raid' },
  };
  const AREA_BY_ENV = Object.fromEntries(Object.entries(AREAS).map(([k, a]) => [a.env, k]));
  const ITEM = {
    pecan: 'pecan_pecorino_cheese',
    glazed: 'glazed_pecan_pecorino_cheese',
    spirit: 'festive_spirit_stat_item',
    head: 'golem_part_head_stat_item',
    torso: 'golem_part_torso_stat_item',
    limb: 'golem_part_limb_stat_item',
    snow: 'animate_snow_stat_item',
    cinnamon: 'compressed_cinnamon_coal_stat_item',
    hat: 'golem_magical_hat_stat_item',
    scarf: 'golden_scarf_stat_item',
    bell: 'jingle_bell_stat_item',
    hail: 'hailstone_stat_item',
    shard: 'golem_upgrade_stat_item',
    globe: 'frost_globe_cannonball_stat_item',
  };
  const STANDARD = [
    ['super_brie_cheese', 'SUPER|brie+'],
    ['gouda_cheese', 'Gouda'],
    ['brie_cheese', 'Brie'],
    ['swiss_cheese', 'Swiss'],
  ];
  const BAIT_LABEL = Object.assign({ [ITEM.pecan]: 'Pecan Pecorino', [ITEM.glazed]: 'Glazed Pecan' }, Object.fromEntries(STANDARD));
  const CANNONS = ['cinnamon', 'snow', 'charm'];
  const FIRE_KEY = { cinnamon: 'fireCinnamon', snow: 'fireSnow', charm: 'fireCharm' };   // config: cannons allowed to fire

  // Hunter titles, lowest first: a destination's `title` must not be above the hunter's (user.title_name).
  const RANKS = [
    ['novice'], ['recruit'], ['apprentice'], ['initiate'], ['journeyman'], ['master'], ['grandmaster'], ['legendary'],
    ['hero'], ['knight'], ['lord_lady', 'lord', 'lady'], ['baron_baroness', 'baron', 'baroness'],
    ['count_countess', 'count', 'countess'], ['duke_dutchess', 'duke', 'duchess', 'dutchess'],
    ['grand_duke', 'grand_duchess'], ['archduke_archduchess', 'archduke', 'archduchess'], ['viceroy', 'vicereine'],
    ['elder'], ['sage'], ['fabled'],
  ];
  const rankOf = (t) => { const k = String(t || '').trim().toLowerCase().replace(/\s+/g, '_'); return RANKS.findIndex((r) => r.includes(k)); };

  const DEFAULTS = {
    dryRun: true,              // fresh install starts paused
    autoTravel: true,
    autoGolems: true,
    autoBait: true,
    autoMachines: true,        // forges, cannons, Festive Spirit
    destination: 'conclusion_cliffs',
    standard: 'gouda_cheese',      // SB+ drops ~7% more Pecan but sells for ~25x the price (user, 2026-12-14)
    goal: 'board',             // 'board' (Elf Hunt leaderboard) | 'loot' (most golem trips); Glazed Use / Never follow it
    glazedMode: 'smart',       // 'smart' (Use: as the goal says) | 'all' (everywhere) | 'never' (kept to sell)
    useBells: false,           // Festive Jingle Bells (tradable): spent on rings at all
    bellsKeep: 0,              // never spent below this
    snowParts: false,          // Animated Snow into the parts a free slot is missing
    glazedKeep: 0,
    pecanMin: 20,              // out of Pecan: standard cheese until this many, then Pecan again
    spiritUse: 'smart',        // Festive Spirit: 'smart' (the boxes below) | 'always' (every hunt above Keep) | 'off'
    spiritCannons: true,       // Festive Spirit uses (Smart); cannons always get first claim
    spiritForges: false,       // Workshop with 2+ forges, only Spirit the cannons cannot use
    spiritHill: false,         // Cinnamon Hill on Pecan or Glazed, same
    spiritKing: true,          // while the Frost King or Captain Crook is up (user, 2026-12-11: on by default)
    spiritKeep: 0,
    fireCinnamon: true,        // cannons allowed to fire (each Hailstone adds one drop of that cannon's item)
    fireSnow: false,
    fireCharm: false,
    fortressGo: 10,
    cinnamonGo: 18,
    useHats: false,
    hatKeep: 0,
    useScarves: false,
    scarfKeep: 0,
    sbBar: true,               // Snowball Showdown: show the solver bar in the Showdown window
    sbKeepGoing: false,        // Snowball Showdown: start the next board when one is cleared
    sbKeep: 0,                 // Snowball Showdown: stop throwing at this many snowballs
    sbDeluxe: true,            // Snowball Showdown: new boards are Deluxe (one Upgrade Dust) while any is held
    minimized: false,
    showResources: false,
    showSettings: true,
  };

  /* ------------------------------------------------------------------ *
   * Config, memory, log
   * ------------------------------------------------------------------ */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $1 = (sel, root) => (root || document).querySelector(sel);
  const jsonStore = (key) => ({
    load() {
      try { const d = JSON.parse(localStorage.getItem(key) || 'null'); if (d && typeof d === 'object') return d; } catch (e) { /* corrupt or unavailable */ }
      return {};
    },
    save(d) {
      try { localStorage.setItem(key, JSON.stringify(d)); } catch (e) { /* storage unavailable */ }
    },
  });

  const cfgKV = jsonStore(STORE_KEY);
  const cfgStored = cfgKV.load();
  const cfg = Object.assign({}, DEFAULTS, cfgStored);
  // Before the Use dropdown, no box ticked meant never: keep that as Off.
  if (!('spiritUse' in cfgStored) && ['spiritCannons', 'spiritForges', 'spiritHill', 'spiritKing'].some((k) => k in cfgStored)
    && !['spiritCannons', 'spiritForges', 'spiritHill', 'spiritKing'].some((k) => cfg[k])) cfg.spiritUse = 'off';
  if ('useSpirit' in cfg) { if (cfg.useSpirit && !cfg.spiritMode) cfg.spiritMode = 'cannons'; delete cfg.useSpirit; }   // test builds
  if ('spiritMode' in cfg) {   // test builds: Off / Cannons only / Smart became one box per use
    const m = cfg.spiritMode;
    cfg.spiritCannons = m !== 'off';
    cfg.spiritForges = cfg.spiritHill = m === 'smart' || m === 'all';
    delete cfg.spiritMode;
  }
  if ('spiritGlazed' in cfg) { cfg.spiritHill = cfg.spiritGlazed; delete cfg.spiritGlazed; }   // test builds: Glazed became Hill (any event cheese)
  delete cfg.showLog;
  // Glazed / Pecan dropdowns became one Glazed plan (2026-12-12): Everywhere and Never stay, the rest became Smart.
  if (!['smart', 'all', 'never'].includes(cfg.glazedMode)) cfg.glazedMode = 'smart';
  if (!['board', 'loot'].includes(cfg.goal)) cfg.goal = 'board';
  delete cfg.pecanWhere;
  delete cfg.bellMode; delete cfg.bellKeep;   // Jingle Bells are automatic now (trip budget)
  delete cfg.skyRaid;   // test builds: the Sky Raid is part of the rotation like every area, no opt-out
  delete cfg.snowKeep;   // test builds: Snow goes into parts, its only automated use
  try { localStorage.removeItem('mhWinterHunt.log.v1'); } catch (e) { /* storage unavailable */ }
  delete cfg.pecanHigh;   // test builds: Pecan away from the Hill only when it cannot all be used there
  delete cfg.hailKeep;   // test builds: Hailstones and Shards have one use each, no reserve
  delete cfg.shardKeep;
  delete cfg.cannonMode;   // test builds: how many cannons fire is worked out now
  delete cfg.cannon;
  const saveConfig = () => cfgKV.save(cfg);

  // Last-seen state of the other areas (the quest object only carries the current one), Pecan farming flag.
  const memKV = jsonStore(MEM_KEY);
  // spiritEach: null = not measured yet, true = Spirit adds +1 per firing cannon, false = +1 per hunt.
  const mem = Object.assign({ shield: null, forges: null, pecanFarm: false, fkEscapes: 0, fkSeen: false, spiritEach: null, fire: null, fleet: null, fleetMax: null }, memKV.load());
  const saveMem = () => memKV.save(mem);

  function toNum(v) {
    if (v == null) return 0;
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (typeof v === 'object') return toNum(v.quantity_unformatted != null ? v.quantity_unformatted : v.quantity);
    const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
    return isFinite(n) ? n : 0;
  }

  async function waitFor(fn, timeout = 5000, interval = 200) {
    const end = Date.now() + timeout;
    for (let polls = 1; ; polls++) {
      let r = null;
      try { r = fn(); } catch (e) { r = null; }
      if (r) return r;
      if (Date.now() >= end && polls >= 3) return null;
      await sleep(interval);
    }
  }

  const rt = {
    busy: false,
    pending: false,
    pendingSince: 0,
    lastAction: 0,
    backoff: {},
    tickTimer: null,
    status: { kind: 'idle', lead: 'Starting…', detail: '' },
  };

  function log(msg, level) {
    (level === 'error' ? console.warn : console.log)(`[${SCRIPT}] ${msg}`);
  }

  /* ------------------------------------------------------------------ *
   * Game state
   * ------------------------------------------------------------------ */
  function getQuest() {
    const u = window.user;
    if (!u || !u.quests) return null;
    const area = AREA_BY_ENV[u.environment_type];
    if (!area) return null;
    return u.quests[AREAS[area].quest] || Object.values(AREAS).map((a) => u.quests[a.quest]).find(Boolean) || null;
  }

  // The armed bait's item type: user carries only its name, the quest's items list names every event cheese.
  function baitType() {
    const u = window.user;
    const q = getQuest();
    if (!u || !q || u.bait_disarmed || !u.bait_name) return '';
    const hit = Object.values(q.items || {}).find((i) => i && i.name === u.bait_name);
    return hit ? hit.type : (q.bait_type || '');
  }

  const cannonOn = (c) => !!(c && c.state && !/offline|^off$|inactive|disabled/i.test(String(c.state)));

  function readState() {
    const u = window.user;
    const q = getQuest();
    if (!u || !q) return null;
    const area = AREA_BY_ENV[u.environment_type];
    const items = {};
    const qi = q.items || {};
    for (const [k, type] of Object.entries(ITEM)) items[k] = toNum(qi[type]);
    for (const [type] of STANDARD) items[type] = toNum(qi[type]);
    const golems = (q.golems || []).map((g, i) => ({
      slot: g.slot != null ? g.slot : i,
      level: toNum(g.level) || 1,
      state: String(g.state || ''),
      out: String(g.state || '') === 'exploring',
      huntsLeft: toNum(g.hunts_remaining),
      canClaim: !!g.can_claim,
      canUpgrade: g.can_upgrade,
      paperdoll: g.paperdoll || {},
      where: g.environment ? g.environment.name : '',
    }));
    const s = {
      area,
      items,
      golems,
      costs: (q.upgrades && q.upgrades.cost_per_level) || {},
      track: q.reward_track || {},
      spiritOn: !!q.is_fuel_enabled,
      canSpirit: q.can_enable_fuel !== false,
      bait: baitType(),
      end: Date.parse(q.timer_bar_end_date || '') || 0,
      start: Date.parse(q.timer_bar_start_date || '') || 0,
      shutdown: !!q.is_shutdown_enabled,
      now: Date.now(),
      destinations: q.destinations || {},
      rank: rankOf(u.title_name),
      forges: null,
      shield: null,
      cannons: null,
      spiritEach: mem.spiritEach,
      puzzle: !!u.has_puzzle,
      skyOk: !!q.can_travel_winter_sky_raid,
      fleet: null,
      fleetMax: null,
    };
    if (area === 'workshop' && q.workshop) {
      s.forges = {};
      for (const p of ['head', 'torso', 'limb']) {
        const f = q.workshop[p] || {};
        s.forges[p] = { on: !!f.is_active, progress: toNum(f.progress) };
      }
    }
    if (area === 'sky' && q.airship) {
      s.fleet = q.airship.is_destroyed ? 0 : toNum(q.airship.health);
      s.fleetMax = toNum(q.airship.max) || null;
    }
    if (area === 'fortress' && q.shield) {
      s.shield = q.shield.is_broken ? 0 : toNum(q.shield.health);
      const c = q.cannons || {};
      s.cannons = { snow: cannonOn(c.snow_cannon), cinnamon: cannonOn(c.cinnamon_cannon), charm: cannonOn(c.charm_cannon) };
    }
    return s;
  }

  // #region decision
  /* ------------------------------------------------------------------ *
   * Decisions: pure functions of (state, memory, config). No page reads, no storage writes.
   * ------------------------------------------------------------------ */
  const above = (have, keep) => Math.max(0, toNum(have) - Math.max(0, toNum(keep)));

  // Parts still missing for one golem.
  function missingParts(items) {
    return { head: Math.max(0, RECIPE.head - items.head), torso: Math.max(0, RECIPE.torso - items.torso), limb: Math.max(0, RECIPE.limb - items.limb) };
  }

  function hasParts(items) {
    const m = missingParts(items);
    return !m.head && !m.torso && !m.limb;
  }

  // Event over soon: a new 25-hunt trip would not fit, or the shutdown phase began.
  function endgame(s) {
    if (s.shutdown) return true;
    if (!s.end) return false;
    return (s.end - s.now) / 3600000 * HUNTS_PER_HOUR < TRIP_HUNTS;
  }

  // Hailstones the Fortress may use.
  function usableHail(s, c) {
    return Math.max(0, toNum(s.items.hail));
  }

  const hailPerTrip = (level) => Math.min(5, Math.max(1, Math.ceil(level / 2)));   // 1 at L1-2 ... 5 at L9+

  // Hunts left in the event, at one horn per 15 minutes (Infinity when the end is unknown).
  function eventHuntsLeft(s) {
    if (s.shutdown) return 0;
    return s.end ? Math.max(0, (s.end - s.now) / 3600000 * HUNTS_PER_HOUR) : Infinity;
  }

  // Hailstones still to come: held, plus golems on their way home, plus the trips still to come at the event's own
  // pace of golems so far (reward track / hunts since the start; parts, not slots, are the limit), at least 2 days
  // in. Earlier, or with no start date: every slot busy until the end (an upper bound). Never above that bound.
  function hailOutlook(s, c) {
    const left = eventHuntsLeft(s);
    let returning = 0;
    let slotTrips = 0;
    let perSum = 0;
    for (const g of s.golems) {
      const per = hailPerTrip(g.level);
      perSum += per;
      if (g.canClaim || (g.out && g.huntsLeft <= left)) returning += per;
      const room = left === Infinity ? 0 : left - (g.out ? g.huntsLeft : 0);
      slotTrips += Math.max(0, Math.floor(room / TRIP_HUNTS));
    }
    const perAvg = s.golems.length ? perSum / s.golems.length : 1;
    let trips = slotTrips;
    const since = s.start ? s.now - s.start : 0;
    if (since >= 2 * 86400000 && left !== Infinity) {
      const pace = toNum(s.track && s.track.progress) / (since / 3600000 * HUNTS_PER_HOUR);
      trips = Math.min(slotTrips, Math.max(0, pace * left - s.golems.filter((g) => g.out).length));
    }
    return usableHail(s, c) + returning + perAvg * trips;
  }

  // Festive Spirit, used where it is worth most. At the Fortress one Spirit is +1 shield damage, a Hailstone saved,
  // and a Hailstone costs a whole golem trip. At the Workshop it saves 2-3 Cinnamon, on the Hill it doubles only the Cinnamon of a Pecan or Glazed catch (~1 to 1.5).
  // So the cannons get it first; Smart gives the Workshop and Glazed only what the event's Hailstones cannot use.
  //   held: above Keep. hail: Hailstones still to come. plenty: enough for 1 Spirit per Hailstone (1-cannon
  //   firing, 2 damage each); short: more cannons fire so every Spirit is still lit on some hunt (cannonCount).
  // A Spirit use box as the Use dropdown sees it: Smart = the box, Always = cannons only (for cannon planning), Off = none.
  function spiritBox(c, key) {
    const use = c.spiritUse || 'smart';
    if (use === 'off') return false;
    if (use === 'always') return key === 'spiritCannons';
    return !!c[key];
  }

  function spiritBudget(s, c) {
    const any = ['spiritCannons', 'spiritForges', 'spiritHill', 'spiritKing'].some((k) => spiritBox(c, k));
    const held = any ? above(s.items.spirit, c.spiritKeep) : 0;
    const hail = hailOutlook(s, c);
    const guns = Math.max(1, CANNONS.filter((k) => c[FIRE_KEY[k]]).length);
    const forCannons = !spiritBox(c, 'spiritCannons') ? 0 : (s.spiritEach ? Math.ceil(hail / guns) : hail);
    return { held, hail, forCannons, plenty: held >= hail, spare: Math.max(0, held - forCannons) };
  }

  function spiritFree(s, c, area) {
    const b = spiritBudget(s, c);
    if (area === 'fortress') return spiritBox(c, 'spiritCannons') ? b.held : 0;
    if (area === 'workshop') return spiritBox(c, 'spiritForges') ? b.spare : 0;
    return spiritBox(c, 'spiritHill') ? b.spare : 0;
  }

  // Golem sets worth making from what is held, up to the end of the event (recomputed every tick). The slots carry
  // `natural` trips by themselves before the end (one start every 25 hunts per slot, the last one rung home by the
  // reserve), so sets up to that cost only parts (48 Cinnamon). A set beyond it needs a ring (25 bells): spare bells
  // (above 25 per slot, the reserve) and Snow first, then 6 Cinnamon a bell (forge a limb, smash it, craft the bell).
  // Sets = the most that held Cinnamon pays for, parts and bells together. Far from the end the slots outrun the
  // parts and no Cinnamon goes into bells; near the end it does.
  //   x: sets beyond each slot's next golem; partsGolems: the forges' target; cinToBells: Cinnamon planned into
  //   bells; bellsShort: one more set would need bells nobody holds; cin: Cinnamon spent; natural: slot trips left.
  function tripBudget(s, c) {
    const base = s.golems.length;
    const reserve = TRIP_HUNTS * base;
    const spare = Math.max(0, bellsHeld(s, c) - reserve);
    const snowBells = Math.floor(toNum(s.items.snow) / BELL_SNOW);
    const left = eventHuntsLeft(s);
    const natural = left === Infinity ? Infinity
      : s.golems.reduce((n, g) => n + Math.max(0, Math.ceil((left - (g.out ? toNum(g.huntsLeft) : 0)) / TRIP_HUNTS)), 0);
    const partsCin = (n) => ['head', 'torso', 'limb'].reduce((sum, p) => sum + Math.max(0, RECIPE[p] * n - toNum(s.items[p])) * FORGE_STEPS[p], 0);
    const bellCin = (n) => (c.useBells === false ? (n > natural ? Infinity : 0)   // bells kept to sell: no rings
      : BELL_CIN * Math.max(0, TRIP_HUNTS * Math.max(0, n - natural) - spare - snowBells));
    const cinHeld = toNum(s.items.cinnamon);
    if (c.autoGolems === false) return { x: 0, reserve, spare, partsGolems: base, cinToBells: 0, bellsShort: false, cin: 0, natural };
    let x = 0;
    while (x < 100 && partsCin(base + x + 1) + bellCin(base + x + 1) <= cinHeld) x++;
    const n = base + x;
    return { x, reserve, spare, partsGolems: n, cinToBells: bellCin(n), bellsShort: c.useBells !== false && bellCin(n + 1) > 0, cin: partsCin(n) + bellCin(n), natural };
  }

  // Parts short of the trip budget's golems (one per slot plus the extra trips), the slowest to forge first.
  function partsShort(s, c) {
    const golems = tripBudget(s, c).partsGolems;
    const short = [];
    for (const p of ['head', 'torso', 'limb']) {
      const need = RECIPE[p] * golems - s.items[p];
      if (need > 0) short.push({ part: p, hunts: need * FORGE_STEPS[p] });
    }
    return short.sort((a, b) => b.hunts - a.hunts).map((x) => x.part);
  }

  // Forges that should run: the parts short, plus the limb forge while Cinnamon is planned into bells, no more than
  // Cinnamon allows.
  function forgePlan(s, c) {
    const plan = partsShort(s, c);
    if (tripBudget(s, c).cinToBells > 0 && !plan.includes('limb')) plan.unshift('limb');
    return plan.slice(0, Math.max(0, Math.floor(s.items.cinnamon)));
  }

  // Ticked cannons, the one whose drop helps most first: Animated Snow while a free slot waits on parts it can
  // craft, Cinnamon while forges have parts to make (and Cinnamon is not piled up), then the rest.
  function cannonOrder(s, c) {
    const short = partsShort(s, c).length > 0;
    const waiting = s.golems.some((g) => !g.out && !g.canClaim) && !hasParts(s.items);
    const cinLow = s.items.cinnamon < 2 * Math.max(1, toNum(c.cinnamonGo));
    const score = { snow: waiting ? 3 : (!short && tripBudget(s, c).bellsShort ? 2.5 : (short ? 1 : 0)), cinnamon: short && cinLow ? 2 : 0, charm: 0 };
    return CANNONS.filter((k) => c[FIRE_KEY[k]]).sort((a, b) => score[b] - score[a] || CANNONS.indexOf(a) - CANNONS.indexOf(b));
  }

  // Shield damage per Hailstone with n cannons firing. Without Spirit always 1: fewer cannons only go slower.
  // With Spirit: 2 if its +1 counts per cannon (measured, s.spiritEach), else (n + 1) / n.
  function damagePerHail(n, spirit, each) {
    if (!spirit || n <= 0) return 1;
    return each ? 2 : (n + 1) / n;
  }

  // How many cannons fire is worked out, the ticks only choose the drops (each Hailstone adds one of its cannon's
  // item). Spirit is +1 damage per hunt (measured live, s.spiritEach), so total damage = Hailstones + Spirit-lit
  // hunts, and n cannons give hail / n hunts. Without Spirit the count changes nothing but speed: every ticked
  // cannon. With Spirit: the most cannons that still give one hunt per Spirit, n = ceil(hail to come / Spirit),
  // recomputed each hunt (enough Spirit = 1 cannon, 2 damage per Hailstone; short = more cannons, every Spirit
  // still lit on a hunt). Spirit measured as +1 per cannon: every ticked cannon.
  function cannonCount(s, c) {
    const ticked = cannonOrder(s, c).length;
    const b = spiritBudget(s, c);
    const sp = spiritBox(c, 'spiritCannons') ? b.held : 0;
    if (!ticked || sp <= 0) return { n: ticked, kind: 'none', sp, hail: b.hail };
    if (s.spiritEach) return { n: ticked, kind: 'each', sp, hail: b.hail };
    const n = Math.min(ticked, Math.max(1, Math.ceil(b.hail / sp)));
    return { n, kind: n === 1 ? 'one' : (n < ticked ? 'stretch' : 'short'), sp, hail: b.hail };
  }

  function cannonPlan(s, c) {
    const hail = usableHail(s, c);
    const health = s.shield != null ? s.shield : SHIELD_MAX;
    if (health <= 0 || hail <= 0) return [];
    const order = cannonOrder(s, c);
    const n = cannonCount(s, c).n;
    return order.slice(0, Math.min(n, hail));
  }

  // Hailstones needed to bring the shield down from `health` with the current plan. Spirit adds its +1 (per cannon
  // when s.spiritEach) only on as many hunts as it is held.
  function hailToBreak(health, s, c) {
    const n = Math.max(1, cannonPlan(s, c).length);
    let left = toNum(health), hail = 0, sp = spiritFree(s, c, 'fortress');
    while (left > 0) {
      const lit = sp > 0;
      const k = Math.min(n, lit ? (s.spiritEach ? Math.ceil(left / 2) : Math.max(1, left - 1)) : left);
      hail += k;
      left -= k + (lit ? (s.spiritEach ? k : 1) : 0);
      sp--;
    }
    return hail;
  }

  // Which area to hunt in. Hysteresis: a run, once started, lasts while its fuel lasts.
  function pickArea(s, m, c) {
    const health = s.area === 'fortress' && s.shield != null ? s.shield : (m.shield != null ? m.shield : SHIELD_MAX);
    if (health <= 0) return { area: 'fortress', why: 'Frost King is up' };
    const sky = skyAllowed(s);
    const fleet = fleetHealth(s, m);
    if (sky && fleet <= 0) return { area: 'sky', why: 'Captain Crook is up' };
    // Stay while the Cannonballs sink it, or to finish a fleet already hit; a fresh fleet (after Crook) waits for enough.
    const fresh = s.area === 'sky' && s.fleetMax && fleet >= s.fleetMax;
    const balls = globesToSink(fleet, s, c);
    const last = eventHuntsLeft(s) <= TRIP_HUNTS;   // last hours: leftover Cannonballs go on whatever fleet is up
    if (sky && s.area === 'sky' && s.items.globe > 0 && (!fresh || s.items.globe >= balls || last)) return { area: 'sky', why: `firing at the fleet (${fleet} HP)` };
    const hail = cannonOrder(s, c).length ? usableHail(s, c) : 0;   // no cannon ticked: no Fortress runs
    if (s.area === 'fortress' && hail > 0) return { area: 'fortress', why: `breaking the shield (${health} HP)` };
    if (sky && s.items.globe > 0 && (s.items.globe >= balls || last)) return { area: 'sky', why: `${s.items.globe} Cannonballs for the fleet (${fleet} HP)` };
    const need = hailToBreak(health, s, c);
    if (hail > 0 && (hail >= Math.min(need, Math.max(1, toNum(c.fortressGo))) || eventHuntsLeft(s) <= TRIP_HUNTS)) {
      return { area: 'fortress', why: `${hail} Hailstones for the shield (${health} HP)` };
    }
    // Smart / Never (Elf Hunt plan, user 2026-12-17): Pecan only at the Workshop (Elves; the forges run on every hunt
    // there), and out of Pecan the Hill: standard cheese farms Pecan (Candy Cane, the most points), Glazed when Cinnamon
    // runs low. Event cheese everywhere only once it covers the hunts left (baitPlan).
    // Most loot (c.goal 'loot', user 2026-12-17): event cheese on the Hill (the only Cinnamon), standard cheese at the
    // Workshop while the forges have work (it farms Pecan there too); Pecan goes to the Workshop only while Cinnamon is
    // piled up (CIN_RICH, back to the Hill under CIN_LOW), so the forges keep up with the Hill.
    if (c.glazedMode !== 'all' && c.goal === 'loot') {
      const forges = forgePlan(s, c).length > 0;
      const cin = toNum(s.items.cinnamon);
      if (forges && (cin >= CIN_RICH || (s.area === 'workshop' && cin >= CIN_LOW))) return { area: 'workshop', why: `forging the Cinnamon pile (${cin})` };
      if (hillEvent(s, m, c)) return { area: 'grove', why: 'event cheese for Cinnamon' };
      if (forges) return { area: 'workshop', why: 'farming Pecan while the forges run' };
      return { area: 'grove', why: 'farming Pecan on standard cheese' };
    }
    if (c.glazedMode !== 'all') {
      if (!m.pecanFarm && s.items.pecan > 0) return { area: 'workshop', why: 'Pecan for Elves, forges running' };
      return { area: 'grove', why: hillGlazed(s, c) ? 'Glazed for Cinnamon' : 'farming Pecan on standard cheese' };
    }
    const forges = forgePlan(s, c);
    if (forges.length && (s.items.cinnamon >= Math.max(1, toNum(c.cinnamonGo)) || (s.area === 'workshop' && s.items.cinnamon >= 1))) {
      return { area: 'workshop', why: `forging ${forges.join(', ')}` };
    }
    // Out of Pecan: standard cheese farms Pecan anywhere; at the Workshop the forges also run meanwhile. Cinnamon only
    // drops on the Hill (user, 2026-12-12), so a Workshop stay always drains it and ends.
    if (m.pecanFarm && partsShort(s, c).length) return { area: 'workshop', why: 'out of Pecan, farming it while the forges run' };
    return { area: 'grove', why: 'collecting Cinnamon' };
  }

  // Winter Sky Raid: the fleet's health, live there, else remembered, else FLEET_MAX. 0 = Captain Crook is up.
  function fleetHealth(s, m) {
    if (s.area === 'sky' && s.fleet != null) return s.fleet;
    return m.fleet != null ? m.fleet : FLEET_MAX;
  }

  const skyAllowed = (s) => !!s.skyOk;   // unlocked (25 golems)

  // Festive Spirit is +1 fleet damage per hunt at the Sky Raid (user, 2026-12-11), used there under Cannons (or Always).
  const skySpirit = (s, c) => !!s.canSpirit && spiritBox(c, 'spiritCannons') && above(s.items.spirit, c.spiritKeep) > 0;

  // Cannonballs that sink a fleet of this health: one per hunt, 2 damage on the hunts Spirit is held for.
  const globesToSink = (fleet, s, c) => {
    const sp = skySpirit(s, c) ? above(s.items.spirit, c.spiritKeep) : 0;
    return Math.max(Math.ceil(fleet / 2), fleet - sp);
  };

  function standardBait(s, c) {
    if (s.items[c.standard] > 0) return c.standard;
    const held = STANDARD.find(([type]) => s.items[type] > 0);
    return held ? held[0] : null;
  }

  // Bait for `area`, by the Glazed plan (c.glazedMode). Pecan and Glazed drop parts everywhere and Cinnamon only on the
  // Hill (Glazed ~30% more); standard cheese only farms Pecan. Boss hunts (Frost King, Captain Crook): standard cheese.
  //   smart: Pecan + Glazed above Keep cover the event's hunts left = event cheese everywhere, Pecan first (leftover
  //     Glazed still sells); otherwise the Elf Hunt plan below. Out of Pecan: standard cheese until pecanMin (m.pecanFarm).
  //   all (everywhere): Glazed in every area while above Keep (a big stock, or the player buys more; never bought here).
  //   never: Glazed kept to sell; Pecan as in hold.
  // Out of standard cheese: any Pecan, then Glazed even below Keep. Hunting on beats an empty trap.
  // Jingle Bells the script may spend (tradable: the player can keep them to sell).
  const bellsHeld = (s, c) => (c.useBells === false ? 0 : above(s.items.bell, c.bellsKeep));

  const lastBait = (s) => (s.items.pecan > 0 ? ITEM.pecan : (s.items.glazed > 0 ? ITEM.glazed : null));

  // Pecan + Glazed (above Keep, unless Never) against the event's hunts left: enough = event cheese in every area.
  function cheesePlenty(s, c) {
    const glazed = c.glazedMode === 'never' ? 0 : above(s.items.glazed, c.glazedKeep);
    return toNum(s.items.pecan) + glazed >= eventHuntsLeft(s);
  }
  // Elf Hunt plan (Smart / Never; user 2026-12-17, checked by a second agent): golem parts limit the loot (~228 sets
  // wanted, ~170 reachable) and the event-cheese hunts are fixed by the Pecan economy (each standard catch ~1.3 Pecan),
  // so only where each cheese goes matters. Pecan: the Workshop (Elf 17.6%, ~1.15 points a hunt against 0.33 on the
  // Hill, about the same parts, forges on). Glazed: the Hill while Cinnamon is under CIN_RICH (halves the Elves at the
  // Workshop; on the Hill 0.52 points and 1.5 Cinnamon a catch). Standard: the Hill and the Fortress / Sky runs
  // (Candy Cane, Hoarder, Snowglobe; ~1.2 to 1.4 points). Event cheese elsewhere would not add golem trips, only
  // move Pecan where it drops fewer parts and points; once it covers the hunts left it goes everywhere.
  // Exception, the user's rule (2026-12-14, again 2026-12-17: "never an idle golem", every hunt should count for all 3
  // trips): while fewer full sets are held than slots, Pecan then Glazed in every area.
  const setsShort = (s) => Math.floor(Math.min(toNum(s.items.head) / RECIPE.head, toNum(s.items.torso) / RECIPE.torso,
    toNum(s.items.limb) / RECIPE.limb)) < s.golems.length;
  const CIN_RICH = 240, CIN_LOW = 120;
  const glazedFree = (s, c) => c.glazedMode !== 'never' && above(s.items.glazed, c.glazedKeep) > 0;
  const hillEvent = (s, m, c) => glazedFree(s, c) || (s.items.pecan > 0 && !m.pecanFarm);   // Most loot: event cheese for the Hill
  const hillGlazed = (s, c) => c.glazedMode !== 'never' && above(s.items.glazed, c.glazedKeep) > 0
    && toNum(s.items.cinnamon) < CIN_RICH;

  function baitPlan(s, m, c, area) {
    const std = standardBait(s, c);
    if (area === 'fortress' && (s.shield != null ? s.shield : m.shield) === 0) return std || lastBait(s);
    if (area === 'sky' && fleetHealth(s, m) <= 0) return std || lastBait(s);
    const pecanOk = s.items.pecan > 0 && !m.pecanFarm;
    const glazed = c.glazedMode !== 'never' && above(s.items.glazed, c.glazedKeep) > 0;
    if (c.glazedMode === 'all') {   // Everywhere keeps the Hill plan: Glazed above Keep, then Pecan on the Hill
      if (glazed) return ITEM.glazed;
      if (pecanOk && (area === 'grove' || cheesePlenty(s, c))) return ITEM.pecan;
      return std || lastBait(s);
    }
    if (cheesePlenty(s, c) || setsShort(s)) {
      if (pecanOk) return ITEM.pecan;
      if (glazed) return ITEM.glazed;
    }
    if (area === 'workshop' && pecanOk) return ITEM.pecan;
    if (c.goal === 'loot' && area === 'grove') {   // Most loot: Glazed then Pecan on the Hill
      if (glazed) return ITEM.glazed;
      if (pecanOk) return ITEM.pecan;
    }
    if (area === 'grove' && c.goal !== 'loot' && hillGlazed(s, c)) return ITEM.glazed;
    return std || lastBait(s);
  }

  // Festive Spirit: Fortress while firing > Workshop with 2+ forges / Cinnamon Hill on Pecan or Glazed. Never otherwise.
  function spiritWanted(s, c, area, bait) {
    if (!s.canSpirit || c.spiritUse === 'off') return false;
    if (c.spiritUse === 'always') return above(s.items.spirit, c.spiritKeep) > 0;
    if (area === 'fortress' && s.shield != null && s.shield <= 0) return spiritBox(c, 'spiritKing') && above(s.items.spirit, c.spiritKeep) > 0;
    if (area === 'sky' && s.fleet === 0) return spiritBox(c, 'spiritKing') && above(s.items.spirit, c.spiritKeep) > 0;
    if (area === 'sky') return s.items.globe > 0 && skySpirit(s, c);
    if (area === 'fortress') return cannonPlan(s, c).length > 0 && spiritFree(s, c, 'fortress') > 0;
    if (area === 'workshop') return forgePlan(s, c).length >= 2 && spiritFree(s, c, 'workshop') > 0;
    if (area === 'grove') return (bait === ITEM.glazed || bait === ITEM.pecan) && spiritFree(s, c, 'grove') > 0;
    return false;
  }

  function levelCost(s, level) {
    const c = toNum(s.costs[level + 1]);
    return c > 0 ? c : 3 * (level + 1) * (level + 1);
  }

  // Shards: every slot to L2 first (it returns +1 Shard per trip), then finish one slot to its next Hailstone
  // step (odd level, up to L9) before starting another, then the cheapest.
  function upgradePick(s, c) {
    const shards = Math.max(0, toNum(s.items.shard));
    const slots = s.golems;
    if (!slots.length || shards <= 0) return null;
    const byCost = (list) => list.slice().sort((a, b) => levelCost(s, a.level) - levelCost(s, b.level) || a.slot - b.slot)[0];
    const l1 = slots.filter((g) => g.level === 1);
    const mid = slots.filter((g) => g.level % 2 === 0 && g.level < 9);
    const pick = l1.length ? byCost(l1) : (mid.length ? byCost(mid) : byCost(slots));
    return pick && levelCost(s, pick.level) <= shards ? pick : null;
  }

  // Golem work, most urgent first. Returns { kind, ... } or null.
  function golemAction(s, c) {
    const late = endgame(s);
    if (s.track.can_claim) return { kind: 'track' };
    const up = upgradePick(s, c);
    if (up) return { kind: 'upgrade', golem: up, cost: levelCost(s, up.level) };
    const ready = s.golems.find((g) => g.canClaim);
    if (ready) return { kind: 'claim', golem: ready };

    const out = s.golems.filter((g) => g.out);
    const idle = s.golems.filter((g) => !g.out && !g.canClaim);
    // Jingle Bells (automatic, the trip budget): a bell is one hunt of a golem's trip. Before the end a golem is rung
    // home only when every slot is busy and more sets wait than there are slots: one set per slot stays for the golems
    // coming home by themselves, so a ring never leaves a returning slot idle. Sets only pile up past that while the
    // slots, not the parts, are the limit, the one case where a ring adds a trip instead of moving one earlier.
    // Closest to home first, keeping the reserve (25 per slot, to bring them all home at the end). At the end every
    // bell brings golems home.
    const budget = tripBudget(s, c);
    const sets = Math.min(toNum(s.items.head) / RECIPE.head, toNum(s.items.torso) / RECIPE.torso, Math.floor(toNum(s.items.limb) / RECIPE.limb));
    const ringing = late || (!idle.length && Math.floor(sets) > s.golems.length);
    if (out.length && ringing) {
      const first = out.slice().sort((a, b) => a.huntsLeft - b.huntsLeft)[0];
      const spare = late ? bellsHeld(s, c) : bellsHeld(s, c) - budget.reserve;
      if (first.huntsLeft > 0 && spare >= first.huntsLeft) return { kind: 'ring', golem: first };
    }

    if (idle.length && hasParts(s.items) && destAllowed(s, c.destination) && (!late || bellsHeld(s, c) >= TRIP_HUNTS)) {
      const slot = idle[0];
      // Hats and scarves only when switched on, above their reserve.
      const hat = !!c.useHats && above(s.items.hat, c.hatKeep) > 0;
      const topLevel = Math.max(...s.golems.map((g) => g.level));
      const scarf = !!c.useScarves && above(s.items.scarf, c.scarfKeep) > 0 && (late || slot.level === topLevel);
      return { kind: 'build', golem: slot, hat, scarf, destination: c.destination };
    }

    // Animated Snow into the part that blocks a golem (spare heads/torsos smashed for limbs).
    if (idle.length && !hasParts(s.items) && c.snowParts !== false) {
      const miss = missingParts(s.items);
      const snow = s.items.snow;
      const cost = miss.head * SNOW_COST.head + miss.torso * SNOW_COST.torso + miss.limb * SNOW_COST.limb;
      const spareHead = Math.max(0, s.items.head - RECIPE.head - 1);
      const spareTorso = Math.max(0, s.items.torso - RECIPE.torso - 1);
      const smashable = (spareHead + spareTorso) * SNOW_SMASH.head;
      if (snow >= cost) {
        const part = ['limb', 'head', 'torso'].find((p) => miss[p] > 0);
        return { kind: 'craft', part };
      }
      if (snow + smashable >= cost && !miss.head && !miss.torso) {
        return { kind: 'smash', part: spareHead >= spareTorso ? 'head' : 'torso' };
      }
    }

    // Bells short (or the end): Snow becomes bells, and while Cinnamon is planned into bells, limbs no head and torso
    // can use (the limb forge's output above the target) become Snow. Waiting sets go out with the slots, never
    // smashed before the end (a set is 8 bells, a third of a trip). Never while a free slot waits on parts (its Snow
    // comes first). At the end every part the bells cannot send is smashed.
    const waiting = idle.length && !hasParts(s.items);
    if ((budget.bellsShort || late) && !waiting && c.useBells !== false) {
      if (late) {
        const sets = Math.floor((bellsHeld(s, c) + Math.floor(toNum(s.items.snow) / BELL_SNOW)) / TRIP_HUNTS);
        const part = ['limb', 'head', 'torso'].find((p) => toNum(s.items[p]) > RECIPE[p] * sets);
        if (part) return { kind: 'smash', part };
      } else if (budget.cinToBells > 0) {
        const sets = Math.max(budget.partsGolems, Math.min(toNum(s.items.head), toNum(s.items.torso)));
        if (toNum(s.items.limb) > RECIPE.limb * sets) return { kind: 'smash', part: 'limb' };
      }
      const qty = toNum(s.items.snow) >= 5 * BELL_SNOW ? 5 : (toNum(s.items.snow) >= BELL_SNOW ? 1 : 0);
      if (qty > 0) return { kind: 'craftBell', qty };
    }
    return null;
  }

  // Machines at the current area: one toggle at a time.
  function machineAction(s, c, target) {
    if (s.area === 'workshop' && s.forges) {
      const want = target === 'workshop' ? forgePlan(s, c) : [];
      for (const p of ['limb', 'head', 'torso']) {
        if (s.forges[p].on !== want.includes(p)) return { kind: 'forge', part: p, on: !s.forges[p].on };
      }
    }
    if (s.area === 'fortress' && s.cannons && s.shield !== 0) {
      const want = target === 'fortress' ? cannonPlan(s, c) : [];
      for (const k of CANNONS) {
        if (s.cannons[k] !== want.includes(k)) return { kind: 'cannon', cannon: k, on: !s.cannons[k] };
      }
    }
    return null;
  }

  // The plan in plain words, for the panel: where Spirit goes, when the next Workshop and Fortress runs start.
  function outlook(s, m, c) {
    const lines = [];
    const b = spiritBudget(s, c);
    const others = [spiritBox(c, 'spiritForges') && 'forges', spiritBox(c, 'spiritHill') && 'Hill', spiritBox(c, 'spiritKing') && 'bosses'].filter(Boolean).join(' / ');
    if (c.spiritUse === 'always') lines.push(`Spirit: ${b.held} held · on every hunt`);
    else if (!spiritBox(c, 'spiritCannons') && !others) lines.push('Spirit: off, never used');
    else if (!b.held) lines.push(`Spirit: none above Keep (${s.items.spirit} held)`);
    else if (!spiritBox(c, 'spiritCannons')) lines.push(`Spirit: ${b.held} held, for ${others}`);
    else if (!others) lines.push(`Spirit: ${b.held} held, for cannons`);
    else lines.push(`Spirit: ${b.held} held · ${b.spare ? `${b.forCannons} for cannons, ${b.spare} for ${others}` : 'all for cannons'}`);

    const health = s.area === 'fortress' && s.shield != null ? s.shield : (m.shield != null ? m.shield : SHIELD_MAX);
    const hail = usableHail(s, c);
    if (!cannonOrder(s, c).length) lines.push('Fortress: no cannon ticked');
    else if (health <= 0) lines.push(`Fortress: Frost King is up${c.spiritUse === 'always' || spiritBox(c, 'spiritKing') ? ' · Spirit on for him' : ''}`);
    else {
      const go = Math.min(hailToBreak(health, s, c), Math.max(1, toNum(c.fortressGo)));
      lines.push(`Fortress: ${hail}/${go} Hailstones · shield ${health}/${SHIELD_MAX}`);
    }
    if (skyAllowed(s)) {
      const fleet = fleetHealth(s, m);
      const max = (s.area === 'sky' && s.fleetMax) || m.fleetMax || FLEET_MAX;
      if (fleet <= 0) lines.push(`Sky Raid: Captain Crook is up${c.spiritUse === 'always' || spiritBox(c, 'spiritKing') ? ' · Spirit on for her' : ''}`);
      else lines.push(`Sky Raid: ${s.items.globe}/${globesToSink(fleet, s, c)} Cannonballs · fleet ${fleet}/${max}${skySpirit(s, c) ? ' · Spirit +1 damage' : ''}`);
    }
    const short = partsShort(s, c);
    if (!destAllowed(s, c.destination)) {
      const e = destEnv(s, c.destination);
      lines.push(`Golems: ${e ? e.name : c.destination} needs ${e ? e.title_name : 'a higher title'}, pick another destination`);
    }
    const trips = tripBudget(s, c);
    if (!short.length) lines.push(`Workshop: parts for ${trips.partsGolems} golems held`);
    else if (c.glazedMode !== 'all') lines.push(`Workshop: ${s.items.cinnamon} Cinnamon${s.items.cinnamon >= 48 ? ` (~${Math.floor(s.items.cinnamon / 48)} sets)` : ''} · short ${short.join(', ')}`);
    else lines.push(`Workshop: ${s.items.cinnamon}/${Math.max(1, toNum(c.cinnamonGo))} Cinnamon · short ${short.join(', ')}`);
    const glazedUse = c.glazedMode === 'never' ? 0 : above(s.items.glazed, c.glazedKeep);
    const huntsLeft = eventHuntsLeft(s);
    if (c.glazedMode === 'all') lines.push(`Glazed: ${glazedUse} above Keep, every area · ${glazedUse ? `~${Math.round(glazedUse / HUNTS_PER_HOUR)} h of hunts` : 'none left, Pecan on the Hill meanwhile'}`);
    else if (huntsLeft !== Infinity) {
      const stock = toNum(s.items.pecan) + glazedUse;
      lines.push(`Pecan${c.glazedMode === 'never' ? '' : ' + Glazed'}: ${stock} for ~${Math.round(huntsLeft)} hunts left · ${cheesePlenty(s, c) ? 'enough: every area' : c.glazedMode === 'all' ? 'Glazed everywhere' : setsShort(s) ? 'parts short: every area' : c.goal === 'loot' ? 'Hill (Cinnamon)' : 'Workshop (Elves)'}`);
    }
    if (c.autoGolems !== false) {
      if (c.useBells === false) lines.push(`Bells: ${toNum(s.items.bell)} · not used, kept to sell`);
      else lines.push(`Bells: ${toNum(s.items.bell)} · ${trips.reserve} kept for the end${trips.x ? ` · ${trips.x} extra trip${trips.x === 1 ? '' : 's'} (${trips.cin} Cinnamon)` : ''}`);
    }
    return lines;
  }

  const decision = (lead, detail, action, warn) => ({ lead, detail: detail || '', action: action || null, warn: !!warn });

  // One decision per tick. ctx: { cfg, mem, backedOff(kind) }.
  function decide(s, ctx) {
    const c = ctx.cfg;
    const m = ctx.mem;
    if (c.autoGolems && !ctx.backedOff('golem')) {
      const g = golemAction(s, c);
      if (g) return decision(golemText(g, s), '', g);
    }
    const target = pickArea(s, m, c);
    if (c.autoMachines && !ctx.backedOff('machine')) {
      // Leaving: machines off first. Staying (or Auto Travel off): the plan for this area.
      const mach = machineAction(s, c, c.autoTravel ? target.area : s.area);
      if (mach) return decision(machineText(mach), '', mach);
    }
    if (c.autoTravel && target.area !== s.area && !ctx.backedOff('travel')) {
      return decision(`Travel to ${AREAS[target.area].label}`, target.why, { kind: 'travel', area: target.area });
    }
    const here = s.area;
    const bait = baitPlan(s, m, c, here);
    if (c.autoMachines && !ctx.backedOff('spirit')) {
      const want = spiritWanted(s, c, here, bait);
      if (want !== s.spiritOn) return decision(`Festive Spirit ${want ? 'on' : 'off'}`, '', { kind: 'spirit', on: want });
    }
    if (c.autoBait && bait && s.bait !== bait && s.items[baitKey(bait)] !== 0 && !ctx.backedOff('bait')) {
      return decision(`Bait: ${BAIT_LABEL[bait] || bait}`, '', { kind: 'bait', bait });
    }
    if (!bait && c.autoBait) return decision(`${AREAS[here].label}`, 'no bait left to arm', null, true);
    return decision(AREAS[here].label, target.area === here ? target.why : `${target.why} (Auto Travel off)`);
  }

  const baitKey = (type) => (type === ITEM.pecan ? 'pecan' : type === ITEM.glazed ? 'glazed' : type);

  function golemText(g, s) {
    const n = g.golem ? `golem ${g.golem.slot + 1}` : '';
    switch (g.kind) {
      case 'track': return 'Claim reward track';
      case 'upgrade': return `Upgrade ${n} to L${g.golem.level + 1} (${g.cost} Shards)`;
      case 'claim': return `Claim ${n}`;
      case 'ring': return `Ring ${n} home (${g.golem.huntsLeft} Jingle Bells)`;
      case 'build': return `Send ${n} to ${destName(s, g.destination)}${g.hat ? ' + hat' : ''}${g.scarf ? ' + scarf' : ''}`;
      case 'craft': return `Craft a ${g.part} from Animated Snow`;
      case 'craftBell': return `Craft ${g.qty} Jingle Bell${g.qty === 1 ? '' : 's'} from Animated Snow`;
      case 'smash': return `Smash a spare ${g.part} into Animated Snow`;
      default: return g.kind;
    }
  }

  function machineText(a) {
    if (a.kind === 'forge') return `${a.part[0].toUpperCase()}${a.part.slice(1)} forge ${a.on ? 'on' : 'off'}`;
    return `${a.cannon[0].toUpperCase()}${a.cannon.slice(1)} cannon ${a.on ? 'on' : 'off'}`;
  }

  // The destination's environment entry, or null.
  function destEnv(s, type) {
    for (const r of Object.values(s.destinations || {})) {
      const e = (r.environments || []).find((x) => x.type === type);
      if (e) return e;
    }
    return null;
  }

  // False only when the destination is known to need a higher title than the hunter's.
  function destAllowed(s, type) {
    const e = destEnv(s, type);
    const need = e ? rankOf(e.title) : -1;
    return !(need >= 0 && s.rank >= 0 && need > s.rank);
  }

  function destName(s, type) {
    for (const r of Object.values(s.destinations || {})) {
      const e = (r.environments || []).find((x) => x.type === type);
      if (e) return e.name;
    }
    return type;
  }

  // Snowball Showdown: the board's shapes found so far, from the legend.
  function showdownFound(game) {
    const rewards = (game && game.rewards) || [];
    return { found: rewards.filter((r) => r.status === 'complete').length, total: rewards.length };
  }

  // Snowball Showdown: did the throw at cell value v land? A refused throw comes back with the cell still open.
  function showdownLanded(game, v) {
    if (!game || game.is_complete || !game.is_active) return true;
    const c = (game.board_rows || []).flatMap((r) => r.data).find((x) => x.value === v);
    return !c || c.status !== 'available';
  }

  // Snowball Showdown shapes the game leaves out of possible_shapes. The Deluxe Magical Holiday Hat
  // (8 cells; rotations from the game's CSS, "down" read off a finished board 2026-12-12).
  const SB_EXTRA_SHAPES = {
    magical_hat: { type: 'magical_hat', maps: {
      default: [[0, 1, 1, 0], [0, 1, 1, 0], [1, 1, 1, 1]],
      down: [[1, 1, 1, 1], [0, 1, 1, 0], [0, 1, 1, 0]],
      left: [[1, 0, 0], [1, 1, 1], [1, 1, 1], [1, 0, 0]],
      right: [[0, 0, 1], [1, 1, 1], [1, 1, 1], [0, 0, 1]],
    } },
  };

  // Snowball Showdown: the cell value to throw at, or null. Every placement (every rotation) of each
  // shape not found yet that touches no miss and no finished cell counts for its open cells; with open
  // hits, only placements over them count, 20x per hit covered, so a shape is finished before searching
  // on. A hit no known shape explains is followed next door. Busiest cell wins, ties go to the centre
  // (simulated: 32 throws on a 4 shape board).
  function showdownPick(game) {
    if (!game || !game.is_active || game.is_complete || !game.board_rows) return null;
    const rows = game.board_rows.length;
    const cols = game.board_rows[0].data.length;
    const cells = game.board_rows.flatMap((r) => r.data);
    const st = cells.map((c) => c.status);
    const open = st.includes('hit');
    const score = new Array(cells.length).fill(0);
    const shapes = Object.assign({}, SB_EXTRA_SHAPES);
    for (const v of Object.values(game.possible_shapes || {})) shapes[v.type] = v;
    for (const r of game.rewards || []) {
      if (r.status === 'complete' || !shapes[r.type]) continue;
      for (const map of Object.values(shapes[r.type].maps || {})) {
        const pts = [];
        map.forEach((line, y) => line.forEach((on, x) => { if (on) pts.push([y, x]); }));
        const h = map.length;
        const w = Math.max(...map.map((line) => line.length));
        for (let y0 = 0; y0 + h <= rows; y0++) {
          for (let x0 = 0; x0 + w <= cols; x0++) {
            const idx = pts.map(([y, x]) => (y0 + y) * cols + x0 + x);
            if (idx.some((i) => st[i] === 'miss' || st[i] === 'complete')) continue;
            const hits = idx.filter((i) => st[i] === 'hit').length;
            const weight = open ? (hits ? 20 ** hits : 0) : 1;
            if (weight) for (const i of idx) if (st[i] === 'available') score[i] += weight;
          }
        }
      }
    }
    // open hits but no placement over them (an unknown shape): score the open cells next to each hit
    if (open && !score.some((x, i) => x > 0 && st[i] === 'available')) {
      st.forEach((s, i) => {
        if (s !== 'hit') return;
        const r = Math.floor(i / cols), c = i % cols;
        for (const [n, ok] of [[i - cols, r > 0], [i + cols, r < rows - 1], [i - 1, c > 0], [i + 1, c < cols - 1]]) {
          if (ok && st[n] === 'available') score[n] += 1;
        }
      });
    }
    const away = (i) => Math.abs(Math.floor(i / cols) - (rows - 1) / 2) + Math.abs((i % cols) - (cols - 1) / 2);
    let best = -1;
    for (let i = 0; i < cells.length; i++) {
      if (st[i] !== 'available') continue;
      if (best < 0 || score[i] > score[best] || (score[i] === score[best] && away(i) < away(best))) best = i;
    }
    return best < 0 ? null : cells[best].value;
  }
  // #endregion decision

  /* ------------------------------------------------------------------ *
   * Actions
   * ------------------------------------------------------------------ */
  function post(path, params) {
    const $ = window.jQuery;
    if (!$) return Promise.reject(new Error('jQuery not found'));
    const data = Object.assign({}, params, { uh: window.user.unique_hash, last_read_journal_entry_id: window.lastReadJournalEntryId });
    return new Promise((resolve, reject) => {
      $.ajax({
        url: `${window.callbackurl || '/'}${path}`, type: 'post', dataType: 'json', data,
        success: (r) => {
          try { if (window.eventRegistry) window.eventRegistry.doEvent('ajax_response', r); } catch (e) { /* listeners */ }
          if (r && r.success) resolve(r);
          else reject(new Error((r && (r.error_message || r.message)) || 'the game said no'));
        },
        error: () => reject(new Error('request failed')),
      });
    });
  }

  const questNow = () => getQuest() || {};

  async function travel(area) {
    const env = AREAS[area].env;
    const U = window.hg && window.hg.utils && window.hg.utils.User;
    if (!U || !U.travel) throw new Error('travel not available');
    await new Promise((resolve) => U.travel(env, resolve, resolve));
    if (!(await waitFor(() => window.user.environment_type === env, 10000))) throw new Error('travel not confirmed');
  }

  async function armBait(type) {
    const TC = window.hg && window.hg.utils && window.hg.utils.TrapControl;
    if (!TC) throw new Error('TrapControl not found');
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('TrapControl timed out')), 15000);
      TC.armItem(type, 'bait').go(() => { clearTimeout(t); resolve(); }, () => { clearTimeout(t); reject(new Error('arm failed')); });
    });
    if (!(await waitFor(() => baitType() === type, 6000))) throw new Error('bait did not change');
  }

  function purchase(type, qty) {
    const SP = window.app && window.app.pages && window.app.pages.ShopsPage;
    if (!SP || !SP.purchase) return Promise.reject(new Error('shop not available'));
    return new Promise((resolve) => SP.purchase(type, qty, resolve, resolve));
  }

  async function run(a, s) {
    const g = a.golem;
    switch (a.kind) {
      case 'track': await post(ENDPOINT.region, { action: 'claim_reward_track' }); break;
      case 'upgrade': await post(ENDPOINT.region, { action: 'upgrade_golem', slot: g.slot }); break;
      case 'claim': await post(ENDPOINT.region, { action: 'claim_reward', slot: g.slot }); break;
      case 'ring': await post(ENDPOINT.region, { action: 'instant_return', slot: g.slot }); break;
      case 'build': {
        const p = g.paperdoll || {};
        await post(ENDPOINT.region, {
          action: 'build_golem', slot: g.slot, environment: a.destination,
          head: p.head != null ? p.head : 1, arms: p.arms != null ? p.arms : 0,
          torso: p.torso != null ? p.torso : 1, legs: p.legs != null ? p.legs : 1,
          has_hat: a.hat ? 1 : 0, has_scarf: a.scarf ? 1 : 0,
        });
        break;
      }
      case 'craft': {
        const before = toNum((questNow().items || {})[ITEM[a.part]]);   // read now, not the tick's snapshot
        await purchase(ITEM[a.part], 1);
        if (!(await waitFor(() => toNum((questNow().items || {})[ITEM[a.part]]) > before, 8000))) throw new Error('craft not confirmed');
        break;
      }
      case 'craftBell': {
        // The Recycle dialog's own Snow recipe (5 Snow each, never the bell packs): only when the Snow covers it.
        const q = questNow();
        const cost = toNum(q.recycle && q.recycle.items && q.recycle.items[ITEM.bell] && q.recycle.items[ITEM.bell].craft_cost) || BELL_SNOW;
        const snow = toNum((q.items || {})[ITEM.snow]);
        const qty = a.qty === 5 && snow >= 5 * cost ? 5 : (snow >= cost ? 1 : 0);   // the dialog's 1 / 5 buttons only
        if (qty < 1) throw new Error('not enough Animated Snow for a bell');
        const before = toNum((q.items || {})[ITEM.bell]);   // read now, not the tick's snapshot
        await purchase(ITEM.bell, qty);
        if (!(await waitFor(() => toNum((questNow().items || {})[ITEM.bell]) >= before + qty, 8000))) throw new Error('bell craft not confirmed');
        break;
      }
      case 'smash': await post(ENDPOINT.region, { action: 'smash_part', item_type: ITEM[a.part] }); break;
      case 'forge': {
        await post(ENDPOINT.workshop, { action: 'toggle_maker', maker_type: a.part });
        if (!(await waitFor(() => { const w = questNow().workshop; return w && !!(w[a.part] || {}).is_active === a.on; }, 6000))) throw new Error('forge did not switch');
        break;
      }
      case 'cannon': {
        await post(ENDPOINT.fortress, { action: 'toggle_cannon', cannon_type: a.cannon });
        if (!(await waitFor(() => { const cs = questNow().cannons; return cs && cannonOn(cs[`${a.cannon}_cannon`]) === a.on; }, 6000))) throw new Error('cannon did not switch');
        break;
      }
      case 'spirit': {
        await post(ENDPOINT.region, { action: 'toggle_fuel' });
        if (!(await waitFor(() => !!questNow().is_fuel_enabled === a.on, 6000))) throw new Error('Festive Spirit did not switch');
        break;
      }
      case 'travel': await travel(a.area); break;
      case 'bait': await armBait(a.bait); break;
      default: throw new Error(`unknown action ${a.kind}`);
    }
  }

  const KIND_GROUP = { track: 'golem', upgrade: 'golem', claim: 'golem', ring: 'golem', build: 'golem', craft: 'golem', craftBell: 'golem', smash: 'golem', forge: 'machine', cannon: 'machine', spirit: 'spirit', travel: 'travel', bait: 'bait' };
  const backedOff = (kind) => (rt.backoff[kind] || 0) > Date.now();

  /* ------------------------------------------------------------------ *
   * Record keeping (per tick and per hunt)
   * ------------------------------------------------------------------ */
  function sync(s) {
    if (s.area === 'fortress' && s.shield != null) {
      if (mem.shield === 0 && s.shield > 0) log('✔ Frost King caught, shield back up');
      learnSpirit(s);
      mem.shield = s.shield;
    } else mem.fire = null;
    if (s.area === 'workshop' && s.forges) mem.forges = s.forges;
    if (s.area === 'sky' && s.fleet != null) {
      if (mem.fleet === 0 && s.fleet > 0) log('✔ Captain Crook caught, fleet back up');
      if (mem.fleet !== 0 && s.fleet === 0) log('Fleet sunk: Captain Crook is up');
      mem.fleet = s.fleet;
      if (s.fleetMax) mem.fleetMax = s.fleetMax;
    }
    // Out of Pecan: farm with standard cheese until pecanMin is back.
    if (!mem.pecanFarm && s.items.pecan <= 0) { mem.pecanFarm = true; log('Out of Pecan: farming it with standard cheese'); }
    if (mem.pecanFarm && s.items.pecan >= Math.max(1, toNum(cfg.pecanMin))) { mem.pecanFarm = false; log(`✔ ${s.items.pecan} Pecan again`); }
    saveMem();
  }

  // Festive Spirit's shield bonus: one hunt with Spirit on and n >= 2 cannons takes 2n (per cannon) or n + 1
  // (per hunt) off the shield. Measured once; Auto mode then fires every ticked cannon if it is per cannon.
  function learnSpirit(s) {
    const f = mem.fire;
    if (mem.spiritEach == null && f && f.spirit && f.n >= 2 && s.shield > 0 && s.shield < f.shield) {
      const d = f.shield - s.shield;
      if (d === 2 * f.n || d === f.n + 1) {
        mem.spiritEach = d === 2 * f.n;
        log(`Festive Spirit adds +1 damage ${mem.spiritEach ? 'per cannon' : 'per hunt'} (${f.n} cannons took ${d})`);
      }
    }
    const n = s.cannons ? CANNONS.filter((k) => s.cannons[k]).length : 0;
    mem.fire = { shield: s.shield, n, spirit: s.spiritOn };
  }

  // After a hunt at the Fortress with the Frost King up: still up = he got away.
  function noteHunt() {
    const s = readState();
    if (!s || s.area !== 'fortress') return;
    setTimeout(() => {
      const after = readState();
      if (!after || after.area !== 'fortress') return;
      if (s.shield === 0 && after.shield === 0) {
        mem.fkEscapes++;
        saveMem();
        log(`⚠ Frost King got away (${mem.fkEscapes} so far): a stronger trap helps`);
      }
    }, 1500);
  }

  /* ------------------------------------------------------------------ *
   * Scheduler
   * ------------------------------------------------------------------ */
  function scheduleTick(ms) {
    clearTimeout(rt.tickTimer);
    rt.tickTimer = setTimeout(tick, Math.max(0, ms));
  }

  async function tick() {
    rt.tickTimer = null;
    if (rt.busy) return;
    const wasPending = rt.pending;
    rt.pending = false;
    try {
      const s = readState();
      if (!s) { rt.status = { kind: 'idle', lead: 'Not in the Great Winter Taiga', detail: 'travel there to use the autopilot' }; return; }
      sync(s);
      if (s.puzzle) { rt.status = { kind: 'err', lead: "King's Reward", detail: 'paused until it is solved' }; return; }
      const wait = COOLDOWN_MS - (Date.now() - rt.lastAction);
      if (wait > 0) { rt.pending = wasPending && !cfg.dryRun; scheduleTick(wait + 100); return; }
      const d = decide(s, { cfg, mem, backedOff: (k) => backedOff(k) });
      rt.status = { kind: d.warn ? 'err' : (cfg.dryRun ? 'pause' : (d.action ? 'work' : 'ok')), lead: d.action && cfg.dryRun ? `Would: ${d.lead}` : d.lead, detail: d.detail };
      if (d.action && !cfg.dryRun) await runAction(d, s);
    } catch (e) {
      log(`tick error: ${(e && e.message) || e}`, 'error');
      rt.status = { kind: 'err', lead: 'Error', detail: `${(e && e.message) || e}, retrying` };
    } finally {
      updateUI();
    }
  }

  async function runAction(d, s) {
    const group = KIND_GROUP[d.action.kind] || d.action.kind;
    rt.busy = true;
    if (!rt.pending) rt.pendingSince = Date.now();
    rt.pending = true;
    rt.lastAction = Date.now();
    updateUI();
    try {
      await run(d.action, s);
      rt.backoff[group] = 0;
      log(`✔ ${d.lead}`);
    } catch (e) {
      rt.backoff[group] = Date.now() + FAIL_BACKOFF_MS;
      log(`✖ ${d.lead}: ${(e && e.message) || e}`, 'error');
    } finally {
      rt.busy = false;
      rt.lastAction = Date.now();
      updateUI();
      scheduleTick(COOLDOWN_MS + 200);
    }
  }

  /* ------------------------------------------------------------------ *
   * Panel
   * ------------------------------------------------------------------ */
  const CSS = `
#${PANEL_ID}{position:fixed;top:10px;right:10px;z-index:99998;width:280px;background:#1b1f27;color:#e6e9ef;
  border:1px solid #3a4150;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.45);
  font:12px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;--ok:#56d364;--idle:#8b93a3;--pause:#e3b341;--work:#58a6ff;--err:#ff7b72;}
#${PANEL_ID} *{box-sizing:border-box;}
#${PANEL_ID} .mhwh-head{display:flex;align-items:center;gap:6px;padding:6px 10px;background:#252b36;border-radius:8px 8px 0 0;user-select:none;}
#${PANEL_ID}.mhwh-collapsed .mhwh-head{border-radius:8px;}
#${PANEL_ID}.mhwh-collapsed .mhwh-body{display:none;}
#${PANEL_ID} .mhwh-title{font-weight:600;color:#9ecbff;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#${PANEL_ID} .mhwh-min{background:none;border:1px solid #4a5263;color:#e6e9ef;border-radius:4px;width:22px;height:20px;line-height:16px;cursor:pointer;padding:0;}
#${PANEL_ID} .mhwh-pause{flex:none;padding:1px 8px;height:20px;border-radius:999px;cursor:pointer;font:600 11px/16px inherit;white-space:nowrap;border:1px solid var(--pause);background:color-mix(in srgb,var(--pause) 18%,transparent);color:var(--pause);}
#${PANEL_ID} .mhwh-pause.mhwh-running{border-color:color-mix(in srgb,var(--ok) 55%,transparent);background:color-mix(in srgb,var(--ok) 10%,transparent);color:var(--ok);}
#${PANEL_ID} .mhwh-body{padding:8px 10px 10px;max-height:calc(100vh - 60px);overflow:auto;}
#${PANEL_ID} .mhwh-status{display:flex;gap:7px;align-items:baseline;color:#aab2c0;}
#${PANEL_ID} .mhwh-status b{color:#e6e9ef;font-weight:600;}
#${PANEL_ID} .mhwh-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--c,var(--idle));transform:translateY(-1px);box-shadow:0 0 0 3px color-mix(in srgb,var(--c,var(--idle)) 18%,transparent);}
#${PANEL_ID}.mhwh-away .mhwh-body > :not(.mhwh-status){display:none;}
#${PANEL_ID} .mhwh-sec{border-top:1px solid #303747;padding-top:6px;margin-top:6px;}
#${PANEL_ID} .mhwh-checks{display:flex;justify-content:space-between;margin:2px 0 4px;}
#${PANEL_ID} .mhwh-checks label.mhwh-chk{color:#c9d1d9 !important;}
#${PANEL_ID} .mhwh-sub{display:flex;align-items:center;justify-content:space-between;}
#${PANEL_ID} .mhwh-sub .mhwh-mini{text-transform:none;letter-spacing:0;font-weight:400;}
#${PANEL_ID} .mhwh-sub .mhwh-mini input{padding:0 4px;}
#${PANEL_ID} .mhwh-sub-top{margin-top:2px;}
#${PANEL_ID} label{display:flex;align-items:center;gap:6px;margin:3px 0;color:#e6e9ef !important;font:inherit;}
#${PANEL_ID} summary{cursor:pointer;font-weight:600;font-size:12.5px;user-select:none;padding:2px 0;}
#${PANEL_ID} summary:hover{color:#9ecbff;}
#${PANEL_ID} .mhwh-res{display:grid;grid-template-columns:repeat(2,1fr);gap:2px 10px;margin:2px 0;}
#${PANEL_ID} .mhwh-res span{display:flex;align-items:center;gap:5px;}
#${PANEL_ID} .mhwh-res img{width:16px;height:16px;border-radius:3px;object-fit:contain;}
#${PANEL_ID} .mhwh-res b{margin-left:auto;font-weight:600;}
#${PANEL_ID} .mhwh-golems{margin:4px 0 0;color:#aab2c0;font-size:11px;line-height:1.5;}
#${PANEL_ID} .mhwh-sub{color:#9ecbff;font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;margin:8px 0 3px;padding-bottom:2px;border-bottom:1px solid #303747;}
#${PANEL_ID} .mhwh-line{display:flex;align-items:center;gap:6px;margin:2px 0;}
#${PANEL_ID} .mhwh-line select{flex:1;min-width:0;}
#${PANEL_ID} .mhwh-lbl{flex:none;width:70px;}
#${PANEL_ID} .mhwh-mini{flex:none;display:flex;align-items:center;gap:4px;color:#aab2c0;}
#${PANEL_ID} .mhwh-hint{color:#8a93a3;font-size:11px;margin:0 0 4px;}
#${PANEL_ID} .mhwh-plan{display:grid;grid-template-columns:auto 1fr;gap:1px 8px;margin:4px 0 0 15px;color:#8a93a3;font-size:11px;line-height:1.4;}
#${PANEL_ID} .mhwh-plan > div{display:contents;}
#${PANEL_ID} .mhwh-plan .mhwh-k{color:#aab2c0;white-space:nowrap;}
#${PANEL_ID} .mhwh-trio{display:grid;grid-template-columns:repeat(3,1fr);gap:0 6px;margin:2px 0;}
#${PANEL_ID} .mhwh-trio label.mhwh-chk{color:#e6e9ef !important;margin:2px 0;}
#${PANEL_ID} .mhwh-trio .mhwh-mini input{width:42px !important;}
#${PANEL_ID} .mhwh-mini input{width:46px !important;}
#${PANEL_ID} label.mhwh-chk{flex:none;gap:3px;margin:3px 0;color:#aab2c0 !important;}
#${PANEL_ID} label.mhwh-chk input{margin:0;}
#${PANEL_ID} .mhwh-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:0 8px;}
#${PANEL_ID} .mhwh-grid label{flex-direction:column;align-items:stretch;gap:2px;margin:0 0 3px;font-size:11px;color:#aab2c0 !important;}
#${PANEL_ID} .mhwh-grid input{width:100% !important;}
#${PANEL_ID} select,#${PANEL_ID} input[type=number]{background:#11151b;color:#e6e9ef;border:1px solid #3a4150;border-radius:4px;padding:2px 4px;font:inherit;}
#${PANEL_ID} input[type=number]{width:60px;}
#${PANEL_ID} .mhwh-reset{display:block;margin:8px 0 0 auto;background:none;border:0;padding:0;color:#8b93a3;font:inherit;font-size:11px;text-decoration:underline;cursor:pointer;}
#${PANEL_ID} .mhwh-reset:hover,#${PANEL_ID} .mhwh-reset.mhwh-armed{color:#f85149;}
#${PANEL_ID} .mhwh-tip div + div{margin-top:3px;}
#${PANEL_ID} .mhwh-tip b{color:#e6e9ef;}
#${PANEL_ID} .mhwh-tip{position:absolute;left:8px;right:8px;z-index:3;display:none;pointer-events:none;background:#0d1117;border:1px solid #3a4150;border-radius:6px;padding:6px 8px;font-size:11px;line-height:1.4;box-shadow:0 4px 12px rgba(0,0,0,.5);}
`;

  const RES = [
    ['pecan', 'Pecan', 'pecan_pecorino_cheese'], ['glazed', 'Glazed', 'glazed_pecan_pecorino_cheese'],
    ['cinnamon', 'Cinnamon', 'compressed_cinnamon_coal_stat_item'], ['spirit', 'Spirit', 'festive_spirit_stat_item'],
    ['head', 'Heads', 'golem_part_head_stat_item'], ['torso', 'Torsos', 'golem_part_torso_stat_item'],
    ['limb', 'Limbs', 'golem_part_limb_stat_item'], ['snow', 'Snow', 'animate_snow_stat_item'],
    ['hail', 'Hailstones', 'hailstone_stat_item'], ['shard', 'Shards', 'golem_upgrade_stat_item'],
    ['hat', 'Hats', 'golem_magical_hat_stat_item'], ['scarf', 'Scarves', 'golden_scarf_stat_item'],
    ['bell', 'Bells', 'jingle_bell_stat_item'], ['globe', 'Globes', 'frost_globe_cannonball_stat_item'],
  ];

  const SPIRIT_USES = [   // by location: Hill, Workshop, Fortress / Sky Raid, then their bosses
    ['spiritHill', 'Hill', 'Doubles the Cinnamon (not parts) from Pecan and Glazed on the Hill.&#10;Forges get 2 to 3 times more from each Spirit.'],
    ['spiritForges', 'Forges', 'Doubles forge progress (2+ forges on): ~3 Cinnamon saved per Spirit.&#10;Only Spirit that Damage will not need.'],
    ['spiritCannons', 'Damage', '+1 damage per hunt to the Fortress shield and the Sky Raid fleet.&#10;Recommended. Forges and Hill only get Spirit this will not need.'],
    ['spiritKing', 'Bosses', 'On while the Frost King or Captain Crook is up: doubles the festive loot of that catch.'],
  ];

  const TOGGLES = [
    ['autoTravel', 'Travel', 'Moves between Cinnamon Hill, the Workshop, the Fortress and the Sky Raid by what you hold.'],
    ['autoGolems', 'Golems', 'Claims, upgrades, builds and sends golems; claims the reward track.&#10;Rings a golem home early only when a spare set waits beyond one per slot.&#10;Keeps 25 bells per slot to bring every golem home at the end.'],
    ['autoMachines', 'Machines', 'Switches forges, cannons and Festive Spirit.'],
    ['autoBait', 'Bait', 'Arms the bait in the order under Settings, Bait.'],
  ];

  const num = (key, label, tip) => `<label data-tip="${tip}"><span>${label}</span><input type="number" min="0" step="1" data-c="${key}"></label>`;

  const HTML = `
<div class="mhwh-head"><span class="mhwh-title">❄ ${SCRIPT}</span><button class="mhwh-pause" type="button" data-a="pause" data-tip="Paused: shows what it would do, without acting.&#10;Running: acts."></button><button class="mhwh-min" type="button" title="Minimize">–</button></div>
<div class="mhwh-body">
  <div class="mhwh-status"><i class="mhwh-dot"></i><span data-f="status"></span></div>
  <div class="mhwh-plan" data-f="plan"></div>
  <div class="mhwh-sec">
    <div class="mhwh-sub mhwh-sub-top">Auto</div>
    <div class="mhwh-checks">
${TOGGLES.map(([k, t, tip]) => `      <label class="mhwh-chk" data-tip="${tip}"><input type="checkbox" data-c="${k}">${t}</label>`).join('\n')}
    </div>
    <div class="mhwh-sub"><span>Festive Spirit</span><span class="mhwh-mini"><select data-c="spiritUse" data-tip="Smart: only where it pays most (boxes below).&#10;Always: every hunt, everywhere, above Keep (1 Spirit per hunt).&#10;Off: never used."><option value="smart">Smart</option><option value="always">Always</option><option value="off">Off</option></select> <span class="mhwh-mini" data-tip="Never used below this.">Keep <input type="number" min="0" step="1" data-c="spiritKeep"></span></span></div>
    <div class="mhwh-checks" data-f="spiritBoxes">
${SPIRIT_USES.map(([k, t, tip]) => `      <label class="mhwh-chk" data-tip="${tip}"><input type="checkbox" data-c="${k}">${t}</label>`).join('\n')}
    </div>
    <div class="mhwh-hint" data-f="spiritHint"></div>
  </div>
  <details class="mhwh-sec" data-fold="showResources"><summary>Resources</summary>
    <div class="mhwh-res">${RES.map(([k, n, img]) => `<span><img data-i="${img}" alt="" style="visibility:hidden">${n} <b data-r="${k}"></b></span>`).join('')}</div>
    <div class="mhwh-golems" data-f="golems"></div>
  </details>
  <details class="mhwh-sec" data-fold="showSettings"><summary>Settings</summary>
    <div class="mhwh-sub">Golems</div>
    <div class="mhwh-line" data-tip="Where all three golems go."><span class="mhwh-lbl">Destination</span><select data-c="destination"></select></div>
    <div class="mhwh-trio">
      <label class="mhwh-chk" data-tip="Magical Holiday Hats, tradable on the Marketplace.&#10;On: one per golem (+3 loot slots).&#10;Off: never used."><input type="checkbox" data-c="useHats">Hats</label>
      <label class="mhwh-chk" data-tip="Festive Jingle Bells, tradable on the Marketplace.&#10;A ring costs 1 bell per hunt left and buys one extra trip; selling may be worth more.&#10;On: rings spare sets out; Snow becomes bells when short.&#10;Off: never spent or crafted."><input type="checkbox" data-c="useBells">Bells</label>
      <label class="mhwh-chk" data-tip="Golem scarves.&#10;On: on your highest-level golem.&#10;Off: never used."><input type="checkbox" data-c="useScarves">Scarves</label>
      <span class="mhwh-mini" data-tip="Hats: never used below this.">Keep <input type="number" min="0" step="1" data-c="hatKeep"></span>
      <span class="mhwh-mini" data-tip="Bells: never spent below this.">Keep <input type="number" min="0" step="1" data-c="bellsKeep"></span>
      <span class="mhwh-mini" data-tip="Scarves: never used below this.">Keep <input type="number" min="0" step="1" data-c="scarfKeep"></span>
    </div>
    <div class="mhwh-line"><label class="mhwh-line" style="flex:1" data-tip="Crafts the parts a free slot is missing from Snow (head or torso 20, limb 10) and smashes spare heads and torsos for limbs.&#10;Recommended: cheaper per trip than Snow into bells."><span class="mhwh-lbl" style="width:auto">Parts from Snow</span><input type="checkbox" data-c="snowParts"></label></div>
    <div class="mhwh-sub">Bait</div>
    <div class="mhwh-line" data-tip="What the bait and travel plan play for. Both keep 3 golems running.&#10;Leaderboard: Pecan at the Workshop for Elves, ~1,000 more points.&#10;Most loot: event cheese on the Hill for Cinnamon, ~16% more golem trips."><span class="mhwh-lbl">Goal</span><select data-c="goal"><option value="board">Leaderboard</option><option value="loot">Most loot</option></select></div>
    <div class="mhwh-line" data-tip="Farms Pecan, drops no golem parts. Most Elf Hunt mice come to it.&#10;Used out of Pecan (on the Hill), at the Fortress, the Sky Raid and on bosses."><span class="mhwh-lbl">Standard</span><select data-c="standard">${STANDARD.map(([t, l]) => `<option value="${t}">${l}</option>`).join('')}</select></div>
    <div class="mhwh-line" data-tip="~30% more drops than Pecan but half the Elves. Tradable on the Marketplace.&#10;Use: where the Goal says (hint below).&#10;Everywhere: every area while above Keep, its own travel plan.&#10;Never: kept to sell, Pecan only."><span class="mhwh-lbl">Glazed</span><select data-c="glazedMode"><option value="smart">Use</option><option value="all">Everywhere</option><option value="never">Never</option></select><span class="mhwh-mini" data-tip="Never used below this (it sells on the market).">Keep <input type="number" min="0" step="1" data-c="glazedKeep"></span></div>
    <div class="mhwh-line" data-tip="Out of Pecan, standard cheese on the Hill farms it up to this many."><span class="mhwh-lbl">Refill to</span><input type="number" min="0" step="1" data-c="pecanMin"><span class="mhwh-mini">Pecan</span></div>
    <div class="mhwh-hint" data-f="baitHint" style="white-space:pre-line"></div>
    <div class="mhwh-sub">Travel</div>
    <div class="mhwh-line" data-f="cinGoRow" data-tip="Glazed Everywhere: goes to forge at this much Cinnamon, while it can make golem parts."><span class="mhwh-lbl">Workshop at</span><input type="number" min="0" step="1" data-c="cinnamonGo"><span class="mhwh-mini">Cinnamon</span></div>
    <div class="mhwh-line" data-tip="Goes to fire the cannons at this many Hailstones.&#10;Only sets how often: the shield keeps its damage."><span class="mhwh-lbl">Fortress at</span><input type="number" min="0" step="1" data-c="fortressGo"><span class="mhwh-mini">Hailstones</span></div>
    <div class="mhwh-sub">Cannons</div>
    <div class="mhwh-checks" data-tip="Each Hailstone adds one item from its cannon: tick the drops you want.&#10;How many fire at once is worked out (below)."><label class="mhwh-chk"><input type="checkbox" data-c="fireSnow">Snow</label><label class="mhwh-chk"><input type="checkbox" data-c="fireCinnamon">Cinnamon</label><label class="mhwh-chk"><input type="checkbox" data-c="fireCharm">Charm</label></div>
    <div class="mhwh-hint" data-f="cannonHint"></div>
    <div class="mhwh-sub">Snowball Showdown</div>
    <div class="mhwh-line"><label class="mhwh-line" style="flex:1" data-tip="Shows the Solve bar in the Snowball Showdown window.&#10;Off: no bar. It only throws when you press Solve."><span class="mhwh-lbl" style="width:auto">Solver bar</span><input type="checkbox" data-c="sbBar"></label></div>
    <button class="mhwh-reset" type="button" data-a="reset" data-tip="Every setting and Pause. Click twice.">Reset to defaults</button>
  </details>
</div>`;

  let panel = null;

  function initTooltips() {
    const tip = document.createElement('div');
    tip.className = 'mhwh-tip';
    panel.appendChild(tip);
    let timer = null;
    const hide = () => { clearTimeout(timer); tip.style.display = 'none'; };
    panel.addEventListener('mouseover', (e) => {
      const row = e.target.closest('[data-tip]');
      if (!row || row.contains(e.relatedTarget)) return;
      hide();
      timer = setTimeout(() => {
        tip.textContent = '';
        for (const ln of row.dataset.tip.split('\n')) {
          const div = document.createElement('div');
          const m = ln.match(/^(On|Off|Smart|Use|Always|Everywhere|Never|Leaderboard|Most loot|Paused|Running):\s(.*)$/);
          if (m) { const b = document.createElement('b'); b.textContent = `${m[1]}: `; div.append(b, m[2]); } else div.textContent = ln;
          tip.appendChild(div);
        }
        tip.style.display = 'block';
        const p = panel.getBoundingClientRect();
        const r = row.getBoundingClientRect();
        const below = r.bottom - p.top + 4;
        const up = r.top - p.top - tip.offsetHeight - 4;
        tip.style.top = `${below + tip.offsetHeight <= p.height || up < 0 ? below : up}px`;
      }, 350);
    });
    panel.addEventListener('mouseout', (e) => { const row = e.target.closest('[data-tip]'); if (row && !row.contains(e.relatedTarget)) hide(); });
  }

  function fillDestinations() {
    const sel = panel.querySelector('[data-c="destination"]');
    const s = readState();
    if (!s || sel.options.length > 1) return;
    const groups = Object.values(s.destinations).filter((r) => (r.environments || []).length);
    if (!groups.length) return;
    sel.textContent = '';
    for (const r of groups) {
      const og = document.createElement('optgroup');
      og.label = r.name;
      for (const e of r.environments) {
        const o = new Option(e.name, e.type);
        if (!destAllowed(s, e.type)) { o.disabled = true; o.textContent = `${e.name} (${e.title_name})`; }
        og.appendChild(o);
      }
      sel.appendChild(og);
    }
    sel.value = cfg.destination;
  }

  function buildPanel() {
    if (document.getElementById(PANEL_ID)) return;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = HTML;
    if (cfg.minimized) panel.classList.add('mhwh-collapsed');
    document.body.appendChild(panel);
    initTooltips();
    const destSel = panel.querySelector('[data-c="destination"]');
    destSel.appendChild(new Option(cfg.destination, cfg.destination));
    fillDestinations();

    const minBtn = panel.querySelector('.mhwh-min');
    minBtn.textContent = cfg.minimized ? '+' : '–';
    minBtn.addEventListener('click', () => {
      cfg.minimized = !cfg.minimized;
      panel.classList.toggle('mhwh-collapsed', cfg.minimized);
      minBtn.textContent = cfg.minimized ? '+' : '–';
      saveConfig();
    });
    for (const el of panel.querySelectorAll('[data-fold]')) {
      el.open = !!cfg[el.dataset.fold];
      el.addEventListener('toggle', () => { cfg[el.dataset.fold] = el.open; saveConfig(); });
    }
    const syncInputs = () => {
      for (const el of panel.querySelectorAll('[data-c]')) {
        if (el.type === 'checkbox') el.checked = !!cfg[el.dataset.c]; else el.value = cfg[el.dataset.c];
      }
    };
    syncInputs();
    for (const el of panel.querySelectorAll('[data-c]')) {
      const key = el.dataset.c;
      el.addEventListener('change', () => {
        if (el.type === 'checkbox') cfg[key] = el.checked;
        else if (el.type === 'number') { const n = Math.max(0, Math.floor(toNum(el.value))); cfg[key] = n; el.value = n; }
        else cfg[key] = el.value;
        saveConfig();
        if (key === 'sbBar') showdown.sync();
        rt.backoff = {};
        scheduleTick(300);
      });
    }
    const pauseBtn = panel.querySelector('[data-a="pause"]');
    const showPause = () => {
      pauseBtn.textContent = cfg.dryRun ? '❚❚ Paused' : '▶ Running';
      pauseBtn.classList.toggle('mhwh-running', !cfg.dryRun);
    };
    showPause();
    pauseBtn.addEventListener('click', () => {
      cfg.dryRun = !cfg.dryRun;
      saveConfig();
      showPause();
      log(cfg.dryRun ? 'Paused' : 'Running');
      rt.backoff = {};
      scheduleTick(300);
    });
    const resetBtn = panel.querySelector('[data-a="reset"]');
    let resetTimer = null;
    resetBtn.addEventListener('click', () => {
      if (!resetBtn.classList.contains('mhwh-armed')) {
        resetBtn.classList.add('mhwh-armed');
        resetBtn.textContent = 'Click again to reset';
        resetTimer = setTimeout(() => { resetBtn.classList.remove('mhwh-armed'); resetBtn.textContent = 'Reset to defaults'; }, 4000);
        return;
      }
      clearTimeout(resetTimer);
      for (const k of Object.keys(DEFAULTS)) if (k !== 'minimized' && !k.startsWith('show')) cfg[k] = DEFAULTS[k];
      saveConfig();
      syncInputs();
      showPause();
      showdown.sync();
      resetBtn.classList.remove('mhwh-armed');
      resetBtn.textContent = 'Reset to defaults';
      log('Settings reset to defaults');
      rt.backoff = {};
      scheduleTick(300);
    });
  }

  // Sits next to the Skyport Autopilot's panel when that one is on the page, else at the edge.
  function placePanel() {
    const sky = document.getElementById('mhcs-panel');
    const r = sky && sky.isConnected && getComputedStyle(sky).display !== 'none' ? sky.getBoundingClientRect() : null;
    const right = r && r.width ? Math.max(10, Math.round(window.innerWidth - r.left + 10)) : 10;
    const want = `${right}px`;
    if (panel.style.right !== want) panel.style.right = want;
  }

  // Resource icons: the game's own thumbnails, from the quest's item list, else the inventory (asked once).
  const thumbs = {};
  let thumbsAsked = false;
  const thumbOf = (o) => o && (o.thumbnail_transparent || o.thumbnail || o.image_trans || o.image || '');
  function fillIcons() {
    const q = getQuest();
    const qi = (q && q.items) || {};
    const missing = [];
    for (const img of panel.querySelectorAll('img[data-i]')) {
      const type = img.dataset.i;
      const url = thumbOf(qi[type]) || thumbs[type];
      if (url) { if (img.getAttribute('src') !== url) { img.src = url; img.style.visibility = ''; } } else missing.push(type);
    }
    const UI = window.hg && hg.utils && hg.utils.UserInventory;
    if (!missing.length || thumbsAsked || !UI || !UI.getItems) return;
    thumbsAsked = true;
    try {
      UI.getItems(missing, (list) => {
        for (const it of list || []) if (it && it.type && thumbOf(it)) thumbs[it.type] = thumbOf(it);
        fillIcons();
      }, () => {});
    } catch (e) { /* inventory unavailable */ }
  }

  function updateUI() {
    if (!panel) return;
    placePanel();
    const { kind, lead, detail } = rt.status;
    const line = panel.querySelector('[data-f="status"]');
    line.textContent = '';
    const b = document.createElement('b');
    b.textContent = lead;
    line.appendChild(b);
    if (detail) line.appendChild(document.createTextNode(` · ${detail}`));
    for (const dot of panel.querySelectorAll('.mhwh-dot')) dot.style.setProperty('--c', `var(--${kind})`);

    panel.querySelector('[data-f="cinGoRow"]').style.display = cfg.glazedMode === 'all' ? '' : 'none';
    const s = readState();
    panel.classList.toggle('mhwh-away', !s);
    if (!s) return;
    fillDestinations();
    for (const el of panel.querySelectorAll('[data-r]')) el.textContent = Number(s.items[el.dataset.r] || 0).toLocaleString();
    fillIcons();
    const lines = s.golems.map((g) => `Golem ${g.slot + 1} · L${g.level} · ${g.canClaim ? 'back, ready to claim' : g.out ? `${g.where}, ${g.huntsLeft} hunts left` : 'home'}`);
    lines.push(`Reward track: ${toNum(s.track.progress)} golems${mem.fkEscapes ? ` · Frost King escapes ${mem.fkEscapes}` : ''}`);
    panel.querySelector('[data-f="golems"]').textContent = lines.join('\n');
    panel.querySelector('[data-f="golems"]').style.whiteSpace = 'pre-line';
    panel.querySelector('[data-f="cannonHint"]').textContent = cannonHint(s);
    panel.querySelector('[data-f="baitHint"]').textContent = baitHint();
    const plan = outlook(s, mem, cfg);
    const sh = panel.querySelector('[data-f="spiritHint"]');
    sh.textContent = plan[0].replace(/^Spirit: /, '');
    const ahead = Math.round(spiritBudget(s, cfg).hail);
    panel.querySelector('[data-f="spiritBoxes"]').style.display = (cfg.spiritUse || 'smart') === 'smart' ? '' : 'none';
    if ((cfg.spiritUse || 'smart') !== 'smart') delete sh.dataset.tip;
    else sh.dataset.tip = `Cannons keep ~1 Spirit per Hailstone still to come: ~${ahead}.
The rest goes to the other ticks.`;
    renderPlan(plan.slice(1));
  }

  // Summary rows: a short label and value; the full outlook line is the tooltip.
  function planRow(line) {
    const i = line.indexOf(': ');
    let k = i > 0 ? line.slice(0, i) : '';
    let v = i > 0 ? line.slice(i + 2) : line;
    if (/^(Pecan|Pecan \+ Glazed)$/.test(k)) { k = 'Cheese'; v = v.replace(' for ~', ' · ~').replace('Workshop (Elves)', 'Elves').replace('Hill (Cinnamon)', 'loot'); }
    v = v.replace(' · Spirit +1 damage', '').replace(' hunts left', ' hunts').replace('enough: every area', 'every area').replace('parts short: every area', 'every area').replace(', every area', '')
      .replace(/ · short (.+)$/, (x, list) => { const n = list.split(', ').length; return ` · ${n} part${n === 1 ? '' : 's'} short`; });
    if (k === 'Workshop') v = v.replace(/ \(~\d+ sets\)/, '');
    if (k === 'Bells') v =v.replace(/^\d+ · (?!not)/, '').replace(' kept for the end', ' for the end').replace(/ \(\d+ Cinnamon\)$/, '');
    return [k, v];
  }

  let planKey = '';
  function renderPlan(lines) {
    const key = lines.join('\n');
    if (key === planKey) return;
    planKey = key;
    const box = panel.querySelector('[data-f="plan"]');
    box.textContent = '';
    for (const line of lines) {
      const [k, v] = planRow(line);
      const row = document.createElement('div');
      const a = document.createElement('span');
      a.className = 'mhwh-k';
      a.textContent = k;
      const b = document.createElement('span');
      b.textContent = v;
      row.append(a, b);
      if (`${k}: ${v}` !== line) { a.dataset.tip = line; b.dataset.tip = line; }
      box.appendChild(row);
    }
  }

  // The bait order, first choice first, in words.
  function baitHint() {
    const std = (BAIT_LABEL[cfg.standard] || 'standard').replace('SUPER|brie+', 'SB+');
    if (cfg.glazedMode === 'all') return `Every area: Glazed > Pecan (Hill) > ${std}\nBosses: ${std}`;
    const never = cfg.glazedMode === 'never';
    if (cfg.goal === 'loot') {
      return `Hill: ${never ? 'Pecan' : 'Glazed > Pecan'}, for Cinnamon\n`
        + `Workshop: ${std}, Pecan from 240 Cinnamon\n`
        + `Elsewhere: ${std}; event cheese if parts short`;
    }
    return `Workshop: Pecan, out of Pecan the Hill on ${std}\n`
      + (never ? '' : `Hill: Glazed while under 240 Cinnamon\n`)
      + `Elsewhere: ${std}; event cheese if parts short`;
  }

  // What the Fortress would fire now, in words.
  function cannonHint(s) {
    // As if at the Fortress with the shield up and Hailstones for every cannon.
    const f = Object.assign({}, s, { shield: s.shield || mem.shield || SHIELD_MAX, items: Object.assign({}, s.items, { hail: Math.max(s.items.hail, CANNONS.length) }) });
    if (!cannonOrder(f, cfg).length) return 'No cannon ticked: no Fortress runs';
    const plan = cannonPlan(f, cfg);
    const k = cannonCount(f, cfg);
    const names = plan.map((x) => x[0].toUpperCase() + x.slice(1)).join(' + ');
    const dmg = damagePerHail(plan.length, k.kind !== 'none', mem.spiritEach);
    const each = Number(dmg.toFixed(2));
    if (k.kind === 'none') {
      return spiritBox(cfg, 'spiritCannons') ? `${names} · 1 damage per Hailstone (no Spirit above Keep)`
        : `${names} · 1 damage per Hailstone · tick Damage for 2`;
    }
    const tail = k.kind === 'one' || k.kind === 'each' ? '' : ' (2 with more Spirit)';
    return `${names} + Spirit · ${each} damage per Hailstone${tail}`;
  }

  /* ------------------------------------------------------------------ *
   * Snowball Showdown solver (a bar in the game's Showdown window)
   * Independent of the Autopilot: runs while it is paused and never sets busy().
   * ------------------------------------------------------------------ */
  const SB_BAR = 'mhwh-sb';
  const SB_GAP_MS = 300;
  const SB_TIMEOUT_MS = 15000;
  const SB_TIP = {
    solve: 'Throws for you until this board is cleared',
    stop: 'Stops after the current throw',
    keepGoing: 'When a board is cleared, starts the next and solves it too',
    keep: 'Stops throwing at this many snowballs',
    deluxe: 'New boards use one Upgrade Dust: 50 SB+ and 3 to 10 times the prizes',
    noDust: 'You have no Upgrade Dust: new boards are Normal',
  };
  function makeShowdown() {
    let game = null;
    let running = false;
    let stopAsked = false;
    let note = '';
    const run = { boards: 0, throws: 0 };
    let waiter = null;
    const throwsOn = (g) => (g && g.board_rows ? g.board_rows.flatMap((r) => r.data).filter((c) => c.status !== 'available').length : 0);

    // Every Showdown answer, the game's own clicks included; jQuery runs this after the game redrew.
    function onAnswer(data) {
      if (!data || !data.snowball_showdown_game) return;
      game = data.snowball_showdown_game;
      if (waiter) { const w = waiter; waiter = null; w(game); }
      render();
    }
    function nextAnswer() {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { waiter = null; reject(new Error('no answer from the server')); }, SB_TIMEOUT_MS);
        waiter = (g) => { clearTimeout(t); resolve(g); };
      });
    }
    const popup = () => $1('.snowballShowdownViewPopup');
    // Clicks the game's own button so its window stays in step, then waits for the answer.
    async function press(el) {
      if (!el) throw new Error('button not found');
      const answer = nextAnswer();
      el.click();
      return answer;
    }

    async function solve() {
      if (running) return;
      running = true;
      stopAsked = false;
      note = '';
      run.boards = 0; run.throws = 0;
      render();
      let why = '';
      try {
        for (;;) {
          if (stopAsked) { why = 'Stopped'; break; }
          if (!document.getElementById(SB_BAR) || !popup()) { why = 'Window closed'; break; }
          if (!game) { why = 'Board not loaded yet, try again'; break; }
          if (!game.is_active || game.is_complete) {
            if (run.boards && !cfg.sbKeepGoing) { why = 'Board cleared'; break; }
            const left = toNum(game.num_snowballs);
            if (left <= cfg.sbKeep) { why = left ? 'Reached Stop at' : 'Out of snowballs'; break; }
            const deluxe = cfg.sbDeluxe && toNum(game.num_upgrade) > 0;
            const btn = $1(`.snowballShowdownView-newGameButton.${deluxe ? 'premium' : 'default'}`, popup());
            await press(btn);
            if (!game.is_active) { why = 'Could not start a board'; break; }
            continue;
          }
          const left = toNum(game.num_snowballs);
          if (left <= cfg.sbKeep) { why = left ? 'Reached Stop at' : 'Out of snowballs'; break; }
          const v = showdownPick(game);
          if (v === null) { why = 'Nothing to throw at'; break; }
          await press($1(`.snowballShowdownView-layer.tiles .snowballShowdownView-board-row-cell-button[data-index="${v}"]`, popup()));
          if (!showdownLanded(game, v)) { why = 'Error: throw not accepted'; break; }
          if (game.is_complete) { run.boards += 1; run.throws += throwsOn(game); }
          await sleep(SB_GAP_MS);
        }
      } catch (e) {
        why = `Error: ${e.message}`;
      }
      running = false;
      note = why;
      render();
    }

    function render() {
      const bar = document.getElementById(SB_BAR);
      if (!bar) return;
      bar.dataset.mood = running ? 'run' : /^Error/.test(note) ? 'err' : note ? 'stop' : 'idle';
      const go = bar.querySelector('[data-a="go"]');
      go.textContent = running ? 'Stop' : 'Solve';
      go.dataset.tip = running ? SB_TIP.stop : SB_TIP.solve;
      const live = game && game.is_active && !game.is_complete;
      const f = showdownFound(game);
      bar.querySelector('[data-a="board"]').textContent = live
        ? `${f.found} of ${f.total} shapes · throw ${throwsOn(game)}${game.is_upgraded ? ' · Deluxe' : ''}`
        : 'No board in play';
      const dust = game ? toNum(game.num_upgrade) : null;
      const dl = bar.querySelector('[data-a="deluxe"]');
      bar.querySelector('[data-a="dustN"]').textContent = `(${dust === null ? '?' : dust})`;
      dl.classList.toggle('mhwh-sb-none', dust === 0);
      dl.dataset.tip = dust === 0 ? SB_TIP.noDust : SB_TIP.deluxe;
      const sum = run.boards ? `${run.boards} board${run.boards > 1 ? 's' : ''}, avg ${(run.throws / run.boards).toFixed(1)} throws` : '';
      bar.querySelector('[data-a="status"]').textContent = [note, sum].filter(Boolean).join(' · ') || 'Throws where the hidden shapes most likely are.';
      const p = popup();
      if (!p) return;
      p.classList.toggle('mhwh-sb-busy', running);
      p.querySelectorAll('.mhwh-sb-best').forEach((el) => el.classList.remove('mhwh-sb-best'));
      const v = live ? showdownPick(game) : null;
      const cell = v === null ? null : $1(`.snowballShowdownView-layer.tiles .snowballShowdownView-board-row-cell[data-index="${v}"]`, p);
      if (cell) cell.classList.add('mhwh-sb-best');
    }

    function addStyle() {
      if (document.getElementById(`${SB_BAR}-style`)) return;
      const st = document.createElement('style');
      st.id = `${SB_BAR}-style`;
      st.textContent = `
#${SB_BAR}{--c:#8b949e;position:relative;margin:6px 10px;padding:7px 10px;background:#161b22;color:#e6e9ef;border:1px solid #3a4150;border-radius:8px;
  font:12px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;text-align:left;}
#${SB_BAR}[data-mood=run]{--c:#56d364;}
#${SB_BAR}[data-mood=stop]{--c:#e3b341;}
#${SB_BAR}[data-mood=err]{--c:#ff7b72;}
#${SB_BAR} .mhwh-sb-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
#${SB_BAR} .mhwh-sb-row + .mhwh-sb-row{margin-top:6px;}
#${SB_BAR} .mhwh-sb-title{display:inline-flex;align-items:center;gap:7px;font-weight:600;white-space:nowrap;}
#${SB_BAR} .mhwh-sb-dot{width:8px;height:8px;border-radius:50%;background:var(--c);box-shadow:0 0 0 3px color-mix(in srgb,var(--c) 20%,transparent);}
#${SB_BAR} [data-a=board]{color:#aab2c0;white-space:nowrap;}
#${SB_BAR} .mhwh-sb-go{margin-left:auto;min-width:64px;height:24px;padding:0 14px;border-radius:999px;cursor:pointer;font:600 12px/22px -apple-system,Segoe UI,Roboto,Arial,sans-serif;
  border:1px solid #2f81f7;background:#2f81f7;color:#fff;}
#${SB_BAR}[data-mood=run] .mhwh-sb-go{background:transparent;border-color:#56d364;color:#56d364;}
#${SB_BAR} label{display:inline-flex;align-items:center;gap:5px;margin:0;white-space:nowrap;cursor:pointer;color:#c9d1d9;font:inherit;}
#${SB_BAR} input[type=checkbox]{margin:0;cursor:pointer;}
#${SB_BAR} input[type=number]{width:52px;padding:1px 4px;background:#11151b;color:#e6e9ef;border:1px solid #3a4150;border-radius:4px;font:inherit;}
#${SB_BAR} label.mhwh-sb-none{color:#6e7681;}
#${SB_BAR} [data-a=status]{margin-top:6px;padding-top:5px;border-top:1px solid #303747;color:#8a93a3;font-size:11px;}
#${SB_BAR} .mhwh-sb-tip{position:absolute;z-index:5;display:none;max-width:260px;pointer-events:none;padding:6px 8px;border-radius:6px;
  background:#0d1117;color:#e6e9ef;border:1px solid #3a4150;font-size:11px;line-height:1.4;box-shadow:0 4px 12px rgba(0,0,0,.5);}
.snowballShowdownViewPopup .snowballShowdownView-board-row-cell.mhwh-sb-best{box-shadow:inset 0 0 0 3px #2f81f7;border-radius:4px;}
.snowballShowdownViewPopup.mhwh-sb-busy .snowballShowdownView-board-row-cell-button,
.snowballShowdownViewPopup.mhwh-sb-busy .snowballShowdownView-newGameButton{pointer-events:none;}`;
      document.head.appendChild(st);
    }

    function wireTips(bar) {
      const tip = bar.querySelector('.mhwh-sb-tip');
      const show = (e) => {
        const el = e.target.closest('[data-tip]');
        if (!el || !bar.contains(el)) return;
        tip.textContent = el.dataset.tip;
        tip.style.display = 'block';
        const b = bar.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        tip.style.left = `${Math.min(Math.max(0, r.left - b.left), b.width - tip.offsetWidth)}px`;
        tip.style.top = `${r.bottom - b.top + 6}px`;
      };
      const hide = () => { tip.style.display = 'none'; };
      bar.addEventListener('mouseover', show);
      bar.addEventListener('focusin', show);
      bar.addEventListener('mouseout', (e) => { if (!e.relatedTarget || !bar.contains(e.relatedTarget) || !e.relatedTarget.closest('[data-tip]')) hide(); });
      bar.addEventListener('focusout', hide);
    }

    function addBar(p) {
      if (document.getElementById(SB_BAR)) return;
      const view = $1('.snowballShowdownView', p);
      if (!view || !$1('.snowballShowdownView-board', view)) return;
      addStyle();
      if (!running) note = '';
      const bar = document.createElement('div');
      bar.id = SB_BAR;
      bar.innerHTML = `
<div class="mhwh-sb-row">
  <span class="mhwh-sb-title"><span class="mhwh-sb-dot"></span>Showdown Solver</span>
  <span data-a="board"></span>
  <button type="button" class="mhwh-sb-go" data-a="go">Solve</button>
</div>
<div class="mhwh-sb-row">
  <label data-tip="${SB_TIP.keepGoing}"><input type="checkbox" data-c="sbKeepGoing"> Keep going</label>
  <label data-tip="${SB_TIP.keep}">Stop at <input type="number" min="0" step="1" data-c="sbKeep"> snowballs</label>
  <label data-a="deluxe"><input type="checkbox" data-c="sbDeluxe"> Deluxe <span data-a="dustN">(?)</span></label>
</div>
<div data-a="status" aria-live="polite"></div>
<div class="mhwh-sb-tip" role="tooltip"></div>`;
      view.after(bar);   // below the game view: its new-board dialog covers the whole view
      bar.querySelector('[data-c="sbKeepGoing"]').checked = cfg.sbKeepGoing;
      bar.querySelector('[data-c="sbDeluxe"]').checked = cfg.sbDeluxe;
      bar.querySelector('[data-c="sbKeep"]').value = cfg.sbKeep;
      bar.addEventListener('change', (e) => {
        const k = e.target.dataset.c;
        if (!k) return;
        cfg[k] = e.target.type === 'checkbox' ? e.target.checked : Math.max(0, Math.floor(Number(e.target.value) || 0));
        if (k === 'sbKeep') e.target.value = cfg.sbKeep;
        saveConfig();
      });
      bar.querySelector('[data-a="go"]').addEventListener('click', () => {
        if (running) { stopAsked = true; return; }
        solve();
      });
      wireTips(bar);
      render();
    }

    function start() {
      const $ = window.jQuery;
      if ($ && $.fn) {
        $(document).ajaxSuccess((ev, xhr, settings, data) => {
          if (/snowball_showdown\.php/i.test((settings && settings.url) || '')) onAnswer(data || (xhr && xhr.responseJSON));
        });
      }
      new MutationObserver(find).observe(document.body, { childList: true, subtree: true });
      find();
    }
    function find() {
      const p = popup();
      if (cfg.sbBar !== false && p && $1('.snowballShowdownView-board', p)) addBar(p);
    }
    // Settings: Solver bar on or off. Off stops a run and takes the bar and its marks away.
    function sync() {
      if (cfg.sbBar !== false) { find(); return; }
      if (running) stopAsked = true;
      const bar = document.getElementById(SB_BAR);
      if (bar) bar.remove();
      document.querySelectorAll('.mhwh-sb-best').forEach((el) => el.classList.remove('mhwh-sb-best'));
      const p = popup();
      if (p) p.classList.remove('mhwh-sb-busy');
    }
    return { start, sync, solve, state: () => ({ game, running, note, run }) };
  }
  const showdown = makeShowdown();

  /* ------------------------------------------------------------------ *
   * Start
   * ------------------------------------------------------------------ */
  function init() {
    buildPanel();
    showdown.start();
    const $ = window.jQuery;
    if ($ && $.fn) {
      $(document).ajaxComplete((ev, xhr, settings) => {
        const url = (settings && settings.url) || '';
        if (/turn\.php/i.test(url)) { noteHunt(); scheduleTick(1500); }
        else if (/winter_hunt|changetrap|travel|purchase/i.test(url)) scheduleTick(2000);
        updateUI();
      });
    }
    setInterval(() => { if (!rt.tickTimer) tick(); }, HEARTBEAT_MS);
    setInterval(placePanel, 2000);   // the Skyport panel may load later or be switched off
    window.addEventListener('resize', placePanel);
    scheduleTick(2000);
    // Console handle; busy() is read by the Auto Horn and the Auto Disarm/Swap Bait scripts.
    window.mhWinterHunt = {
      state: readState, mem, config: cfg, tick: () => scheduleTick(0), showdown,
      busy: () => rt.busy || (rt.pending && Date.now() - rt.pendingSince < PENDING_MAX_MS),
      decide: () => { const s = readState(); return s && decide(s, { cfg, mem, backedOff }); },
    };
    console.log(`[${SCRIPT}] Loaded`);
  }

  waitFor(() => window.user && document.body && document.head, 30000, 500).then((ok) => {
    if (ok) init();
    else console.warn(`[${SCRIPT}] window.user never appeared, not starting`);
  });
})();
