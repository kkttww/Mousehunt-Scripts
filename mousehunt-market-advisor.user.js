// ==UserScript==
// @name         MouseHunt Market Advisor
// @namespace    https://greasyfork.org/en/users/979741
// @version      1.0.0
// @description  Adds an Advisor tab to the Marketplace: what your chest loot sells for after the tariff, what map auras cost per day, and items worth flipping. Read only, it never places orders.
// @author       Kane
// @license      MIT
// @match        https://www.mousehuntgame.com/*
// @match        https://mousehuntgame.com/*
// @icon         https://www.mousehuntgame.com/favicon.ico
// @grant        none
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';
  // #region core
  // Pure: no page reads, no storage. A book is { buy, sell, buyQty, sellQty }: the best buy and sell
  // prices as the Marketplace shows them (tariff included), null when that side is empty.

  const TARIFF = 1.1;
  const round2 = (n) => Math.round(n * 100) / 100;

  // What the seller gets for a listed price: buyers pay the 10% tariff on top of it.
  function receive(price) {
    return Math.floor(price / TARIFF + 1e-9);
  }

  // Buy 1 gold above the best buy order, sell 1 gold under the best sell order.
  function flipProfit(book) {
    if (!book || book.buy == null || book.sell == null) return null;
    const cost = book.buy + 1;
    const gain = receive(book.sell - 1);
    if (book.sell - 1 <= cost) return null;
    const profit = gain - cost;
    return { cost, gain, profit, pct: round2((profit / cost) * 100) };
  }

  // List 1 gold under the best sell order (never at or below the best buy order); selling straight into
  // the best buy order is worth it when it gives at least 97% of the listing.
  function sellSuggestion(book) {
    if (!book || (book.buy == null && book.sell == null)) return null;
    const nowReceive = book.buy == null ? null : receive(book.buy);
    if (book.sell == null) return { list: null, listReceive: null, nowReceive, sellNow: true };
    const list = book.buy == null ? book.sell - 1 : Math.max(book.sell - 1, book.buy + 1);
    const listReceive = receive(list);
    return { list, listReceive, nowReceive, sellNow: nowReceive != null && nowReceive >= listReceive * 0.97 };
  }

  // 0: the day's trades happened at the buy price (buy orders fill), 1: at the sell price (they rarely do).
  function fillSignal(avg, topBuy, lowestSell) {
    if (avg == null || topBuy == null || lowestSell == null || lowestSell <= topBuy) return null;
    return round2(Math.min(1, Math.max(0, (avg - topBuy) / (lowestSell - topBuy))));
  }

  // Rare map chests (MHWiki, 2026-12-03). id: Markethunt / game item id, null = not sold on the Marketplace
  // (counts 0). A slot gives `times` picks from its list, each entry with its own quantity.
  const CHESTS = [
    { key: 'ecs', name: 'Rare Elite Chrome Slayer', leechItemId: 2858, auras: 'Chrome + Slayer', days: 21, gold: 3200000, sb: 260,
      items: [
        { id: null, qty: 1000 },   // Ultimate Ancient Charm
        { id: 803, qty: 200 },   // Chrome Charm
        { id: null, qty: 200 },   // King's Credit
        { id: null, qty: 12 },   // Baitkeep Charm
      ],
      slots: [
        { times: 1, from: [   // Elite item
          { id: 3075, qty: 1 },   // Adorned Empyrean Jewel
          { id: null, qty: 10 },   // Diamond Cheese
          { id: 424, qty: 20 },   // Dragonbane Charm
          { id: 2631, qty: 1 },   // Ember Charm
          { id: 1967, qty: 50 },   // Empowered SUPER|brie+
          { id: 1893, qty: 1 },   // Enigmatic Core
          { id: 518, qty: 1 },   // Essence of Destruction
          { id: 2816, qty: 10 },   // Extreme Dragonbane Charm
          { id: null, qty: 5 },   // Gauntlet Cheese Tier 8
          { id: 2840, qty: 1 },   // Geyser Smolder Stone
          { id: 2174, qty: 50 },   // Gilded Charm
          { id: 1733, qty: 50 },   // Glowing Gruyere Cheese
          { id: null, qty: 5 },   // Lactrodectus Lancashire Cheese
          { id: 2839, qty: 1 },   // Magic Nest Dust
          { id: 1426, qty: 50 },   // Magical String Cheese
          { id: null, qty: 5 },   // Null Onyx Gorgonzola
          { id: 522, qty: 1 },   // Oasis Bead
          { id: 1506, qty: 1 },   // Predatory Processor
          { id: 2838, qty: 1 },   // Queso Thermal Spring
          { id: null, qty: 20 },   // Rainbow Charm
          { id: 926, qty: 1 },   // Rare Map Dust
          { id: 1903, qty: 1 },   // Really, Really Shiny Precious Gold
          { id: null, qty: 10 },   // Rift Rumble Cheese
          { id: null, qty: 10 },   // Rift Ultimate Luck Charm
          { id: null, qty: 10 },   // Rift Ultimate Lucky Power Charm
          { id: null, qty: 10 },   // Rift Ultimate Power Charm
          { id: 524, qty: 1 },   // Sandblasted Metal
          { id: null, qty: 1 },   // Shattering Charm
          { id: 2222, qty: 1 },   // Silver Bolt
          { id: 526, qty: 1 },   // Sphynx Crystal
          { id: 114, qty: 50 },   // SUPER|brie+
          { id: null, qty: 1 },   // SUPER|brie+ Supply Pack
          { id: 2651, qty: 10 },   // Super Dragonbane Charm
          { id: 1908, qty: 1 },   // Temporal Shadow Plate
          { id: 2841, qty: 1 },   // Thermal Chisel
          { id: 2348, qty: 1 },   // Timesplit Charm
          { id: 2340, qty: 1 },   // Timesplit Rune
          { id: 920, qty: 1 },   // Treasure Hunting Kit
          { id: 1846, qty: 1 },   // Ultimate Anchor Charm
          { id: null, qty: 1 },   // Ultimate Charm
          { id: null, qty: 10 },   // Ultimate Luck Charm
          { id: null, qty: 10 },   // Ultimate Lucky Power Charm
          { id: null, qty: 10 },   // Ultimate Power Charm
          { id: 1740, qty: 20 },   // Ultimate Spore Charm
          { id: 2321, qty: 50 },   // Undead String Emmental
          { id: null, qty: 1 },   // Widow's Web
          { id: null, qty: 10 },   // Wildfire Queso
        ] },
        { times: 4, from: [   // Ronza items
          { id: 1130, qty: 5 },   // Blue Double Sponge Charm
          { id: 2139, qty: 5 },   // Compass Magnet Charm
          { id: 2140, qty: 5 },   // Crucible Cloning Charm
          { id: 424, qty: 5 },   // Dragonbane Charm
          { id: 2816, qty: 3 },   // Extreme Dragonbane Charm
          { id: 2868, qty: 3 },   // Extreme Queso Pump Charm
          { id: 2437, qty: 10 },   // Fire Bowl Fuel
          { id: 1835, qty: 5 },   // Gargantua Charm
          { id: 1836, qty: 5 },   // Golden Anchor Charm
          { id: 1131, qty: 5 },   // Grubling Bonanza Charm
          { id: null, qty: 10 },   // Lantern Oil
          { id: 2142, qty: 5 },   // Lantern Oil Charm
          { id: 2839, qty: 1 },   // Magic Nest Dust
          { id: 2396, qty: 5 },   // Nightlight Charm
          { id: 1837, qty: 5 },   // Oxygen Burst Charm
          { id: 2337, qty: 10 },   // Quantum Quartz
          { id: 926, qty: 1 },   // Rare Map Dust
          { id: 1132, qty: 5 },   // Red Double Sponge Charm
          { id: 1430, qty: 5 },   // Rift Charm
          { id: 1133, qty: 3 },   // Safeguard Charm
          { id: 1838, qty: 5 },   // Smart Water Jet Charm
          { id: 1839, qty: 5 },   // Spiked Anchor Charm
          { id: 2869, qty: 5 },   // Stalemate Charm
          { id: 2651, qty: 3 },   // Super Dragonbane Charm
          { id: 2398, qty: 5 },   // Super Enerchi Charm
          { id: 2652, qty: 3 },   // Super Lantern Oil Charm
          { id: 2653, qty: 3 },   // Super Queso Pump Charm
          { id: 1841, qty: 3 },   // Rift Super Vacuum Charm
          { id: 1134, qty: 5 },   // Super Salt Charm
          { id: 1477, qty: 5 },   // Super Soap Charm
          { id: 2870, qty: 5 },   // Super Wax Charm
          { id: 2220, qty: 10 },   // Tower Mana
          { id: 2399, qty: 3 },   // Ultimate Wealth Charm
          { id: 2619, qty: 10 },   // Wild Tonic
          { id: 1135, qty: 5 },   // Yellow Double Sponge Charm
        ] },
      ] },
    { key: 'rood', name: 'Rare Origin of Dragons', leechItemId: 3781, auras: "Dragon's Might", days: 10, gold: 3000000, sb: 0,
      items: [
        { id: null, qty: 100 },   // Magic Essence
        { id: null, qty: 300 },   // Ultimate Ancient Charm
        { id: 3447, qty: 100 },   // Condensed Creativity
        { id: 424, qty: 40 },   // Dragonbane Charm
        { id: null, qty: 2 },   // Dragon's Skull
      ],
      slots: [
        { times: 1, from: [
          { id: null, qty: 5 },   // Wildfire Queso
          { id: 3731, qty: 5 },   // Drilling Dorblu Cheese
          { id: null, qty: 5 },   // Dragonvine Cheese
          { id: null, qty: 5 },   // Extra Rich Cloud Cheesecake
          { id: null, qty: 5 },   // Elemental Emmental Cheese
          { id: null, qty: 5 },   // Inferno Havarti Cheese
        ] },
        { times: 1, from: [
          { id: 3070, qty: 10 },   // Bottled Wind
          { id: 2437, qty: 10 },   // Fire Bowl Fuel
          { id: 2619, qty: 10 },   // Wild Tonic
        ] },
        { times: 1, from: [
          { id: 2651, qty: 10 },   // Super Dragonbane Charm
          { id: 2816, qty: 10 },   // Extreme Dragonbane Charm
          { id: 3310, qty: 10 },   // Ultimate Dragonbane Charm
        ] },
      ] },
  ];

  // A chest in SB: gold at the SB rate, SB as is, each sellable item at what a seller receives (prices are
  // Marketplace prices, tariff included). `missing` names sellable items that have no price yet.
  function chestValue(chest, prices, sbGold) {
    const missing = [];
    const worth = (e) => {
      if (e.id == null) return 0;
      const p = prices[e.id];
      if (!p) { if (!missing.includes(e.id)) missing.push(e.id); return 0; }
      return e.qty * receive(p);
    };
    let gold = chest.gold;
    for (const e of chest.items) gold += worth(e);
    for (const s of chest.slots) gold += s.times * s.from.reduce((t, e) => t + worth(e), 0) / s.from.length;
    return { sb: round2(gold / sbGold + chest.sb), missing };
  }

  // What a leech costs once its chest is sold: per map and per aura day (negative = a profit).
  function auraCost(leechSb, valueSb, days) {
    const perMap = round2(leechSb - valueSb);
    return { perMap, perDay: round2(perMap / days) };
  }

  // Items worth scanning: 50 by gold volume (the liquid core), plus 15 discovery slots from past spread
  // history or moderate-volume items that big-volume sorting misses. movers: { itemId: pctChange } from
  // Markethunt analytics (optional). spreadHistory: { itemId: { hits, scans } } from localStorage (optional).
  function watchlist(list, n = 65, movers = {}, spreadHistory = {}) {
    const tradeable = list.filter((it) => it.item_info.currently_tradeable && it.latest_market_data && it.latest_market_data.volume >= 20 && it.latest_market_data.price);
    const byGold = tradeable.slice().sort((a, b) => b.latest_market_data.price * b.latest_market_data.volume - a.latest_market_data.price * a.latest_market_data.volume);
    const core = byGold.filter((it) => it.latest_market_data.volume >= 50).slice(0, 50);
    const coreIds = new Set(core.map((it) => it.item_info.item_id));
    const rest = tradeable.filter((it) => !coreIds.has(it.item_info.item_id));
    const scored = rest.map((it) => {
      const id = it.item_info.item_id;
      const h = spreadHistory[id];
      const hitRate = h && h.scans >= 3 ? h.hits / h.scans : 0;
      const moverScore = movers[id] ? Math.abs(movers[id]) : 0;
      return { it, score: hitRate * 100 + moverScore + (it.latest_market_data.volume >= 100 ? 10 : 0) };
    }).sort((a, b) => b.score - a.score);
    const discovery = scored.slice(0, Math.max(0, n - core.length)).map((s) => s.it);
    return [...core, ...discovery].slice(0, n).map((it) => it.item_info.item_id);
  }

  // Live books that leave a profit after the tariff, ranked by expected gold per day. Trades happen at the
  // best buy or the best sell order, so yesterday's average price (fill: 0 = all at the buy price, 1 = all at
  // the sell price) splits the day's volume between the two sides; a flip needs both, so the slower side is
  // its flow. Share is estimated from queue depth on the slow side (thinner book = bigger share), capped at
  // 50%. No flow (a sell order far above where the item trades, or an average outside the book) is not a flip.
  function rankFlips(ids, books, list, opts = { minPct: 5, minGold: 1000, minVolume: 50, minFlow: 3 }) {
    const byId = new Map(list.map((it) => [it.item_info.item_id, it]));
    const rows = [];
    for (const id of ids) {
      const book = books[id];
      const it = byId.get(id);
      if (!book || !it) continue;
      const f = flipProfit(book);
      const m = it.latest_market_data || {};
      const volume = m.volume || 0;
      if (!f || f.pct < opts.minPct || f.profit < opts.minGold || volume < opts.minVolume) continue;
      const fill = fillSignal(m.price, book.buy, book.sell);
      const flow = fill == null ? 0 : Math.round(volume * round2(Math.min(fill, 1 - fill)));
      if (flow < opts.minFlow || flow <= 0) continue;
      const slow = fill > 0.5 ? 'buy' : fill < 0.5 ? 'sell' : null;
      const slowDepth = slow === 'buy' ? book.buyQty : slow === 'sell' ? book.sellQty : Math.max(book.buyQty, book.sellQty);
      const topDepth = slow === 'buy' ? (book.buyTop || 0) : slow === 'sell' ? (book.sellTop || 0) : Math.max(book.buyTop || 0, book.sellTop || 0);
      const share = topDepth > 0 ? Math.min(0.5, 1 / (1 + topDepth)) : (slowDepth > 0 ? Math.min(0.5, 1 / slowDepth) : 0.1);
      const perDay = Math.round(f.profit * flow * share);
      const fillHours = flow * share > 0 ? round2(24 / (flow * share)) : null;
      const per10k = f.cost > 0 ? Math.round(perDay / f.cost * 10000) : 0;
      rows.push({ id, name: it.item_info.name, buy: book.buy, sell: book.sell, profit: f.profit, pct: f.pct,
        volume, buyQty: book.buyQty, sellQty: book.sellQty, fill, flow, slow, share: round2(share * 100),
        perDay, fillHours, per10k });
    }
    return rows.sort((a, b) => b.perDay - a.perDay);
  }

  // What a chest gave (the game's convertible_open answer: items by type), as { itemId: quantity }.
  function chestGains(open, typeToId) {
    const out = {};
    for (const it of (open && open.items) || []) {
      const id = typeToId[it.type];
      if (id) out[id] = (out[id] || 0) + Number(it.quantity);
    }
    return out;
  }

  // Each tradable item held, with the suggested listing and what it brings after the tariff, most first.
  function sellRows(holdings, books, tradeable) {
    const rows = [];
    for (const [key, qty] of Object.entries(holdings)) {
      const id = Number(key);
      if (!qty || !tradeable.has(id)) continue;
      const s = sellSuggestion(books[id]);
      if (!s) { rows.push({ id, qty, list: null, listReceive: null, nowReceive: null, sellNow: false, total: null }); continue; }
      const each = s.listReceive != null ? s.listReceive : s.nowReceive;
      rows.push({ id, qty, ...s, total: qty * each });
    }
    return rows.sort((a, b) => (b.total == null ? -1 : b.total) - (a.total == null ? -1 : a.total));
  }

  // #endregion core

  // #region data

  // Reads live order books with jittered pacing and optional concurrency of 2 (500 ms stagger).
  // Hidden tab: 25-35 s. Visible: 2-3.5 s between pairs. Errors back off 6 s doubling to 60 s.
  // want(ids) starts one scan (each id read once, then idle); urgent ids go first.
  // skipIf(id): return true to skip an item (e.g. Markethunt says the spread is too tight).
  // After a full scan, autoHot(books) returns ids for a hot rescan; null = go idle.
  function makeBookQueue({ fetchBook, now, busy, hidden, setTimer, skipIf, autoHot, storage }) {
    const books = new Map();
    if (storage) { const c = storage.load('books'); if (c) for (const [id, e] of Object.entries(c)) books.set(Number(id), e); }
    function saveBooks() { if (!storage) return; const o = {}; books.forEach((v, k) => { o[k] = v; }); storage.save('books', o); }
    const subs = [];
    let order = [];
    let urgent = [];
    let at = 0;
    let total = 0;
    let errGap = 0;
    let lastOk = null;
    let running = false;
    let force = false;
    let inFlight = 0;
    let readCount = 0;
    let scanDoneAt = null;
    let hotLoop = false;
    const CONCURRENCY = 2;
    const STAGGER = 500;
    const base = () => (hidden() ? 25000 + Math.random() * 10000 : 2000 + Math.random() * 1500);
    const schedule = (ms) => setTimer(tick, ms);
    const next = () => {
      if (urgent.length) return urgent.shift();
      while (at < order.length) {
        const id = order[at++];
        if (!force && skipIf && skipIf(id)) continue;
        return id;
      }
      return null;
    };
    async function doFetch(id) {
      try {
        const book = await fetchBook(id);
        books.set(id, { book, at: now() });
        lastOk = now();
        errGap = 0;
        readCount++;
        saveBooks();
        subs.forEach((fn) => fn(id));
      } catch (e) {
        errGap = errGap ? Math.min(60000, errGap * 2) : 6000;
      }
    }
    async function tick() {
      if (!running) return;
      if (busy()) return schedule(base());
      const id = next();
      if (id == null) {
        if (!scanDoneAt && total > 0) {
          scanDoneAt = now();
          if (autoHot && !hotLoop) {
            const hot = autoHot(books);
            if (hot && hot.length) { order = hot; at = 0; total = hot.length; readCount = 0; scanDoneAt = null; hotLoop = true; return schedule(base()); }
          }
        }
        return schedule(base());
      }
      const id2 = (!errGap && !hidden()) ? next() : null;
      await doFetch(id);
      if (id2 != null && !errGap) { await new Promise((r) => setTimeout(r, STAGGER)); await doFetch(id2); }
      if (running) schedule(errGap || base());
    }
    return {
      want(ids, o = {}) {
        if (o.urgent) urgent = [...ids.filter((id) => !urgent.includes(id)), ...urgent];
        else { order = ids.slice(); at = 0; total = order.length; readCount = 0; scanDoneAt = null; force = !!o.force; hotLoop = false; }
      },
      scan: () => (at < order.length || (hotLoop && !scanDoneAt) ? { done: readCount, total, hotLoop } : null),
      cancel() { order = []; at = 0; scanDoneAt = null; },
      get: (id) => books.get(id),
      status: () => ({ lastOk, failing: errGap > 0, scanDoneAt }),
      onUpdate: (fn) => { subs.push(fn); },
      start() { if (running) return; running = true; schedule(0); },
      stop() { running = false; },
    };
  }

  // Markethunt (daily prices incl. tariff, Discord OTC leech prices), each fetched at most once an hour.
  // A failed fetch falls back to the cache and says how old it is.
  function makeMarkethunt({ fetchJson, storage, now }) {
    const HOUR = 3600000;
    const API = 'https://api.markethunt.win';
    async function cached(key, url, pick) {
      const c = storage.load(key);
      if (c && now() - c.at < HOUR) return { value: c.value, age: now() - c.at };
      try {
        const value = pick(await fetchJson(url));
        storage.save(key, { at: now(), value });
        return { value, age: 0 };
      } catch (e) {
        if (c) return { value: c.value, age: now() - c.at };
        throw e;
      }
    }
    const latestSelling = (rows) => {
      let best = null;
      for (const r of rows || []) if (r.is_selling && (!best || r.timestamp > best.timestamp)) best = r;
      const n = best ? Number(best.sb_price) : NaN;
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    return {
      async items() {
        const r = await cached('items', `${API}/items`, (x) => x);
        return { list: r.value, age: r.age };
      },
      async leech(itemId) {
        const r = await cached(`leech.${itemId}`, `${API}/otc/listings/4/${itemId}`, latestSelling);
        return r.value == null ? null : { sb: r.value, age: r.age };
      },
      async movers() {
        const d = new Date(); d.setDate(d.getDate() - 2);
        const from = d.toISOString().slice(0, 10);
        const to = new Date().toISOString().slice(0, 10);
        const r = await cached('movers', `${API}/analytics/movers/${from}/${to}`, (x) => {
          const m = {};
          for (const e of (x && x.market_movement) || []) if (e.period_volume >= 10) m[e.item_id] = e.percent_change;
          return m;
        });
        return r.value || {};
      },
      sbGold(list) {
        const sb = list.find((it) => it.item_info.item_id === 114);
        return sb ? sb.latest_market_data.price : null;
      },
    };
  }

  // Batch daily prices for all items (one game API request). Returns { itemId: latestAvgPrice }.
  async function gameHistory(ids) {
    const body = new URLSearchParams({ sn: 'Hitgrab', hg_is_ajax: 1, action: 'get_item_history', uh: window.user.unique_hash });
    ids.forEach((id) => body.append('item_ids[]', id));
    const res = await fetch('/managers/ajax/users/marketplace.php', { method: 'POST', body, credentials: 'same-origin' });
    const j = await res.json();
    const out = {};
    const hist = j && j.marketplace_item_history;
    if (!hist) return out;
    for (const [id, days] of Object.entries(hist)) {
      if (!Array.isArray(days) || !days.length) continue;
      out[id] = days[days.length - 1].average_price;
    }
    return out;
  }

  // One item's live book from the game (read only: the same request the Marketplace makes to show an item).
  async function gameBook(id) {
    const body = new URLSearchParams({ sn: 'Hitgrab', hg_is_ajax: 1, action: 'get_item_listings', item_id: id, uh: window.user.unique_hash });
    const res = await fetch('/managers/ajax/users/marketplace.php', { method: 'POST', body, credentials: 'same-origin' });
    return parseBook(await res.json(), id);
  }

  // The game answers success 0 even with a full book (seen live 2026-12-04): only the listings count.
  function parseBook(j, id) {
    if (!j || !j.marketplace_item_listings || !j.marketplace_item_listings[id]) throw new Error('no book');
    const l = j.marketplace_item_listings[id];
    const sum = (j.marketplace_item_sum_listings || {})[id] || {};
    const depth = (side) => (l[side] || []).reduce((t, x) => t + x.quantity, 0) + ((sum[side] || {}).quantity || 0);
    const topQty = (side) => (l[side] && l[side].length ? l[side][0].quantity : 0);
    return {
      buy: l.buy && l.buy.length ? l.buy[0].unit_price : null,
      sell: l.sell && l.sell.length ? l.sell[0].unit_price : null,
      buyQty: depth('buy'),
      sellQty: depth('sell'),
      buyTop: topQty('buy'),
      sellTop: topQty('sell'),
    };
  }

  // Everything held: { holdings: { itemId: quantity }, typeToId: { type: itemId } }.
  // hg.utils.UserInventory.getItemsByClass(classes, true, ok, err) lists items with item_id, type, quantity.
  // A chest open is POST managers/ajax/users/useconvertible.php; its answer's convertible_open.items
  // ({ type, name, quantity }) is what the game shows in the chest dialog.
  const HOLD_CLASSES = ['stat', 'crafting_item', 'collectible', 'bait', 'trinket', 'convertible', 'potion', 'weapon', 'base', 'skin', 'map_piece', 'torn_page', 'quest'];
  function readHoldings() {
    return new Promise((ok, err) => {
      hg.utils.UserInventory.getItemsByClass(HOLD_CLASSES, true, (r) => {
        const holdings = {};
        const typeToId = {};
        for (const it of Array.isArray(r) ? r : Object.values(r || {})) {
          if (!it || !it.item_id) continue;
          typeToId[it.type] = Number(it.item_id);
          if (Number(it.quantity) > 0) holdings[it.item_id] = Number(it.quantity);
        }
        ok({ holdings, typeToId });
      }, err);
    });
  }

  // #endregion data

  // #region ui

  const KEY = 'mhMarketAdvisor.';
  const store = {
    load(k) { try { const v = localStorage.getItem(KEY + k); return v == null ? undefined : JSON.parse(v); } catch (e) { return undefined; } },
    save(k, v) { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch (e) { /* private window: per-session only */ } },
  };
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => (n == null ? '-' : Math.round(n).toLocaleString('en-US'));
  const short = (n) => {
    if (n == null) return '-';
    const a = Math.abs(n);
    if (a >= 1e9) return `${round2(n / 1e9)}B`;
    if (a >= 1e6) return `${round2(n / 1e6)}M`;
    if (a >= 1e4) return `${Math.round(n / 1e3)}K`;
    return num(n);
  };
  const ago = (ms) => (ms == null ? '' : ms < 90000 ? `${Math.round(ms / 1000)} s ago` : ms < 5400000 ? `${Math.round(ms / 60000)} min ago` : `${round2(ms / 3600000)} h ago`);

  const CSS = `
/* Five tabs in the game's 439 px header: each tab sized to its text (live check 2026-12-04). */
.marketplaceView-header-tabHeaderContainer{white-space:nowrap;}
.marketplaceView-header-tabHeaderContainer > .marketplaceView-header-tabHeader{width:auto !important;padding:0 9px !important;margin:0 2px !important;}
.mhma-tab .mhma-badge[hidden]{display:none;}
.mhma-tab .mhma-badge{display:inline-block;min-width:14px;margin-left:4px;padding:0 4px;border-radius:7px;background:#3a8a3a;color:#fff;font-size:10px;line-height:14px;text-align:center;}
.marketplaceContentContainer.mhma-on > :not(.mhma-panel){display:none !important;}
.mhma-panel{padding:8px 10px;font-size:11px;color:#222;}
.mhma-views{display:flex;gap:6px;margin-bottom:8px;align-items:center;}
.mhma-views button{border:1px solid #b9a77c;background:#f7f1e3;border-radius:3px;padding:3px 10px;cursor:pointer;font-size:11px;}
.mhma-views button.on{background:#5b3f8c;border-color:#5b3f8c;color:#fff;}
.mhma-status{margin-left:auto;color:#777;}
.mhma-note{color:#666;margin:4px 0 8px;}
.mhma-panel table{width:100%;border-collapse:collapse;}
.mhma-panel th{text-align:right;font-weight:bold;border-bottom:1px solid #ccc;padding:3px 4px;white-space:nowrap;}
.mhma-panel td{text-align:right;padding:3px 4px;border-bottom:1px solid #eee;white-space:nowrap;}
.mhma-panel tr:nth-child(even){background:#f8f6f1;}
.mhma-panel th:first-child,.mhma-panel td:first-child{text-align:left;white-space:normal;}
.mhma-panel a.mhma-item{color:#3b5998;cursor:pointer;}
.mhma-good{color:#2d7a2d;font-weight:bold;}
.mhma-bad{color:#a33;}
.mhma-dim{color:#999;}
.mhma-h{font-weight:bold;margin:10px 0 4px;}
.mhma-panel input.mhma-leech{width:60px;text-align:right;font-size:11px;}
.mhma-scroll{max-height:560px;overflow-y:auto;}
.mhma-btn{border:1px solid #5b3f8c;background:#5b3f8c;color:#fff;border-radius:3px;padding:3px 10px;cursor:pointer;font-size:11px;margin-right:6px;}
.mhma-btn[disabled]{opacity:.5;cursor:default;}
`;

  function start() {
    if (window.mhMarketAdvisor || !window.hg || !window.user || !hg.utils || !hg.utils.UserInventory) return;
    const state = {
      list: [], byId: new Map(), tradeable: new Set(), sbGold: null, listAt: null, listError: false,
      leech: {}, holdings: null, typeToId: {}, view: store.load('view') || 'flips',
      overrides: store.load('leech') || {}, lastChest: store.load('lastChest') || null, watch: [], scanAt: null,
      movers: {}, spreadHistory: store.load('spreadHistory') || {}, dailyAvg: {},
    };
    const mh = makeMarkethunt({
      fetchJson: (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); }),
      storage: store,
      now: () => Date.now(),
    });
    const queue = makeBookQueue({
      fetchBook: gameBook,
      now: () => Date.now(),
      busy: () => !!(window.mhSkyport && typeof window.mhSkyport.busy === 'function' && window.mhSkyport.busy()),
      hidden: () => document.hidden,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      storage: store,
      skipIf: (id) => {
        const b = queue.get(id);
        if (b && Date.now() - b.at < 300000) return true;
        return false;
      },
      autoHot: (books) => {
        const hot = flips().slice(0, 10).map((r) => r.id);
        return hot.length >= 3 ? hot : null;
      },
    });
    const books = (ids) => {
      const out = {};
      for (const id of ids) { const b = queue.get(id); if (b) out[id] = b.book; }
      return out;
    };
    const flips = () => rankFlips(state.watch, books(state.watch), state.list);
    const BEST = 15;   // Rescan best: the top flips of the last read, under a minute
    const name = (id) => { const it = state.byId.get(id); return it ? it.item_info.name : `Item ${id}`; };
    const price = (id) => { const it = state.byId.get(id); return it && it.latest_market_data ? it.latest_market_data.price : null; };

    async function loadMarket() {
      try {
        const r = await mh.items();
        state.list = r.list;
        state.listAt = Date.now() - r.age;
        state.listError = false;
        state.byId = new Map(r.list.map((it) => [it.item_info.item_id, it]));
        state.tradeable = new Set(r.list.filter((it) => it.item_info.currently_tradeable).map((it) => it.item_info.item_id));
        state.sbGold = mh.sbGold(r.list);
        try { state.movers = await mh.movers(); } catch (e) { /* keep old movers */ }
        state.watch = watchlist(r.list, 65, state.movers, state.spreadHistory);
      } catch (e) {
        state.listError = true;
      }
      for (const c of CHESTS) {
        try { state.leech[c.key] = await mh.leech(c.leechItemId); } catch (e) { /* keeps the last one */ }
      }
      render();
    }

    // The tab, its badge and the panel.
    const css = document.createElement('style');
    css.textContent = CSS;
    document.head.appendChild(css);

    const header = () => document.querySelector('.marketplaceView-header-tabHeaderContainer');
    const content = () => document.querySelector('.marketplaceContentContainer');
    const tab = () => document.querySelector('.mhma-tab');
    const panel = () => document.querySelector('.mhma-panel');
    const isOpen = () => !!(panel() && content() && content().classList.contains('mhma-on'));

    function close() {
      const c = content();
      if (c) c.classList.remove('mhma-on');
      if (panel()) panel().remove();
      if (tab()) tab().classList.remove('active');
    }
    function open() {
      const h = header();
      const c = content();
      if (!h || !c) return;
      h.querySelectorAll('.marketplaceView-header-tabHeader').forEach((a) => a.classList.remove('active'));
      tab().classList.add('active');
      if (!panel()) {
        const p = document.createElement('div');
        p.className = 'mhma-panel marketplaceView-width';
        c.appendChild(p);
      }
      c.classList.add('mhma-on');
      if (state.view === 'sell') refreshHoldings();
      render();
    }
    function inject() {
      const h = header();
      if (!h || h.querySelector('.mhma-tab')) return;
      const a = document.createElement('a');
      a.href = '#';
      a.className = 'marketplaceView-header-tabHeader mhma-tab';
      a.innerHTML = 'Advisor<span class="mhma-badge" hidden></span>';
      a.title = 'Market Advisor: chest loot, aura costs and flips (read only)';
      a.addEventListener('click', (e) => { e.preventDefault(); open(); });
      h.appendChild(a);
      h.addEventListener('click', (e) => { if (e.target.closest('.marketplaceView-header-tabHeader') && !e.target.closest('.mhma-tab')) close(); }, true);
      badge();
    }
    function badge() {
      const b = tab() && tab().querySelector('.mhma-badge');
      if (!b) return;
      const n = flips().length;
      b.hidden = !n;
      b.textContent = String(n);
    }
    new MutationObserver(() => {
      inject();
      if (tab() && tab().classList.contains('active') && !isOpen()) close();
    }).observe(document.body, { childList: true, subtree: true });

    function showItem(id) {
      close();
      hg.views.MarketplaceView.showItem(id, 'view');
    }

    async function refreshHoldings() {
      try {
        const r = await readHoldings();
        state.holdings = r.holdings;
        state.typeToId = r.typeToId;
        const est = Object.entries(r.holdings).filter(([id]) => state.tradeable.has(Number(id)))
          .map(([id, q]) => [Number(id), q * (price(Number(id)) || 0)]).sort((a, b) => b[1] - a[1]).slice(0, 30).map((x) => x[0]);
        const chest = state.lastChest ? Object.keys(state.lastChest.gains).map(Number) : [];
        queue.want([...chest, ...est], { urgent: true });
      } catch (e) { /* shown as "could not read your inventory" */ }
      render();
    }

    // Views.
    function itemCell(id) {
      return `<a class="mhma-item" data-item="${id}">${esc(name(id))}</a>`;
    }
    function flipsView() {
      const rows = flips();
      const sc = queue.scan();
      const n = state.watch.length;
      const best = rows.slice(0, BEST).length;
      const bar = sc
        ? `<button class="mhma-btn" data-stop="1">Stop</button> ${sc.hotLoop ? `Refreshing top ${sc.total}` : `Scanning`}: read ${sc.done} of ${sc.total}.`
        : `<button class="mhma-btn" data-scan="all"${n ? '' : ' disabled'}>Scan ${n} items</button>${best ? `<button class="mhma-btn" data-scan="best">Rescan best ${best}</button>` : ''} ${state.scanAt ? `Last read ${ago(Date.now() - state.scanAt)}.` : `Reads ${n} items in pairs with jitter (about ${Math.ceil(n * 1.5 / 60)} min), then rescans the best.`}`;
      let h = `<div class="mhma-note">${bar}</div><div class="mhma-note">Place a buy order 1 gold above the best one, then sell 1 gold under the best sell order. Profit is after the 10% tariff.</div>`;
      if (!rows.length) return `${h}<div class="mhma-dim">${sc ? 'Flips show up here as items are read.' : state.scanAt ? 'Nothing passed the filters (5% and 1,000 gold profit, flow >= 3/day).' : n ? 'Press Scan to look for flips.' : 'Loading prices...'}</div>`;
      h += '<div class="mhma-scroll"><table><tr><th>Item</th><th>Buy at</th><th>Sell at</th><th>Profit</th><th>%</th>'
        + '<th title="Items a day that trade through the slower side">Flow</th>'
        + '<th title="Expected profit per day (profit x flow x share from queue depth)">Gold/day</th>'
        + '<th title="Gold/day per 10K invested: higher = better capital efficiency">per 10K</th>'
        + '<th title="Estimated hours until your order fills">~Fill</th>'
        + '<th title="Items queued in buy / sell orders">Depth</th></tr>';
      const topDay = rows.length ? rows[0].perDay : 1;
      for (const r of rows) {
        const b = queue.get(r.id);
        const cap = Math.round((r.buy + 1) * Math.max(1, Math.round(r.flow * r.share / 100)));
        const fillStr = r.fillHours == null ? '-' : r.fillHours < 1 ? '<1h' : r.fillHours < 48 ? `${Math.round(r.fillHours)}h` : `${round2(r.fillHours / 24)}d`;
        const fillClass = r.fillHours != null && r.fillHours > 72 ? ' class="mhma-dim"' : '';
        const dayClass = r.perDay >= topDay * 0.5 ? 'mhma-good' : r.perDay >= topDay * 0.1 ? '' : 'mhma-dim';
        h += `<tr title="Read ${ago(Date.now() - b.at)}. Volume: ${num(r.volume)}/day, fill ${Math.round(r.fill * 100)}%, share ${r.share}%."><td>${itemCell(r.id)}</td><td>${num(r.buy + 1)}</td><td>${num(r.sell - 1)}</td><td>${num(r.profit)}</td><td>${r.pct}%</td><td>${num(r.flow)}</td><td class="${dayClass}" title="Ties up about ${short(cap)} gold, share ${r.share}%">${short(r.perDay)}</td><td>${short(r.per10k)}</td><td${fillClass}>${fillStr}</td><td>${short(r.buyQty)} / ${short(r.sellQty)}</td></tr>`;
      }
      return `${h}</table></div><div class="mhma-note">Gold/day = profit x flow x share (share from queue depth: thinner book = bigger slice). Fill time assumes your order sits at the best price. Per 10K helps compare items at different price levels. Prices move: start with a small order.</div>`;
    }
    function sellTable(holdings) {
      const rows = sellRows(holdings, books(Object.keys(holdings).map(Number)), state.tradeable)
        .map((r) => ({ ...r, est: r.total == null && price(r.id) ? r.qty * receive(price(r.id)) : null }))
        .sort((a, b) => (b.total != null ? b.total : b.est || 0) - (a.total != null ? a.total : a.est || 0));
      if (!rows.length) return { html: '<div class="mhma-dim">Nothing tradable.</div>', gold: 0 };
      let gold = 0;
      let h = '<table><tr><th>Item</th><th>Have</th><th>List at</th><th>You get each</th><th title="Selling straight into the best buy order, after tariff">Sell now each</th><th>Total</th></tr>';
      for (const r of rows) {
        const total = r.total != null ? r.total : r.est;
        gold += total || 0;
        const now = r.nowReceive == null ? '-' : `<span class="${r.sellNow ? 'mhma-good' : ''}" title="${r.sellNow ? 'Within 3% of listing: selling now is fine' : ''}">${num(r.nowReceive)}</span>`;
        h += `<tr><td>${itemCell(r.id)}</td><td>${num(r.qty)}</td><td>${num(r.list)}</td><td>${num(r.listReceive)}</td><td>${now}</td><td>${r.total == null ? `<span class="mhma-dim" title="Markethunt daily price, live book not read yet">~${short(total)}</span>` : short(total)}</td></tr>`;
      }
      return { html: `${h}</table>`, gold };
    }
    function sellView() {
      if (!state.holdings) return '<div class="mhma-dim">Reading your inventory...</div>';
      let h = '<div class="mhma-note">List 1 gold under the best sell order; buyers pay the 10% tariff on top, you get the rest. Live prices fill in as each item is read (3 s each).</div>';
      const c = state.lastChest;
      if (c) {
        const t = sellTable(c.gains);
        h += `<div class="mhma-h">From the last chest: ${esc(c.name)} (${ago(Date.now() - c.at)})</div>${t.html}<div class="mhma-note">About ${short(t.gold)} gold${state.sbGold ? ` (${round2(t.gold / state.sbGold)} SB)` : ''} plus the chest's gold.</div>`;
      }
      const all = sellTable(state.holdings);
      h += `<div class="mhma-h">Everything you hold that sells</div><div class="mhma-note">Total about ${short(all.gold)} gold${state.sbGold ? ` (${round2(all.gold / state.sbGold)} SB)` : ''}.</div><div class="mhma-scroll">${all.html}</div>`;
      return h;
    }
    function aurasView() {
      if (!state.list.length || !state.sbGold) return `<div class="mhma-dim">${state.listError ? 'Markethunt prices are unavailable right now, try again later.' : 'Loading prices...'}</div>`;
      const prices = {};
      for (const c of CHESTS) for (const e of [...c.items, ...c.slots.flatMap((s) => s.from)]) {
        if (e.id == null || prices[e.id]) continue;
        const b = queue.get(e.id);
        prices[e.id] = b && b.book.sell ? b.book.sell : price(e.id);
      }
      let h = '<div class="mhma-note">Leech a rare map, sell the chest\'s tradable loot (after tariff, gold at the SB price), and this is what the aura really costs. Leech prices from Discord OTC via Markethunt; type your own to override.</div>';
      h += '<table><tr><th>Rare chest</th><th>Auras</th><th>Leech SB</th><th>Chest sells for</th><th>Net per map</th><th>Per aura day</th></tr>';
      let perDay = 0;
      const missing = [];
      for (const c of CHESTS) {
        const v = chestValue(c, prices, state.sbGold);
        missing.push(...v.missing);
        const otc = state.leech[c.key] ? state.leech[c.key].sb : null;
        const leech = state.overrides[c.key] != null ? state.overrides[c.key] : otc;
        const cost = leech == null ? null : auraCost(leech, v.sb, c.days);
        if (cost) perDay += cost.perDay;
        h += `<tr><td>${esc(c.name)}</td><td>${esc(c.auras)}, ${c.days} days</td><td><input class="mhma-leech" data-chest="${c.key}" value="${leech == null ? '' : esc(leech)}" title="${otc == null ? 'No OTC price' : `OTC latest ${esc(otc)} SB`}">${state.overrides[c.key] != null ? ` <a class="mhma-item" data-reset="${c.key}" title="Back to the OTC price">reset</a>` : ''}</td><td>${num(v.sb)} SB</td><td class="${cost && cost.perMap > 0 ? 'mhma-bad' : 'mhma-good'}">${cost ? `${num(cost.perMap)} SB` : '-'}</td><td>${cost ? `${cost.perDay} SB` : '-'}</td></tr>`;
      }
      h += `<tr><td colspan="5"><b>Both auras, all the time</b></td><td><b>${round2(perDay)} SB/day</b></td></tr></table>`;
      h += `<div class="mhma-note">1 SB = ${num(state.sbGold)} gold. Random items count as the average of their list. Untradable items count 0.${missing.length ? ` No price yet for: ${[...new Set(missing)].map((id) => esc(name(id))).join(', ')}.` : ''}</div>`;
      return h;
    }

    let pending = false;
    function render() {
      badge();
      if (!isOpen() || pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const p = panel();
        if (!p) return;
        if (p.contains(document.activeElement) && document.activeElement.matches('input')) return;   // typing a leech price
        const views = [['flips', 'Flips'], ['sell', 'Sell'], ['auras', 'Auras']];
        const q = queue.status();
        const age = [state.listError ? `Markethunt unreachable${state.listAt != null ? `, prices ${ago(Date.now() - state.listAt)}` : ''}` : state.listAt != null ? `Prices ${ago(Date.now() - state.listAt)}` : '',
          q.failing ? `Live reads failing${q.lastOk ? `, last ${ago(Date.now() - q.lastOk)}` : ''}` : ''].filter(Boolean).join(' · ');
        const body = state.view === 'sell' ? sellView() : state.view === 'auras' ? aurasView() : flipsView();
        const sc = p.querySelector('.mhma-scroll');
        const top = sc ? sc.scrollTop : 0;
        p.innerHTML = `<div class="mhma-views">${views.map(([k, l]) => `<button data-view="${k}" class="${state.view === k ? 'on' : ''}">${l}</button>`).join('')}<span class="mhma-status">${esc(age)} · read only</span></div>${body}`;
        const sc2 = p.querySelector('.mhma-scroll');
        if (sc2 && top) sc2.scrollTop = top;
      });
    }
    document.addEventListener('click', (e) => {
      const p = panel();
      if (!p || !p.contains(e.target)) return;
      const v = e.target.closest('[data-view]');
      if (v) { state.view = v.dataset.view; store.save('view', state.view); if (state.view === 'sell') refreshHoldings(); render(); return; }
      const scanBtn = e.target.closest('[data-scan]');
      if (scanBtn) {
        const ids = scanBtn.dataset.scan === 'best' ? flips().slice(0, BEST).map((r) => r.id) : state.watch;
        state.scanAt = Date.now();
        if (scanBtn.dataset.scan !== 'best' && ids.length > 10) {
          gameHistory(ids).then((avg) => {
            state.dailyAvg = avg;
            const prioritized = ids.slice().sort((a, b) => {
              const ba = queue.get(a), bb = queue.get(b);
              const midA = ba && ba.book.buy != null && ba.book.sell != null ? (ba.book.buy + ba.book.sell) / 2 : null;
              const midB = bb && bb.book.buy != null && bb.book.sell != null ? (bb.book.buy + bb.book.sell) / 2 : null;
              const divA = midA && avg[a] ? Math.abs(avg[a] - midA) / midA : 0;
              const divB = midB && avg[b] ? Math.abs(avg[b] - midB) / midB : 0;
              return divB - divA;
            });
            queue.want(prioritized, { force: true });
          }).catch(() => queue.want(ids, { force: true }));
        } else {
          queue.want(ids, { force: scanBtn.dataset.scan !== 'best' });
        }
        render();
        return;
      }
      if (e.target.closest('[data-stop]')) { queue.cancel(); render(); return; }
      const r = e.target.closest('[data-reset]');
      if (r) { delete state.overrides[r.dataset.reset]; store.save('leech', state.overrides); render(); return; }
      const it = e.target.closest('[data-item]');
      if (it) showItem(Number(it.dataset.item));
    });
    document.addEventListener('change', (e) => {
      const i = e.target.closest('.mhma-leech');
      if (!i) return;
      const n = Number(String(i.value).replace(/[^\d.]/g, ''));
      if (i.value.trim() === '' || !n) delete state.overrides[i.dataset.chest];
      else state.overrides[i.dataset.chest] = n;
      store.save('leech', state.overrides);
      i.blur();
      render();
    });

    // A chest opened anywhere in the game: keep what it gave for the Sell view.
    if (window.jQuery) {
      jQuery(document).ajaxComplete(async (e, xhr, opt) => {
        if (!/useconvertible\.php/i.test((opt && opt.url) || '')) return;
        const open = xhr && xhr.responseJSON && xhr.responseJSON.convertible_open;
        if (!open) return;
        try {
          const r = await readHoldings();   // after the open: new item types are in the inventory now
          state.typeToId = r.typeToId;
          state.holdings = r.holdings;
          const gains = chestGains(open, state.typeToId);
          if (!Object.keys(gains).length) return;
          state.lastChest = { name: open.name || 'Chest', at: Date.now(), gains };
          store.save('lastChest', state.lastChest);
          queue.want(Object.keys(gains).map(Number), { urgent: true });
          render();
        } catch (err) { /* the Sell view still lists everything held */ }
      });
    }

    queue.onUpdate((id) => {
      const b = queue.get(id);
      if (b && b.book) {
        const f = flipProfit(b.book);
        const h = state.spreadHistory[id] || { hits: 0, scans: 0 };
        h.scans++;
        if (f && f.pct >= 5 && f.profit >= 1000) h.hits++;
        state.spreadHistory[id] = h;
        if (h.scans % 10 === 0) store.save('spreadHistory', state.spreadHistory);
      }
      render();
    });
    window.mhMarketAdvisor = {
      status: () => ({ scan: queue.scan(), watch: state.watch.length, read: state.watch.filter((id) => queue.get(id)).length, flips: flips().length, listAt: state.listAt, listError: state.listError, movers: Object.keys(state.movers).length, spreadTracked: Object.keys(state.spreadHistory).length }),
    };
    inject();
    loadMarket().then(() => queue.start());
    setInterval(loadMarket, 600000);   // Markethunt itself is refetched at most hourly
    setInterval(render, 30000);
  }

  // #endregion ui

  function waitReady(fn, timeout = 30000, interval = 500) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      (function poll() { if (fn()) return resolve(true); if (Date.now() - t0 > timeout) return resolve(false); setTimeout(poll, interval); })();
    });
  }

  waitReady(() => window.user && window.hg && hg.utils && hg.utils.UserInventory && document.body).then((ok) => {
    if (ok) start();
  });
})();
