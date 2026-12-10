// ==UserScript==
// @name         MouseHunt Cerulean Skyport Autopilot (Kane)
// @namespace    https://greasyfork.org/en/users/979741
// @version      1.0.6
// @description  Runs Cerulean Skyport for you: launches airship shipments, swaps bait, crafts Sky Pirate Swiss and Aurora Bocconcini, picks your weapon, base and luck charms, and starts raids. Starts paused so you can check its plan first. Pairs with MouseHunt Auto Horn & KR Solver (Kane).
// @author       Kane
// @license      MIT
// @match        https://www.mousehuntgame.com/*
// @match        https://mousehuntgame.com/*
// @icon         https://www.mousehuntgame.com/favicon.ico
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 * Selectors and data fields below were verified against the live game (Oct 2026):
 *   - user.quests.QuestCeruleanSkyport: is_shipping, is_intercepting, current_shipment ([] when docked,
 *     else { type, hunts_remaining, location, ... }), shipments[] { type, cost[], can_ship }, items{}.
 *   - hg.utils.TrapControl.armItem(itemType, 'bait') / disarmBait() return the chain; go(success, error).
 *   - HUD: .headsUpDisplayCeruleanSkyportView with child views ceruleanSkyportPrepView (docked),
 *     ceruleanSkyportShippingView (in flight) and the raid view (intercepting).
 *   - Shipment dialog: #overlayPopup.ceruleanSkyportShipmentChoiceDialogPopup. Its handlers read e.target,
 *     so we click the exact card / bait container elements, never their children.
 *   - Craft dialog: in-HUD .upsellItemActionView.sky_pirate_cheese; the quantity input is the craft count.
 */

