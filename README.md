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
  password to open one, agent or browser alike — and a room only exists
  while someone's connected to it: it and everything in it disappear once
  the last viewer leaves.

It only *reads* pixels — no packet sniffing, no memory reading, no input
automation. Capture is **manual only**: nothing ever touches the screen
until you press the hotkey (or click "Capture Now") — there is no
continuous-scanning mode at all, since a background loop reading the screen
at a fixed rate is exactly the behavior anti-cheat heuristics flag, even
though this tool never reads memory or sends input.

## Quick start

**Hosting the server** (once, by whoever runs it for the guild):

```
git clone <this repo>
cd Avalatte
docker compose up -d   # pulls ghcr.io/afusa/avalatte:latest
```

**Everyone else** (per player):

1. Get the built agent (see [Building the agent](#building-the-agent)).
2. Run `Avalatte.exe`. First launch walks you through picking a name and
   calibrating; it then sits in the system tray.
3. On the dashboard's Room card, enter the room name and its password (get
   both from whoever hosts the server — whoever pushes or views a room first
   is the one who sets its password) and hit Save.
4. In Albion (borderless or windowed, not exclusive fullscreen): open the
   world map, hover a portal, press **F9**.
5. Open the shared map at the server's URL + `/map` (or just click "Open
   shared map" on the agent's dashboard).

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

The server address is fixed (`Config.FixedServerUrl` in `agent/Avalatte.Agent/Config.cs`)
— there's no in-app way to point the agent at a different server. `room`,
its password, and your player name are normal, editable settings (via the
dashboard or the config file); the server *address* just isn't one of them,
on purpose.

### Agent configuration (`avalatte-agent.json`, next to the exe)

Player name and room are editable from the dashboard; everything else is a
plain JSON file, hand-edited:

| key | meaning |
|---|---|
| `playerName` | shown to guildmates as the reporter of a sighting — set via onboarding/dashboard |
| `room` | which shared map on the server — set via the dashboard |
| `roomPassword` | that room's password — whoever's first to touch a room sets it; everyone after must match it — set via the dashboard |
| `windowTitle` | substring of the game window's title to capture (default `albion online`); `""` = capture whole monitor |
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

One person runs the server (see [Running the server in Docker](#running-the-server-in-docker)).
Everyone else points their agent at it — same `serverUrl` for everyone,
`room` (plus its password) picks which map within that server (e.g. one room
per guild, if a server hosts more than one). Whoever's first to push to or
view a room sets its password; everyone after must know it too — rooms
aren't listed anywhere, so sharing the name and password out of band (e.g. in
Discord) is how people find each other's room. Every accepted sighting is
pushed and broadcast over a websocket to everyone viewing the shared page;
deleting a mis-created connection there also propagates the same way.

Rooms are temporary and memory-only: a room and everything in it
(connections, presence, password) is torn down once the last browser tab
watching its shared map page disconnects (with a short grace period so a
page reload doesn't wipe it), or whenever the server restarts. Agents can
still push to a room nobody's currently viewing — it just won't survive a
restart until someone opens the map page. Once a room is gone, the next
person to use that name starts fresh and picks a new password.

### Running the server in Docker

The server has no dependency on the agent (`Dockerfile` only installs
FastAPI/uvicorn), so it's a small, self-contained image:

```
docker compose up -d   # pulls ghcr.io/afusa/avalatte:latest
```

No secrets to configure — auth is per-room passwords, set by whoever uses a
room first, not a server-wide token. `data/zones.json` is baked into the
image at build time — re-run `avalatte fetch-zones` (below) and rebuild to
refresh it. Room data is memory-only (see [Guild sharing](#guild-sharing)),
so there's nothing to volume-mount for persistence.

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

The dashboard checks GitHub Releases on launch and shows a banner when a
newer tag exists. Bump `<Version>` in `Avalatte.Agent.csproj` to match the git
tag, then cut the release and **upload `publish/Avalatte.exe` as a release
asset under that exact filename** — that's what lets the banner offer
**Update now** and swap the running exe in place (download, rename the old
one aside, move the new one in, relaunch). A release with no asset, or one
uploaded under a different name, still shows the banner but falls back to a
plain **Download update** link to the release page instead.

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
