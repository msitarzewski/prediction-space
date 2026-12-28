# Active context

**Paused 2026-12-27.** Nothing is half finished.

## Where things stand

- `main` is live at https://prediction-space.zerologic.com: 2.0, the glass marbles, and the code for the comparison with Polymarket US.
- **The comparison is switched off on the public site, and must stay off** until Polymarket gives written permission. Its US exchange forbids passing its data on. The switch is `POLYMARKET_US=1` (`server.js:328`).
- Kalshi: no code. Its developer agreement asks for written permission before showing its data to others, so don't call its API for this project before that.

## Waiting for

| What | From | Then |
|---|---|---|
| Permission to show Polymarket US prices in public | Polymarket | Set `POLYMARKET_US=1` for the live service, restart, check. Change the "private use only" notes in `README.md` and `server.js:329`, and follow any rules on attribution |
| Permission or a data license | Kalshi | Plan it as a second source next to `compare.js` |

## Seeing the comparison

```bash
POLYMARKET_US=1 HOST=127.0.0.1 PORT=18003 node server.js
```

For yourself only. Look for the white mark on the ring, "US 38%" under a title, the **Gap** sort, and both prices in a market's details.

## Not tested

A physical headset or phone, for any release so far. Headset checks were done in an emulated Quest 3; "Place in my room" was last checked with the glass marbles, not with the comparison.

## Known limits of the comparison

- 12 of 54 markets were on both exchanges on 2026-12-26, and they mostly agree: 39 of 60 outcomes within a point.
- Markets that only the US exchange has aren't shown: it gives no 24-hour volume to size them by.
- Near 50% the white mark sits behind the number badge. The "US 49%" text still shows it.
- Yes/no markets aren't compared: their deadline is only in the wording, which can't be checked (`compare.js:106`).

## Releasing

Deploy steps are kept with the server's own notes. Don't run a local, git-ignored `deploy.sh`: it is out of date, and it copies the working folder, uncommitted files included.
