# Prediction Space

**[Try it live](https://prediction-space.zerologic.com)**

Live prediction markets from [Polymarket](https://polymarket.com) as a space you can look around in: on a phone, on a desktop, or in a headset, either in VR or placed in your own room.

![Prediction Space](images/screen.png)

## How to Read It

Each orb is one market.

| What you see | What it means |
|---|---|
| **Number and ring** | The chance the market gives, right now |
| **Color** | The same chance: dark blue is unlikely, pale blue is near certain |
| **Size** | How much was traded in the last 24 hours |
| **Distance** | Time left: the closer an orb, the sooner it resolves |
| **Orange** | Movement: a ripple is a live price change, an arrow is the points gained or lost today |

Blue always means odds and orange always means movement, so nothing depends on telling red from green.

A market with many outcomes shows the least likely one that is still above 50%, or the front-runner if none is. The name under the title says which. For "Bitcoin above ___", that is the highest price it is still expected to clear, not the lowest rung of the ladder.

## What You Can Do

- **Open a market** for every outcome, its past week and a link to Polymarket
- **Bring a section to the front**: pick its title, such as SPORTS, and the rest dims behind it. Pick the title again, or anywhere empty, to put it back
- **Rewind** the whole space up to seven days, or press play and watch the week happen
- **Search, filter and sort** by what is moving, most traded or ending soonest
- **Share a market**: its address opens the space on that market, for as long as it is among the 50 or so shown
- **Keyboard**: `/` to search, `Esc` to step back: first out of a market, then out of a section

## In a Headset

Choose **Enter VR**, or **Place in my room** where the headset can show your surroundings.

| Gesture | Action |
|---|---|
| **Look at an orb and pinch** (or pull the trigger) | Opens its panel |
| **Look at a section's title and pinch** | Brings the section nearer, right where you are looking |
| **Pinch the ✕, or look away and pinch** | Closes the panel; with none open, puts the section back |
| **Two-hand pinch: spread / contract** | Moves the space nearer / farther |
| **Two-hand pinch: move** | Moves the space with your hands |
| **Two-hand pinch: rotate** | Turns the space |

## Running It

Needs Node 24.2 or newer. There is nothing to install and nothing to build.

```bash
node server.js        # http://localhost:8003
npm test
```

| Variable | Default | |
|---|---|---|
| `PORT` | `8003` | Port to listen on |
| `ALLOWED_ORIGIN` | `*` | Which site may call the API from a browser |

Headsets only offer WebXR over HTTPS, so put it behind a reverse proxy such as Caddy or nginx. `/api/stream` is a long-lived response: the proxy must not buffer it. Rate limits count visitors by `CF-Connecting-IP`, then `X-Forwarded-For`, so visitors should only be able to reach the server through your proxy.

## How It Works

```
Polymarket ──▶ feed.js ──▶ server.js ──▶ polymarket.js ──▶ visualization.js, ui.js
 events         one shared    HTTP and       MarketFeed        orbs and list
 live prices    copy          event stream   in the browser
 history
```

```
server.js             HTTP: page, scripts, API, rate limits
feed.js               The one connection to Polymarket, shared by every visitor
index.html            Page, styles, import map
src/
  main.js             Connects the feed to the scene and the interface
  scene.js            Renderer, camera, effects, WebXR sessions
  layout.js           Where every market goes (pure math)
  visualization.js    Orbs, rings, titles, ripples, rewinding
  interaction.js      Pointer, gaze and pinch, detail panels
  ui.js               List, search, filters, timeline, links
  data/polymarket.js  Market rules and formatting, used by server and browser alike
test/                 node --test
```

**One feed for everyone.** The server fetches the events every two minutes, follows prices over Polymarket's WebSocket, and sends each browser one snapshot, then only the prices that changed, at most once a second. Ten visitors cost Polymarket the same as one, and with nobody watching the server disconnects. If Polymarket stops answering, visitors keep the last data, marked **Delayed**.

**Nothing covers anything.** `layout.js` packs the markets into one cluster per category with room for every title, tries fifteen arrangements for the shape of your screen, and keeps the one in use unless another is clearly better. Depth runs along your line of sight, so it adds parallax without pushing one market in front of another.

**Rewind.** History is hourly for the past week. An orb with no number did not exist yet at that hour.

| Endpoint | |
|---|---|
| `GET /api/stream` | Server-sent events: `snapshot`, then `prices` |
| `GET /api/snapshot` | Every market as JSON |
| `GET /api/history` | Hourly prices for the past week |

## Tech

- [Three.js](https://threejs.org/) r170, from a CDN through an import map
- WebXR with hand tracking, controllers and Vision Pro's look-and-pinch
- Polymarket's Gamma, Data and WebSocket APIs
- Node's standard library

Not affiliated with Polymarket.

## License

[MIT](LICENSE)
