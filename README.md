# Avalatte

**Roads of Avalon** connection mapper for Albion Online, built from two pieces:

- **`agent/`** — a small C#/.NET program each player runs locally. Hover a
  portal on the in-game map and press a hotkey (default `F9`); it grabs that
  one frame, OCRs the tooltip (destination zone + remaining time), validates
  the name against the real Albion zone list, and pushes the sighting to the
  shared server. It has its own tiny local dashboard (status, a Capture Now
  button, and a Calibrate walkthrough) — no console window.
- **`server/`** — a FastAPI server, normally run once in Docker, that merges
  everyone's sightings into one shared map and serves it as a web page.
  Rooms aren't publicly listed or readable — you need the room's own
  password to open one, agent or browser alike (the server's operator can
  see room names and activity counts, never what's inside — see
  [Admin portal](#admin-portal)) — and a room only exists
  while someone's connected to it: it and everything in it disappear once
  the last viewer leaves.

It only *reads* pixels — no packet sniffing, no memory reading, no input
automation. Capture is **manual only**: nothing ever touches the screen
until you press the hotkey (or click "Capture Now") — there is no
continuous-scanning mode at all, since a background loop reading the screen
at a fixed rate is exactly the behavior anti-cheat heuristics flag, even
though this tool never reads memory or sends input.

## Quick start

### Using the public server (most players)

The agent pushes to the public server (`https://map.afusaandco.com`) out of
the box — there's nothing to host.

1. Get the built agent (see [Building the agent](#building-the-agent)).
2. Run `Avalatte.exe`. First launch walks you through picking a name and
   calibrating; it then sits in the system tray.
3. On the dashboard's Room card, enter your group's room name and password
   and hit Save. Rooms aren't listed anywhere — whoever pushes to or views a
   room first sets its password, so agree on both in Discord (or wherever)
   and share them there.
4. In Albion (borderless or windowed, not exclusive fullscreen): open the
   world map, hover a portal, press **F9**.
5. Open the shared map at the server's URL + `/map` (or just click "Open
   shared map" on the agent's dashboard).

### Hosting your own server

Optional — for a group that would rather not use the public server.

1. Run the server (details in
   [Running the server in Docker](#running-the-server-in-docker)):

   ```
   git clone <this repo>
   cd Avalatte
   docker compose up -d   # pulls ghcr.io/afusa/avalatte:latest
   ```

   Put it behind HTTPS (a reverse proxy or a tunnel) if anyone will reach it
   over the internet — room passwords travel with every request.
2. Every player adds your address to their `avalatte-agent.json` (next to
   `Avalatte.exe`) and restarts the agent:

   ```json
   "serverUrl": "https://avalatte.example.com"
   ```

   It must be `https://`, except `http://` to this PC (`localhost`) or to a
   private-network IP such as `http://192.168.1.20:8420` for LAN-only
   setups. The dashboard shows a **Custom server** badge next to the server
   address whenever this is set; delete the line to go back to the public
   server.

## The agent

Runs quietly in the tray — left-click opens its dashboard
(`http://127.0.0.1:8422` by default), right-click gives **Open Dashboard**
and **Exit**.

**First run** walks through two steps: your name (shown to guildmates on the
shared map), then Calibrate — a countdown gives you time to switch to the
game and hold still on the normal gameplay screen (no need to open the
map — the current-zone name shows there too), then it screenshots and lets
you drag a box around it. It OCRs the box immediately and tells you whether
it recognized the zone. Both can be redone any time from the dashboard
(click the pencil on the Player tile to rename, a **Room** panel, and a
**Calibrate** button) — redo Calibrate if readings stop working after a
resolution or UI-scale change.

**Capture**: hover a portal, press the hotkey (default `F9`) — works while
the game has focus, no alt-tabbing needed. "Capture Now" on the dashboard
does the same thing without needing to be at the keyboard mid-game. The
hotkey is registered via the Win32 `RegisterHotKey` API — a narrow binding
for exactly one key combo, not a system-wide keyboard hook — so it works
while the game is focused without seeing or affecting any other keystrokes.
If the hotkey can't be registered (usually because another app already
bound it), an error appears on the dashboard — pick a different key in the
config, or just use "Capture Now".

This is deliberate, not just a default: a background loop continuously
reading the screen at a fixed rate is the behavior that looks bot-like to
anti-cheat heuristics, even though it never reads memory or sends input. A
capture only ever happens on a deliberate keypress or button click,
indistinguishable in principle from someone using a screenshot tool — and
there's no config value or menu toggle that brings back continuous scanning,
since the capability doesn't exist in the code at all.

`room`, its password, and your player name are editable from the dashboard.
The server *address* deliberately isn't: it defaults to the public server,
and pointing at a self-hosted one means hand-editing `serverUrl` in the
config file (see [Hosting your own server](#hosting-your-own-server)). That
keeps it a conscious choice — nobody can casually talk a guildmate into
sending their sightings and room password to some other server from the
dashboard — and the dashboard's **Custom server** badge makes an override
visible whenever one is set.

### Agent configuration (`avalatte-agent.json`, next to the exe)

Player name and room are editable from the dashboard; everything else is a
plain JSON file, hand-edited:

| key | meaning |
|---|---|
| `playerName` | shown to guildmates as the reporter of a sighting — set via onboarding/dashboard |
| `room` | which shared map on the server — set via the dashboard |
| `roomPassword` | that room's password — whoever's first to touch a room sets it; everyone after must match it — set via the dashboard |
| `serverUrl` | *optional* — a self-hosted server to push to instead of the public one (see [Hosting your own server](#hosting-your-own-server)); omit it to use the public server |
| `windowTitle` | substring of the game window's title to capture (default `albion online`); `""` = capture whole monitor. Among matching windows the game client's own process wins, and browsers/Discord/editors are never picked, so a wiki tab titled "Albion Online…" can't be captured by mistake |
| `monitor` | fallback monitor if window capture is disabled (1 = primary) |
| `captureHotkey` | global hotkey for a capture, e.g. `"f9"` or `"ctrl+f9"` |
| `mapTitleRect` | screen region of the zone name (set by Calibrate) |
| `zoneMatchCutoff` | fuzzy-match strictness 0–100 (default 82) |
| `debug` | save each parsed tooltip crop + text to `debug/`, next to the exe |
| `captureSounds` | play a system sound after every capture attempt — success vs. anything else (default `true`) — toggled via the speaker icon on the dashboard or the tray icon's right-click menu |
| `localPort` | port for the agent's own dashboard (default 8422) |

### Debugging a bad reading

Set `"debug": true` in the config, hover a portal, then look in `debug/`
(next to the exe). Each dump holds the cropped image plus every line the OCR
read, which timer each line yielded, and which one was chosen. The same
breakdown is available offline, without the game running, via:

```
Avalatte.exe test-frame screenshot.png
```

If the agent itself crashes or fails to start, the full error and stack
trace are appended to `avalatte-crash.log` next to the exe. A config file
that can't be parsed (e.g. a hand-edit typo) is renamed to
`avalatte-agent.json.bad-<timestamp>` and the agent starts with defaults,
noting it in the dashboard's error list. Only one agent runs at a time;
launching it again just opens the running one's dashboard.

## How detection works (and how to tune it)

- Tooltips open next to the mouse cursor, so the agent OCRs only a crop
  around the cursor on each capture — cheap and precise.
- A sighting is only recorded when the crop contains **both** a confident
  fuzzy match against a real zone name **and** a time-remaining pattern
  (`4h 32m`, `47m`, …). Random UI text essentially never contains both, which
  keeps false positives out.
- Several further guards exist because they were needed in practice:
  - **Whole-string matching, not partial** — a fragment like "the Forest" must
    not resolve to the zone "Eye of the Forest".
  - **Ambiguity refusal** — 142 pairs of real Roads names differ by a single
    syllable (`Settun-Odetum` / `Settun-Al-Odetum`), so if the runner-up scores
    within 6 points of the best match, nothing is recorded. Better a missed
    portal than a wrong one.
  - **Destination filter** — only Roads and open-world zones can sit behind a
    portal; player islands, cities, arenas and dungeons are rejected.
  - **Map-open gate** — tooltips are only read within 8 seconds of the map
    title OCR-ing to a zone, so item/buff/mob tooltips elsewhere in the UI
    can't create links.
- The timer taken is the one **belonging to the portal**: of every duration in
  the crop, the one nearest the destination name wins (preferring the line at
  or below it, since tooltips read name-first), and a "Closes in" label is
  preferred over other timers on the same tooltip (a queue-wait clock and a
  toll window can both be on screen at once). Durations up to 26h are
  accepted, since Roads portals live 12–24h; anything longer is treated as a
  misread.
- Your current zone is OCR'd from the map-title region set by Calibrate.

All of this lives in `agent/Avalatte.Agent/Parsing.cs` and `Zones.cs`, with a
matching test suite in `agent/Avalatte.Agent.Tests` — see
[Development](#development).

## Guild sharing

Everyone's agent pushes to the same server — the public one, or your own
(see [Hosting your own server](#hosting-your-own-server)) — and `room` (plus
its password) picks which map on that server, e.g. one room per guild.
Whoever's first to push to or
view a room sets its password; everyone after must know it too — rooms
aren't listed anywhere, so sharing the name and password out of band (e.g. in
Discord) is how people find each other's room. Every accepted sighting is
pushed and broadcast over a websocket to everyone viewing the shared page;
deleting a mis-created connection there also propagates the same way.

Rooms are temporary and memory-only: a room and everything in it
(connections, presence, password) is torn down once the last browser tab
watching its shared map page disconnects (with a short grace period so a
page reload doesn't wipe it). A server restart or redeploy doesn't lose
them: the server snapshots its rooms on shutdown and resumes them on the
next start if that's within 30 minutes (the snapshot is deleted as soon as
it's read). Agents can
still push to a room nobody's currently viewing; such a room is kept as long
as it's in use, and dropped after an hour with no pushes and no viewers.
Once a room is gone, the next
person to use that name starts fresh and picks a new password.

### Running the server in Docker

The server has no dependency on the agent (`Dockerfile` only installs
FastAPI/uvicorn), so it's a small, self-contained image:

```
docker compose up -d   # pulls ghcr.io/afusa/avalatte:latest
```

No secrets to configure — auth is per-room passwords, set by whoever uses a
room first, not a server-wide token. Repeated wrong passwords from one client
are rate-limited (20 per 5 minutes); behind a proxy or tunnel, set
`AVALATTE_CLIENT_IP_HEADER` to the header carrying the real client IP (the
compose file sets `CF-Connecting-IP` for a Cloudflare Tunnel), or every
player shares one limit. `AVALATTE_ADMIN_TOKEN` optionally enables the
[admin portal](#admin-portal) and `POST /zones/reload`; both are disabled
without one. `data/zones.json` is baked into the
image at build time — re-run `avalatte fetch-zones` (below) and rebuild to
refresh it. Rooms live in memory (see [Guild sharing](#guild-sharing)); the
only thing on disk is the shutdown snapshot that carries live rooms across a
restart, kept in the `avalatte-state` volume the compose file mounts at
`/app/state`. Without that volume the snapshot dies with the container, so
a redeploy (which replaces the container) wipes every room as before. Set
`AVALATTE_STATE_PATH` to empty to turn snapshots off.

Without compose:

```
docker build -t avalatte-server .
docker run -d --name avalatte-server -p 8420:8420 avalatte-server
```

### Zone data maintenance (Python)

A separate, small Python CLI maintains `data/zones.json` — this is the only
part of the project still in Python:

```
python -m venv .venv
.venv\Scripts\pip install -e .[server,dev]
avalatte fetch-zones        # builds data/zones.json from ao-bin-dumps
avalatte import-mapdata path\to\mapdata.json   # adds per-map chest data
avalatte build-static-map path\to\saved-worldmap.htm   # builds the Royal/Outlands connection graph
avalatte serve                    # same server as docker compose, run directly
```

- `avalatte fetch-zones` — downloads the current zone list from the
  community `ao-bin-dumps` repo and rebuilds `data/zones.json`.
- `avalatte import-mapdata <path>` — merges per-map chest/dungeon/resource
  markers from a `mapdata.json` (the marker export AVAMap-style tools use).
  The path is remembered after the first import, so `fetch-zones` re-applies
  it automatically — refreshing zone data never silently drops your chests.
- `avalatte build-static-map <path>` — builds `data/static_connections.json`,
  the fixed Royal/Outlands zone-connection graph behind Lookup's "Nearby"
  panel and the live Map's faded static-context overlay. `<path>` is a saved
  copy of a community world-map page (Ctrl+S, "Webpage, Complete") — there's
  no stable API for this one, so it's a manual, occasional re-run rather
  than something `fetch-zones` triggers automatically. Roads of Avalon are
  deliberately not part of this graph: a tunnel's far end is randomized
  every time, so a static dump has nothing fixed to record there.

## The web pages

Opening the server's URL in a browser lands on a Home page with a nav to
**Lookup** (search any zone's chests/resources — no room or install needed,
for people who just want to look things up), **Map**, and **Tutorial**.

Zone detail on Lookup also shows "Nearby": the zone's direct Royal/Outlands
neighbors and its hop distance to the nearest of the 5 royal capitals,
Caerleon, or Brecilien (a "<City> Portal" zone counts as that city, not a
separate place).

Open `/map` (or click "Open the map") for the live shared map — it'll offer a
room name/password prompt (non-blocking; you can still navigate elsewhere
while it's up), so one Docker deployment can serve more than one guild/group,
each in its own password-protected room. Any live zone that's also a real
Royal/Outlands zone gets the same static context drawn faintly around it,
plus a callout for whichever mapped zone is closest to a named hub.

Pick a zone (search, or click a node) to center the graph on it; connected
maps fan out in rings. The layout is a radial tree — each branch gets an arc
of the circle sized by how much it carries, so branches stay grouped and
edges don't cross. Crowded rings are pushed further out so name labels don't
collide. The graph *animates* to a new center rather than jumping.

**Moving around:** drag the canvas to pan, scroll to zoom. Once you do either,
the view stops auto-fitting itself — otherwise a new sighting would yank it
back while you were looking around. **Reset view** re-fits everything, and
picking a map or following someone also hands control back.

**Show all maps** widens the view from "reachable from here" to *everything
scouted*. Groups with no route between them are laid out as separate islands,
packed side by side — useful for seeing a guildmate's corner of the Roads
that hasn't joined up with yours yet.

**Save as image** (the download-arrow icon in the tool rail) exports exactly
the current view — pan, zoom, and whichever timer labels/zones are showing —
as a PNG, ready to paste into Discord.

### Party

The **Party** panel lists where everyone in the room currently is, with how
long ago that was last confirmed and a **Go to** button that recenters the
graph on them — this works even for a guildmate on a completely different,
unconnected chain you've never scouted. Optionally mark "This is me" against
your own name to get a teal ring on your own node (distinct from the white
halo marking whichever zone you're *viewing*) and a **Follow** option that
keeps recentering on you (or anyone else) live.

A position drops off after 20 minutes with no update, and shows amber once
it's more than 5 minutes stale. This is live-session data only, not synced
to disk — a server restart just means everyone reappears on their next
capture.

### Chests

Chest markers ring each map circle — **one marker per chest**. Colour is the
chest class, shape is the size:

| marker | meaning |
|---|---|
| 🟢 green dot | solo chest |
| 🟩 green square | big solo chest |
| 🔵 blue dot | group chest |
| 🟦 blue square | big group chest |
| 🟡 gold dot | Avalonian chest |
| 🟨 **gold square** | big Avalonian chest |

Counts are real per-map data, merged via `avalatte import-mapdata`. The
public `ao-bin-dumps` `world.json` does *not* carry chests — its markers
cover only resources and dungeons — so without a mapdata.json import, maps
simply show no chest markers.

### Resource spots

Resource markers ring the **bottom** of each map circle, mirroring the chests
above it — one dot per marked deposit, colour per resource:

| colour | resource |
|---|---|
| 🟡 yellow-green | fiber |
| 🟠 terracotta | hide |
| 🟤 brown | wood |
| 🔵 steel blue | ore |
| ⚪ grey | rock |

These come from the map's own resource markers (points of interest the game
itself flags), not mapdata's per-node resource list — that list was found
unreliable, so a marker instance is the unit of truth: a zone with two Ore
markers shows two Ore dots.

### Zone details

Selecting a map shows what's on it, next to the graph: zone class and
**tier**, its **chests** and **resource spots** broken down, and **dungeon
entrances**. All of it comes from game data. Node labels in the graph also
show the tier.

## Admin portal

For whoever runs the server: `/admin` shows how much the project is being
used. Set `AVALATTE_ADMIN_TOKEN` on the server (in Portainer, as a stack
environment variable), open `https://<your server>/admin`, and paste the
token. It's kept for that browser tab only. Without the variable the portal
doesn't exist (404).

It shows:

- **Right now:** open rooms, map pages open, players whose position updated
  in the last 5 minutes, and live portals.
- **Over 7, 30 or 90 days:** daily active players, active rooms, portals
  recorded (agent captures vs. connections added by hand on the map), peak
  concurrent map viewers, page visits (Home, Lookup, Map, Tutorial), and
  wrong-password attempts, each as a chart with a table view.
- **Agent versions:** how many players run each agent version (agents from
  before v0.2.0 don't report one and show as "older").
- **Rooms:** every room active in the range, by name, with its activity
  counts, whether it's open now, and when it was last used.

### What the server operator can and can't see

The portal deliberately shows **counts and room names only**:

- **Stored for 90 days** (in `stats.sqlite3` on the server's state volume):
  daily totals, room names with per-room counts, agent-version counts, and
  per-page visit counts.
- **Never stored or shown:** player names, positions or zones, portals,
  room passwords, IP addresses, cookies. To count each player once per day,
  the server keeps a salted hash of the name for the current day only; at
  midnight UTC it's collapsed into a plain count and deleted.
- Agents send their version number with each push (`X-Avalatte-Agent-Version`),
  nothing else about the machine.

## Notes on tool rules

Avalatte is passive screen reading, the same category as stream overlays and
the screenshot-based market tools. It does not read game memory, inspect
network traffic, or send any input to the client. Use at your own discretion.

## Building the agent

```
cd agent/Avalatte.Agent
dotnet publish -c Release -r win-x64 --self-contained true ^
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true ^
  -p:PublishTrimmed=true -p:TrimMode=partial ^
  -o publish
```

Produces `publish/Avalatte.exe` (self-contained, ~33MB single file — no .NET
install needed on the target machine). The dashboard (`wwwroot/`) and the
zone list (`data/zones.json`) are both embedded into the exe at build time
(see the `EmbeddedResource` items in the csproj), so this one file is
everything a guildmate needs — and a self-update (which only ever swaps the
exe) always carries UI and zone-list changes with it too.

Windows only — the agent uses the built-in Windows OCR engine
(`Windows.Media.Ocr`) directly.

### Releasing

Push a version tag — that's the whole release:

```
git tag v0.2.0
git push origin v0.2.0
```

`.github/workflows/release.yml` then runs the agent's tests, builds the
single-file exe with the tag's version stamped in, and publishes a GitHub
Release (notes generated from the commits) with the two assets the updater
needs: `Avalatte.exe` and `Avalatte.exe.sha256`. It's published straight
away, so every agent shows the update banner on its next launch.

- Tags must be plain `vX.Y.Z` — the updater can't compare pre-release
  suffixes, so anything else doesn't trigger the workflow.
- Don't bump `<Version>` in the csproj: it stays `0.0.0`, which marks a
  local build. Those show as `v0.0.0-dev` and never check for updates.
- To ship by hand instead, publish with `-p:Version=X.Y.Z` and upload both
  assets under exactly those names; the checksum file holds the exe's
  SHA-256 (`(Get-FileHash Avalatte.exe -Algorithm SHA256).Hash`).

With both assets present, the banner offers **Update now**: the agent downloads the
exe, refuses it unless it matches the published SHA-256, parks the old exe
aside, moves the new one in and relaunches. The old exe is only deleted once
the new build has started its dashboard; if it hasn't within 30 seconds, the
old one is put back and relaunched instead. A release missing either asset
(or with them under different names) still shows the banner, but falls back
to a plain **Download update** link to the release page.

## Development

Python (server + zone-data tooling):

```
.venv\Scripts\python -m pytest
```

C# (agent):

```
cd agent
dotnet test
```

CI (`.github/workflows/tests.yml`) runs both suites on every push and pull
request. Agent tests tagged `[Trait("Category", "Desktop")]` (real screen
capture, the Windows OCR engine) need an interactive desktop and the OCR
English language pack, which a hosted runner may lack, so CI runs them in a
separate step that reports but never fails the build — run them locally.
The server image build (`docker.yml`) only publishes once the Python tests
pass.

Layout:

- `agent/` — the C#/.NET capture agent (`Avalatte.Agent/`) and its tests
  (`Avalatte.Agent.Tests/`). Capture → OCR → parse → push, plus the local
  dashboard (`wwwroot/`).
- `server/` — the FastAPI sync server, including the shared map's web
  frontend (`server/static/`) and the pure-geometry graph layout
  (`server/layout.py`).
- `avalatte/` — Python zone-data maintenance CLI (`fetch-zones`,
  `import-mapdata`, `build-static-map`) and the `serve` wrapper around the
  server.
- `tests/` — Python tests for the above.