(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Constants
   * ------------------------------------------------------------------ */
  const SCRIPT = 'Skyport Autopilot';
  const STORE_KEY = 'mhCeruleanSkyport.config.v1';
  const PANEL_ID = 'mhcs-panel';

  const MIN_SWISS = 30;              // pre-flight Sky Pirate Swiss requirement
  const INTEL_CAP = 50;              // skip any shipment whose location's raid intel is already >= this (raid cost)
  const COOLDOWN_MS = 4000;          // debounce between actions
  const QUICK_COOLDOWN_MS = 1000;    // after trap changes and raid start (they wait for the game's reply)
  const PENDING_MAX_MS = 20000;      // longest a chain of steps holds the horn
  const QUICK_KINDS = new Set(['weapon', 'base', 'luck', 'bait', 'fuel', 'raid', 'raidStart']);
  const HEARTBEAT_MS = 6000;         // periodic re-evaluation
  const FAIL_BACKOFF_MS = 60000;     // pause an action type after it fails
  const CRAFT_STALE_MS = 5 * 60000;  // don't re-craft while inventory looks unchanged
  const RAID_MIN_BOCCONCINI = 25;    // only start a raid with at least this much Bocconcini (raid = 25 hunts)
  const CHARM_MIN_QTY = 300;         // default for cfg.charmMinQty
  const BOCC_SPICE_PER_CRAFT = 8;    // Bocconcini: 8 Spice + 1 Essence -> 2, or 8 Spice + 5,000 Gold -> 1
  const BOCC_GOLD_PER_CRAFT = 5000;
  const LOG_MAX = 20;                // log lines kept
  const LOG_KEY = 'mhCeruleanSkyport.log.v1';   // kept across page refreshes
  const FALLBACK_LUCK = 100;         // luck target when minluck can't be worked out
  // Chrome Base farm: the Chrome Base rolls an armed Chrome Charm up into the next tier (Super, Extreme, Ultimate).
  const CHROME = { base: 'Chrome Base', baseType: 'cerulean_chrome_base', charm: 'Chrome Charm', charmType: 'chrome_trinket' };
  const CHROME_CHARMS = /^(Super |Extreme |Ultimate )?Chrome Charm$/;

  // Mouse power and effectiveness (% per power type, POWER_TYPES order) for Cerulean Skyport and its raid
  // locations. Copied from the "MH - Minluck & CRE tool" data (Chromatical, tsitu, selianth's minluck
  // spreadsheet and contributors). Re-copy from that tool if MouseHunt rebalances these mice.
  const POWER_TYPES = ['Arcane', 'Draconic', 'Forgotten', 'Hydro', 'Physical', 'Shadow', 'Tactical', 'Law', 'Rift'];
  const MICE = {
    "Port Pillager": [6700, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Amateur Knife Juggler": [6000, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Treacherous Dock Lurker": [5000, [0, 0, 0, 0, 0, 0, 0, 400, 0]],
    "Stubby Scrap Scavenger": [8500, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Sly Skulking Scrapper": [7500, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Hefty Hulking Hauler": [9000, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Quarrelsome Quartermaster": [6000, [0, 0, 0, 0, 0, 0, 0, 250, 0]],
    "Cluttergrin the Commodore of Curiosities": [20000, [0, 0, 0, 0, 0, 0, 0, 250, 0]],
    "Careless Canister Rider": [9500, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Covetous Canister Thief": [8500, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Colossal Canister Collector": [10000, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Slipstream the Virtuoso of Vapours": [25000, [0, 0, 0, 0, 0, 0, 0, 300, 0]],
    "Swift Stone Snatcher": [10500, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Greedy Stone Grappler": [9500, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Boulder and Pebble": [11000, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Craggerclaw the Magnate of Minerals": [27500, [0, 0, 0, 0, 0, 0, 0, 250, 0]],
    "Arrogant Aurora Connoisseur": [12500, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Acrobatic Aurora Bandit": [10500, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Audacious Aurora Embezzler": [13000, [0, 0, 0, 0, 0, 0, 0, 100, 0]],
    "Shimmerdread the Sovereign of Spice": [32000, [0, 0, 0, 0, 0, 0, 0, 250, 0]],
    "Alchemist": [1930, [0, 0, 0, 175, 100, 0, 100, 0, 0]],
    "Scout": [1750, [0, 0, 0, 175, 100, 0, 100, 0, 0]],
    "Healer": [3650, [0, 0, 0, 100, 175, 0, 100, 0, 0]],
    "Trailblazer": [2500, [0, 0, 0, 100, 175, 0, 100, 0, 0]],
    "Caretaker": [1600, [0, 0, 0, 100, 100, 0, 175, 0, 0]],
    "Narrator": [1330, [0, 0, 0, 100, 100, 0, 175, 0, 0]],
    "Taleweaver": [1600, [0, 0, 0, 175, 100, 0, 100, 0, 0]],
    "Wordsmith": [3000, [0, 0, 0, 100, 175, 0, 100, 0, 0]],
    "Pathfinder": [1500, [0, 0, 0, 100, 100, 0, 175, 0, 0]],
    "Desert Archer": [4398, [0, 0, 0, 75, 100, 0, 75, 0, 0]],
    "Desert Soldier": [4900, [0, 0, 0, 75, 100, 0, 75, 0, 0]],
    "Vanguard": [4100, [0, 0, 0, 75, 100, 0, 75, 0, 0]],
    "Flame Archer": [5200, [0, 0, 0, 75, 100, 0, 75, 0, 0]],
    "Flame Warrior": [5700, [0, 0, 0, 75, 100, 0, 75, 0, 0]],
    "Sentinel": [4800, [0, 0, 0, 75, 100, 0, 75, 0, 0]],
    "Crimson Ranger": [5999, [0, 0, 0, 75, 100, 0, 75, 0, 0]],
    "Crimson Titan": [6799, [0, 0, 0, 75, 100, 0, 75, 0, 0]],
    "Crimson Watch": [5600, [0, 0, 0, 75, 100, 0, 75, 0, 0]],
    "Shroom": [7000, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Calalilly": [6000, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Camoflower": [9000, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Strawberry Hotcakes": [4500, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Bark": [5000, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Thistle": [4000, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Fungal Spore": [11499, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Twisted Lilly": [9499, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Camofusion": [14500, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Twisted Hotcakes": [7501, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Barkshell": [8000, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Thorn": [6000, [0, 0, 0, 100, 0, 0, 0, 0, 0]],
    "Meteorite Snacker": [1325, [50, 0, 0, 0, 0, 50, 0, 200, 0]],
    "Mining Materials Manager": [1650, [50, 0, 0, 0, 0, 50, 0, 200, 0]],
    "Hardworking Hauler": [1400, [50, 0, 0, 0, 0, 50, 0, 200, 0]],
    "Meteorite Miner": [2550, [50, 0, 0, 0, 0, 50, 0, 200, 0]],
    "Mischievous Meteorite Miner": [1950, [50, 0, 0, 0, 0, 50, 0, 200, 0]],
    "Night Shift Materials Manager": [5500, [100, 0, 0, 0, 0, 150, 0, 0, 0]],
    "Werehauler": [5500, [100, 0, 0, 0, 0, 150, 0, 0, 0]],
    "Wealthy Werewarrior": [6142.5, [100, 0, 0, 0, 0, 150, 0, 0, 0]],
    "Mischievous Wereminer": [6825, [100, 0, 0, 0, 0, 150, 0, 0, 0]],
    "Alpha Weremouse": [6825, [100, 0, 0, 0, 0, 150, 0, 0, 0]],
    "Reveling Lycanthrope": [7637.5, [100, 0, 0, 0, 0, 150, 0, 0, 0]],
    "Wereminer": [9425, [100, 0, 0, 0, 0, 150, 0, 0, 0]],
    "Fuzzy Drake": [3175, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Cork Defender": [4550, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Burly Bruiser": [6300, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Steam Sailor": [5365, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Warming Wyvern": [7350, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Mild Spicekin": [5725, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Smoldersnap": [7820, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Sizzle Pup": [5725, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Corky the Collector": [2595, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Horned Cork Hoarder": [8565, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Vaporior": [10000, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Ignatia": [9400, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Cinderstorm": [9410, [0, 100, 0, 0, 0, 0, 0, 0, 0]],
    "Summoning Scholar": [7900, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Sanguinarian": [13601, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Mystic Guardian": [40602, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "RR-8": [7900, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Ash Golem": [13601, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Tech Golem": [40602, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Drudge": [7900, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Masked Pikeman": [13601, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Solemn Soldier": [40602, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Ethereal Guardian": [10851, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Exo-Tech": [10851, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Battle Cleric": [10851, [100, 0, 300, 0, 0, 0, 0, 0, 0]],
    "Nightshade Maiden": [1600, [100, 100, 0, 0, 0, 100, 0, 0, 0]],
    "Spore Salesman": [2200, [100, 100, 0, 0, 0, 100, 0, 0, 0]],
    "Nightshade Flower Girl": [2800, [100, 100, 0, 0, 0, 100, 0, 0, 0]],
    "Breeze Borrower": [3500, [100, 100, 0, 0, 0, 100, 0, 0, 0]],
    "Windy Farmer": [2400, [100, 100, 0, 0, 0, 100, 0, 0, 0]],
    "Cloud Collector": [2400, [100, 100, 0, 0, 0, 100, 0, 0, 0]],
    "Rainwater Purifier": [3500, [100, 100, 0, 0, 0, 100, 0, 0, 0]],
    "Homeopathic Apothecary": [1300, [100, 100, 0, 0, 0, 100, 0, 0, 0]],
    "Wind Watcher": [4100, [150, 50, 0, 0, 0, 100, 0, 0, 0]],
    "Charming Chimer": [5100, [150, 50, 0, 0, 0, 100, 0, 0, 0]],
    "Fluttering Flutist": [8000, [150, 50, 0, 0, 0, 100, 0, 0, 0]],
    "Cycloness": [10800, [150, 50, 0, 0, 0, 100, 0, 0, 0]],
    "Wind Warrior": [21200, [150, 50, 0, 0, 0, 100, 0, 0, 0]],
    "Suave Pirate": [18510, [100, 100, 100, 100, 100, 100, 100, 100, 0]],
    "Cutthroat Pirate": [24375, [100, 100, 100, 100, 100, 100, 100, 100, 0]],
    "Cutthroat Cannoneer": [32604, [100, 100, 100, 100, 100, 100, 100, 100, 0]],
    "Scarlet Revenger": [114000, [300, 300, 300, 300, 300, 300, 300, 300, 0]],
    "Mairitime Pirate": [137485, [300, 300, 300, 300, 300, 300, 300, 300, 0]],
    "Hans Cheesetian Squeakersen": [8000, [0, 0, 100, 0, 0, 0, 0, 0, 0]],
    "Brothers Grimmaus": [9000, [0, 0, 100, 0, 0, 0, 0, 0, 0]],
    "Madame d'Ormouse": [8500, [0, 0, 100, 0, 0, 0, 0, 0, 0]],
    "Humphrey Dumphrey": [9500, [0, 0, 100, 0, 0, 0, 0, 0, 0]],
    "Little Bo Squeak": [10000, [0, 0, 100, 0, 0, 0, 0, 0, 0]],
    "Little Miss Fluffet": [9000, [0, 0, 100, 0, 0, 0, 0, 0, 0]],
    "Princess and the Olive": [9800, [0, 0, 100, 0, 0, 0, 0, 0, 0]],
    "Pinkielina": [11000, [0, 0, 100, 0, 0, 0, 0, 0, 0]],
    "Fibbocchio": [12000, [0, 0, 100, 0, 0, 0, 0, 0, 0]],
    "Captain Crook": [38500, [250, 250, 250, 250, 250, 250, 250, 250, 0]],
  };

  const ITEMS = {
    debris: 'dirigible_debris_stat_item',
    gas: 'atmospherium_gas_stat_item',
    cloudstone: 'unrefined_cloudstone_stat_item',
    ingot: 'cerulean_chrome_ingot_stat_item',
    spice: 'aurora_spice_stat_item',
    swiss: 'sky_pirate_cheese',
    curd: 'sky_pirate_cheese_curd_crafting_item',
    essence: 'magic_essence_craft_item',
    gouda: 'gouda_cheese',
    superbrie: 'super_brie_cheese',
    bocconcini: 'aurora_bocconcini_cheese',
    romano: 'sky_raider_romano_cheese',
    cannonball: 'raidbuster_cannonball_stat_item',
  };

  const IMG = 'https://www.mousehuntgame.com/images/items/';
  const RESOURCE_GROUPS = [
    ['Shipments', [
      ['debris', 'Debris', 'stats/large/2da4fbd553a07360972f89c4c80bd948.png'],
      ['gas', 'Gas', 'stats/large/fda69ba755cf84f99cd5136791377d88.png'],
      ['cloudstone', 'Cloudstone', 'stats/large/2bbc32752360ae74758c04fa0a618dc0.png'],
      ['ingot', 'Ingot', 'stats/large/4e676496af3a55f7da207a1f6a52d633.png'],
      ['cannonball', 'Cannonball', 'stats/830132ee1e485b530d50f2632191ecb8.gif'],
    ]],
    ['Cheese', [
      ['swiss', 'Swiss', 'bait/980f6d461473de11fb9595555417a896.jpg'],
      ['bocconcini', 'Bocconcini', 'bait/000c8867d69ba7e2ee0fc781b6945615.jpg'],
      ['romano', 'Romano', 'bait/f1721874903c83aebf073f65419c782a.gif'],
      ['gouda', 'Gouda', 'bait/e27d9a7cae531047358a6eccbd729406.jpg'],
      ['superbrie', 'SUPER|brie+', 'bait/ec38729241e103fe744a9ed03409fbd6.jpg'],
    ]],
    ['Crafting · Base', [
      ['curd', 'Curd', 'crafting_items/large/2ffb98531ba5146c1480e1f5939b4578.png'],
      ['spice', 'Spice', 'stats/large/c5bb867c74f9612203085727dea90a23.png'],
      ['essence', 'Essence', 'crafting_items/large/1a5559b59d141e76dec3fe4b8780e5e3.png'],
      ['toothlet', 'Toothlets', 'stats/dacc5e72286eb1d735cd00e38997512a.gif'],
    ]],
  ];

  const BAITS = {
    swiss: { type: 'sky_pirate_cheese', label: 'Sky Pirate Swiss', re: /sky\s*pirate\s*swiss/i },
    bocconcini: { type: 'aurora_bocconcini_cheese', label: 'Aurora Bocconcini', re: /bocconcini/i },
    romano: { type: 'sky_raider_romano_cheese', label: 'Sky Raider Romano', re: /romano/i },
    gouda: { type: 'gouda_cheese', label: 'Gouda', re: /^gouda/i },
    superbrie: { type: 'super_brie_cheese', label: 'SUPER|brie+', re: /^super\|brie\+/i },
  };

  // Priority order: Spice > Cloudstone > Gas. `cost` is a fallback; live cost from quest data wins.
  const SHIPMENTS = [
    { type: 'spice_shipment', label: 'Aurora Spice Shipment', costKey: 'cloudstone', cost: 40, reserveKey: 'minCloudstone' },
    { type: 'cloudstone_shipment', label: 'Unrefined Cloudstone Shipment', costKey: 'gas', cost: 30, reserveKey: 'minGas' },
    { type: 'gas_shipment', label: 'Atmospherium Gas Shipment', costKey: 'debris', cost: 20, reserveKey: 'minDebris' },
  ];

  // Map mode: which Skyport mice each stage + cheese attracts (no charm), from MHCT attraction rates (MHI's
  // cache). Attraction, not catch rate. Stage 'raid' means any raid location.
  const DOCK_MICE = ['Port Pillager', 'Amateur Knife Juggler', 'Treacherous Dock Lurker'];
  const SCRAP_MICE = ['Stubby Scrap Scavenger', 'Sly Skulking Scrapper', 'Hefty Hulking Hauler'];
  const CANISTER_MICE = ['Careless Canister Rider', 'Covetous Canister Thief', 'Colossal Canister Collector'];
  const STONE_MICE = ['Swift Stone Snatcher', 'Greedy Stone Grappler', 'Boulder and Pebble'];
  const AURORA_MICE = ['Acrobatic Aurora Bandit', 'Arrogant Aurora Connoisseur', 'Audacious Aurora Embezzler'];
  const QUARTERMASTER = 'Quarrelsome Quartermaster';
  // Who each cheese attracts at each stage (MHCT, all time): the dock mice come to standard cheese at every
  // stage, the Quartermaster to Romano at every stage (docked 15%, shipments 20%). Map mode uses the thrifty
  // pairs only (mapPlan).
  const MAP_ATTRACT = {
    docked: { gouda: DOCK_MICE, superbrie: DOCK_MICE, swiss: SCRAP_MICE, romano: [...SCRAP_MICE, QUARTERMASTER],
      bocconcini: ['Cluttergrin the Commodore of Curiosities'] },
    gas_shipment: { swiss: CANISTER_MICE, romano: [...CANISTER_MICE, QUARTERMASTER],
      bocconcini: ['Slipstream the Virtuoso of Vapours'], gouda: DOCK_MICE, superbrie: DOCK_MICE },
    cloudstone_shipment: { swiss: STONE_MICE, romano: [...STONE_MICE, QUARTERMASTER],
      bocconcini: ['Craggerclaw the Magnate of Minerals'], gouda: DOCK_MICE, superbrie: DOCK_MICE },
    spice_shipment: { swiss: AURORA_MICE, romano: [...AURORA_MICE, QUARTERMASTER],
      bocconcini: ['Shimmerdread the Sovereign of Spice'], gouda: DOCK_MICE, superbrie: DOCK_MICE },
    raid: { bocconcini: ['Captain Crook'] },
  };
  // Bosses attracted only by Bocconcini at their stage; map targets that get the minluck weapon pick.
  const SKY_COMMANDERS = ['Cluttergrin the Commodore of Curiosities', 'Slipstream the Virtuoso of Vapours',
    'Craggerclaw the Magnate of Minerals', 'Shimmerdread the Sovereign of Spice'];
  // Leave-last suggestion order: Bocconcini bosses off the Spice route (never attracted by the default bait
  // settings; Gas has the fewest hunts, Cluttergrin's docked-Bocconcini window before a raid comes last).
  const LEAVE_LAST_ORDER = ['Slipstream the Virtuoso of Vapours', 'Craggerclaw the Magnate of Minerals',
    'Cluttergrin the Commodore of Curiosities'];
  const SHIP_SHORT = { gas_shipment: 'Gas', cloudstone_shipment: 'Cloudstone', spice_shipment: 'Spice' };
  const STAGE_SHORT = { docked: 'Docked', gas_shipment: 'Gas', cloudstone_shipment: 'Cloudstone', spice_shipment: 'Spice', raid: 'Raid' };
  // Short mouse names: bosses by their first word (Slipstream), the rest by their last (Pillager).
  const shortName = (name) => {
    const w = String(name).split(' ');
    return SKY_COMMANDERS.includes(name) || name === 'Captain Crook' ? w[0] === 'Captain' ? 'Crook' : w[0] : w[w.length - 1];
  };

  const SEL = {
    hud: '.headsUpDisplayCeruleanSkyportView',
    prepView: '.ceruleanSkyportPrepView',
    shippingView: '.ceruleanSkyportShippingView',
    huntsRemaining: '.ceruleanSkyportShippingView__huntsRemaining',
    hudShipButton: (type) => `button.ceruleanSkyportPrepView__shipmentButton[data-type="${type}"]`,
    hudCraftButton: 'button.headsUpDisplayCeruleanSkyportView__baitBuyButton[data-recipe="sky_pirate_recipe"]',
    hudBoccCraftButton: 'button.headsUpDisplayCeruleanSkyportView__baitBuyButton[data-recipe="aurora_bocconcini_recipe"]',
    hudRaidButton: 'button.headsUpDisplayCeruleanSkyportView__startRaidButton',
    hudFuelToggle: '.headsUpDisplayCeruleanSkyportView__fuelToggleButton',
    raidView: '.ceruleanSkyportRaidView',
    raidHuntsRemaining: '.ceruleanSkyportRaidView__raidHuntsRemaining',
    hudDialog: '.headsUpDisplayCeruleanSkyportView__dialogContainer.active',
    hudDialogClose: 'button.headsUpDisplayCeruleanSkyportView__dialogCloseButton',
    craftView: '.upsellItemActionView.sky_pirate_cheese',
    boccCraftView: '.upsellItemActionView.aurora_bocconcini_cheese',
    craftRecipe: '.upsellItemActionView-recipe',
    craftQty: 'input.upsellItemActionView-action-quantity',
    craftMax: '.upsellItemActionView-action-max',
    craftBtn: 'a.upsellItemActionView-action-button',
    shipDialog: '#overlayPopup.ceruleanSkyportShipmentChoiceDialogPopup',
    shipCard: (type) => `.ceruleanSkyportShipmentChoiceDialogView__shipment[data-shipment-type="${type}"]`,
    shipCardSelected: 'ceruleanSkyportShipmentChoiceDialogView__shipment--selected',
    shipBait: (type) => `div.ceruleanSkyportShipmentChoiceDialogView__baitContainer[data-item-type="${type}"]`,
    shipBaitSelected: 'ceruleanSkyportShipmentChoiceDialogView__baitContainer--selected',
    shipDisarmCheckbox: 'input.ceruleanSkyportShipmentChoiceDialogView__baitDisarmCheckbox',
    shipEnter: '.ceruleanSkyportShipmentChoiceDialogView__enterButton',
    shipCancel: '.ceruleanSkyportShipmentChoiceDialogView__closeButton',
    raidDialog: '#overlayPopup .ceruleanSkyportRaidChoiceDialogView',
    raidSelect: (type) => `.ceruleanSkyportRaidChoiceDialogView__selectRaidButton[data-type="${type}"]`,
    raidBait: (type) => `div.ceruleanSkyportRaidChoiceDialogView__baitContainer[data-item-type="${type}"]`,
    raidBaitSelected: 'ceruleanSkyportRaidChoiceDialogView__baitContainer--selected',
    raidDisarmCheckbox: 'input.ceruleanSkyportRaidChoiceDialogView__baitDisarmCheckbox',
    raidEnter: '.ceruleanSkyportRaidChoiceDialogView__enterButton',
    raidCancel: '.ceruleanSkyportRaidChoiceDialogView__cancelButton',
    // "MH - Minluck & CRE tool" userscript
    minluckButton: '.min-luck-button',
    minluckList: '#minluck-list',
    minluckOverall: '#minluck-list .chro-minluck-overall-minluck',
    minluckLuck: '#minluck-list .luck-info',
    minluckClose: '#minluck-list #close-button',
  };

  const DEFAULTS = {
    autoLaunch: true,
    autoBait: true,
    autoCraft: true,
    spiceMode: 'bocconcini_spice', // 'swiss' | 'romano' | 'bocconcini' | 'bocconcini_spice' (Spice shipments only)
    boccMin: 0,               // Bocconcini modes: keep at least this many (0 = no minimum)
    dockedAction: 'gouda',    // 'gouda' | 'superbrie' | 'disarm' | 'none'
    minDebris: 60,
    minGas: 90,
    minCloudstone: 120,
    autoRaid: true,           // start raids when intel >= 50 and Bocconcini >= 25
    craftEssence: true,       // craft with Magic Essence (Gold as fallback); off = Gold recipes only
    autoTrap: true,           // Auto Trap: the weapon for every stage (C.L.A.W. for curds, Law on shipments, raid types)
    luckCharmsRaid: true,     // pick luck charms during raids
    luckCharmsNormal: 'bocconcini', // luck charms during shipments: 'off' | 'bocconcini' (only while Bocconcini is armed) | 'always'
    charmMinQty: CHARM_MIN_QTY, // only luck charms held in quantities above this are used
    cannonRaid: true,         // RaidBuster Cannonballs on every raid hunt (+1 Ingot / intel per hunt) while any are left
    cannonShip: false,        // ... and on shipments, only above cannonKeep
    cannonKeep: 25,           // Cannonballs kept for raids (shipments only fire above this)
    dentureBase: 'off',       // Signature Series Denture Base: 'off' | 'raid' | 'ship' (raids + shipments) | 'always'
    toothletMin: 0,           // keep at least this many Toothlets (0 = use them all)
    chromeBase: 'off',        // Chrome Base farm: 'off' | 'skull' (Chrome Skull every 300 hunts) | 'charm' (Skull + Chrome Charm upgrades)
    basePrefer: 'charm',      // raids: 'charm' (charm first, Denture only if no charm is enough: saves Toothlets) | 'denture' (Denture first, saves charms)
    dryRun: true,            // Pause: log decisions without acting (click the Pause button to go live)
    minimized: false,
    showSettings: false,      // panel sections folded until opened
    showResources: false,
    showLog: false,
    showMap: false,
    focus: 'autopilot',       // Map mode: 'autopilot' | 'map' (clear the Skyport map, then hand back)
  };

  /* ------------------------------------------------------------------ *
   * Config & runtime state
   * ------------------------------------------------------------------ */
  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const saved = raw ? JSON.parse(raw) : {};
      if ('autoWeapon' in saved && !('autoTrap' in saved)) saved.autoTrap = saved.autoWeapon;   // 1.0.3 test builds
      delete saved.autoWeapon;
      const c = Object.assign({}, DEFAULTS, saved);
      if (typeof c.luckCharmsNormal === 'boolean') c.luckCharmsNormal = c.luckCharmsNormal ? 'always' : 'off';
      if (typeof c.cannonRaid === 'string') c.cannonRaid = c.cannonRaid !== 'off';   // 1.0.5: off / enough / always
      return c;
    } catch (e) {
      return Object.assign({}, DEFAULTS);
    }
  }

  function saveConfig() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) { /* storage unavailable */ }
  }

  const cfg = loadConfig();

  const rt = {
    busy: false,
    lastAction: 0,
    cooldown: COOLDOWN_MS,
    pending: false,   // an action just ran or is waiting out the cooldown: busy() stays on until a tick finds nothing to do
    pendingSince: 0,  // start of the current chain of steps (busy() gives up after PENDING_MAX_MS)
    chain: null,      // { lines } logged during the current chain, written as one entry when it ends
    backoff: {},        // kind -> timestamp until which that action is paused
    lastCraft: null,    // { which, before, at }
    tickTimer: null,
    status: { kind: 'idle', lead: 'Starting…', detail: '' },
    log: loadLog(),
    plan: null,         // Map mode: the last plan (panel)
    mapWarned: new Set(),
  };

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $1 = (sel, root) => (root || document).querySelector(sel);
  // A JSON object kept in localStorage under `key`: load() gives {} when it is missing, corrupt or unavailable.
  const jsonStore = (key) => ({
    load() {
      try { const d = JSON.parse(localStorage.getItem(key) || 'null'); if (d && typeof d === 'object') return d; } catch (e) { /* corrupt or unavailable */ }
      return {};
    },
    save(d) {
      try { localStorage.setItem(key, JSON.stringify(d)); } catch (e) { /* storage unavailable */ }
    },
  });

  function toNum(v) {
    if (v == null) return 0;
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (typeof v === 'object') return toNum(v.quantity_unformatted != null ? v.quantity_unformatted : v.quantity);
    const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
    return isFinite(n) ? n : 0;
  }

  // A hidden tab only wakes about once a minute, so one late poll can outlast the timeout:
  // give up only after the timeout AND at least 3 checks (the last one after the deadline).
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

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return false;
    return el.getClientRects().length > 0;
  }

  function setInputValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    input.focus();
    setter.call(input, String(value));
    for (const type of ['input', 'change', 'keyup', 'blur']) {
      input.dispatchEvent(new Event(type, { bubbles: true }));
    }
  }

  function splitLog(entry) {
    const i = entry.indexOf('  ');
    const time = i < 0 ? '' : entry.slice(0, i).replace(/\s*[AP]M$/i, '');
    let msg = i < 0 ? entry : entry.slice(i + 2);
    const m = msg.match(/ ×(\d+)$/);
    if (m) msg = msg.slice(0, -m[0].length);
    return { time, msg, count: m ? Number(m[1]) : 1 };
  }

  function loadLog() {
    try { const l = JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); return Array.isArray(l) ? l.slice(0, LOG_MAX) : []; }
    catch (e) { return []; }
  }

  // During a chain of steps (a raid start: base, weapon, charm, cannonballs…) lines are collected and written
  // as one entry when the chain ends: the event as the headline, the rest on a second line. Warnings and
  // errors are written at once.
  function log(msg, level) {
    if (rt.chain && level !== 'error' && !/^[✖⚠]/.test(msg)) {
      rt.chain.lines.push(msg);
      console.log(`[${SCRIPT}] ${msg}`);
      return;
    }
    writeLog(msg, level);
  }

  // "Weapon: X Trap (Forgotten, …)" → "X Trap": the second line keeps names only (charms keep their luck).
  const chainPart = (l) => l.replace(/^✔ /, '').replace(/^(Weapon|Base): (.*?)(?: \(.*\))?$/, '$2')
    .replace(/^(Raid|Shipment) luck: /, '');

  function flushChain() {
    const c = rt.chain;
    rt.chain = null;
    if (!c || !c.lines.length) return;
    if (c.lines.length === 1) { writeLog(c.lines[0]); return; }
    const i = c.lines.findIndex((l) => /^[⚔⚓✈]/.test(l));
    const head = i >= 0 ? c.lines[i] : c.lines[0];
    const rest = c.lines.filter((l, j) => j !== (i >= 0 ? i : 0)).map(chainPart);
    writeLog(`${head}\n${rest.join(' · ')}`);
  }

  // Entries are "HH:MM  message" (a second line after "\n"); the same message again folds into a count (×N).
  function writeLog(msg, level) {
    const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    const last = rt.log[0] ? splitLog(rt.log[0]) : null;
    if (last && last.msg === msg) rt.log[0] = `${t}  ${msg} ×${last.count + 1}`;
    else rt.log.unshift(`${t}  ${msg}`);
    if (rt.log.length > LOG_MAX) rt.log.length = LOG_MAX;
    try { localStorage.setItem(LOG_KEY, JSON.stringify(rt.log)); } catch (e) { /* storage unavailable */ }
    (level === 'error' ? console.warn : console.log)(`[${SCRIPT}] ${msg}`);
    updateUI();
  }

  /* ------------------------------------------------------------------ *
   * Game state
   * ------------------------------------------------------------------ */
  function getQuest() {
    const u = window.user;
    if (!u) return null;
    const q = u.quests && u.quests.QuestCeruleanSkyport;
    if (q) return q;
    const e = u.enviroment_atts || u.environment_atts;
    if (e && ('is_shipping' in e || 'current_shipment' in e || 'shipments' in e)) return e;
    return null;
  }

  function currentBait() {
    const u = window.user || {};
    const id = Number(u.bait_item_id) || 0;
    const name = id > 0 ? String(u.bait_name || '') : '';
    return { id, name, armed: id > 0, qty: toNum(u.bait_quantity) };
  }

  function baitKeyOf(bait) {
    if (!bait.armed) return null;
    for (const k of Object.keys(BAITS)) if (BAITS[k].re.test(bait.name)) return k;
    return null;
  }

  function readState() {
    const q = getQuest();
    if (!q) return null;
    const items = q.items || {};
    const qty = (key) => toNum(items[key]);
    const cs = q.current_shipment && !Array.isArray(q.current_shipment) && typeof q.current_shipment === 'object'
      ? q.current_shipment : null;

    let isShipping = !!q.is_shipping;
    let hunts = cs ? toNum(cs.hunts_remaining) : 0;

    // The HUD re-renders from every AJAX response, so prefer it when it's on screen.
    const hud = $1(SEL.hud);
    if (hud) {
      if ($1(SEL.shippingView, hud)) {
        isShipping = true;
        const h = $1(SEL.huntsRemaining, hud);
        if (h && h.textContent.trim() !== '') hunts = toNum(h.textContent);
      } else if ($1(SEL.prepView, hud)) {
        isShipping = false;
      }
    }

    const shipType = cs ? cs.type || null : null;
    const shipDef = SHIPMENTS.find((x) => x.type === shipType);
    const bait = currentBait();
    const u = window.user || {};

    const shipments = {};
    for (const sh of Array.isArray(q.shipments) ? q.shipments : []) {
      if (!sh || !sh.type) continue;
      const c = Array.isArray(sh.cost) && sh.cost[0];
      const loc = sh.location || {};
      const intelType = loc.intel_item && loc.intel_item.type;
      shipments[sh.type] = {
        canShip: sh.can_ship !== false,
        cost: c ? toNum(c.quantity) : null,
        locationName: loc.name || null,
        intel: intelType && items[intelType] != null ? qty(intelType) : null,
      };
    }
    // Raid intel at the in-flight shipment's location (current_shipment's own location if it has one).
    const csIntel = cs && cs.location && cs.location.intel_item && cs.location.intel_item.type;
    const shipIntel = csIntel ? (items[csIntel] != null ? qty(csIntel) : null) : shipType && shipments[shipType] ? shipments[shipType].intel : null;

    let isIntercepting = !!q.is_intercepting;
    const cr = q.current_raid && !Array.isArray(q.current_raid) && typeof q.current_raid === 'object' ? q.current_raid : null;
    let raidHunts = cr ? toNum(cr.hunts_remaining) : 0;
    if (hud && $1(SEL.raidView, hud)) {
      isIntercepting = true;
      const h = $1(SEL.raidHuntsRemaining, hud);
      if (h && h.textContent.trim() !== '') raidHunts = toNum(h.textContent);
    }
    const raids = (Array.isArray(q.raids) ? q.raids : []).map((r) => {
      const c = (Array.isArray(r.cost) && r.cost[0]) || {};
      return {
        type: r.type,
        name: r.name,
        powerTypes: (r.power_types || []).map((pt) => pt.name),
        intel: toNum(c.user_quantity),
        cost: toNum(c.quantity) || INTEL_CAP,
        canIntercept: r.can_intercept,
      };
    });
    const raidDef = cr ? raids.find((r) => r.name === cr.name || r.type === cr.type) : null;

    const s = {
      isShipping,
      isIntercepting,
      raids,
      raid: isIntercepting ? { name: (cr && cr.name) || (raidDef && raidDef.name) || 'Raid', type: raidDef ? raidDef.type : (cr && cr.type) || null, powerTypes: raidDef ? raidDef.powerTypes : [], hunts: raidHunts } : null,
      shipType,
      shipIntel,
      shipName: cs ? (cs.name || (shipDef && shipDef.label) || shipType) : null,
      hunts,
      inFlight: isShipping && hunts > 0,
      debris: qty(ITEMS.debris),
      gas: qty(ITEMS.gas),
      cloudstone: qty(ITEMS.cloudstone),
      ingot: qty(ITEMS.ingot),
      spice: qty(ITEMS.spice),
      swiss: qty(ITEMS.swiss),
      curd: qty(ITEMS.curd),
      essence: qty(ITEMS.essence),
      gouda: qty(ITEMS.gouda),
      superbrie: qty(ITEMS.superbrie),
      bocconcini: qty(ITEMS.bocconcini),
      romano: qty(ITEMS.romano),
      cannonball: qty(ITEMS.cannonball),
      fuelOn: !!q.is_fuel_enabled,
      canFuel: q.can_enable_fuel !== false,
      gold: toNum(u.gold),
      bait,
      baitKey: baitKeyOf(bait),
      shipments,
      // What the decision can use on screen right now (it never queries the page itself).
      ui: {
        raidButton: !!$1(SEL.hudRaidButton),
        raidDialog: !!$1(SEL.raidDialog),
        shipDialog: !!$1(SEL.shipDialog),
        shipButtons: Object.fromEntries(SHIPMENTS.map((x) => [x.type, !!$1(SEL.hudShipButton(x.type))])),
        fuelToggle: !!$1(SEL.hudFuelToggle),
        craftButtons: { swiss: !!$1(SEL.hudCraftButton), bocconcini: !!$1(SEL.hudBoccCraftButton) },
      },
    };
    if (s.baitKey && s[s.baitKey] === 0 && bait.qty > 0) s[s.baitKey] = bait.qty;
    return s;
  }

  /* ------------------------------------------------------------------ *
   * Strategy
   * ------------------------------------------------------------------ */
  // #region decision
  // "What would I do now?": readState() and a context in, a decision out. Nothing in this region acts on
  // the game, writes storage or reads the page; tests extract the whole region (tests/decide.test.js).

  // Shipment bait options (cfg.spiceMode). `cheese`: the premium cheese (null = Swiss only); `spiceOnly`:
  // only on Aurora Spice shipments; `useMin`: Min Bocconcini to keep applies; `intelCap`: Swiss once the
  // shipment's location holds INTEL_CAP intel (Romano stays on: it also brings more trading loot).
  // `hint` is shown in the panel.
  const BAIT_MODES = {
    swiss: { cheese: null, hint: 'Swiss on every shipment.' },
    romano: { cheese: 'romano', hint: 'Romano on every shipment. Swiss once Romano runs out.' },
    bocconcini: { cheese: 'bocconcini', useMin: true, intelCap: true,
      hint: `Bocconcini on every shipment. Swiss once Bocconcini runs out, hits the minimum, or the location has ${INTEL_CAP} intel.` },
    bocconcini_spice: { cheese: 'bocconcini', spiceOnly: true, useMin: true, intelCap: true,
      hint: `Bocconcini on Spice, Swiss on the rest. Swiss once Bocconcini runs out, hits the minimum, or the location has ${INTEL_CAP} intel.` },
  };
  const baitMode = (c = cfg) => BAIT_MODES[c.spiceMode] || BAIT_MODES.swiss;
  // Bocconcini to keep: the Bait setting's Min, where the mode uses one. Map targets only use what is above it.
  const boccKeep = (c = cfg) => (baitMode(c).useMin ? Math.max(0, toNum(c.boccMin)) : 0);

  // The shipment bait rule in one place: the premium cheese while you have it (above the minimum, where it
  // applies), otherwise Swiss on every shipment. Returns the cheese per shipment type, why the premium
  // cheese is not used (null | 'out' | 'min') and the matching log problems. `capped(type, intel)`: the
  // premium cheese would apply but the location already holds INTEL_CAP intel (intelCap modes), so Swiss.
  function shipmentBait(s, c = cfg) {
    const mode = baitMode(c);
    const cheese = mode.cheese;
    const min = mode.useMin ? Math.max(0, toNum(c.boccMin)) : 0;
    const fallback = !cheese ? null : s[cheese] <= 0 ? 'out' : s[cheese] <= min ? 'min' : null;
    const problems = {};
    if (fallback === 'out') {
      problems[`out:${cheese}`] = [`⚠ Out of ${BAITS[cheese].label}, using Swiss on every shipment`, `✔ ${BAITS[cheese].label} back in stock`];
    } else if (fallback === 'min') {
      problems['bocc:min'] = [`⚠ Bocconcini at minimum (${min}), using Swiss on every shipment`, '✔ Bocconcini above minimum again'];
    }
    const applies = (type) => !!cheese && !fallback && (!mode.spiceOnly || type === 'spice_shipment');
    const capped = (type, intel = null) => applies(type) && !!mode.intelCap && intel != null && intel >= INTEL_CAP;
    return {
      forShipment: (type, intel = null) => (applies(type) && !capped(type, intel) ? cheese : 'swiss'),
      capped,
      fallback,
      problems,
    };
  }

  function shipmentCost(sh, s) {
    const live = s.shipments[sh.type];
    return live && live.cost != null ? live.cost : sh.cost;
  }

  // Returns { sh, skipped } where `skipped` lists affordable shipments passed over because their
  // location already holds enough raid intel (more would be wasted).
  function pickShipment(s, c = cfg) {
    const known = Object.keys(s.shipments).length > 0;
    const passed = [];
    const skippedText = () => (passed.length ? `Skipped (intel ≥ ${INTEL_CAP}): ${passed.join(', ')}` : '');
    for (const sh of SHIPMENTS) {
      const live = s.shipments[sh.type];
      if (known && (!live || !live.canShip)) continue;
      if (s[sh.costKey] < toNum(c[sh.reserveKey]) + shipmentCost(sh, s)) continue;
      if (live && live.intel != null && live.intel >= INTEL_CAP) {
        passed.push(`${SHIP_SHORT[sh.type]} → ${live.locationName || 'location'} ${live.intel}`);
        continue;
      }
      return { sh, skipped: skippedText() };
    }
    return { sh: null, skipped: skippedText(), allCapped: passed.length > 0 };
  }

  // Recipe 2: 20 Curd + 1 Magic Essence -> 2 cheese. Recipe 1: 20 Curd + 2,000 Gold -> 1 cheese.
  // `times` is the craft count typed into the recipe's quantity input.
  function craftPlan(s, target, c = cfg) {
    const need = Math.max(0, target - s.swiss);
    if (need <= 0) return null;
    const curdBatches = Math.floor(s.curd / 20);
    const r2 = c.craftEssence ? Math.min(curdBatches, Math.floor(s.essence)) : 0;
    if (r2 > 0) return { recipe: 2, times: Math.min(r2, Math.ceil(need / 2)) };
    const r1 = Math.min(curdBatches, Math.floor(s.gold / 2000));
    if (r1 > 0) return { recipe: 1, times: Math.min(r1, need) };
    return null;
  }

  // Bocconcini. Recipe 2: 8 Spice + 1 Essence -> 2 cheese. Recipe 1: 8 Spice + 5,000 Gold -> 1 cheese.
  function boccCraftPlan(s, target, c = cfg) {
    const need = Math.max(0, target - s.bocconcini);
    if (need <= 0) return null;
    const spiceBatches = Math.floor(s.spice / BOCC_SPICE_PER_CRAFT);
    const r2 = c.craftEssence ? Math.min(spiceBatches, Math.floor(s.essence)) : 0;
    if (r2 > 0) return { recipe: 2, times: Math.min(r2, Math.ceil(need / 2)) };
    const r1 = Math.min(spiceBatches, Math.floor(s.gold / BOCC_GOLD_PER_CRAFT));
    if (r1 > 0) return { recipe: 1, times: Math.min(r1, need) };
    return null;
  }

  function pickRaid(s) {
    return s.raids
      .filter((r) => r.intel >= r.cost)
      .sort((a, b) => b.intel - a.intel)[0] || null;
  }

  const charmMin = () => Math.max(0, toNum(cfg.charmMinQty));

  // Charm rule: among luck charms held above the Min charms setting, use the lowest luck tier that still
  // covers `need` (most plentiful within the tier); if none covers it, the highest tier (most plentiful).
  function chooseCharm(charms, need) {
    const pool = charms.filter((c) => c.qty > charmMin() && c.luck > 0);
    if (!pool.length) return null;
    const enough = pool.filter((c) => c.luck >= need);
    const tierLuck = enough.length ? Math.min(...enough.map((c) => c.luck)) : Math.max(...pool.map((c) => c.luck));
    const charm = pool.filter((c) => c.luck === tierLuck).sort((a, b) => b.qty - a.qty)[0];
    return { charm, enough: enough.length > 0 };
  }

  // A charm you armed: removed when the trap's luck without it reaches minluck. Only luck charms, only a known
  // minluck (the target-100 fallback keeps it). `cur`: armedGear(); `ml`: { value, source }. Returns
  // { remove, note }; the ship charm module's luck.spare() runs it on the trap.
  function spareVerdict(cur, ml) {
    if (!cur.charm) return { remove: false, note: '' };
    const without = cur.luck - cur.charm.luck;
    const luck = `luck ${without}/${ml.value === Infinity ? '∞' : ml.value} without it`;
    if (!(cur.charm.luck > 0)) return { remove: false, note: `${cur.charm.name} is yours, kept (not a luck charm)` };
    if (ml.source === 'fallback') return { remove: false, note: `${cur.charm.name} is yours, kept (minluck unknown)` };
    if (without >= ml.value) return { remove: true, note: `${cur.charm.name} not needed (${luck}), removed` };
    return { remove: false, note: `${cur.charm.name} is yours, kept (${luck})` };
  }

  // Chrome Base farm, the trap for a known minluck worked out from stats before anything is armed. `mode` 'charm'
  // (Skull + charm): Chrome Base + Chrome Charm, else your luckiest base + Chrome Charm, else the luckiest base + the
  // lowest charm that covers the rest. 'skull': Chrome Base + the lowest charm that covers it (none when none is
  // needed), else the luckiest base + that charm. Min held applies; when nothing covers it, the luckiest charm.
  // `cur`: { luck, base, charm } as armed ({ name, luck } or null); `bases`: [{ type, name, luck }], the Denture at its
  // charged luck and only where Auto Base allows it. Returns { base, charm, luck, enough } (charm null: none needed).
  function farmPlan(cur, bases, charms, ml, mode = 'charm') {
    const rest = cur.luck - (cur.base ? cur.base.luck : 0) - (cur.charm ? cur.charm.luck : 0);
    const plan = (base, charm, enough) => ({ base, charm, luck: rest + (base ? base.luck : 0) + (charm ? charm.luck : 0), enough });
    const chromeBase = bases.find((b) => b.name === CHROME.base) || null;
    const best = bases.slice().sort((a, b) => b.luck - a.luck || (b.name === CHROME.base) - (a.name === CHROME.base))[0] || null;
    // The lowest charm that covers the gap on `base`: { charm, enough }, charm null when no charm is needed.
    const charmFor = (base) => {
      const need = ml - plan(base, null).luck;
      if (need <= 0) return { charm: null, enough: true };
      const pick = chooseCharm(charms, need);
      return pick ? { charm: pick.charm, enough: pick.enough } : { charm: null, enough: false };
    };
    if (mode === 'skull') {
      if (chromeBase) {
        const c = charmFor(chromeBase);
        if (c.enough) return plan(chromeBase, c.charm, true);
      }
      const c = charmFor(best);
      return plan(best, c.charm, c.enough);
    }
    const chromeCharm = charms.find((c) => c.name === CHROME.charm) || null;
    if (chromeBase && chromeCharm && plan(chromeBase, chromeCharm).luck >= ml) return plan(chromeBase, chromeCharm, true);
    if (chromeCharm && plan(best, chromeCharm).luck >= ml) return plan(best, chromeCharm, true);
    const pick = chooseCharm(charms, ml - plan(best, null).luck);
    return pick ? plan(best, pick.charm, pick.enough) : plan(best, chromeCharm, false);
  }

  function backedOff(kind) {
    return (rt.backoff[kind] || 0) > Date.now();
  }

  const CRAFTS = {
    swiss: { key: 'swiss', label: 'Swiss', button: SEL.hudCraftButton, view: SEL.craftView },
    bocconcini: { key: 'bocconcini', label: 'Bocconcini', button: SEL.hudBoccCraftButton, view: SEL.boccCraftView },
  };

  // A decision: the status line's lead ('In flight' | 'Raid' | 'Docked'), its detail, `warn` when something
  // is failing (retries backing off), and the action to run, { kind, label, run, done }, or null.
  const decision = (lead, detail, warn = false) => ({ lead, detail, warn, action: null });
  const doing = (lead, action) => ({ lead, detail: '', warn: false, action });

  const armedText = (s, label) => {
    const qty = s.bait.armed ? (s.baitKey ? s[s.baitKey] : s.bait.qty) : null;
    return `${label} armed${qty != null ? ` (${Number(qty).toLocaleString()})` : ''}`;
  };

  // Crafting a cheese up to `target`: { action } or { note, warn }.
  function craftDecision(s, ctx, which = 'swiss', target = MIN_SWISS) {
    const c = CRAFTS[which];
    const last = ctx.lastCraft;
    if (last && last.which === which && ctx.now - last.at < CRAFT_STALE_MS && s[which] <= last.before) {
      return { note: 'Crafted, waiting for inventory refresh (reload if stuck)' };
    }
    if (ctx.backedOff('craft')) return { note: 'Craft retry backing off', warn: true };
    const plan = which === 'swiss' ? craftPlan(s, target, ctx.cfg) : boccCraftPlan(s, target, ctx.cfg);
    if (!plan) {
      return { note: which === 'swiss'
        ? `Need ${target} Swiss, not enough Curd + ${ctx.cfg.craftEssence ? 'Essence/Gold' : 'Gold'}`
        : `Need ${target} Bocconcini, not enough Spice + ${ctx.cfg.craftEssence ? 'Essence/Gold' : 'Gold'}` };
    }
    if (!s.ui.craftButtons[which]) return { note: `Need ${c.label}, open Camp to auto-craft` };
    const label = `Craft ${plan.times * (plan.recipe === 2 ? 2 : 1)} ${c.label} (${plan.recipe === 2 ? 'Essence' : 'Gold'})`;
    return { action: { kind: 'craft', label, run: () => craftCheese(c, plan, s[which]) } };
  }

  // RaidBuster Cannonballs ("fuel"): +1 to Skyport loot drops per hunt; Ingots (raids) are worth the most, so
  // raids fire while any are left and shipments only above the reserve kept for raids. The HUD toggle
  // switches them; a stage whose setting is off leaves the switch as the player set it.
  // Returns true/false, or null when that stage's setting is off.
  function fuelWanted(s, c = cfg) {
    if (s.isIntercepting) return c.cannonRaid ? s.cannonball > 0 : null;
    if (s.inFlight) return c.cannonShip ? s.cannonball > Math.max(0, toNum(c.cannonKeep)) : null;
    return null;
  }

  function fuelAction(s, ctx) {
    const want = fuelWanted(s, ctx.cfg);
    if (want === null || want === s.fuelOn) return null;
    if (want && !s.canFuel) return null;
    if (ctx.backedOff('fuel') || !s.ui.fuelToggle) return null;
    return { kind: 'fuel', label: `Turn RaidBuster Cannonballs ${want ? 'on' : 'off'}`, done: `✔ Cannonballs ${want ? 'on' : 'off'}`, run: () => setFuel(want) };
  }

  // Stage bait policy: which cheese goes on at a stage, and why, with the leave-last mouse kept safe. One
  // owner for your Bait and Docked settings, the Swiss fallback (out, at the Bocconcini minimum, location at
  // INTEL_CAP intel), Map targets and protection (ctx.protect: the leave-last mouse, or null).

  // Does `cheese` at `stage` ('docked', 'raid' or a shipment type) attract `mouse`?
  const lures = (stage, cheese, mouse) => ((MAP_ATTRACT[stage] || {})[cheese] || []).includes(mouse);

  // A mouse protection can keep safe: a blocked shipment cheese becomes Swiss, so not a mouse Swiss attracts,
  // and never Captain Crook (every raid).
  const canProtect = (mouse) => mouse !== 'Captain Crook' && !Object.keys(MAP_ATTRACT).some((st) => lures(st, 'swiss', mouse));

  // stageBait(s, ctx, stage, want): `stage` is 'docked', 'raid', 'flight' (the shipment in flight) or a shipment
  // type; `want` is a Map target's cheese (else your settings decide). Returns { cheese, reason, unprotected,
  // keep, capped }: `cheese` is a cheese key, docked also 'disarm' | 'none', raid null for no raid;
  // `unprotected` is the pick before protection; `keep` how many of the cheese must stay (the Bocconcini
  // minimum: at or below it the caller crafts or waits); `capped`: Swiss because the location is full of intel.
  function stageBait(s, ctx, stage, want = null) {
    const c = ctx.cfg;
    const last = ctx.protect || null;
    const keepOf = (cheese) => (cheese === 'bocconcini' ? boccKeep(c) : 0);
    const keptOff = (cheese) => `kept off ${BAITS[cheese].label}: it would catch ${shortName(last)}`;
    if (stage === 'raid') {
      const blocked = !!last && lures('raid', 'bocconcini', last);
      return { cheese: blocked ? null : 'bocconcini', reason: blocked ? `no raids: they would catch ${shortName(last)}` : '',
        unprotected: 'bocconcini', keep: 0, capped: false };
    }
    if (stage === 'docked') {
      const choice = want || c.dockedAction;
      const res = { cheese: choice, reason: '', unprotected: choice, keep: BAITS[choice] ? keepOf(choice) : 0, capped: false };
      // Under Leave as-is the cheese that counts is the one already armed (often Bocconcini after a raid).
      const armed = BAITS[choice] ? choice : choice === 'none' && s.bait.armed ? s.baitKey : null;
      if (armed && BAITS[armed] && last && lures('docked', armed, last)) return Object.assign(res, { cheese: 'disarm', reason: keptOff(armed), keep: 0 });
      return res;
    }
    const type = stage === 'flight' ? s.shipType : stage;
    const intel = stage === 'flight' ? s.shipIntel : (s.shipments[type] || {}).intel;
    let res;
    if (want) {
      res = { cheese: want, reason: '', capped: false };
    } else {
      const bait = shipmentBait(s, c);
      const capped = bait.capped(type, intel);
      const reason = capped ? `location at ${intel} intel, Swiss` : bait.fallback === 'out' ? `out of ${BAITS[baitMode(c).cheese].label}, Swiss`
        : bait.fallback === 'min' ? 'Bocconcini at your Min, Swiss' : '';
      res = { cheese: bait.forShipment(type, intel), reason, capped };
    }
    res.unprotected = res.cheese;
    if (last && lures(type, res.cheese, last)) Object.assign(res, { cheese: 'swiss', reason: `${keptOff(res.cheese)}, Swiss`, capped: false });
    res.keep = keepOf(res.cheese);
    return res;
  }

  // The Map section's cautions for the leave-last mouse `last`: your Bait / Docked settings that protection
  // overrides, and, with Auto Bait off (nothing is swapped then), an armed cheese that would catch it here.
  function baitCautions(s, c, last) {
    if (!last) return [];
    const out = [];
    const name = shortName(last);
    const mode = baitMode(c);
    const ships = !mode.cheese ? [] : SHIPMENTS.filter((x) => (!mode.spiceOnly || x.type === 'spice_shipment') && lures(x.type, mode.cheese, last));
    if (ships.length) out.push(`${BAITS[mode.cheese].label} on ${ships.map((x) => SHIP_SHORT[x.type]).join(', ')} would catch ${name}: Swiss there until you catch it.`);
    if (BAITS[c.dockedAction] && lures('docked', c.dockedAction, last)) out.push(`${BAITS[c.dockedAction].label} docked would catch ${name}: nothing armed docked until you catch it.`);
    const here = !s ? null : s.isIntercepting ? 'raid' : s.inFlight ? s.shipType : 'docked';
    if (s && !c.autoBait && s.bait.armed && s.baitKey && lures(here, s.baitKey, last)) {
      out.push(`Auto Bait is off: the armed ${BAITS[s.baitKey].label} would catch ${name}.`);
    }
    return out;
  }

  // The Map section's notices for the toggles Map mode needs on to reach the map mice left (the leave-last mouse
  // too once you press Catch last mouse): Paused, Auto Bait, Auto Launch for mice only shipments attract, Auto
  // Raid for Captain Crook.
  function mapToggles(map, c) {
    if (!map) return [];
    const keep = !map.catchLast ? map.leaveLast : null;
    const mice = map.remaining.filter((m) => m !== keep);
    if (!mice.length) return [];
    const who = (list) => list.map(shortName).join(', ');
    const stages = (m) => Object.keys(MAP_ATTRACT).filter((st) => Object.values(MAP_ATTRACT[st]).some((l) => l.includes(m)));
    const shipOnly = mice.filter((m) => stages(m).length && stages(m).every((st) => SHIPMENTS.some((x) => x.type === st)));
    const out = [];
    if (c.dryRun) out.push('Paused: press Paused to let Map mode act.');
    if (!c.autoBait) out.push("Auto Bait is off: Map mode can't change your cheese.");
    if (c.autoLaunch === false && shipOnly.length) out.push(`Auto Launch is off: ${who(shipOnly)} need${shipOnly.length === 1 ? 's' : ''} a shipment.`);
    if (c.autoRaid === false && mice.includes('Captain Crook')) out.push('Auto Raid is off: Crook needs a raid.');
    return out;
  }

  // Map mode's plan for the Skyport map in `map` ({ remaining, leaveLast, catchLast } or null): the stage +
  // cheese that attracts the most remaining map mice, and `protect`: the leave-last mouse (until Catch last
  // mouse), never targeted and kept safe by the Stage bait policy. `unhuntable`: mice no usable pair attracts (unknown
  // to the table, or Romano only and none held: the script never buys). `handBack`: nothing else is left.
  // Raid mice go first once a raid has its intel; with none ready and nothing else to hunt, the target is the
  // shipment that earns intel for the richest raid location (`earn`). Shipments below their reserve wait.
  // `kept`: the saved leave-last pick, which protects before the map has loaded (after a reload).
  function mapPlan(map, s, c, kept = null) {
    const keep = map ? (!map.catchLast ? map.leaveLast : null) : kept;
    const allowed = (stage, cheese) => !keep || !lures(stage, cheese, keep);
    const suggest = !map ? null : LEAVE_LAST_ORDER.find((m) => map.remaining.includes(m))
      || (map.remaining.includes(QUARTERMASTER) && c.spiceMode !== 'romano' ? QUARTERMASTER : null);
    const active = c.focus === 'map' && !!map;
    if (!active) return { active, target: null, protect: keep, suggest };
    const wanted = map.remaining.filter((m) => m !== keep);
    const pairs = Object.keys(MAP_ATTRACT).flatMap((stage) => Object.keys(MAP_ATTRACT[stage]).map((cheese) => ({ stage, cheese })));
    const attracts = (p, m) => MAP_ATTRACT[p.stage][p.cheese].includes(m);
    // Cheeses the script never crafts must be held; a raid pair needs Auto Raid (the script never buys).
    const held = (cheese) => !['romano', 'gouda', 'superbrie'].includes(cheese) || s[cheese] > 0;
    const raidOn = c.autoRaid !== false;
    // Auto Launch off: no shipment is a target (the next stage is the dock); the one in flight is still hunted.
    const launchOn = c.autoLaunch !== false;
    const launchable = (stage) => launchOn || !SHIPMENTS.some((x) => x.type === stage);
    // Thrifty pairs only. A shipment's hunts stay on Swiss or Bocconcini: standard cheese there would trade the
    // shipment's loot for dock mice, who come to it at the dock just as often, and Romano (rare) goes on only
    // docked, for the Quartermaster (your choice; Map mode holds at the dock meanwhile).
    const thrifty = (p) => p.stage === 'docked' || p.stage === 'raid' || !['gouda', 'superbrie', 'romano'].includes(p.cheese);
    const huntablePair = (p) => thrifty(p) && allowed(p.stage, p.cheese) && held(p.cheese) && (p.stage !== 'raid' || raidOn);
    // Bocconcini at your Min and Auto Craft off: boss pairs wait (raids keep their own rule: 25 Bocconcini).
    const boccShort = !c.autoCraft && s.bocconcini <= boccKeep(c);
    const bossPair = (p) => p.cheese === 'bocconcini' && p.stage !== 'raid';
    const usable = (p) => huntablePair(p) && !(boccShort && bossPair(p));
    const why = (m) => {
      const ps = pairs.filter((p) => attracts(p, m));
      if (!ps.length) return 'not in the map table';
      if (!raidOn && ps.every((p) => p.stage === 'raid')) return 'Auto Raid is off';
      const need = ps.find((p) => p.stage !== 'raid' && !held(p.cheese));
      return need ? `needs ${BAITS[need.cheese].label}` : 'kept for last';
    };
    const unhuntable = wanted.filter((m) => !pairs.some((p) => huntablePair(p) && attracts(p, m))).map((m) => ({ mouse: m, why: why(m) }));
    const huntable = wanted.filter((m) => !unhuntable.some((u) => u.mouse === m));
    // 'ok', 'reserve' (below your Reserve + cost) or 'no' (the game won't ship it). In flight no shipment can
    // ship, so the plan is the next one to launch.
    const shipStatus = (type) => {
      const sh = SHIPMENTS.find((x) => x.type === type);
      if (!sh) return 'ok';   // docked
      const live = s.shipments[type];
      if (!s.isShipping && Object.keys(s.shipments).length && (!live || !live.canShip)) return 'no';
      return s[sh.costKey] >= toNum(c[sh.reserveKey]) + shipmentCost(sh, s) ? 'ok' : 'reserve';
    };
    const shipOk = (type) => shipStatus(type) === 'ok';
    const raid = pickRaid(s);
    const ready = (p) => usable(p) && launchable(p.stage) && (p.stage === 'raid' ? !!raid : shipOk(p.stage));
    // The pair among `list` that attracts the most huntable map mice (a ready raid always wins).
    const best = (list) => {
      let top = null;
      for (const p of list) {
        // In the table's order (the stage's own mice, then the Quartermaster), not the map's alphabetical one.
        const mice = MAP_ATTRACT[p.stage][p.cheese].filter((m) => huntable.includes(m));
        if (!mice.length) continue;
        const t = { stage: p.stage, cheese: p.cheese, mice, boss: SKY_COMMANDERS.find((m) => mice.includes(m)) || null };
        if (p.stage === 'raid') return Object.assign(t, { raid });
        if (!top || mice.length > top.mice.length) top = t;
      }
      return top;
    };
    // In flight the stage is fixed: only the cheese can still be chosen.
    const forStage = (stage) => best(pairs.filter((p) => p.stage === stage && usable(p)));
    let target = best(pairs.filter(ready));
    if (!target) {
      const raider = huntable.find((m) => MAP_ATTRACT.raid.bocconcini.includes(m));
      const intelOf = (type) => (s.shipments[type] || {}).intel || 0;
      const route = raider && launchOn && SHIPMENTS.map((x) => x.type)
        .filter((type) => shipOk(type) && allowed(type, 'swiss') && s.raids.some((r) => r.name === (s.shipments[type] || {}).locationName))
        .sort((a, b) => intelOf(b) - intelOf(a))[0];
      if (route) target = { stage: route, cheese: 'swiss', mice: [], boss: null, earn: raider };
    }
    // The shipment the map needs is below your Reserves: Map mode waits for it (the Autopilot farms meanwhile).
    if (!target) {
      const short = launchOn && best(pairs.filter((p) => usable(p) && shipStatus(p.stage) === 'reserve'));
      if (short) {
        const sh = SHIPMENTS.find((x) => x.type === short.stage);
        const item = sh.costKey.charAt(0).toUpperCase() + sh.costKey.slice(1);
        target = Object.assign(short, { wait: 'reserve',
          short: { item, have: s[sh.costKey], need: toNum(c[sh.reserveKey]) + shipmentCost(sh, s) } });
      }
    }
    // Only bosses short of Bocconcini left: Map mode stays on and waits for Bocconcini above your Min.
    if (!target && boccShort) {
      const waiting = best(pairs.filter((p) => bossPair(p) && huntablePair(p)));
      if (waiting) target = Object.assign(waiting, { wait: 'bocconcini' });
    }
    return { active, target, protect: keep, suggest, forStage, unhuntable, huntable, handBack: !huntable.length };
  }

  // Map mode's activity line: what this stage does for the map, then where it goes next. '' outside Map
  // mode and while the map loads (the status line says so); null while waiting docked (the panel shows the wait).
  function mapActivity(plan, s) {
    if (!plan || plan.loading || !plan.active || plan.handBack) return '';
    // Every mouse by its short name (a stage + cheese attracts at most four).
    const who = (mice) => mice.map(shortName).join(', ');
    // Romano goes on only for the Quartermaster (docked): the line says so, the scrap mice come along.
    const romano = (x) => x.cheese === 'romano' && x.mice.includes(QUARTERMASTER);
    const others = (x) => x.mice.filter((m) => m !== QUARTERMASTER);
    const also = (x) => (others(x).length ? `, also ${who(others(x))}` : '');
    const t = plan.target;
    const goal = (x) => (x.earn ? `raid intel (${shortName(x.earn)})` : romano(x)
      ? who([QUARTERMASTER, ...others(x)]).replace(shortName(QUARTERMASTER), `${shortName(QUARTERMASTER)} (Romano)`) : who(x.mice));
    const where = (x) => (x.stage === 'docked' ? 'the dock' : x.stage === 'raid' ? 'a raid' : SHIP_SHORT[x.stage]);
    const then = t && !t.wait ? `, then ${where(t)} for ${goal(t)}` : '';
    if (s.isIntercepting) {
      return plan.huntable.includes('Captain Crook') ? 'Hunting Captain Crook in this raid' : `Finishing the raid${then}`;
    }
    if (s.inFlight) {
      const here = plan.forStage(s.shipType);
      const ship = SHIP_SHORT[s.shipType] ? `this ${SHIP_SHORT[s.shipType]} shipment` : 'this shipment';
      if (here) return `Hunting ${who(here.mice)} on ${ship}`;
      const hunts = `${s.hunts} hunt${s.hunts === 1 ? '' : 's'}`;
      return `Finishing ${ship} (${hunts})${then}`;
    }
    if (!t) return '';
    if (t.wait) return null;
    if (t.stage === 'docked') return romano(t) ? `Romano for ${shortName(QUARTERMASTER)} at the dock${also(t)}` : `Hunting ${who(t.mice)} at the dock`;
    if (t.stage === 'raid') return 'Starting a raid for Captain Crook';
    return `Launching ${SHIP_SHORT[t.stage]} for ${goal(t)}`;
  }

  // Map mode's boss for the trap modules (s.luckTarget): the Sky Commander this stage is after, once Bocconcini
  // is armed (the minluck read needs it), with the power types it is weak to. Null otherwise.
  function bossTarget(plan, s) {
    if (!plan || !plan.active || s.isIntercepting || s.baitKey !== 'bocconcini') return null;
    const t = s.inFlight ? plan.forStage(s.shipType) : plan.target && !plan.target.wait && plan.target.stage === 'docked' ? plan.target : null;
    if (!t || !t.boss) return null;
    const effs = (MICE[t.boss] || [0, []])[1];
    return { name: t.boss, powerTypes: POWER_TYPES.filter((pt, i) => effs[i] > 0) };
  }

  // The route: the four stage choices (start a raid, launch a shipment with its cheese, the bait in flight, the
  // bait at the dock) behind one interface, so Map mode and the Autopilot answer the same questions.
  //   raid() -> raid or null
  //   launch() -> { sh, cheese, keep, skipped, allCapped, hold } (sh null: nothing to launch; `hold`: why we stay docked)
  //   flightBait() -> stageBait's answer for the shipment in flight
  //   dockedBait() -> stageBait's answer for the dock ({ cheese: a cheese key, 'disarm' or 'none', keep, reason })
  // Every cheese comes from the Stage bait policy, so the leave-last mouse is safe on both routes.
  function autopilotRoute(s, ctx) {
    return {
      raid: () => (stageBait(s, ctx, 'raid').cheese ? pickRaid(s) : null),   // Captain Crook kept for last: no raids
      launch() {
        const r = pickShipment(s, ctx.cfg);
        const bait = r.sh ? stageBait(s, ctx, r.sh.type) : null;
        return Object.assign(r, { cheese: bait ? bait.cheese : null, keep: bait ? bait.keep : 0 });
      },
      flightBait: () => stageBait(s, ctx, 'flight'),
      dockedBait: () => stageBait(s, ctx, 'docked'),
    };
  }

  // Map mode: the plan's target decides; with no target the Autopilot route answers (your Bait settings).
  function mapRoute(s, ctx, plan) {
    const auto = autopilotRoute(s, ctx);
    const t = plan.target && !plan.target.wait ? plan.target : null;   // waiting (Bocconcini or Reserves): farm meanwhile
    const sh = t && SHIPMENTS.find((x) => x.type === t.stage);
    return {
      raid: () => (t && t.stage === 'raid' ? t.raid : null),   // raids only for Captain Crook (your choice)
      launch() {
        if (!t) return auto.launch();
        if (sh) {
          const bait = stageBait(s, ctx, t.stage, t.cheese);
          return { sh, cheese: bait.cheese, keep: bait.keep, skipped: '' };
        }
        const why = t.stage === 'raid' ? 'waiting for the raid' : `holding at the dock for ${t.mice.join(', ')}`;
        return { sh: null, skipped: '', hold: `Map: ${why}` };
      },
      flightBait() {
        const here = plan.forStage(s.shipType);
        return here ? stageBait(s, ctx, 'flight', here.cheese) : auto.flightBait();
      },
      dockedBait: () => (t && t.stage === 'docked' ? stageBait(s, ctx, 'docked', t.cheese) : auto.dockedBait()),
    };
  }
  const routeFor = (s, ctx) => (ctx.plan && ctx.plan.active ? mapRoute(s, ctx, ctx.plan) : autopilotRoute(s, ctx));

  // The trap step: the Chrome Base farm back on when no luck check needs more, then the base (the Denture Base's
  // luck changes the weapon and charm picks), then the weapon.
  const trapStep = (s, ctx) => ctx.farm.homeAction(s) || ctx.base.action(s) || ctx.weapon.action(s);

  // ctx: { cfg, backedOff(kind), lastCraft, now, shipCharm, raids, weapon, base, farm, plan, protect } (the live objects in
  // tick(), fakes in tests). `protect`: the leave-last mouse the Stage bait policy keeps safe, or null.
  // Whatever the stage decides, a decision without an action still gets the trap step (base, then weapon), so
  // no branch (out of cheese, bait idle, backing off…) can leave the trap unchecked. Steps that depend on the
  // trap (the shipment luck check, the raid charm) call trapStep themselves first.
  function decide(s, ctx) {
    // Map focus with the map's mice still loading (after a reload): nothing changes until the plan is known,
    // so the stage's cheese never flips to your Bait setting and back.
    if (ctx.plan && ctx.plan.loading) {
      return decision(s.isIntercepting ? 'Raid' : s.inFlight ? 'In flight' : 'Docked', 'Map: reading your map first');
    }
    const p = stageDecision(s, ctx);
    if (p.action) return p;
    const trap = trapStep(s, ctx);
    if (trap) return doing(p.lead, trap);
    const spare = ctx.shipCharm.spareAction(s);   // after the trap: the weapon and base set the luck
    return spare ? doing(p.lead, spare) : p;
  }

  function stageDecision(s, ctx) {
    const { cfg, backedOff, shipCharm, raids } = ctx;
    const route = routeFor(s, ctx);
    const lead = s.isIntercepting || raids.isActive() ? 'Raid' : s.inFlight ? 'In flight' : 'Docked';
    const fuel = fuelAction(s, ctx);
    if (s.isIntercepting) {
      const r = raidDecision(s, ctx);
      return r.action || !fuel ? r : doing(lead, fuel);   // weapon / charm / bait setup first, then cannonballs
    }
    if (fuel) return doing(lead, fuel);
    if (raids.isActive()) {
      if (backedOff('raid')) return decision(lead, 'Raid over, trap restore backing off', true);
      return doing(lead, { kind: 'raid', label: 'Restore trap', done: '', run: () => raids.restore() });
    }
    const cleanup = shipCharm.cleanupAction(s);
    if (cleanup) return doing(lead, cleanup);

    if (s.inFlight) {
      const head = `${s.shipName || 'shipment'}, ${s.hunts} hunts left`;
      if (!cfg.autoBait) {
        const wpn = trapStep(s, ctx);
        return wpn ? doing(lead, wpn) : decision(lead, `${head} (bait swap off)`);
      }
      const { cheese: want, capped, keep, reason, unprotected } = route.flightBait();
      const full = capped ? ` · intel ${s.shipIntel}/${INTEL_CAP}, Swiss` : unprotected !== want ? ` · ${reason}` : '';
      if (s.baitKey === want) {
        const wpn = trapStep(s, ctx);
        if (wpn) return doing(lead, wpn);
        const luck = shipCharm.luckAction(s);
        if (luck) return doing(lead, luck);
        return decision(lead, `${head}, ${armedText(s, BAITS[want].label)}${full}${shipCharm.note ? ` · ${shipCharm.note}` : ''}`);
      }
      if (s[want] <= keep) {
        if (CRAFTS[want] && cfg.autoCraft) {
          const c = want === 'swiss' ? craftDecision(s, ctx) : craftDecision(s, ctx, want, keep + 2);
          if (c.action) return doing(lead, c.action);
          return decision(lead, `${head}, ${s[want] > 0 ? `${CRAFTS[want].label} at your Min` : `out of ${CRAFTS[want].label}`}. ${c.note}`, !!c.warn);
        }
        return decision(lead, `${head}, ${s[want] > 0 ? `${BAITS[want].label} at your Min` : `out of ${BAITS[want].label}`}`);
      }
      if (backedOff('bait')) return decision(lead, `${head}, bait swap backing off`, true);
      const why = capped ? ` (location at ${s.shipIntel} intel)` : '';
      return doing(lead, { kind: 'bait', label: `Arm ${BAITS[want].label}${why}`, run: () => armBait(want) });
    }

    // Docked: a raid, else a launch, else the docked bait. `note` says why nothing launched.
    let note = '';
    let warn = false;
    if (cfg.autoRaid && !s.isShipping) {
      const raid = route.raid();
      if (raid) {
        if (s.bocconcini < RAID_MIN_BOCCONCINI) {
          const c = cfg.autoCraft ? craftDecision(s, ctx, 'bocconcini', RAID_MIN_BOCCONCINI) : { note: 'auto-craft off' };
          if (c.action) return doing(lead, c.action);
          note = `${raid.name} raid ready, need ${RAID_MIN_BOCCONCINI} Bocconcini (${c.note})`;
          warn = !!c.warn;
        } else if (!s.ui.raidButton && !s.ui.raidDialog) {
          note = `${raid.name} raid ready, open Camp to start`;
        } else if (backedOff('raidStart')) {
          note = 'Raid start retry backing off';
          warn = true;
        } else {
          return doing(lead, { kind: 'raidStart', label: `Start ${raid.name} raid`, done: '', run: () => startRaid(raid) });
        }
      }
    }
    if (cfg.autoLaunch && !s.isShipping) {
      const { sh, cheese, keep, skipped, allCapped, hold } = route.launch();
      if (skipped) note = note ? `${note} · ${skipped}` : skipped;
      if (hold) {
        note = note ? `${note} · ${hold}` : hold;
      } else if (!sh) {
        note = allCapped
          ? `${skipped}, every affordable route is full; start a raid or wait for rotation`
          : 'No shipment affordable above reserves';
        warn = false;
      } else if (!s.ui.shipButtons[sh.type] && !s.ui.shipDialog) {
        note = `Ready for ${sh.label}, open Camp to launch`;
        warn = false;
      } else {
        if (cheese === 'bocconcini' && s.bocconcini <= keep) {
          const c = cfg.autoCraft ? craftDecision(s, ctx, 'bocconcini', keep + 2) : { note: `Need Bocconcini for ${sh.label} (auto-craft off)` };
          if (c.action) return doing(lead, c.action);
          note = c.note;
          warn = !!c.warn;
        } else if (cheese === 'swiss' && s.swiss < MIN_SWISS) {
          const c = cfg.autoCraft ? craftDecision(s, ctx) : { note: `Need ${MIN_SWISS} Swiss to launch (auto-craft off)` };
          if (c.action) return doing(lead, c.action);
          note = c.note;
          warn = !!c.warn;
        } else if (backedOff('launch')) {
          note = 'Launch retry backing off';
          warn = true;
        } else {
          const label = `Launch ${SHIP_SHORT[sh.type]} Shipment (${BAITS[cheese].label})`;
          return doing(lead, { kind: 'launch', label, done: '', run: () => launchShipment(sh, cheese) });
        }
      }
    }
    return dockedBaitDecision(s, ctx, route.dockedBait(), note, warn);
  }

  // `bait`: the Stage bait policy's answer for the dock.
  function dockedBaitDecision(s, ctx, bait, note, warn) {
    const { cfg, backedOff } = ctx;
    const choice = bait.cheese;
    const parts = note ? [note] : [];
    const docked = (tail, w = warn) => decision('Docked', [...parts, tail].filter(Boolean).join(' · '), w);
    const wpn = trapStep(s, ctx);
    if (!cfg.autoBait || choice === 'none') return wpn ? doing('Docked', wpn) : docked('');
    if (backedOff('bait')) return docked('bait swap backing off', true);
    if (BAITS[choice]) {
      // Only the selected cheese; no switching to another one when it runs out.
      const want = choice;
      if (s.baitKey === want) {
        if (wpn) return doing('Docked', wpn);
        const luck = s.luckTarget && ctx.shipCharm.luckAction(s);   // Map mode: a docked boss (Cluttergrin)
        return luck ? doing('Docked', luck) : docked(armedText(s, BAITS[want].label));
      }
      const keep = bait.keep;
      if (s[want] > keep) return doing('Docked', { kind: 'bait', label: `Arm ${BAITS[want].label} (docked)`, run: () => armBait(want) });
      if (want === 'bocconcini' && cfg.autoCraft) {
        const c = craftDecision(s, ctx, want, keep + 2);
        if (c.action) return doing('Docked', c.action);
        parts.push(c.note);
      } else parts.push(s[want] > 0 ? `${BAITS[want].label} at your Min` : `out of ${BAITS[want].label}`);
    }
    const premium = s.baitKey === 'swiss' || s.baitKey === 'bocconcini' || s.baitKey === 'romano';
    if (s.bait.armed && (choice === 'disarm' || premium)) {
      return doing('Docked', { kind: 'bait', label: 'Disarm bait (docked)', run: () => disarmBait() });
    }
    return docked(s.bait.armed ? 'bait idle' : choice === 'disarm' && bait.reason ? `disarmed, ${bait.reason}` : 'disarmed');
  }

  // Intercepting a raid: raid setup, Bocconcini (armed or crafted), the weapon (Auto Trap), the raid charm.
  function raidDecision(s, ctx) {
    const { cfg, raids } = ctx;
    const r = s.raid;
    const head = `${r.name}, ${r.hunts} hunts left`;
    const init = raids.initAction(s);
    if (init) return doing('Raid', init);
    if (cfg.autoBait && s.baitKey !== 'bocconcini') {
      if (s.bocconcini > 0) return doing('Raid', { kind: 'bait', label: 'Arm Aurora Bocconcini (raid)', run: () => armBait('bocconcini') });
      if (cfg.autoCraft) {
        const c = craftDecision(s, ctx, 'bocconcini', Math.max(2, r.hunts));
        if (c.action) return doing('Raid', c.action);
        return decision('Raid', `${head}, out of Bocconcini. ${c.note}`, !!c.warn);
      }
      return decision('Raid', `${head}, out of Bocconcini`);
    }
    const wpn = trapStep(s, ctx);
    if (wpn) return doing('Raid', wpn);
    const step = raids.stepAction(s);
    if (step) return doing('Raid', step);
    return decision('Raid', `${head}${raids.note ? ` · ${raids.note}` : ''}`);
  }
  // #endregion decision

  /* ------------------------------------------------------------------ *
   * Actions
   * ------------------------------------------------------------------ */
  function trapControl() {
    const TC = window.hg && window.hg.utils && window.hg.utils.TrapControl;
    if (!TC) throw new Error('hg.utils.TrapControl not found');
    return TC;
  }

  // TrapControl.go(successCallback, errorCallback) does not return a promise.
  function goChain(chain) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('TrapControl timed out')), 15000);
      chain.go(
        () => { clearTimeout(timer); resolve(); },
        () => { clearTimeout(timer); reject(new Error('TrapControl request failed')); }
      );
    });
  }

  async function setFuel(on) {
    const btn = $1(SEL.hudFuelToggle);
    if (!btn) throw new Error('cannonball toggle not found');
    btn.click();
    if (!(await waitFor(() => { const q = getQuest(); return !!(q && q.is_fuel_enabled) === on; }, 8000))) {
      throw new Error(`cannonballs did not turn ${on ? 'on' : 'off'}`);
    }
  }

  async function armBait(key) {
    const b = BAITS[key];
    await goChain(trapControl().armItem(b.type, 'bait'));
    if (!(await waitFor(() => b.re.test(currentBait().name), 5000))) {
      throw new Error(`bait did not change to ${b.label}`);
    }
  }

  async function disarmBait() {
    await goChain(trapControl().disarmBait());
    if (!(await waitFor(() => !currentBait().armed, 5000))) throw new Error('bait did not disarm');
  }

  function closeHudDialog() {
    const btn = $1(SEL.hudDialogClose);
    if (btn && $1(SEL.hudDialog)) btn.click();
  }

  function closeShipDialog() {
    const dlg = $1(SEL.shipDialog);
    if (!dlg) return;
    const cancel = $1(SEL.shipCancel, dlg) || $1('.jsDialogClose', dlg);
    if (cancel) cancel.click();
  }

  /* ------------------------------------------------------------------ *
   * Raids: weapon by power type + luck charms via the Minluck & CRE tool
   * ------------------------------------------------------------------ */
  const RAID_KEY = 'mhCeruleanSkyport.raid.v1';

  const raidKV = jsonStore(RAID_KEY);
  const raidStore = Object.assign({ active: null, minluck: {} }, raidKV.load());
  const saveRaidStore = () => raidKV.save(raidStore);
  let gearCache = null;

  // The game's inventory reads as a promise of an item list: by class (with stats) or by item type.
  function inventory(byClass, which) {
    return new Promise((resolve, reject) => {
      const UI = window.hg && window.hg.utils && window.hg.utils.UserInventory;
      if (!UI) { reject(new Error('hg.utils.UserInventory not found')); return; }
      const t = setTimeout(() => reject(new Error('inventory request timed out')), 10000);
      const ok = (d) => { clearTimeout(t); resolve(Array.isArray(d) ? d : Object.values(d || {})); };
      const fail = () => { clearTimeout(t); reject(new Error('inventory request failed')); };
      if (byClass) UI.getItemsByClass(which, true, ok, fail);
      else UI.getItems(which, ok, fail);
    });
  }

  async function getGear(force) {
    if (!force && gearCache && Date.now() - gearCache.at < 60000) return gearCache;
    const list = await inventory(true, ['weapon', 'trinket']);
    const weapons = list.filter((i) => i.classification === 'weapon' && toNum(i.quantity) > 0)
      .map((i) => ({ type: i.type, name: i.name, powerType: i.power_type_name, luck: toNum(i.luck), power: toNum(i.power) }));
    const charms = list.filter((i) => i.classification === 'trinket' && toNum(i.quantity) > 0)
      .map((i) => ({ type: i.type, name: i.name, luck: toNum(i.luck), qty: toNum(i.quantity) }));
    gearCache = { at: Date.now(), weapons, charms };
    return gearCache;
  }

  // Everything armed that a trap decision can depend on. Each module re-checks when this changes, so no
  // module has to list (and risk forgetting) the parts it cares about.
  function trapSignature() {
    const u = window.user || {};
    return `${u.weapon_name || ''}|${u.base_name || ''}|${u.bait_name || ''}|${u.trinket_name || ''}`;
  }

  function armedGear(gear) {
    const u = window.user || {};
    return {
      weapon: gear.weapons.find((w) => w.name === u.weapon_name) || null,
      charm: u.trinket_name ? (gear.charms.find((c) => c.name === u.trinket_name) || { name: u.trinket_name, luck: 0, type: null }) : null,
      luck: toNum(u.trap_luck),
    };
  }

  async function armGear(type, classification, name) {
    await goChain(trapControl().armItem(type, classification));
    const field = { weapon: 'weapon_name', base: 'base_name' }[classification] || 'trinket_name';
    if (!(await waitFor(() => (window.user || {})[field] === name, 6000))) throw new Error(`${name} did not arm`);
    gearCache = null;
  }

  async function disarmCharm() {
    if (!(window.user || {}).trinket_name) return;
    await goChain(trapControl().disarmTrinket());
    if (!(await waitFor(() => !(window.user || {}).trinket_name, 6000))) throw new Error('charm did not disarm');
    gearCache = null;
  }

  // Reads the overall minimum luck from the Minluck & CRE tool for the current trap and location.
  async function readMinluck() {
    const btn = $1(SEL.minluckButton);
    if (!btn) throw new Error('Minluck & CRE tool not found (open Camp, check it is enabled)');
    await sleep(1500); // the tool refreshes its mouse list after each trap change
    btn.click();
    const luckNow = () => toNum((window.user || {}).trap_luck);
    const shown = await waitFor(() => {
      const l = $1(SEL.minluckLuck);
      return l && toNum(l.textContent) === luckNow() ? l : null;
    }, 8000);
    if (!shown) throw new Error('Minluck tool did not show the current trap');
    await sleep(2500); // let a pending refresh re-render the open box
    const td = $1(SEL.minluckOverall);
    const text = td ? td.textContent.trim() : '';
    const closeBtn = $1(SEL.minluckClose);
    if (closeBtn) closeBtn.click();
    if (text === '∞') return Infinity;
    const n = parseInt(text, 10);
    if (!(n > 0)) throw new Error(`Minluck tool gave no overall value ("${text}")`);
    return n;
  }

  // Minluck formula from the Minluck & CRE tool (credits: Beeejk and Neb).
  function mouseMinluck(power, effPct) {
    const eff = effPct / 100;
    if (eff === 0) return Infinity;
    let ml = Math.ceil(Math.ceil(Math.sqrt(power / 2)) / Math.min(eff, 1.4));
    if (ml >= 9999) return Infinity;
    if (!(2 * Math.pow(Math.floor(Math.min(1.4, eff) * ml), 2) >= power)) ml += 1;
    return ml;
  }

  let miceCache = null;

  // Mice the game says can be caught right now (same endpoint the Minluck tool uses).
  async function fetchCurrentMice() {
    const u = window.user || {};
    const key = `${u.environment_id}|${u.bait_item_id}|${JSON.stringify((getQuest() || {}).current_raid || '')}`;
    if (miceCache && miceCache.key === key && Date.now() - miceCache.at < 30000) return miceCache.mice;
    const res = await fetch('/managers/ajax/users/getmiceeffectiveness.php', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `sn=Hitgrab&hg_is_ajax=1&uh=${encodeURIComponent(u.unique_hash || '')}`,
    });
    const json = await res.json();
    const mice = [];
    for (const group of Object.values((json && json.effectiveness) || {})) {
      for (const m of (group && group.mice) || []) if (m && m.name) mice.push(m.name);
    }
    miceCache = { key, at: Date.now(), mice };
    return mice;
  }

  // Overall minluck per power type from the built-in table, or null if any current mouse is unknown.
  async function builtinMinluck(powerTypes) {
    let mice;
    try { mice = await fetchCurrentMice(); } catch (e) { return null; }
    if (!mice.length || !mice.every((n) => MICE[n])) return null;
    const values = {};
    for (const pt of powerTypes) {
      const idx = POWER_TYPES.indexOf(pt);
      values[pt] = idx < 0 ? Infinity : Math.max(...mice.map((n) => mouseMinluck(MICE[n][0], MICE[n][1][idx])));
    }
    return values;
  }

  // Minluck source order, in one place: built-in table → Minluck tool → `fallback` (FALLBACK_LUCK).
  // Seams: table(powerTypes) -> { [powerType]: minluck } | null, toolAvailable(), readTool(), log(msg, level).
  function makeMinluck({ table, toolAvailable, readTool, fallback, log }) {
    return {
      fallback,
      readTool,

      // The armed power type: { value, source: 'table' | 'tool' | 'fallback' }.
      async current(powerType) {
        const t = await table([powerType]);
        if (t && isFinite(t[powerType])) return { value: t[powerType], source: 'table' };
        if (toolAvailable()) {
          try { return { value: await readTool(), source: 'tool' }; } catch (e) { log(`Minluck tool: ${e.message}`, 'error'); }
        }
        return { value: fallback, source: 'fallback' };
      },

      // Several power types at once (raid weapon choice): the table answers all of them ({ source: 'table',
      // values }), else 'tool' (each weapon is armed and measured) or 'fallback'.
      async forTypes(powerTypes) {
        const values = await table(powerTypes);
        if (values) return { source: 'table', values };
        return { source: toolAvailable() ? 'tool' : 'fallback', values: null };
      },
    };
  }

  const minluck = makeMinluck({
    table: (powerTypes) => builtinMinluck(powerTypes),
    toolAvailable: () => !!$1(SEL.minluckButton),
    readTool: () => readMinluck(),
    fallback: FALLBACK_LUCK,
    log: (msg, level) => log(msg, level),
  });

  // Charm choice for the current setup; returns a short note for the panel.
  // Returns { note, short }: `short` when even the chosen charm (or no charm above the minimum) leaves the
  // luck below minluck.
  // `extra`: luck the Denture adds when Charm first arms it because no charm is enough (raids; 0 otherwise).
  async function applyLuckCharm(minluck, gear, source, onArm, extra = 0) {
    const cur = armedGear(gear);
    const luckNoCharm = cur.luck - (cur.charm ? cur.charm.luck : 0);
    const need = minluck - luckNoCharm;
    const src = source === 'fallback' ? ` [target ${FALLBACK_LUCK}, minluck unknown]` : source === 'tool' ? ' [Minluck tool]' : '';
    if (need <= 0) {
      if (cur.charm && cur.charm.luck > 0) await disarmCharm();
      return { note: `luck ${luckNoCharm}/${minluck}, no charm needed${src}`, short: false };
    }
    let pick = chooseCharm(gear.charms, need);
    const denture = extra > 0 && (!pick || !pick.enough);
    if (denture) {
      if (need <= extra) {
        if (cur.charm && cur.charm.luck > 0) await disarmCharm();
        return { note: `luck ${luckNoCharm + extra}/${minluck} with the ${DENTURE.short}, no charm needed${src}`, short: true };
      }
      pick = chooseCharm(gear.charms, need - extra) || pick;
    }
    if (!pick) return { note: `luck ${luckNoCharm}/${minluck}, no luck charm above ${charmMin()}${src}`, short: true };
    if (!cur.charm || cur.charm.name !== pick.charm.name) {
      if (onArm) onArm(pick.charm.name);
      await armGear(pick.charm.type, 'trinket', pick.charm.name);
    }
    const total = luckNoCharm + (denture ? extra : 0) + pick.charm.luck;
    return { note: `${pick.charm.name} +${pick.charm.luck}${denture ? ` + ${DENTURE.short}` : ''} → luck ${total}/${minluck}${total >= minluck ? '' : ' (not guaranteed)'}${src}`,
      short: denture || !pick.enough };
  }

  // One raid at a time: setup (the raid's luck charm, after Auto Trap has picked the weapon) → done, and the
  // charm comes off after the raid. The stored record also caches Minluck tool readings per raid and power type.
  // Seams: storage { load, save }, gear { list() }, trap { weapon(), trinket(), signature(), powerType(), disarmCharm() },
  // minluck (makeMinluck), luck { apply(minluck, gear, source) -> note }, plus config(), backedOff(kind), log(msg)
  // and onStart() (the raid takes over the charm), farm { active(), home() } (the Chrome Base farm comes back after).
  function makeRaid({ storage, gear, trap, minluck, luck, config, backedOff, log, onStart, farm }) {
    const store = storage.load();
    if (store.active && store.active.phase === 'weapon') store.active.phase = 'charm';   // older builds picked the weapon here
    delete store.pending;
    const save = () => storage.save();
    const activeFor = (name) => (store.active && store.active.name === name ? store.active : null);

    function init(r) {
      store.active = { name: r.name, phase: 'charm', weaponName: null, charmName: null, note: '' };
      save();
      onStart();
    }

    async function charmStep(r, a) {
      a.weaponName = trap.weapon();
      if (!config().luckCharmsRaid) {
        a.note = 'luck charms off for raids';
        a.charmTouched = false;
        a.charmName = null;
        a.phase = 'done';
        save();
        return;
      }
      a.charmTouched = true;
      // Minluck for the armed weapon's type; if the lookup falls back, an earlier Minluck tool reading for it.
      const pt = trap.powerType();
      const cur = await minluck.current(pt);
      const cached = cur.source === 'fallback' ? store.minluck[`${r.name}|${pt}`] : null;
      const ml = cached != null ? { value: cached === 'inf' ? Infinity : cached, source: 'tool' } : cur;
      const res = await luck.apply(ml.value, await gear.list(), ml.source);
      a.note = res.note;
      a.short = res.short;   // read by Auto Base ('Charm first': the Denture only when no charm is enough)
      a.charmName = trap.trinket();
      a.signature = trap.signature();
      a.phase = 'done';
      save();
      log(`✔ Raid luck: ${a.note}`);
    }

    // After a raid: the raid's charm off (left alone if raids didn't use charms), or the Chrome Base farm back on.
    // Auto Trap picks the weapon.
    async function restore() {
      const a = store.active;
      const touched = !a || a.charmTouched !== false;
      const farming = touched && !!farm && farm.active();
      if (farming) await farm.home();
      else if (touched) await trap.disarmCharm();
      store.active = null;
      save();
      log(`✔ Raid over${farming ? ', Chrome farm back' : touched ? ', charm removed' : ''}`);
    }

    return {
      get store() { return store; },
      get note() { return store.active ? store.active.note || '' : ''; },
      // For the current raid: true when the charm can't reach minluck, false when it can, null until checked.
      short(s) {
        const a = s.isIntercepting && s.raid && activeFor(s.raid.name);
        return a && a.phase === 'done' && typeof a.short === 'boolean' ? a.short : null;
      },
      isActive: () => !!store.active,

      // Every tick: a finished setup re-checks the charm when anything armed changed since it was picked
      // (you swap the charm or weapon, Auto Base takes the Denture off when the Toothlets run out…).
      sync(s) {
        const a = s.isIntercepting && activeFor(s.raid.name);
        if (!a || a.phase !== 'done') return;
        // A raid set up by an older version has no signature: check its charm once against the current trap.
        if (!a.signature || trap.signature() !== a.signature) {
          a.phase = 'charm';
          save();
        }
      },

      // Intercepting a raid this module isn't tracking yet.
      initAction(s) {
        if (activeFor(s.raid.name)) return null;
        return { kind: 'raid', label: `Raid setup (${s.raid.name})`, done: '', run: async () => init(s.raid) };
      },

      // The charm step while the setup isn't done.
      stepAction(s) {
        const a = activeFor(s.raid.name);
        if (!a || a.phase === 'done' || backedOff('raid')) return null;
        return { kind: 'raid', label: `Raid charm (${s.raid.name})`, done: '', run: () => charmStep(s.raid, a) };
      },

      restore,
    };
  }

  const raids = makeRaid({
    storage: { load: () => raidStore, save: () => saveRaidStore() },
    gear: { list: () => getGear(true) },
    trap: {
      weapon: () => (window.user || {}).weapon_name,
      signature: () => trapSignature(),
      trinket: () => (window.user || {}).trinket_name || null,
      powerType: () => (window.user || {}).trap_power_type_name,
      disarmCharm: () => disarmCharm(),
    },
    minluck,
    luck: {
      apply: async (ml, g, source) => (farm.active() ? farm.apply(ml, source, { isIntercepting: true })
        : applyLuckCharm(ml, g, source, null, await base.raidBoost())),
    },
    config: () => cfg,
    backedOff: (kind) => backedOff(kind),
    log: (msg) => log(msg),
    onStart: () => shipCharm.raidStarted(),
    farm: { active: () => farm.charmMode(), home: () => farm.goHome() },
  });

  /* ------------------------------------------------------------------ *
   * Ship charms: luck charms this script armed for a shipment
   * ------------------------------------------------------------------ */
  const SHIP_CHARM_KEY = 'mhCeruleanSkyport.shipCharm.v1';

  // Only a ship charm is ever swapped or removed on shipments; any other charm is yours. `charm` is the
  // armed ship charm, `pending` the one being armed (an arm that times out but lands later is still ours).
  // Seams: storage { load, save }, trap { trinket, signature, disarm }, luck { apply(onArm) -> note },
  // plus config(), raidActive(), backedOff(kind) and log(msg).
  // farm { active() }: the Chrome Base farm is on (luck.farm(s) runs the luck check; your Chrome Charm is never spare).
  function makeShipCharm({ storage, trap, luck, config, raidActive, backedOff, log, farm }) {
    const own = Object.assign({ charm: null, pending: null }, storage.load());
    const farming = () => !!farm && farm.active();
    let note = '';         // last luck result, shown in the panel
    let checkedKey = null; // shipment + trap setup the luck check last ran for
    let spareKey = null;   // stage + trap setup the spare charm check last ran for

    const owns = (name) => !!name && (name === own.charm || name === own.pending);
    const save = () => storage.save({ charm: own.charm, pending: own.pending });
    function release() {
      if (!own.charm && !own.pending) return;
      own.charm = own.pending = null;
      save();
    }
    const setupKey = (s) => `${s.shipType}|${trap.signature()}`;
    // 'always', or 'bocconcini' only while Aurora Bocconcini is the armed bait.
    const wanted = (s) => config().luckCharmsNormal === 'always'
      || (config().luckCharmsNormal === 'bocconcini' && s.baitKey === 'bocconcini');

    // Your charm: off only when the trap catches everything here without it.
    async function spareStep(s) {
      const r = await luck.spare();
      note = r.note;
      spareKey = setupKey(s);
      log(`${r.removed ? '✔ ' : ''}Charm: ${note}`);
    }

    async function luckStep(s) {
      if (farming()) {
        release();
        note = await luck.farm(s);
        checkedKey = setupKey(s);
        log(`✔ Shipment luck: ${note}`);
        return;
      }
      const armed = trap.trinket();
      if (armed && !owns(armed)) {
        release();
        checkedKey = setupKey(s);
        await spareStep(s);
        return;
      }
      note = await luck.apply((name) => { own.pending = name; save(); }, s);
      checkedKey = setupKey(s);
      own.charm = trap.trinket();
      own.pending = null;
      save();
      log(`✔ Shipment luck: ${note}`);
    }

    return {
      owns,
      wanted,
      get note() { return note; },

      // Every tick: shipment charms set to Off hands the charm over to you, however Off was set.
      sync() {
        if (config().luckCharmsNormal === 'off') release();
      },

      // A raid manages (and later removes) its own charm.
      raidStarted: release,

      // 'Only with Bocconcini': the ship charm comes off as soon as another bait is armed (Swiss after
      // Bocconcini runs out, or the docked bait). Call before launch and raid decisions.
      cleanupAction(s) {
        if (!own.charm && !own.pending) return null;
        if (config().luckCharmsNormal !== 'bocconcini' || s.isIntercepting || raidActive() || s.baitKey === 'bocconcini') return null;
        const charm = trap.trinket();
        if (!owns(charm)) { release(); return null; }
        if (backedOff('luck')) return null;
        const label = `Remove ${charm} (Bocconcini not armed)`;
        return { status: label, kind: 'luck', label, run: async () => {
          await trap.disarm();
          release();
          note = '';
          checkedKey = null;
        } };
      },

      // A charm you armed, docked or on a shipment (raids manage their own): once per stage and trap setup,
      // removed when the luck without it reaches minluck (known minluck only). Shipment charms Off: never.
      spareAction(s) {
        const armed = trap.trinket();
        if (!armed || owns(armed) || s.isIntercepting || raidActive() || config().luckCharmsNormal === 'off' || farming()) return null;
        if (spareKey === setupKey(s) || backedOff('luck')) return null;
        return { kind: 'luck', label: `Charm check (${armed})`, done: '', run: () => spareStep(s) };
      },

      // In flight with the right bait armed: a luck check when wanted and the setup changed since the last one.
      luckAction(s) {
        if (!wanted(s) || checkedKey === setupKey(s) || backedOff('luck')) return null;
        return { kind: 'luck', label: 'Luck check (shipment)', done: '', run: () => luckStep(s) };
      },
    };
  }

  const shipCharm = makeShipCharm({
    storage: jsonStore(SHIP_CHARM_KEY),
    trap: {
      trinket: () => (window.user || {}).trinket_name || null,
      signature: () => trapSignature(),
      disarm: () => disarmCharm(),
    },
    luck: {
      async apply(onArm, s) {
        const ml = await minluck.current((window.user || {}).trap_power_type_name);
        if (farm.active()) return (await farm.apply(ml.value, ml.source, s, onArm)).note;   // Chrome Base: Skull
        const r = await applyLuckCharm(ml.value, await getGear(true), ml.source, onArm);
        return r.note;
      },
      async spare() {
        const gear = await getGear(true);
        const ml = await minluck.current((window.user || {}).trap_power_type_name);
        const v = spareVerdict(armedGear(gear), ml);
        if (v.remove) await disarmCharm();
        return { removed: v.remove, note: v.note };
      },
      async farm(s) {
        const ml = await minluck.current((window.user || {}).trap_power_type_name);
        return (await farm.apply(ml.value, ml.source, s)).note;
      },
    },
    config: () => cfg,
    raidActive: () => raids.isActive(),
    backedOff: (kind) => backedOff(kind),
    log: (msg) => log(msg),
    farm: { active: () => farm.charmMode() },
  });

  /* ------------------------------------------------------------------ *
   * Auto Trap: the weapon for every stage
   * ------------------------------------------------------------------ */
  // Role 'claw' while Gouda or SUPER|brie+ is armed: the C.L.A.W. Machine doubles Corsair's Curds, which those
  // mice drop on every catch (without one, the luckiest Law weapon). Role 'law' while Swiss, Romano or Bocconcini
  // is armed: Skyport shipment mice are all Law. Role 'raid' while intercepting: the raid location's allowed
  // power types, the luckiest weapon that reaches minluck with the best raid charm (else the luckiest).
  // Seams: gear { list(), armed(gear) }, trap { weapon(), signature(), powerType(), arm(type, classification, name) },
  // minluck (makeMinluck), cache { get(key), set(key, minluck) } for Minluck tool readings per raid and type,
  // plus config(), charmMin(), backedOff(kind), log(msg).
  function makeWeapon({ gear, trap, minluck, cache, config, charmMin, backedOff, log }) {
    const STANDARD = ['gouda', 'superbrie'];
    const PREMIUM = ['swiss', 'romano', 'bocconcini'];
    const LABELS = { claw: 'Weapon check (curds)', law: 'Weapon check (shipment)', raid: 'Weapon check (raid)', boss: 'Weapon check (boss)' };
    let checkedKey = null;     // role (+ raid) and weapon the last check ran for
    const warned = new Set();  // "no weapon" lines, logged once each

    function role(s) {
      if (!config().autoTrap) return null;
      if (s.isIntercepting) return s.raid ? 'raid' : null;
      if (s.luckTarget) return 'boss';   // Map mode: a Sky Commander, picked like a raid
      if (STANDARD.includes(s.baitKey)) return 'claw';
      if (PREMIUM.includes(s.baitKey)) return 'law';
      return null;
    }

    // Docked / shipments: { weapon, reason } or null (no Law weapon).
    function pick(weapons, r) {
      const claw = r === 'claw' && weapons.find((w) => /C\.L\.A\.W\./i.test(w.name));
      if (claw) return { weapon: claw, reason: "doubles Corsair's Curds" };
      const law = weapons.filter((w) => w.powerType === 'Law').sort((a, b) => b.luck - a.luck || b.power - a.power)[0];
      if (!law) return null;
      return { weapon: law, reason: r === 'claw' ? 'no C.L.A.W. Machine, luckiest Law weapon' : 'luckiest Law weapon' };
    }

    // Raids (and boss targets, `charms`: shipment luck charms on): { weapon, reason }, { measure: weapon } (arm it, read the
    // Minluck tool next tick) or { none: types }.
    async function pickRaid(raid, g, charms = config().luckCharmsRaid) {
      const allowed = raid.powerTypes.length ? raid.powerTypes : [trap.powerType()];
      // Best (highest-luck) weapon per allowed type, types ordered by that luck.
      const best = allowed.map((pt) => g.weapons.filter((w) => w.powerType === pt).sort((x, y) => y.luck - x.luck || y.power - x.power)[0])
        .filter(Boolean).sort((x, y) => y.luck - x.luck);
      if (!best.length) return { none: allowed.join('/') };
      const topCharm = charms ? Math.max(0, ...g.charms.filter((c) => c.qty > charmMin()).map((c) => c.luck)) : 0;
      const cur = gear.armed(g);
      const baseLuck = cur.luck - (cur.weapon ? cur.weapon.luck : 0) - (cur.charm ? cur.charm.luck : 0);
      const ml = await minluck.forTypes(best.map((w) => w.powerType));
      const known = (w) => {
        if (ml.source === 'table') return ml.values[w.powerType];
        if (ml.source === 'fallback') return minluck.fallback;
        return cache.get(`${raid.name}|${w.powerType}`);
      };
      for (const w of best) {
        let v = known(w);
        if (v == null) {
          if (trap.weapon() !== w.name) return { measure: w };
          v = await minluck.readTool();
          cache.set(`${raid.name}|${w.powerType}`, v);
        }
        if (baseLuck + w.luck + topCharm >= v) return { weapon: w, reason: `${w.powerType}, reaches minluck ${v}` };
      }
      return { weapon: best[0], reason: `${best[0].powerType}, luckiest, minluck out of reach` };
    }

    // Role (+ raid) and the trap signature: a raid pick depends on the other luck too (base, charm).
    const key = (r, s) => `${r === 'raid' ? `raid:${s.raid.name}` : r === 'boss' ? `boss:${s.luckTarget.name}` : r}|${trap.signature()}`;

    async function check(r, s) {
      const g = await gear.list();
      const p = r === 'raid' ? await pickRaid(s.raid, g)
        : r === 'boss' ? await pickRaid(s.luckTarget, g, config().luckCharmsNormal !== 'off') : pick(g.weapons, r);
      if (p && p.measure) {   // measured on the next check, with this weapon armed
        await trap.arm(p.measure.type, 'weapon', p.measure.name);
        return;
      }
      if (!p || p.none) {
        const msg = `Auto Trap: no ${p ? p.none : 'Law'} weapon owned, weapon left alone`;
        if (!warned.has(msg)) log(msg);
        warned.add(msg);
      } else if (trap.weapon() !== p.weapon.name) {
        await trap.arm(p.weapon.type, 'weapon', p.weapon.name);
        log(`✔ Weapon: ${p.weapon.name} (${p.reason})`);
      }
      checkedKey = key(r, s);
    }

    return {
      role,
      pick,
      // A weapon check when the role (or raid) or the armed weapon changed since the last one.
      action(s) {
        const r = role(s);
        if (!r || checkedKey === key(r, s) || backedOff('weapon')) return null;
        return { kind: 'weapon', label: LABELS[r], done: '', run: () => check(r, s) };
      },
    };
  }

  const weapon = makeWeapon({
    gear: { list: () => getGear(true), armed: (g) => armedGear(g) },
    trap: {
      weapon: () => (window.user || {}).weapon_name,
      signature: () => trapSignature(),
      powerType: () => (window.user || {}).trap_power_type_name,
      arm: (type, classification, name) => armGear(type, classification, name),
    },
    minluck,
    cache: {
      get: (k) => { const v = raidStore.minluck[k]; return v === 'inf' ? Infinity : v; },
      set: (k, v) => { raidStore.minluck[k] = v === Infinity ? 'inf' : v; saveRaidStore(); },
    },
    config: () => cfg,
    charmMin: () => charmMin(),
    backedOff: (kind) => backedOff(kind),
    log: (msg) => log(msg),
  });

  /* ------------------------------------------------------------------ *
   * Auto Base: the Signature Series Denture Base while Toothlets last
   * ------------------------------------------------------------------ */
  const BASE_KEY = 'mhCeruleanSkyport.base.v1';
  // `luck`: 50 while Toothlets last (the inventory lists the uncharged 0).
  const DENTURE = { type: 'upgraded_denture_base', name: 'Signature Series Denture Base', short: 'Denture Base',
    charge: 'fulmina_charged_tooth_stat_item', luck: 50 };

  // The Denture Base has 3,750 power and 50 luck while any Ful'mina's Charged Toothlet is held (one decays per
  // catch). cfg.dentureBase says when: 'raid', 'ship' (raids + shipments) or 'always'. The base it replaces is
  // remembered (`prev`) and armed again when the Denture is no longer wanted. Only a Denture this script armed
  // is ever taken off; `pending` marks an arm in progress (one that times out but lands later is still ours).
  // Seams: storage { load, save }, gear { charge() -> { owned, toothlets }, bases() -> [{ type, name, luck }] },
  // trap { base(), signature(), arm(type, name) }, raid { short(s) } (the raid charm can't reach minluck: true /
  // false / null until checked), plus config(), backedOff(kind), log(msg), farm { active() } (the Chrome Base farm picks
  // the base while it is on).
  function makeBase({ storage, gear, trap, raid, config, backedOff, log, farm }) {
    // `yielded`: the stage in which you swapped the Denture off yourself; Auto Base waits for the next stage.
    const own = Object.assign({ prev: null, ours: false, pending: false, yielded: null }, storage.load());
    const farming = () => !!farm && farm.active();
    const save = () => storage.save({ prev: own.prev, ours: own.ours, pending: own.pending, yielded: own.yielded });
    let owned = null;       // Denture owned (null = not read yet)
    let toothlets = null;   // last Toothlet count read
    let hunt = 0;           // bumped on every horn: one check per hunt catches the Toothlets running out
    let checkedKey = null;
    const warned = new Set();

    const mode = () => config().dentureBase || 'off';
    const min = () => Math.max(0, toNum(config().toothletMin));
    const covers = (s) => (mode() === 'always') || (mode() === 'ship' && (s.isIntercepting || s.inFlight))
      || (mode() === 'raid' && s.isIntercepting);
    const stage = (s) => (s.isIntercepting ? 'raid' : s.inFlight ? 'ship' : 'docked');
    const charmFirst = () => config().basePrefer === 'charm' && config().luckCharmsRaid;
    const key = (s) => `${mode()}|${stage(s)}|${min()}|${charmFirst()}|${raid.short(s)}|${trap.signature()}|${hunt}`;
    // Your setting covers this stage and Toothlets are above the minimum (read by the last check or refresh).
    const allows = (s) => mode() !== 'off' && covers(s) && !!owned && toothlets > min() && own.yielded !== stage(s);

    function release() {
      own.prev = null;
      own.yielded = null;
      own.ours = own.pending = false;
      save();
    }

    // Why the Denture is not wanted (for the log), or '' when it is.
    function why(s) {
      if (mode() === 'off') return 'Auto Base off';
      if (!covers(s)) return s.isIntercepting ? 'raid' : s.inFlight ? 'shipment' : 'docked';
      if (!owned) return 'not owned';
      if (toothlets <= 0) return 'out of Toothlets';
      if (toothlets <= min()) return `Toothlets at minimum (${min()})`;
      // Charm first: on a raid the Denture only goes on once the best charm can't reach minluck, then stays.
      if (s.isIntercepting && charmFirst() && !own.ours && raid.short(s) !== true) return 'a charm is enough';
      return '';
    }

    async function check(s) {
      const c = await gear.charge();
      owned = c.owned;
      toothlets = c.toothlets;
      const armed = trap.base();
      if (own.pending) {          // an arm that never confirmed: ours only if it landed
        own.ours = armed === DENTURE.name;
        own.pending = false;
        if (!own.ours) own.prev = null;
        save();
      }
      if (own.ours && armed !== DENTURE.name) {
        log(`Base: you armed ${armed}, Auto Base leaves it this ${stage(s) === 'ship' ? 'shipment' : stage(s)}`);
        release();
        own.yielded = stage(s);
        save();
      }
      if (own.yielded && own.yielded !== stage(s)) { own.yielded = null; save(); }
      const reason = why(s) || (own.yielded ? 'you chose another base' : '');
      if (!reason && armed !== DENTURE.name) {
        own.prev = armed ? { type: ((await gear.bases()).find((b) => b.name === armed) || {}).type || null, name: armed } : null;
        own.pending = true;
        save();
        await trap.arm(DENTURE.type, DENTURE.name);
        own.ours = true;
        own.pending = false;
        save();
        log(`✔ Base: ${DENTURE.short} (${toothlets.toLocaleString()} Toothlets)`);
      } else if (reason === 'a charm is enough') {
        // nothing to do: the base you have stays on
      } else if (reason && own.ours) {
        const bases = (await gear.bases()).filter((b) => b.type !== DENTURE.type);
        let back = own.prev && bases.find((b) => b.type === own.prev.type || b.name === own.prev.name);
        let note = '';
        if (!back) {
          back = bases.slice().sort((a, b) => b.luck - a.luck)[0];
          note = own.prev ? `, ${own.prev.name} not owned` : '';
        }
        if (back) await trap.arm(back.type, back.name);
        release();
        log(`✔ Base: ${back ? back.name : 'none'} back (${reason}${note})`);
      } else if (mode() !== 'off' && covers(s) && owned === false && !warned.has('owned')) {
        warned.add('owned');
        log(`Auto Base: no ${DENTURE.name} owned, base left alone`);
      }
      checkedKey = key(s);
    }

    return {
      get toothlets() { return toothlets; },
      get owned() { return owned; },
      noteHunt() { hunt++; },

      // Toothlet count for the panel, read without touching the trap (also while Auto Base is off).
      async refresh() {
        try { const c = await gear.charge(); owned = c.owned; toothlets = c.toothlets; } catch (e) { /* next hunt */ }
      },

      // One line under the Base setting: Toothlets left and the base the Denture gives way to.
      hint() {
        if (mode() === 'off') return '';
        if (owned === false) return `You don't own the ${DENTURE.name}.`;
        const n = toothlets == null ? '? Toothlets' : toothlets <= 0 ? 'No Toothlets'
          : `${toothlets.toLocaleString()} Toothlets${toothlets <= min() ? ' (at minimum)' : ''}`;
        const armed = trap.base();
        if (farming()) return `${n} · While the Chrome Base farms: only when a luck check needs it.`;
        if (!own.ours && armed === DENTURE.name) return `${n} · You armed the Denture yourself: left on.`;
        // Plain words for a new player: when the Denture goes on, and which base comes back after.
        const other = own.ours ? (own.prev ? own.prev.name : 'your luckiest base') : armed || 'your base';
        const when = (charmFirst()
          ? { raid: 'Swaps in for raids when no charm is enough', ship: 'Swaps in for shipments, and for raids when no charm is enough',
            always: 'Stays on until the Toothlets run out (raids: only when no charm is enough)' }
          : { raid: 'Swaps in for raids', ship: 'Swaps in for raids and shipments',
            always: 'Stays on until the Toothlets run out' })[mode()];
        return `${n} · ${when}, then back to ${other}.`;
      },

      allows,

      // Charm first, on a raid: the luck the Denture adds if no charm is enough (0 when it wouldn't go on), so the
      // raid charm is picked once for the trap it makes.
      async raidBoost() {
        const r = { isIntercepting: true };
        if (!charmFirst() || !allows(r) || trap.base() === DENTURE.name) return 0;
        const armed = (await gear.bases()).find((b) => b.name === trap.base());
        return Math.max(0, DENTURE.luck - (armed ? armed.luck : 0));
      },

      action(s) {
        if (farming()) {   // the farm picks the base, the Denture included
          if (own.ours || own.pending) release();
          return null;
        }
        if (mode() === 'off' && !own.ours && !own.pending) return null;
        if (checkedKey === key(s) || backedOff('base')) return null;
        return { kind: 'base', label: 'Base check', done: '', run: () => check(s) };
      },
    };
  }

  const base = makeBase({
    storage: jsonStore(BASE_KEY),
    gear: {
      async charge() {
        const list = await inventory(false, [DENTURE.type, DENTURE.charge]);
        const qty = (type) => toNum((list.find((i) => i.type === type) || {}).quantity);
        return { owned: qty(DENTURE.type) > 0, toothlets: qty(DENTURE.charge) };
      },
      async bases() {
        return (await inventory(true, ['base'])).filter((i) => i.classification === 'base' && toNum(i.quantity) > 0)
          .map((i) => ({ type: i.type, name: i.name, luck: toNum(i.luck) }));
      },
    },
    trap: {
      base: () => (window.user || {}).base_name || null,
      signature: () => trapSignature(),
      arm: (type, name) => armGear(type, 'base', name),
    },
    raid: { short: (s) => raids.short(s) },
    config: () => cfg,
    backedOff: (kind) => backedOff(kind),
    log: (msg) => log(msg),
    farm: { active: () => farm.active() },
  });

  /* ------------------------------------------------------------------ *
   * Chrome Base farm: your Chrome Charm stays on unless more luck is needed
   * ------------------------------------------------------------------ */
  const FARM_KEY = 'mhCeruleanSkyport.chrome.v1';

  // cfg.chromeBase: 'skull' keeps the Chrome Base on (a Chrome Skull every 300 hunts; your charm settings own the
  // charm), 'charm' also keeps a Chrome Charm on it (rolled up a tier each hunt). The script arms them itself; where a
  // luck check runs (raids, Bocconcini shipments, a Map mode boss) farmPlan picks base and charm from stats and only
  // the parts that differ are armed; once no check applies, the farm goes back on. You swapping the base (or, with
  // charm, the charm) yourself: left alone for the rest of that stage (`yielded`). `left`: what the farm left armed.
  // Seams: storage { load, save }, gear { read(s) -> { cur, bases, charms } (farmPlan's inputs) }, trap { base(),
  // trinket(), arm(type, classification, name), disarm() }, config(), needs(s) (a luck check applies at this stage),
  // backedOff(kind), log(msg).
  function makeFarm({ storage, gear, trap, config, needs, backedOff, log }) {
    const own = Object.assign({ left: null, yielded: null, stage: null }, storage.load());
    const save = () => storage.save({ left: own.left, yielded: own.yielded, stage: own.stage });
    let missing = false;   // no Chrome Base owned (found when the farm tries to arm it)
    let noCharm = false;   // Skull + charm with no Chrome Charm left: the Chrome Base alone this stage
    let lastMode = null;
    const mode = () => config().chromeBase || 'off';
    const withCharm = () => mode() === 'charm' && !noCharm;
    const stageOf = (s) => (s.isIntercepting ? 'raid' : s.inFlight ? 'shipment' : 'docked');
    const active = () => mode() !== 'off' && !missing && own.yielded !== own.stage;
    const watched = () => (withCharm() ? `${trap.base() || ''}|${trap.trinket() || ''}` : trap.base() || '');
    // The game may roll the armed charm itself up a tier: any Chrome tier on the Chrome Base still farms.
    const atHome = () => trap.base() === CHROME.base && (!withCharm() || CHROME_CHARMS.test(trap.trinket() || ''));
    const label = () => (withCharm() ? 'Chrome Base + Chrome Charm' : 'Chrome Base');

    async function arm(base, charm, clear) {
      if (base && trap.base() !== base.name) await trap.arm(base.type, 'base', base.name);
      if (charm && trap.trinket() !== charm.name) await trap.arm(charm.type, 'trinket', charm.name);
      else if (!charm && clear && trap.trinket()) await trap.disarm();
      own.left = watched();
      save();
    }

    async function goHome() {
      const g = await gear.read({});
      if (!g.bases.some((b) => b.name === CHROME.base)) {
        missing = true;
        log('Chrome Base: none owned, farm off');
        return;
      }
      const charm = withCharm() ? g.charms.find((c) => c.name === CHROME.charm) || null : null;
      if (withCharm() && !charm) {
        noCharm = true;
        log('Chrome Base: no Chrome Charm left, farming the Skull this stage');
      }
      await arm({ type: CHROME.baseType, name: CHROME.base }, charm);
      log(`✔ ${label()} on`);
    }

    return {
      active,
      charmMode: () => active() && withCharm(),
      goHome,

      // Every tick: a new stage clears a step-aside; you changing what the farm left armed starts one.
      sync(s) {
        if (mode() !== lastMode) { lastMode = mode(); missing = false; }
        const st = stageOf(s);
        if (st !== own.stage) { own.stage = st; own.yielded = null; noCharm = false; save(); }
        if (!active()) return;
        if (own.left == null) {
          if (atHome()) { own.left = watched(); save(); }
          return;
        }
        const now = watched();
        if (now === own.left) return;
        const base = `${trap.base() || ''}|`;
        if (withCharm() && own.left.startsWith(base) && (!trap.trinket() || atHome())) {
          own.left = now;   // the charm ran out, or the game rolled it up a tier: not you
          save();
          return;
        }
        own.yielded = st;
        own.left = null;
        save();
        log(`Chrome Base: you changed the trap, left alone this ${st}`);
      },

      // A luck check while farming, in place of the charm pick: { note, short }. `onArm(name)` before a charm arms.
      async apply(ml, source, s, onArm) {
        const g = await gear.read(s);
        const p = farmPlan(g.cur, g.bases, g.charms, ml, withCharm() ? 'charm' : 'skull');
        const clear = !withCharm() && p.enough && !p.charm && !!g.cur.charm && g.cur.charm.luck > 0;
        if (p.charm && onArm && trap.trinket() !== p.charm.name) onArm(p.charm.name);
        await arm(p.base, p.charm, clear);
        const what = [p.base ? p.base.name : null, p.charm ? p.charm.name : 'no charm'].filter(Boolean).join(' + ');
        const unknown = source === 'fallback' ? ' [minluck unknown]' : '';
        return { note: `${what} → luck ${p.luck}/${ml === Infinity ? '∞' : ml}${p.enough ? '' : ' (not guaranteed)'}${unknown}`,
          short: !p.enough };
      },

      // No luck check applies (docked, shipment off Bocconcini, raid over): the farm goes (back) on.
      homeAction(s) {
        if (!active() || atHome() || needs(s) || backedOff('base')) return null;
        return { kind: 'base', label: `${label()} on`, done: '', run: () => goHome() };
      },

      // One line under the Chrome Base setting.
      hint() {
        if (mode() === 'off') return '';
        if (missing) return "You don't own the Chrome Base.";
        if (own.yielded && own.yielded === own.stage) return 'You changed the trap: left alone until the next stage.';
        if (atHome()) return mode() === 'charm' && !noCharm ? 'Farming: Chrome Base + Chrome Charm (Skull, charm upgrades).'
          : `Farming: Chrome Base (Skull every 300 hunts)${noCharm ? ', no Chrome Charm left' : ''}.`;
        if (!own.left) return `${label()} goes on at the next check.`;
        const now = [trap.base(), withCharm() ? trap.trinket() : null].filter(Boolean).join(' + ');
        return `Away for the ${own.stage}: ${now}, then back to ${label()}.`;
      },
    };
  }

  const farm = makeFarm({
    storage: jsonStore(FARM_KEY),
    gear: {
      // farmPlan's inputs: the armed trap and what you own, the Denture at its charged luck and only where Auto Base
      // allows it at stage `s`.
      async read(s) {
        const [g, list] = await Promise.all([getGear(true), inventory(true, ['base']), base.refresh()]);
        const charged = base.toothlets > 0;
        const all = list.filter((i) => i.classification === 'base' && toNum(i.quantity) > 0)
          .map((i) => ({ type: i.type, name: i.name, luck: i.type === DENTURE.type ? (charged ? DENTURE.luck : 0) : toNum(i.luck) }));
        const u = window.user || {};
        const cur = armedGear(g);
        const armedBase = u.base_name ? all.find((b) => b.name === u.base_name) || { name: u.base_name, luck: 0 } : null;
        return { cur: { luck: cur.luck, base: armedBase, charm: cur.charm }, charms: g.charms,
          bases: all.filter((b) => b.type !== DENTURE.type || base.allows(s)) };
      },
    },
    trap: {
      base: () => (window.user || {}).base_name || null,
      trinket: () => (window.user || {}).trinket_name || null,
      arm: (type, classification, name) => armGear(type, classification, name),
      disarm: () => disarmCharm(),
    },
    config: () => cfg,
    needs: (s) => raids.isActive() || (s.isIntercepting ? !!cfg.luckCharmsRaid
      : (s.inFlight || !!s.luckTarget) && shipCharm.wanted(s)),
    backedOff: (kind) => backedOff(kind),
    log: (msg) => log(msg),
  });

  // The Skyport map (Map mode): which map mice are left, the leave-last pick and Catch last mouse.
  // sync(relic) takes user.quests.QuestRelicHunter every tick and fetches the map's mice only when the map or
  // its caught count changes, or after a hunt (refresh()) (no timer: hidden tabs wake about once a minute). Only a Cerulean Skyport map
  // counts (event maps are ignored). Map gone or nothing left: "Map complete", pick cleared, onComplete().
  // A new map's first read: onNew() (Map mode takes it). Every read: onLoad() (the panel shows it at once).
  // Seams: storage { load, save }, fetchMap(id) -> Promise<{ remaining: [names] }>, onComplete(), onNew(),
  // onLoad(), log(msg).
  function makeMap({ storage, fetchMap, onComplete, onNew, onLoad, log }) {
    const SKYPORT_MAP = /^(rare )?cerulean skyport treasure map$/i;
    // `picked`: a leave-last choice exists for this map (the suggestion or yours), so suggest() leaves it alone.
    const own = Object.assign({ id: null, leaveLast: null, catchLast: false, picked: false }, storage.load());
    let snap = null;       // { id, name, rare, remaining } from the last fetch
    let present = false;   // the game lists a Skyport map (its mice may not have loaded yet)
    let seen = null;       // map id + caught count the last fetch was for
    let inflight = null;
    let failedAt = 0;      // a failed read is tried again on the next catch, or after a minute
    let fresh = false;     // a new map whose mice have not been read yet
    const save = () => storage.save({ id: own.id, leaveLast: own.leaveLast, catchLast: own.catchLast, picked: own.picked });
    function end() {
      snap = null;
      own.leaveLast = null;
      own.catchLast = false;
      own.picked = false;
      save();
      log('✔ Map complete');
      onComplete();
    }
    return {
      sync(relic) {
        const m = ((relic && relic.maps) || []).find((x) => SKYPORT_MAP.test(x.name || ''));
        present = !!m;
        if (!m) {
          seen = null;
          if (snap) end();
          return Promise.resolve();
        }
        const key = `${m.map_id}|${m.num_found}`;
        if (key === seen && failedAt && Date.now() - failedAt > 60000) seen = null;
        if (inflight || key === seen) return inflight || Promise.resolve();
        seen = key;
        if (String(own.id) !== String(m.map_id)) {   // the game sends the id as text or as a number
          own.id = m.map_id;
          snap = null;   // the old map's mice must not feed the new map's suggestion
          own.leaveLast = null;
          own.catchLast = false;
          own.picked = false;
          fresh = true;
          save();
        }
        inflight = fetchMap(m.map_id)
          .then((r) => {
            failedAt = 0;
            snap = { id: m.map_id, name: m.name, rare: !!m.is_rare, remaining: r.remaining };
            if (!snap.remaining.length) end();
            else if (fresh) { fresh = false; log(`Map: new ${snap.name}, ${snap.remaining.length} ${snap.remaining.length === 1 ? 'mouse' : 'mice'} left`); onNew(); }
            onLoad();
          })
          .catch((e) => { failedAt = Date.now(); log(`Map read failed: ${(e && e.message) || e}`); })
          .finally(() => { inflight = null; });
        return inflight;
      },
      // The saved leave-last pick, still protected (it guards before the map's mice have loaded).
      kept: () => (own.catchLast ? null : own.leaveLast),
      // A Skyport map is listed but its mice have not loaded yet.
      loading: () => present && !snap,
      snapshot: () => (snap ? Object.assign({}, snap, { leaveLast: own.leaveLast, catchLast: own.catchLast }) : null),
      setLeaveLast(name) {
        own.leaveLast = name || null;
        own.catchLast = false;
        own.picked = true;
        save();
      },
      // The planner's suggestion, taken once per map unless you already chose.
      suggest(name) {
        if (own.picked || !name) return;
        own.leaveLast = name;
        own.picked = true;
        save();
      },
      catchLast() {
        own.catchLast = true;
        save();
      },
      // After a hunt: read the map again on the next sync (the caught count in user.quests can lag behind a catch).
      refresh() {
        seen = null;
      },
    };
  }

  const MAP_KEY = 'mhCeruleanSkyport.map.v1';
  const map = makeMap({
    storage: jsonStore(MAP_KEY),
    // Read only: the map's mice, minus those any hunter on the map has caught.
    async fetchMap(id) {
      const body = new URLSearchParams({ sn: 'Hitgrab', hg_is_ajax: 1, uh: (window.user || {}).unique_hash || '', action: 'map_info', map_id: id });
      const res = await fetch('/managers/ajax/users/treasuremap_v2.php', { method: 'POST', body, credentials: 'include' });
      const m = (await res.json()).treasure_map;
      if (!m || !m.goals) throw new Error('no map data');
      const caught = new Set((m.hunters || []).flatMap((h) => (h.completed_goal_ids && h.completed_goal_ids.mouse) || []));
      return { remaining: (m.goals.mouse || []).filter((x) => !caught.has(x.unique_id)).map((x) => x.name) };
    },
    onComplete: () => setFocus('autopilot'),
    onNew: () => setFocus('map'),
    onLoad: () => scheduleTick(300),
    log: (msg) => log(msg),
  });

  function setFocus(focus) {
    if (cfg.focus === focus) return;
    cfg.focus = focus;
    saveConfig();
    if (panel) renderFocus();
  }

  // Map mode, every tick: the map snapshot and plan, the boss for the trap modules, the suggestion, the
  // hand-back and the one-time log lines. Fills s.map / s.luckTarget and returns the plan for decide().
  const waitText = (t, full = false) => {
    const who = `${t.mice.map(shortName).join(', ')} waiting`;
    if (t.wait === 'reserve') {
      return `${who}: ${STAGE_SHORT[t.stage]} needs ${t.short.need} ${t.short.item} (Reserves)${full ? `, you have ${t.short.have}` : ''}`;
    }
    const keep = boccKeep();
    return `${who}: no Bocconcini${keep ? ` above your Min (${keep})` : ''} and Auto Craft is off`;
  };
  function mapStep(s, u) {
    map.sync((u.quests || {}).QuestRelicHunter);
    s.map = map.snapshot();
    if (s.map && cfg.focus === 'map') {   // suggested once you use Map mode: until then the Autopilot runs as set
      const offered = mapPlan(s.map, s, cfg).suggest;
      map.suggest(offered);
      s.map = map.snapshot();
    }
    const plan = mapPlan(s.map, s, cfg, map.kept());
    if (cfg.focus === 'map' && map.loading()) plan.loading = true;
    s.luckTarget = bossTarget(plan, s);
    rt.plan = plan;
    // Bosses waiting for Bocconcini (Auto Craft off): said once when it starts, and when it is over.
    const wait = plan.active && plan.target && plan.target.wait ? waitText(plan.target) : '';
    if (wait !== (rt.mapWait || '')) {
      const was = rt.mapWait;
      rt.mapWait = wait;   // before log(): logging redraws the panel
      if (wait) log(`⚠ Map: ${wait}`);
      // Only when Map mode goes on hunting (not when it stops: hand-back, Focus Autopilot, map done).
      else if (was && plan.active && !plan.handBack && plan.target) log(`✔ Map: wait over, ${plan.target.earn ? `earning raid intel for ${shortName(plan.target.earn)}` : `hunting ${plan.target.mice.map(shortName).join(', ')}`}`);
    }
    if (!plan.active) return plan;
    for (const u2 of plan.unhuntable) {
      const line = `Map: ${u2.mouse} skipped (${u2.why})`;
      if (!rt.mapWarned.has(line)) { rt.mapWarned.add(line); log(line); }
    }
    if (plan.handBack) {
      setFocus('autopilot');
      const left = plan.unhuntable.map((x) => x.mouse);
      log(`✔ Map: back to the Autopilot${s.map.leaveLast ? `, ${s.map.leaveLast} left for last` : ''}${left.length ? ` · catch by hand: ${left.join(', ')}` : ''}`);
      rt.plan = mapPlan(s.map, s, cfg, map.kept());
      s.luckTarget = null;
      return rt.plan;
    }
    return plan;
  }

  async function startRaid(raid) {
    let view = $1(SEL.raidDialog);
    if (!view) {
      if ($1(SEL.hudDialog)) closeHudDialog();
      const btn = $1(SEL.hudRaidButton);
      if (!btn) throw new Error('"Locate Captain Crook" button not found');
      btn.click();
      view = await waitFor(() => { const v = $1(SEL.raidDialog); return isVisible(v) ? v : null; }, 8000);
      if (!view) throw new Error('raid dialog did not open');
    }

    // Handlers read e.target, so click the exact elements.
    const pick = await waitFor(() => $1(SEL.raidSelect(raid.type), view), 4000);
    if (!pick) throw new Error(`raid "${raid.name}" not offered`);
    pick.click();
    const bait = await waitFor(() => { const b = $1(SEL.raidBait(BAITS.bocconcini.type), view); return isVisible(b) ? b : null; }, 4000);
    if (!bait) throw new Error('Bocconcini not offered for the raid');
    if (!bait.classList.contains(SEL.raidBaitSelected)) bait.click();
    if (!bait.classList.contains(SEL.raidBaitSelected)) throw new Error('could not select Bocconcini');

    const disarmCb = $1(SEL.raidDisarmCheckbox, view);
    if (disarmCb && disarmCb.checked) disarmCb.click(); // leave bait armed; the script swaps it after the raid
    await sleep(300);

    const enter = $1(SEL.raidEnter, view);
    if (!enter) throw new Error('raid confirm button not found');
    enter.click();
    const ok = await waitFor(() => { const q = getQuest(); return (q && q.is_intercepting) || $1(SEL.raidView); }, 12000);
    if (!ok) throw new Error('raid start not confirmed by the game');
  }

  function closeRaidDialog() {
    const v = $1(SEL.raidDialog);
    if (!v) return;
    const popup = v.closest('#overlayPopup');
    const btn = (popup && $1('.jsDialogClose', popup)) || $1(SEL.raidCancel, v);
    if (btn) btn.click();
  }

  async function craftCheese(c, plan, before) {
    let view = $1(`${SEL.hudDialog} ${c.view}`);
    if (!view) {
      if ($1(SEL.hudDialog)) closeHudDialog();
      if ($1(SEL.shipDialog)) throw new Error('shipment dialog is open');
      const btn = $1(c.button);
      if (!btn) throw new Error(`${c.label} craft button not found`);
      btn.click();
      view = await waitFor(() => $1(`${SEL.hudDialog} ${c.view}`), 6000);
      if (!view) throw new Error('craft dialog did not open');
    }

    const ingredient = plan.recipe === 2 ? 'magic_essence_craft_item' : 'gold_stat_item';
    const recipe = [...view.querySelectorAll(SEL.craftRecipe)]
      .find((r) => r.querySelector(`[data-item-type="${ingredient}"]`));
    if (!recipe) throw new Error(`Recipe ${plan.recipe} not found in craft dialog`);

    const input = $1(SEL.craftQty, recipe);
    const button = $1(SEL.craftBtn, recipe);
    if (!input || !button) throw new Error('craft quantity/button not found');

    const max = toNum(($1(SEL.craftMax, recipe) || {}).textContent);
    const times = max > 0 ? Math.min(plan.times, max) : plan.times;
    setInputValue(input, times);
    await sleep(300);
    if (toNum(input.value) !== times) throw new Error(`quantity input rejected ${times}`);

    rt.lastCraft = { which: c.key, before, at: Date.now() };
    button.click();

    // The game closes the dialog itself once the craft completes.
    const done = await waitFor(() => !$1(SEL.hudDialog), 10000);
    if (!done) {
      closeHudDialog();
      throw new Error('craft dialog did not close, craft may have failed');
    }
  }

  async function launchShipment(sh, cheeseKey) {
    let dlg = $1(SEL.shipDialog);
    if (!dlg) {
      if ($1(SEL.hudDialog)) closeHudDialog();
      const hudBtn = $1(SEL.hudShipButton(sh.type));
      if (!hudBtn) throw new Error(`HUD button for ${sh.label} not found`);
      hudBtn.click();
      dlg = await waitFor(() => { const d = $1(SEL.shipDialog); return isVisible(d) ? d : null; }, 8000);
      if (!dlg) throw new Error('"Select a Shipment" dialog did not open');
    }

    // 1) Shipment card (the handler reads e.target, so click the card element itself)
    const card = await waitFor(() => $1(SEL.shipCard(sh.type), dlg), 4000);
    if (!card) throw new Error(`card "${sh.label}" not found`);
    if (!card.classList.contains(SEL.shipCardSelected)) card.click();
    if (!card.classList.contains(SEL.shipCardSelected)) throw new Error(`could not select ${sh.label}`);

    // 2) Cheese (same e.target rule: click the bait container, not the image inside)
    let cheese = cheeseKey;
    let baitEl = $1(SEL.shipBait(BAITS[cheese].type), dlg);
    if (!baitEl && cheese !== 'swiss') {
      log(`${BAITS[cheese].label} not offered, using Sky Pirate Swiss`, 'error');
      cheese = 'swiss';
      baitEl = $1(SEL.shipBait(BAITS[cheese].type), dlg);
    }
    if (!baitEl) throw new Error(`cheese "${BAITS[cheese].label}" not offered`);
    if (!baitEl.classList.contains(SEL.shipBaitSelected)) baitEl.click();
    if (!baitEl.classList.contains(SEL.shipBaitSelected)) throw new Error(`could not select ${BAITS[cheese].label}`);

    // 3) Post-trade option: always "Leave my Bait Armed" (unchecked). The script picks the next bait
    //    itself after landing, so the trap is never empty in between.
    const disarmCb = $1(SEL.shipDisarmCheckbox, dlg);
    if (disarmCb) {
      if (disarmCb.checked) disarmCb.click();
    } else {
      log('Post-trade toggle not found, leaving game default', 'error');
    }
    await sleep(300);

    // 4) Confirm
    const enter = $1(SEL.shipEnter, dlg);
    if (!enter) throw new Error('confirm "Start Trading" button not found');
    enter.click();

    const ok = await waitFor(() => {
      const q = getQuest();
      return (q && q.is_shipping) || $1(SEL.shippingView);
    }, 12000);
    if (!ok) throw new Error('launch not confirmed by the game');
  }

  /* ------------------------------------------------------------------ *
   * Scheduler
   * ------------------------------------------------------------------ */
  function scheduleTick(ms) {
    clearTimeout(rt.tickTimer);
    rt.tickTimer = setTimeout(tick, Math.max(0, ms));
  }

  async function runAction(kind, label, fn, done) {
    rt.busy = true;
    if (!rt.pending) { rt.pendingSince = Date.now(); flushChain(); rt.chain = { lines: [] }; }
    rt.pending = true;
    rt.lastAction = Date.now();
    try {
      await fn();
      rt.backoff[kind] = 0;
      if (kind === 'launch') rt.launchedAt = Date.now();
      if (kind === 'raidStart') rt.raidStartedAt = Date.now();
      if (done !== '') log(done || `✔ ${label}`);   // '' = an event line covers it (launch, raid start)
    } catch (e) {
      rt.backoff[kind] = Date.now() + FAIL_BACKOFF_MS;
      log(`✖ ${label}: ${(e && e.message) || e}`, 'error');
      if (kind === 'launch') closeShipDialog();
      if (kind === 'craft') closeHudDialog();
      if (kind === 'raidStart') closeRaidDialog();
      if (kind === 'raid' || kind === 'luck') { const x = $1(SEL.minluckClose); if (x) x.click(); }
    } finally {
      rt.busy = false;
      rt.lastAction = Date.now();
      rt.cooldown = QUICK_KINDS.has(kind) && !rt.backoff[kind] ? QUICK_COOLDOWN_MS : COOLDOWN_MS;
      updateUI();
      scheduleTick(rt.cooldown + 200);
    }
  }

  try { localStorage.removeItem('mhCeruleanSkyport.flights.v1'); } catch (e) { /* old intel-tracker data */ }

  /* ------------------------------------------------------------------ *
   * Event log: launches, returns (with gains), raids, problems on/off
   * ------------------------------------------------------------------ */
  const EVENTS_KEY = 'mhCeruleanSkyport.events.v1';
  const LOOT = [['debris', 'Debris'], ['gas', 'Gas'], ['cloudstone', 'Cloudstone'], ['ingot', 'Ingot'], ['spice', 'Spice'], ['cannonball', 'Cannonballs']];
  const eventsKV = jsonStore(EVENTS_KEY);
  const events = Object.assign({ ship: null, raid: null, problems: {} }, eventsKV.load());
  const saveEvents = () => eventsKV.save(events);

  function lootSnapshot(s) {
    const items = (getQuest() || {}).items || {};
    const snap = {};
    for (const [k] of LOOT) snap[k] = s[k];
    for (const k of Object.keys(items)) if (/_intel_stat_item$/.test(k)) snap[k] = toNum(items[k]);
    return snap;
  }

  function gainsText(before, after) {
    const name = (k) => (LOOT.find(([x]) => x === k) || [])[1]
      || `${k.replace(/_intel_stat_item$/, '').split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')} intel`;
    return Object.keys(after).filter((k) => after[k] > (before[k] || 0)).map((k) => `+${after[k] - (before[k] || 0)} ${name(k)}`).join(', ');
  }

  // Each problem is logged once when it starts and (if it has a clear message) once when it clears.
  function problemsFor(s) {
    const out = Object.assign({}, shipmentBait(s).problems);
    if (s.swiss <= 0) out['out:swiss'] = ['⚠ Out of Sky Pirate Swiss', '✔ Sky Pirate Swiss back in stock'];
    if (cfg.autoLaunch && !s.isShipping && !s.isIntercepting) {
      const { sh, allCapped } = pickShipment(s);
      if (!sh && allCapped) out.capped = ['⚠ All affordable routes at 50 intel', ''];
      else if (!sh) out.broke = ['⚠ No shipment affordable above reserves', ''];
    }
    return out;
  }

  function setProblems(now) {
    for (const [k, msg] of Object.entries(now)) {
      if (!(k in events.problems)) { log(msg[0]); events.problems[k] = msg[1]; }
    }
    for (const k of Object.keys(events.problems)) {
      if (!now[k]) { if (events.problems[k] !== '') log(events.problems[k]); delete events.problems[k]; }
    }
  }

  function trackEvents(s, u) {
    if (u.has_puzzle) {
      if (!events.problems.kr) { log("⚠ King's Reward, paused"); events.problems.kr = "✔ King's Reward solved"; saveEvents(); }
      return;
    }
    setProblems(problemsFor(s));   // also clears the King's Reward entry
    const fresh = (t) => Date.now() - (t || 0) < 60000;   // started by the script just now, or already under way
    if (s.isShipping && !events.ship) {
      const name = `${SHIP_SHORT[s.shipType] || 'Unknown'} Shipment`;
      events.ship = { name, items: lootSnapshot(s) };
      log(`✈ ${name} ${fresh(rt.launchedAt) ? 'launched' : 'in flight'}${s.baitKey ? ` (${BAITS[s.baitKey].label})` : ''}`);
    } else if (!s.isShipping && events.ship) {
      const gains = gainsText(events.ship.items, lootSnapshot(s));
      log(`⚓ ${events.ship.name} back${gains ? `: ${gains}` : ''}`);
      events.ship = null;
    }
    if (s.isIntercepting && !events.raid) {
      events.raid = s.raid.name;
      log(`⚔ ${s.raid.name} raid ${fresh(rt.raidStartedAt) ? 'started' : 'under way'}`);
    } else if (!s.isIntercepting && events.raid) {
      log(`⚔ ${events.raid} raid finished`);
      events.raid = null;
    }
    saveEvents();
  }

  // Status line parts: a coloured dot (kind), a bold lead word and the detail text.
  // kind: ok (in flight), idle (docked), pause (Pause toggle), work (raid / acting), err (failing, KR).
  function planStatus(p, paused) {
    if (p.action) return paused ? { kind: 'pause', lead: 'Paused', detail: `would: ${p.action.label}` } : { kind: 'work', lead: 'Working', detail: p.action.label };
    if (paused) return { kind: 'pause', lead: 'Paused', detail: p.detail ? `${p.lead.toLowerCase()}: ${p.detail}` : p.lead.toLowerCase() };
    const kind = p.warn ? 'err' : p.lead === 'Raid' ? 'work' : p.lead === 'In flight' ? 'ok' : 'idle';
    return { kind, lead: p.lead, detail: p.detail };
  }

  async function tick() {
    rt.tickTimer = null;
    if (rt.busy) return;
    const wasPending = rt.pending;
    rt.pending = false;
    try {
      const u = window.user;
      if (!u) { rt.status = { kind: 'idle', lead: 'Waiting for game…', detail: '' }; return; }
      const s = readState();
      if (!s) { flushChain(); rt.status = { kind: 'idle', lead: 'Not at Cerulean Skyport', detail: 'travel there to use the autopilot' }; return; }
      try { trackEvents(s, u); } catch (e) { console.warn(`[${SCRIPT}] events`, e); }
      shipCharm.sync();
      farm.sync(s);
      raids.sync(s);
      const plan = mapStep(s, u);
      if (u.has_puzzle) { flushChain(); rt.status = { kind: 'err', lead: "King's Reward", detail: 'paused until it is solved' }; return; }

      const wait = rt.cooldown - (Date.now() - rt.lastAction);
      if (wait > 0) {
        // Waiting out the gap after a step: keep busy() on so the horn waits for the next step, if any.
        rt.pending = wasPending && !cfg.dryRun;
        if (rt.chain && Date.now() - rt.pendingSince > PENDING_MAX_MS) flushChain();
        scheduleTick(wait + 100);
        return;
      }
      const p = decide(s, { cfg, backedOff, lastCraft: rt.lastCraft, now: Date.now(), shipCharm, raids, weapon, base, farm, plan,
        protect: plan ? plan.protect : null });
      rt.status = planStatus(p, cfg.dryRun);
      if (!p.action || cfg.dryRun) flushChain();   // the chain of steps is over
      if (p.action && !cfg.dryRun) {
        updateUI();
        await runAction(p.action.kind, p.action.label, p.action.run, p.action.done);
      }
    } catch (e) {
      log(`tick error: ${(e && e.message) || e}`, 'error');
      rt.status = { kind: 'err', lead: 'Error', detail: `${(e && e.message) || e}, retrying` };
    } finally {
      updateUI();
    }
  }

  /* ------------------------------------------------------------------ *
   * UI
   * ------------------------------------------------------------------ */
  const CSS = `
#${PANEL_ID}{position:fixed;top:10px;right:10px;z-index:99999;width:280px;background:#1b1f27;color:#e6e9ef;
  border:1px solid #3a4150;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.45);
  font:12px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;}
#${PANEL_ID} *{box-sizing:border-box;}
#${PANEL_ID} .mhcs-head{display:flex;align-items:center;justify-content:space-between;padding:6px 10px;
  background:#252b36;border-radius:8px 8px 0 0;user-select:none;}
#${PANEL_ID}.mhcs-collapsed .mhcs-head{border-radius:8px;}
#${PANEL_ID} .mhcs-title{font-weight:600;color:#9ecbff;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#${PANEL_ID} .mhcs-hstate{display:none;align-items:center;gap:5px;margin:0 8px 0 6px;font-size:11px;color:#c9d1d9;white-space:nowrap;}
#${PANEL_ID}.mhcs-collapsed .mhcs-hstate{display:inline-flex;}
#${PANEL_ID} .mhcs-min{background:none;border:1px solid #4a5263;color:#e6e9ef;border-radius:4px;width:22px;height:20px;
  line-height:16px;cursor:pointer;padding:0;}
#${PANEL_ID}.mhcs-collapsed .mhcs-body{display:none;}
#${PANEL_ID} .mhcs-toggles{display:grid;grid-template-columns:1fr 1fr;gap:0 8px;}
#${PANEL_ID} .mhcs-body{padding:8px 10px 10px;max-height:calc(100vh - 60px);overflow:auto;}
#${PANEL_ID}{--ok:#56d364;--idle:#8b93a3;--pause:#e3b341;--work:#58a6ff;--err:#ff7b72;--map:#d2a8ff;}
#${PANEL_ID} .mhcs-focus{display:grid;grid-template-columns:1fr 1fr;gap:2px;padding:2px;margin:0 0 7px;background:#11151b;border:1px solid #3a4150;border-radius:6px;}
#${PANEL_ID} .mhcs-focus button{border:0;border-radius:4px;padding:3px 6px;background:none;color:#8b93a3;font:inherit;font-weight:600;cursor:pointer;white-space:nowrap;}
#${PANEL_ID} .mhcs-focus button:hover:not(:disabled){color:#e6e9ef;}
#${PANEL_ID} .mhcs-focus button:focus-visible{outline:1px solid #9ecbff;outline-offset:-1px;}
#${PANEL_ID} .mhcs-focus button:disabled{opacity:.45;cursor:default;}
#${PANEL_ID} .mhcs-focus [data-focus=autopilot][aria-checked=true]{background:#252b36;color:#9ecbff;}
#${PANEL_ID} .mhcs-focus [data-focus=map][aria-checked=true]{background:color-mix(in srgb,var(--map) 18%,transparent);color:var(--map);}
#${PANEL_ID} .mhcs-focus span{font-weight:400;}
#${PANEL_ID}.mhcs-mapmode .mhcs-head{box-shadow:inset 3px 0 0 var(--map);}
#${PANEL_ID} .mhcs-hmap{display:none;flex:none;margin:0 8px 0 6px;font-size:11px;font-weight:600;color:var(--map);white-space:nowrap;}
#${PANEL_ID}.mhcs-collapsed.mhcs-mapmode .mhcs-hmap{display:inline;}
#${PANEL_ID}:not(.mhcs-mapmode):not(.mhcs-protect) .mhcs-mapsec,#${PANEL_ID}:not(.mhcs-mapmode) .mhcs-maponly{display:none;}
#${PANEL_ID} .mhcs-status{display:flex;gap:7px;align-items:baseline;color:#aab2c0;margin-bottom:6px;}
#${PANEL_ID} .mhcs-status b{color:#e6e9ef;font-weight:600;}
#${PANEL_ID} .mhcs-mode{display:inline-block;margin-right:5px;padding:0 6px;border-radius:999px;font-size:10.5px;font-weight:600;line-height:16px;white-space:nowrap;color:#9ecbff;background:color-mix(in srgb,#9ecbff 12%,transparent);}
#${PANEL_ID} .mhcs-mode.mhcs-mode-map{color:var(--map);background:color-mix(in srgb,var(--map) 16%,transparent);}
#${PANEL_ID} .mhcs-status.mhcs-err,#${PANEL_ID} .mhcs-status.mhcs-err b{color:var(--err);}
#${PANEL_ID} .mhcs-mapnow{margin:-3px 0 7px 15px;font-size:11px;line-height:1.35;color:var(--map);}
#${PANEL_ID} .mhcs-mapnow:empty{display:none;}
#${PANEL_ID} .mhcs-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--c,var(--idle));transform:translateY(-1px);box-shadow:0 0 0 3px color-mix(in srgb,var(--c,var(--idle)) 18%,transparent);}
#${PANEL_ID}.mhcs-away .mhcs-body > :not(.mhcs-status){display:none;}
#${PANEL_ID}.mhcs-away .mhcs-status{margin-bottom:0;}
#${PANEL_ID} .mhcs-group{color:#9ecbff;font-size:11px;font-weight:600;margin-top:7px;}
#${PANEL_ID} .mhcs-res{display:grid;grid-template-columns:repeat(2,1fr);gap:2px 10px;margin:2px 0;}
#${PANEL_ID} .mhcs-res span{display:flex;align-items:center;gap:5px;}
#${PANEL_ID} .mhcs-res img{width:16px;height:16px;border-radius:3px;object-fit:contain;}
#${PANEL_ID} .mhcs-res b{margin-left:auto;}
#${PANEL_ID} .mhcs-res b{font-weight:600;}
#${PANEL_ID} .mhcs-low{color:#ff7b72;}
#${PANEL_ID} .mhcs-sec{border-top:1px solid #303747;padding-top:6px;margin-top:6px;}
#${PANEL_ID} label{display:flex;align-items:center;gap:6px;margin:3px 0;color:#e6e9ef !important;font:inherit;}
#${PANEL_ID} .mhcs-reset{display:block;margin:8px 0 0 auto;background:none;border:0;padding:0;color:#8b93a3;font:inherit;font-size:11px;text-decoration:underline;cursor:pointer;}
#${PANEL_ID} .mhcs-reset:hover,#${PANEL_ID} .mhcs-reset.mhcs-armed{color:var(--err);}
#${PANEL_ID} .mhcs-line{display:flex;align-items:center;gap:6px;margin:3px 0;}
#${PANEL_ID} .mhcs-line label{margin:0;}
#${PANEL_ID} .mhcs-line select{flex:1;min-width:0;max-width:none;}
#${PANEL_ID} .mhcs-lbl{flex:none;width:62px;}
#${PANEL_ID} .mhcs-mapsec .mhcs-lbl{width:84px;}
#${PANEL_ID} .mhcs-grow{flex:1;min-width:0;margin:0;}
#${PANEL_ID} .mhcs-mini{flex:none;display:flex;align-items:center;gap:4px;color:#aab2c0;}
#${PANEL_ID} .mhcs-mini input[type=number]{width:42px;}
#${PANEL_ID} .mhcs-res3{display:grid;grid-template-columns:repeat(3,1fr);gap:0 8px;}
#${PANEL_ID} .mhcs-res3 label{flex-direction:column;align-items:stretch;gap:2px;margin:0;font-size:11px;color:#aab2c0 !important;}
#${PANEL_ID} .mhcs-res3 input[type=number]{width:100%;}
#${PANEL_ID} .mhcs-bocc,#${PANEL_ID} .mhcs-base{display:none !important;}
#${PANEL_ID}.mhcs-show-bocc .mhcs-bocc,#${PANEL_ID}.mhcs-show-base .mhcs-mini.mhcs-base{display:flex !important;}
#${PANEL_ID}.mhcs-show-base .mhcs-hint.mhcs-base{display:block !important;}
#${PANEL_ID}.mhcs-show-base .mhcs-line.mhcs-base{display:flex !important;}
#${PANEL_ID} .mhcs-chrome{display:none !important;}
#${PANEL_ID}.mhcs-show-chrome .mhcs-hint.mhcs-chrome{display:block !important;}
#${PANEL_ID} .mhcs-hint{color:#8b93a3;font-size:11px;line-height:1.35;margin:2px 0 4px;}
#${PANEL_ID} .mhcs-hint:empty{display:none;}
#${PANEL_ID} .mhcs-warn-hint{color:var(--pause);}
#${PANEL_ID} .mhcs-btn{display:block;width:100%;margin:6px 0 2px;padding:3px 8px;background:#252b36;color:#e6e9ef;border:1px solid #4a5263;border-radius:4px;font:inherit;cursor:pointer;}
#${PANEL_ID} .mhcs-btn:hover{border-color:#9ecbff;color:#9ecbff;}
#${PANEL_ID} .mhcs-btn[hidden]{display:none;}
#${PANEL_ID} .mhcs-btn[aria-disabled="true"]{opacity:.45;cursor:default;border-color:#4a5263;color:#e6e9ef;}
#${PANEL_ID} .mhcs-subhead{color:#9ecbff;font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;margin:10px 0 4px;padding-bottom:2px;border-bottom:1px solid #303747;}
#${PANEL_ID} .mhcs-subhead:first-of-type{margin-top:4px;}
#${PANEL_ID} .mhcs-pause{flex:none;margin-right:6px;padding:1px 8px;height:20px;border-radius:999px;cursor:pointer;font:600 11px/16px -apple-system,Segoe UI,Roboto,Arial,sans-serif;white-space:nowrap;border:1px solid var(--pause);background:color-mix(in srgb,var(--pause) 18%,transparent);color:var(--pause);}
#${PANEL_ID}.mhcs-is-paused .mhcs-hstate{display:none;}
#${PANEL_ID} .mhcs-pause:hover{background:color-mix(in srgb,var(--pause) 28%,transparent);}
#${PANEL_ID} .mhcs-pause.mhcs-running{border-color:color-mix(in srgb,var(--ok) 55%,transparent);background:color-mix(in srgb,var(--ok) 10%,transparent);color:var(--ok);}
#${PANEL_ID} .mhcs-pause.mhcs-running:hover{background:color-mix(in srgb,var(--ok) 18%,transparent);}
#${PANEL_ID} select,#${PANEL_ID} input[type=number]{background:#11151b;color:#e6e9ef;border:1px solid #3a4150;border-radius:4px;
  padding:2px 4px;font:inherit;}
#${PANEL_ID} select{max-width:165px;}
#${PANEL_ID} input[type=number]{width:70px;}
#${PANEL_ID} .mhcs-tip{position:absolute;left:8px;right:8px;z-index:3;display:none;pointer-events:none;background:#0d1117;color:#e6e9ef;border:1px solid #3a4150;border-radius:6px;padding:6px 8px;font-size:11px;line-height:1.4;box-shadow:0 4px 12px rgba(0,0,0,.5);}
#${PANEL_ID} summary{cursor:pointer;color:#e6e9ef;font-weight:600;font-size:12.5px;user-select:none;padding:2px 0;}
#${PANEL_ID} summary:hover{color:#9ecbff;}
#${PANEL_ID} .mhcs-sub{color:#8b93a3;font-size:11px;margin-top:1px;}
#${PANEL_ID} .mhcs-log{margin-top:4px;max-height:220px;overflow-y:auto;font-size:11.5px;line-height:1.4;color:#c9d1d9;}
#${PANEL_ID} .mhcs-ent{display:grid;grid-template-columns:36px 1fr;gap:6px;padding:4px 2px;border-bottom:1px solid #262c38;word-break:break-word;}
#${PANEL_ID} .mhcs-ent:last-child{border-bottom:0;}
#${PANEL_ID} .mhcs-t{color:#6e7681;font-variant-numeric:tabular-nums;}
#${PANEL_ID} .mhcs-warn{color:#e3b341;}
`;

  const TOGGLES = [
    ['autoLaunch', 'Auto Launch', `Launches the best affordable shipment above your reserves. Skips ${INTEL_CAP}+ intel.`],
    ['autoRaid', 'Auto Raid', `Starts a raid at ${INTEL_CAP} intel with ${RAID_MIN_BOCCONCINI}+ Bocconcini.`],
    ['autoBait', 'Auto Bait', 'Arms the right bait in flight, on raids and docked.'],
    ['autoTrap', 'Auto Trap', 'C.L.A.W. for curds with Gouda or SUPER|brie+, else luckiest Law; best allowed type on raids.'],
    ['autoCraft', 'Auto Craft', `Crafts Swiss below ${MIN_SWISS}, and ${RAID_MIN_BOCCONCINI} Bocconcini before a raid.`],
  ];

  const HTML = `
<div class="mhcs-head"><span class="mhcs-title">☁ ${SCRIPT}</span><span class="mhcs-hmap" data-f="hmap"></span><span class="mhcs-hstate"><i class="mhcs-dot"></i><span data-f="hlead"></span></span><button class="mhcs-pause" type="button" data-a="pause" data-tip="Paused: shows what it would do, without acting."></button><button class="mhcs-min" type="button" title="Minimize">–</button></div>
<div class="mhcs-body">
  <div class="mhcs-focus" role="radiogroup" aria-label="Focus" data-tip="Map: clears your Skyport map with your Settings, then hands back to the Autopilot.">
    <button type="button" role="radio" data-focus="autopilot">Autopilot</button>
    <button type="button" role="radio" data-focus="map">Map<span data-f="focusLeft"></span></button>
  </div>
  <div class="mhcs-status"><i class="mhcs-dot"></i><span data-f="status"></span></div>
  <div class="mhcs-mapnow mhcs-maponly" data-f="mapNow" aria-live="polite"></div>
  <details class="mhcs-sec" data-fold="showResources"><summary>Resources</summary>
${RESOURCE_GROUPS.map(([group, items]) => `  <div class="mhcs-group">${group}</div>
  <div class="mhcs-res">${items.map(([key, name, img]) =>
    `<span><img src="${IMG}${img}" alt="">${name} <b data-r="${key}"></b></span>`).join('')}</div>
`).join('')}  </details>
  <div class="mhcs-sec">
    <div class="mhcs-toggles">
${TOGGLES.map(([key, text, tip]) => `    <label data-tip="${tip}"><input type="checkbox" data-c="${key}"> ${text}</label>
`).join('')}    </div>
  </div>
  <details class="mhcs-sec mhcs-mapsec" data-fold="showMap"><summary>Map</summary>
    <div class="mhcs-hint" data-f="mapStatus"></div>
    <div class="mhcs-line" data-tip="Left uncaught (and kept safe) until you catch it."><span class="mhcs-lbl">Leave last</span>
      <select data-m="leaveLast"></select></div>
    <div class="mhcs-hint mhcs-warn-hint" data-f="mapCaution"></div>
    <div class="mhcs-hint mhcs-maponly" data-f="mapCraft"></div>
    <button class="mhcs-btn" type="button" data-a="catchLast" data-tip="">Catch last mouse</button>
  </details>
  <details class="mhcs-sec" data-fold="showSettings"><summary>Settings</summary>
    <div class="mhcs-subhead">Bait</div>
    <div class="mhcs-line" data-tip="Cheese on shipments."><span class="mhcs-lbl">Shipment</span>
      <select data-c="spiceMode">
        <option value="swiss">Swiss</option>
        <option value="romano">Romano</option>
        <option value="bocconcini">Bocconcini</option>
        <option value="bocconcini_spice">Bocc. on Spice</option>
      </select><span class="mhcs-mini mhcs-bocc" data-tip="Bocconcini kept for raids (a raid needs ${RAID_MIN_BOCCONCINI}). 0 = none.">Min <input type="number" min="0" step="1" data-c="boccMin"></span></div>
    <div class="mhcs-hint" data-f="baitHint"></div>
    <div class="mhcs-line" data-tip="Gouda and SUPER|brie+ farm Corsair's Curds."><span class="mhcs-lbl">Docked</span>
      <select data-c="dockedAction">
        <option value="gouda">Gouda</option>
        <option value="superbrie">SUPER|brie+</option>
        <option value="disarm">Disarm</option>
        <option value="none">Leave as-is</option>
      </select></div>
    <div class="mhcs-subhead">Base</div>
    <div class="mhcs-line" data-tip="Signature Series Denture Base: 3,750 power, 50 luck while you hold Toothlets (one used per catch)."><span class="mhcs-lbl">Denture</span>
      <select data-c="dentureBase">
        <option value="off">Off</option>
        <option value="raid">Raids only</option>
        <option value="ship">Raids and shipments</option>
        <option value="always">Every hunt</option>
      </select><span class="mhcs-mini mhcs-base" data-tip="Toothlets to keep. At or below it, your old base goes back on. 0 = none.">Min <input type="number" min="0" step="1" data-c="toothletMin"></span></div>
    <div class="mhcs-line mhcs-base" data-tip="Charm first: on raids the Denture only goes on if no charm reaches minluck. Saves Toothlets."><span class="mhcs-lbl">Prefer</span>
      <select data-c="basePrefer">
        <option value="charm">Charm first</option>
        <option value="denture">Denture first</option>
      </select></div>
    <div class="mhcs-hint mhcs-base" data-f="baseHint"></div>
    <div class="mhcs-line" data-tip="Keeps the Chrome Base on: a Chrome Skull every 300 hunts. Skull + charm also keeps a Chrome Charm on to roll it up. Swapped only when luck needs it."><span class="mhcs-lbl">Chrome</span>
      <select data-c="chromeBase">
        <option value="off">Off</option>
        <option value="skull">Skull</option>
        <option value="charm">Skull + charm</option>
      </select></div>
    <div class="mhcs-hint mhcs-chrome" data-f="chromeHint"></div>
    <div class="mhcs-subhead">Luck Charms</div>
    <label class="mhcs-line" data-tip="Closes the gap to minluck. Removed after the raid."><span class="mhcs-lbl">Raids</span><input type="checkbox" data-c="luckCharmsRaid"></label>
    <div class="mhcs-line" data-tip="With Bocconcini: removed when another bait goes on."><span class="mhcs-lbl">Shipments</span>
      <select data-c="luckCharmsNormal">
        <option value="off">Off</option>
        <option value="bocconcini">With Bocconcini</option>
        <option value="always">Always</option>
      </select></div>
    <div class="mhcs-line" data-tip="Only charms you hold more of. 0 = any."><span class="mhcs-lbl">Min held</span><input type="number" min="0" step="1" data-c="charmMinQty"></div>
    <div class="mhcs-subhead">Cannonballs</div>
    <label class="mhcs-line" data-tip="+1 Ingot or intel per raid hunt, while any are left."><span class="mhcs-lbl">Raids</span><input type="checkbox" data-c="cannonRaid"></label>
    <div class="mhcs-line"><label class="mhcs-line mhcs-grow" data-tip="+1 shipment loot per hunt, only above the number kept for raids."><span class="mhcs-lbl">Shipments</span><input type="checkbox" data-c="cannonShip"></label><span class="mhcs-mini" data-tip="Cannonballs kept for raids. 25 covers one raid.">Keep <input type="number" min="0" step="1" data-c="cannonKeep"></span></div>
    <div class="mhcs-subhead">Crafting</div>
    <label data-tip="2 cheese per craft; Gold when out. Off: Gold only."><input type="checkbox" data-c="craftEssence"> Use Magic Essence (Recommended)</label>
    <div class="mhcs-subhead">Reserves</div>
    <div class="mhcs-res3">
      <label data-tipfor="minDebris"><span>Debris</span><input type="number" min="0" step="1" data-c="minDebris"></label>
      <label data-tipfor="minGas"><span>Gas</span><input type="number" min="0" step="1" data-c="minGas"></label>
      <label data-tipfor="minCloudstone"><span>Cloudstone</span><input type="number" min="0" step="1" data-c="minCloudstone"></label>
    </div>
    <button class="mhcs-reset" type="button" data-a="reset" data-tip="Every setting, Pause too. Click twice.">Reset to defaults</button>
  </details>
  <details class="mhcs-sec" data-fold="showLog"><summary>Log</summary><div class="mhcs-log" data-f="log"></div></details>
</div>`;

  let panel = null;

  const RESERVE_TIPS = {
    minDebris: { item: 'Debris', ship: 'gas_shipment', shipLabel: 'Gas' },
    minGas: { item: 'Gas', ship: 'cloudstone_shipment', shipLabel: 'Cloudstone' },
    minCloudstone: { item: 'Cloudstone', ship: 'spice_shipment', shipLabel: 'Spice' },
  };

  // Reserve tooltips use the current setting, e.g. "Always keep 100 Debris. Gas Shipments (20 Debris)
  // only launch at 120+ Debris."
  function refreshTips(s) {
    if (!panel) return;
    for (const el of panel.querySelectorAll('[data-tipfor]')) {
      const t = RESERVE_TIPS[el.dataset.tipfor];
      const min = toNum(cfg[el.dataset.tipfor]);
      const def = SHIPMENTS.find((x) => x.type === t.ship);
      const live = s && s.shipments[t.ship];
      const cost = live && live.cost != null ? live.cost : def.cost;
      const text = `${t.shipLabel} Shipments (${cost}) launch at ${min + cost}+ ${t.item}.`;
      el.dataset.tip = text;
    }
  }

  // Hover tooltips for [data-tip] rows, drawn inside the panel: below the row, or above it if that would
  // run past the panel's bottom edge.
  function initTooltips() {
    const tip = document.createElement('div');
    tip.className = 'mhcs-tip';
    panel.appendChild(tip);
    let timer = null;
    const hide = () => { clearTimeout(timer); tip.style.display = 'none'; };
    panel.addEventListener('mouseover', (e) => {
      const row = e.target.closest('[data-tip]');
      if (!row || row.contains(e.relatedTarget)) return;
      hide();
      if (panel.classList.contains('mhcs-collapsed')) return;   // no room inside a minimised panel
      timer = setTimeout(() => {
        tip.textContent = row.dataset.tip;
        tip.style.display = 'block';
        const p = panel.getBoundingClientRect();
        const r = row.getBoundingClientRect();
        const below = r.bottom - p.top + 4;
        const above = r.top - p.top - tip.offsetHeight - 4;
        tip.style.top = `${below + tip.offsetHeight <= p.height || above < 0 ? below : above}px`;
      }, 350);
    });
    panel.addEventListener('mouseout', (e) => {
      const row = e.target.closest('[data-tip]');
      if (row && !row.contains(e.relatedTarget)) hide();
    });
    panel.querySelector('.mhcs-body').addEventListener('scroll', hide);
  }

  function buildPanel() {
    if (document.getElementById(PANEL_ID)) return;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = HTML;
    if (cfg.minimized) panel.classList.add('mhcs-collapsed');
    document.body.appendChild(panel);
    initTooltips();

    const minBtn = panel.querySelector('.mhcs-min');
    minBtn.textContent = cfg.minimized ? '+' : '–';
    minBtn.addEventListener('click', () => {
      cfg.minimized = !cfg.minimized;
      panel.classList.toggle('mhcs-collapsed', cfg.minimized);
      minBtn.textContent = cfg.minimized ? '+' : '–';
      saveConfig();
    });

    for (const el of panel.querySelectorAll('[data-fold]')) {
      const key = el.dataset.fold;
      el.open = !!cfg[key];
      el.addEventListener('toggle', () => { cfg[key] = el.open; saveConfig(); });
    }

    // Spells out which cheese each shipment gets, including the fallback to Swiss.
    const showBaitMode = () => {
      panel.classList.toggle('mhcs-show-bocc', !!baitMode().useMin);
      panel.classList.toggle('mhcs-show-base', (cfg.dentureBase || 'off') !== 'off');
      panel.querySelector('[data-f="baitHint"]').textContent = baitMode().hint;
      panel.querySelector('[data-f="baseHint"]').textContent = base.hint();
      panel.classList.toggle('mhcs-show-chrome', (cfg.chromeBase || 'off') !== 'off');
      panel.querySelector('[data-f="chromeHint"]').textContent = farm.hint();
    };
    const syncInputs = () => {
      for (const el of panel.querySelectorAll('[data-c]')) {
        if (el.type === 'checkbox') el.checked = !!cfg[el.dataset.c];
        else el.value = cfg[el.dataset.c];
      }
      showBaitMode();
    };
    syncInputs();
    renderFocus();
    for (const el of panel.querySelectorAll('[data-c]')) {
      const key = el.dataset.c;
      el.addEventListener('change', () => {
        if (el.type === 'checkbox') cfg[key] = el.checked;
        else if (el.type === 'number') {
          const n = Math.max(0, Math.floor(toNum(el.value)));
          cfg[key] = n;
          el.value = n;
        } else cfg[key] = el.value;
        showBaitMode();
        saveConfig();
        refreshTips(readState());
        rt.backoff = {};
        scheduleTick(300);
      });
    }

    const pauseBtn = panel.querySelector('[data-a="pause"]');
    const showPause = () => {
      pauseBtn.textContent = cfg.dryRun ? '❚❚ Paused' : '▶ Running';
      pauseBtn.classList.toggle('mhcs-running', !cfg.dryRun);
      panel.classList.toggle('mhcs-is-paused', !!cfg.dryRun);   // the pill already says Paused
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

    // Focus: Autopilot or Map.
    for (const btn of panel.querySelectorAll('[data-focus]')) {
      btn.addEventListener('click', () => {
        if (cfg.focus === btn.dataset.focus) return;
        setFocus(btn.dataset.focus);
        if (cfg.focus === 'map') panel.querySelector('.mhcs-mapsec').open = true;   // the leave-last pick is the first thing to check
        log(`Focus: ${btn.dataset.focus === 'map' ? 'Map' : 'Autopilot'}`);
        rt.backoff = {};
        scheduleTick(300);
      });
    }

    // Map: the leave-last pick (one mouse, or none) and Catch last mouse.
    panel.querySelector('[data-m="leaveLast"]').addEventListener('change', (e) => {
      map.setLeaveLast(e.target.value || null);
      log(e.target.value ? `Map: ${e.target.value} left for last` : 'Map: no mouse left for last');
      scheduleTick(300);
    });
    panel.querySelector('[data-a="catchLast"]').addEventListener('click', () => {
      const snap = map.snapshot();
      if (!catchReady(snap)) return;   // greyed: its tooltip says why
      map.catchLast();
      setFocus('map');
      log(`Map: catching ${snap.leaveLast} now`);
      rt.backoff = {};
      scheduleTick(300);
    });

    const resetBtn = panel.querySelector('[data-a="reset"]');
    let resetTimer = null;
    resetBtn.addEventListener('click', () => {
      if (!resetBtn.classList.contains('mhcs-armed')) {
        resetBtn.classList.add('mhcs-armed');
        resetBtn.textContent = 'Click again to reset';
        resetTimer = setTimeout(() => { resetBtn.classList.remove('mhcs-armed'); resetBtn.textContent = 'Reset to defaults'; }, 4000);
        return;
      }
      clearTimeout(resetTimer);
      for (const k of Object.keys(DEFAULTS)) if (k !== 'minimized' && !k.startsWith('show')) cfg[k] = DEFAULTS[k];
      saveConfig();
      syncInputs();
      showPause();
      refreshTips(readState());
      resetBtn.classList.remove('mhcs-armed');
      resetBtn.textContent = 'Reset to defaults';
      log('✔ Settings reset to defaults');
      rt.backoff = {};
      scheduleTick(300);
    });

  }

  function renderStatus() {
    const { kind, lead, detail } = rt.status;
    const line = panel.querySelector('[data-f="status"]');
    line.textContent = '';
    // The mode in its colour; Map waiting adds why (the line then shows what is farmed meanwhile).
    const plan = rt.plan;
    const onMap = !!(plan && plan.active);
    const wait = onMap && plan.target && plan.target.wait ? plan.target : null;
    const tag = document.createElement('span');
    tag.className = `mhcs-mode${onMap ? ' mhcs-mode-map' : ''}`;
    tag.textContent = onMap ? (wait ? 'Map · waiting' : 'Map') : 'Autopilot';
    if (wait) tag.title = waitText(wait, true);
    line.appendChild(tag);
    const b = document.createElement('b');
    b.textContent = lead;
    line.appendChild(b);
    if (detail) line.appendChild(document.createTextNode(` · ${detail}`));
    // The map's line under it: what this stage does for the map and what comes next (or why it waits).
    const now = mapActivity(plan, readState() || {});
    panel.querySelector('[data-f="mapNow"]').textContent = now === null ? waitText(wait || plan.target, true) : now;
    line.parentNode.classList.toggle('mhcs-err', kind === 'err');
    for (const dot of panel.querySelectorAll('.mhcs-dot')) dot.style.setProperty('--c', `var(--${kind})`);
    panel.querySelector('[data-f="hlead"]').textContent = lead;
  }

  function updateUI() {
    if (!panel) return;
    const set = (f, v) => { const el = panel.querySelector(`[data-f="${f}"]`); if (el) el.textContent = v; };
    renderStatus();
    const box = panel.querySelector('[data-f="log"]');
    box.textContent = '';
    for (const entry of rt.log) {
      const { time, msg, count } = splitLog(entry);
      const row = document.createElement('div');
      row.className = `mhcs-ent${/^[✖⚠]/.test(msg) ? ' mhcs-warn' : ''}`;
      const tm = document.createElement('span');
      tm.className = 'mhcs-t';
      tm.textContent = time;
      const tx = document.createElement('span');
      const [head, sub] = msg.split('\n');
      tx.textContent = count > 1 ? `${head} ×${count}` : head;
      if (sub) {
        const d = document.createElement('div');
        d.className = 'mhcs-sub';
        d.textContent = sub;
        tx.appendChild(d);
      }
      row.append(tm, tx);
      box.appendChild(row);
    }
    refreshTips(readState());

    const s = readState();
    panel.classList.toggle('mhcs-away', !s);   // away from Cerulean Skyport: status line only
    if (!s) return;
    set('baseHint', base.hint());
    set('chromeHint', farm.hint());
    renderMap(s);

    const low = {
      debris: s.debris < toNum(cfg.minDebris),
      gas: s.gas < toNum(cfg.minGas),
      cloudstone: s.cloudstone < toNum(cfg.minCloudstone),
      swiss: s.swiss < MIN_SWISS,
      toothlet: cfg.dentureBase !== 'off' && base.toothlets != null && base.toothlets <= toNum(cfg.toothletMin),
    };
    for (const el of panel.querySelectorAll('[data-r]')) {
      const k = el.dataset.r;
      if (k === 'toothlet') el.parentNode.style.display = base.owned === false ? 'none' : '';
      const v = k === 'toothlet' ? base.toothlets : s[k];
      el.textContent = v == null ? '?' : Number(v || 0).toLocaleString();
      el.classList.toggle('mhcs-low', !!low[k]);
    }
  }

  // The Map section: which map, what is next, the leave-last pick (its options follow the remaining mice)
  // and the caution when the Bait setting would attract the leave-last mouse.
  // The Focus switch, the violet header edge and the folded header's Map tag.
  function renderFocus() {
    const snap = map.snapshot();
    const onMap = cfg.focus === 'map';
    const left = snap ? ` · ${snap.remaining.length} left` : '';
    for (const btn of panel.querySelectorAll('[data-focus]')) btn.setAttribute('aria-checked', String(btn.dataset.focus === cfg.focus));
    const mapBtn = panel.querySelector('[data-focus="map"]');
    mapBtn.disabled = !snap && !onMap;
    mapBtn.title = snap ? '' : 'No Skyport map active';
    panel.querySelector('[data-f="focusLeft"]').textContent = left;
    panel.querySelector('[data-f="hmap"]').textContent = snap ? `Map · ${snap.remaining.length}` : 'Map';
    panel.classList.toggle('mhcs-mapmode', onMap);
    // Autopilot: the Map section only while a leave-last mouse is kept safe (for Catch last mouse).
    panel.classList.toggle('mhcs-protect', !!(snap && snap.leaveLast && !snap.catchLast));
  }

  // The leave-last mouse is the only one left on the map (Catch last mouse can be pressed).
  const catchReady = (snap) => !!(snap && snap.leaveLast && !snap.catchLast && snap.remaining.length === 1 && snap.remaining[0] === snap.leaveLast);

  function renderMap(s) {
    renderFocus();
    const snap = map.snapshot();
    const plan = rt.plan;
    const set = (f, v) => { const el = panel.querySelector(`[data-f="${f}"]`); if (el) el.textContent = v; };
    // What Map mode is doing shows under the status line; here only the map itself.
    set('mapStatus', snap ? `${snap.rare ? 'Rare map' : 'Map'}: ${snap.remaining.length} left` : 'No Skyport map active.');

    const sel = panel.querySelector('[data-m="leaveLast"]');
    // Only mice the Stage bait policy can keep safe; your current pick always stays listed.
    const names = snap ? snap.remaining.filter((m) => canProtect(m) || m === snap.leaveLast) : [];
    const want = ['', ...names].join('|');
    if (sel.dataset.opts !== want) {
      sel.dataset.opts = want;
      sel.textContent = '';
      for (const n of ['', ...names]) {
        const o = document.createElement('option');
        o.value = n;
        o.textContent = n ? `${shortName(n)}${plan && plan.suggest === n ? ' (suggested)' : ''}` : 'None';
        if (n) o.title = n;
        sel.appendChild(o);
      }
    }
    sel.value = snap && snap.leaveLast && names.includes(snap.leaveLast) ? snap.leaveLast : '';
    sel.disabled = !snap;
    // Catch last mouse: shown from the moment a map is read, usable only once the leave-last mouse is all that's left
    // (aria-disabled, not disabled, so the tooltip saying why still shows).
    const catchBtn = panel.querySelector('[data-a="catchLast"]');
    catchBtn.hidden = !snap || snap.catchLast;
    catchBtn.setAttribute('aria-disabled', String(!catchReady(snap)));
    if (snap && !snap.catchLast) {
      const others = snap.remaining.filter((m) => m !== snap.leaveLast).length;
      catchBtn.dataset.tip = !snap.leaveLast ? 'Pick a mouse under Leave last first.'
        : others ? `Available once ${shortName(snap.leaveLast)} is the only mouse left (${others} other${others === 1 ? '' : 's'} to catch first).`
          : `Only ${shortName(snap.leaveLast)} is left: hunt it now.`;
    }

    // Only in Map mode: what protection overrides for the leave-last mouse (the Stage bait policy's cautions).
    const protect = snap && snap.leaveLast && !snap.catchLast ? snap.leaveLast : null;
    const caution = cfg.focus === 'map' ? [...baitCautions(s, cfg, protect), ...mapToggles(snap, cfg)].join(' ') : '';
    set('mapCaution', caution);
    // What Map mode does about Bocconcini for the bosses.
    const craft = panel.querySelector('[data-f="mapCraft"]');
    const keep = boccKeep();
    craft.textContent = cfg.autoCraft
      ? (keep ? `Bosses use Bocconcini above your Min (${keep}). Auto Craft makes 2 more at the Min.` : 'Bosses use Bocconcini. Auto Craft makes 2 when you run out.')
      : (keep ? `Auto Craft is off: bosses wait while Bocconcini is at your Min (${keep}).` : 'Auto Craft is off: bosses wait when you run out of Bocconcini.');
    craft.classList.toggle('mhcs-warn-hint', !cfg.autoCraft);
    const fresh = caution && rt.caution !== caution;
    rt.caution = caution;   // before log(): logging redraws the panel, which comes back here
    if (fresh) log(`⚠ ${caution}`);
  }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */
  function init() {
    buildPanel();

    const $ = window.jQuery;
    if ($ && $.fn) {
      $(document).ajaxComplete((ev, xhr, settings) => {
        const url = (settings && settings.url) || '';
        if (/turn\.php/i.test(url)) { base.noteHunt(); map.refresh(); if (cfg.dentureBase === 'off' && cfg.showResources) base.refresh(); }
        if (/turn\.php|changetrap\.php/i.test(url)) scheduleTick(1500);
        else if (/skyport|cerulean|craft|convert|page\.php/i.test(url)) scheduleTick(2500);
        updateUI();
      });
    } else {
      log('jQuery not found, relying on heartbeat only', 'error');
    }

    base.refresh().then(updateUI);
    window.addEventListener('pagehide', () => flushChain());   // a reload mid-chain keeps its lines
    setInterval(() => { if (!rt.tickTimer) tick(); }, HEARTBEAT_MS);
    scheduleTick(2000);

    // Console handle: mhSkyport.state(), mhSkyport.tick(). busy() is read by the Auto Horn script.
    window.mhSkyport = { state: readState, tick: () => scheduleTick(0), busy: () => rt.busy || (rt.pending && Date.now() - rt.pendingSince < PENDING_MAX_MS), config: cfg, raid: () => raids.store, readMinluck, currentMinluck: () => minluck.current((window.user || {}).trap_power_type_name), builtinMinluck };
    console.log(`[${SCRIPT}] Loaded`);
  }

  waitFor(() => window.user && document.body && document.head, 30000, 500).then((ok) => {
    if (ok) init();
    else console.warn(`[${SCRIPT}] window.user never appeared, not starting`);
  });
})();
