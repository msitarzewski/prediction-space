# Prediction Space

**[Try it live](https://prediction-space.zerologic.com)**

Live prediction markets from [Polymarket](https://polymarket.com) as a space you can look around in: on a phone, on a desktop, or in a headset, either in VR or placed in your own room.

![Prediction Space](images/screen.png)

## How to Read It

Each glass marble is one market, with the market's picture inside.

| What you see | What it means |
|---|---|
| **Ring and number** | The chance the market gives, right now. The ring gets paler as it fills |
| **Size** | How much was traded in the last 24 hours |
| **Distance** | Time left: the closer a marble, the sooner it resolves |
| **Orange** | Movement: a ripple is a live price change, an arrow is the points gained or lost today |
| **Title color** | The section it belongs to, such as POLITICS or CRYPTO |

A blue ring always means odds and orange always means movement, so nothing depends on telling red from green. The colors of the sections only repeat what is written above each one.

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
| **Look at a marble and pinch** (or pull the trigger) | Opens its panel |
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
| `HOST` | every address | Address to listen on. `127.0.0.1` keeps it to this machine, for when a proxy is in front |
| `ALLOWED_ORIGIN` | `*` | Which site may call the API from a browser |
| `POLYMARKET_US` | off | `1` compares prices with Polymarket US. **For private use only**: its rulebook forbids passing its data on without written permission |

Headsets only offer WebXR over HTTPS, so put it behind a reverse proxy such as Caddy or nginx. `/api/stream` is a long-lived response: the proxy must not buffer it. Rate limits count visitors by `CF-Connecting-IP`, then `X-Forwarded-For`, so visitors should only be able to reach the server through your proxy.

## How It Works

```
Polymarket ──▶ feed.js ──▶ server.js ──▶ polymarket.js ──▶ visualization.js, ui.js
 events         one shared    HTTP and       MarketFeed        marbles and list
 live prices    copy          event stream   in the browser
 history
 pictures
```

```
server.js             HTTP: page, scripts, pictures, API, rate limits
feed.js               The one connection to Polymarket, shared by every visitor
compare.js            Finds the same questions on Polymarket US, when asked to
index.html            Page, styles, import map
src/
  main.js             Connects the feed to the scene and the interface
  scene.js            Renderer, camera, effects, WebXR sessions
  layout.js           Where every market goes (pure math)
  visualization.js    Marbles, titles, ripples, rewinding
  glass.js            What a marble and its ring look like (shaders), and its picture
  interaction.js      Pointer, gaze and pinch, detail panels
  ui.js               List, search, filters, timeline, links
  data/polymarket.js  Market rules and formatting, used by server and browser alike
test/                 node --test
```

**One feed for everyone.** The server fetches the events every two minutes, follows prices over Polymarket's WebSocket, and sends each browser one snapshot, then only the prices that changed, at most once a second. Ten visitors cost Polymarket the same as one, and with nobody watching the server disconnects. If Polymarket stops answering, visitors keep the last data, marked **Delayed**.

**Nothing covers anything.** `layout.js` packs the markets into one cluster per category with room for every title, tries fifteen arrangements for the shape of your screen, and keeps the one in use unless another is clearly better. Depth runs along your line of sight, so it adds parallax without pushing one market in front of another.

**A second opinion.** Polymarket's exchange for the US has its own traders, so its prices differ. With `POLYMARKET_US=1`, a white mark on the ring shows its chance for the markets both have, the details list it for every outcome, and **Gap** sorts by how far apart the two are. Only what surely asks the same question is paired: games by teams, league and starting time, the rest by title, year and outcomes. Its prices arrive up to a minute and a half late, so games aren't compared once they start, and nothing is while you rewind.

**Glass.** Each marble bends the light that enters it, for each eye separately in a headset, so the picture swells in the middle and curls up at the edge like the real thing. Polymarket's storage doesn't let other sites use its pictures in 3D, so the server passes them on: only those of the markets on the wall, only from that storage, and in Polymarket's own small size when it can get it.

**Rewind.** History is hourly for the past week. A marble without a number did not exist yet at that hour.

| Endpoint | |
|---|---|
| `GET /api/stream` | Server-sent events: `snapshot`, then `prices` |
| `GET /api/snapshot` | Every market as JSON |
| `GET /api/history` | Hourly prices for the past week |
| `GET /pictures/…` | The picture of a market, at the address the snapshot gives |

## Tech

- [Three.js](https://threejs.org/) r170, from a CDN through an import map
- WebXR with hand tracking, controllers and Vision Pro's look-and-pinch
- Polymarket's Gamma, Data and WebSocket APIs
- Node's standard library

Not affiliated with Polymarket.

## License

[MIT](LICENSE)
