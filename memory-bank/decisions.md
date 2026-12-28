# Decisions

### 2026-12-24: One connection to Polymarket, shared by every visitor
**Decision:** the server keeps the only copy and streams changes (`feed.js`, `/api/stream`).
**Why:** ten visitors cost Polymarket the same as one, and everybody sees the same numbers.
**Consequence:** a proxy in front must not buffer the stream. Needs Node 24.2 or later. No dependencies, no build.

### 2026-12-24: One meaning per color
**Decision:** blue is odds, orange is movement, size is 24-hour volume, distance is time left. Section colors (2026-12-25) only repeat what is written.
**Why:** nothing may depend on telling red from green.
**Consequence:** the US chance became a white mark on the ring, not another color (`src/glass.js:173`).

### 2026-12-25: The server passes market pictures on
**Decision:** `/pictures/<key>` serves only the pictures of markets shown, only from Polymarket's storage.
**Why:** that storage doesn't allow cross-site use in WebGL.
**Alternatives:** none that work in the browser alone.

### 2026-12-26: The comparison with Polymarket US is off by default
**Decision:** `POLYMARKET_US=1` turns it on. Without it the server asks the US exchange for nothing and the page shows no trace of it.
**Why:** its rulebook forbids redistribution without permission. Private use isn't redistribution.
**Consequence:** the code can ship while the data can't.

### 2026-12-26: Pair only what surely asks the same question
**Decision:** games by teams, league and starting time; the rest by title words, year and outcomes. If two candidates fit, neither is used (`compare.js:57-119`).
**Why:** a wrong pair looks like a disagreement between exchanges, which is the one thing the comparison is meant to show.
**Consequence:** some real pairs are missed.

### 2026-12-26: No comparison for games in play, or while rewinding
**Decision:** `chanceInUS` gives nothing once a game has started (`src/data/polymarket.js:187`).
**Why:** US prices arrive up to a minute and a half late, so during a game a gap only shows who scored in the meantime.

### 2026-12-26: Fetch US prices together
**Decision:** all prices in one or two requests a minute, 50 markets each (`compare.js:220`).
**Why:** asking market by market ran into the exchange's rate limit.
