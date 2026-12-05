# MouseHunt Scripts (Kane)

Tampermonkey userscripts for [MouseHunt](https://www.mousehuntgame.com).

| Script | What it does | License |
|---|---|---|
| [Auto Disarm/Swap Bait](mousehunt-auto-disarm-swap-bait.user.js) | Disarms your trap or swaps to your chosen cheese when bait runs low. | MIT |
| [Auto Horn & KR Solver](mousehunt-auto-horn.user.js) | Sounds the horn after a random delay and solves King's Rewards. | MIT |
| [Cerulean Skyport Autopilot](cerulean-skyport-autopilot.user.js) | Launches shipments, swaps bait, crafts cheese and starts raids at Cerulean Skyport. | MIT |
| [Spooky Shuffle Solver](mousehunt-spooky-shuffle.user.js) | Solves the Halloween Spooky Shuffle from a button in its window, board after board. | MIT |
| [Market Advisor](mousehunt-market-advisor.user.js) | Adds an Advisor tab to the Marketplace: what your chest loot sells for after the tariff, what map auras cost per day, and items worth flipping. Read only. | MIT |

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. Install each script from Greasy Fork (gets automatic updates):
   - [Auto Disarm/Swap Bait](https://greasyfork.org/en/scripts/467434)
   - [Auto Horn & KR Solver](https://greasyfork.org/en/scripts/598373-mousehunt-auto-horn-kr-solver-kane)
   - [Cerulean Skyport Autopilot](https://greasyfork.org/en/scripts/598379-mousehunt-cerulean-skyport-autopilot-kane)
   - [Spooky Shuffle Solver](https://greasyfork.org/en/scripts/602318-mousehunt-spooky-shuffle-solver-kane)

Market Advisor is not on Greasy Fork yet: install it from the file above. It never places, cancels or claims orders; it only reads order books when you press Scan (flips) or open Sell, one every 3 s (30 s while the tab is hidden, paused while the Skyport Autopilot is busy) and Markethunt prices at most once an hour.

The scripts work on their own and also together: Auto Horn and Auto Disarm/Swap Bait wait while the Skyport Autopilot is in the middle of an action.

## License

All five scripts are MIT licensed, see [LICENSE](LICENSE).

## Credits

- Auto Horn & KR Solver is based on [daniellok's Mousehunt Auto Horn & KR Solver](https://github.com/daniellok/mousehunt-auto-kr) and Slick's fork (MIT). OCR by [Tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0).
- Market Advisor uses [Markethunt](https://markethunt.win) for daily prices and Discord OTC leech prices.
- Cerulean Skyport Autopilot's mouse power/effectiveness data comes from Chromatical's MH – Minluck & CRE tool (with tsitu, selianth's minluck spreadsheet and contributors).
