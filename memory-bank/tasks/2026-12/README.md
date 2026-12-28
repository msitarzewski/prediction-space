# December 2026

| Date | What | Where | Tests |
|---|---|---|---|
| 2026-12-24 | **2.0:** live odds for every visitor from one connection, sections, list, search, timeline, links to a market, VR and "Place in my room" | PR #1, `5dd54af` | 39 |
| 2026-12-25 | **Glass marbles:** market pictures refracted inside each marble, odds as a blue ring, a color per section, missing daily changes worked out from history | PR #2, `656b1a4` | 43 |
| 2026-12-27 | **Comparison with Polymarket US,** off by default: white mark on the ring, both prices in the details, **Gap** sort | PR #3, `fb86700` | 53 |

## The comparison in short

- New: `compare.js` (server only) and `test/compare.test.js`. `feed.js` could not simply be extended: it follows one exchange over a WebSocket, while the US prices have to be paired first and fetched on a timer.
- Extended: `feed.js`, `server.js`, `src/data/polymarket.js`, `src/main.js`, `src/glass.js`, `src/visualization.js`, `src/ui.js`, `src/interaction.js`, `index.html`.
- Why it works this way: [decisions](../../decisions.md). What is left: [active context](../../activeContext.md).
