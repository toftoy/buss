# Bussene i Bergen

Live map of Skyss buses in Bergen. Lines 12, 19, 26 and 27 are highlighted by default; you can
add or remove lines (up to 8, one colour each) in the panel, or from a grey bus's popup. The choice
is remembered in the browser. "Vis alle andre linjer" shows every other Skyss bus in grey.

Live: https://toftoy.github.io/buss/ (GitHub Pages, served from `main`). You can also open `index.html` directly in a browser.
Positions come from Entur's open real-time vehicle API
(`api.entur.io/realtime/v2/vehicles/graphql`, codespace `SKY`) and refresh every 10 seconds.
No API key is needed.

## Views

- **Kart**: geographic map with route lines for the favourite lines.
- **Linjekart**: a metro-style network map of the chosen lines. Stops come from Entur's Journey
  Planner API and are merged per stop place, so lines that share stops run side by side and split,
  meet and cross where they really do. Stops listed in `STOP_AREAS` (index.html) are shown as one
  stop area, e.g. Festplassen and Olav Kyrres gate on either side of Byparken. Route variants that
  reach other stops get their own track; where a line's variants only differ by a stop or two on
  one-way streets (Bryggen one way, Bradbenken the other) the line is drawn as one track through
  all of them.

  The layout follows automatic metro-map research (LOOM; Bast, Brosi & Storandt, "Metro Maps on
  Octilinear Grid Graphs", 2020): runs of stops between junctions become chains; a stress layout
  started from geography gives every ordinary hop about one grid cell (shared stretches a bit more,
  long stopless hops such as a tunnel up to five), so north stays up and the dense centre gets
  room; junctions are snapped to an octilinear grid and every chain is routed on it with A*, with
  costs for bends, for straying from the stress layout and for moving a junction. Grid edges and
  nodes used by one chain are closed to the others, so lines never run on top of each other unless
  they share stops, and only cross at right angles where they must. Lines are then ordered within
  each chain to avoid crossings at junctions. Tunnel portals and the points where lines split
  inside a tunnel are invisible junctions, so lines sharing a tunnel tube (26 and 27 in
  Fløyfjellstunnelen) run as one dashed bundle, split where the tunnel does and get the tunnel's
  name once, along the tunnel. The layout is computed once per set of lines (about 15–70 ms) and
  reused at every update.

  Labels never cover a line, a stop or another label, and are never nearer to another stop than
  to their own; termini and interchanges are placed first (bold). Labels depend on the zoom level:
  zoomed out they are drawn larger and only those that fit are shown, zoomed in every stop is
  named; every stop also has its name on hover. Drag to pan, scroll or pinch to zoom, "Alt" shows
  everything. Buses are placed between stops on their line's track with an arrow showing their
  direction; tap one to open it.

## Tunnels

Only Fløyfjellstunnelen, Damsgårdstunnelen and Løvstakktunnelen are drawn as tunnels (line map,
map, game); `MAJOR_TUNNELS` in index.html lists them. All road tunnels over 200 m still count
for guessing that a bus has lost GPS inside one.

GPS doesn't work in tunnels. Buses keep sending reports, but with the position frozen where GPS
was lost. When a bus's position hasn't changed for 40 s within 300 m of a tunnel portal, heading
in, the page marks it as "trolig i tunnelen" (dashed marker) and moves it along the tunnel at
~45 km/h. Tunnel geometry (all road tunnels over 200 m in the Skyss area) is fetched from
OpenStreetMap (Overpass) by the browser and cached for a week; if that fails, an approximate
Fløyfjellstunnelen with a 650 m margin is used. Buses that report congestion themselves, and buses
that have finished or not yet started a trip, are never counted as in a tunnel. A line only counts
as using a tunnel if its route runs along the tunnel itself, not just near both portals (line 26
through the city centre passes both ends of Fløyfjellstunnelen), and a bus is only placed in a
tunnel its line uses.

In the line map, each hop between stops is drawn from its real length (one grid cell for an
ordinary hop, up to five for a long hop without stops), so a tunnel bypass reads as a separate route.

## Deviation messages

The panel shows current deviation messages (avvik) for the chosen lines, the same messages as in
the Skyss app. They come from Entur's Journey Planner (`line { situations { … } }`) and refresh
every 2 minutes. Lines with active messages get a "!" on their button.

## My location

The crosshair button under the zoom buttons shows your position (blue dot) and centres the map on
it. The browser asks for permission the first time; the position stays only in your browser.

## Speed and queues

Speed comes from each bus's own position reports over the last 2 minutes. A bus that has moved
slower than 8 km/h for at least a minute, more than 50 m from any stop on its line, is shown as
"Trolig kø" (amber ring). Standing at a stop shows "Ved holdeplass …" instead and is not counted as
a queue. Buses on lines you haven't chosen have no stop data, so they show "Sakte" rather than kø.

A bus whose position has not changed for 40 s near a tunnel portal, heading in, counts as
"probably in the tunnel", even if it keeps sending reports (seen on a real bus in
Fløyfjellstunnelen: reports kept coming with the position frozen at the portal). Only if the bus
itself reports congestion (`inCongestion`) is it treated as queueing instead.

## Finished buses and next departures

- A bus is hidden when its trip is finished (`vehicleStatus` COMPLETED, or it is standing at the
  terminus it was heading for) and it has no next trip yet, or when it has not reported for 15 min.
- "Neste avganger fra endeholdeplass" lists the next departures (90 min ahead) from the first stop of
  each chosen line, from Entur's real-time timetables (`timetables` in the vehicle API). When Skyss
  says which bus runs a trip (`vehicleId`), the row shows where that bus is now, e.g. still driving
  its previous trip with expected arrival, or standing ready. A finished bus that already has its next
  trip stays on the map as a hollow marker, "Venter · neste tur …".
- The bus's own `inCongestion` flag counts as a queue (except at stops), alongside the speed rule.

## Bus window

Tap a bus in the list, in the departures, in the line map, or "Mer om bussen" in its map bubble.
It shows, live: status (driving, queue, tunnel, waiting), delay, average speed, how full it is
(when Skyss sends it), last report, the current trip (from, scheduled departure, expected arrival)
and the next trip; a delay curve built up while the page is open; today's trips for this bus from
the real-time timetables of its line(s); and vehicle ID, operator and line. Registration number,
age and fuel are in Entur's vehicle register, which is not open.

## Game and 3D views

- **Spill** (`game.js`): Bergen as an isometric toy town. The chosen bus routes are the roads,
  buildings grow taller toward the centre, tunnels become mountains, and buses drive around as small
  blocks in their line colour (queue = "!" bubble, tunnel = see-through). A game-style HUD shows the
  clock, buses, average delay, queues, buses in tunnels and a punctuality bar (share less than 2 min
  late). Day and night follow the clock: lit windows and headlights after dark. Drag, scroll or
  pinch; tap a bus for the bus window. Roads, buildings and mountains are generated from the routes;
  sea, beaches and lakes come from OpenStreetMap (coastline + natural=water via Overpass, cached a
  week per world). Termini and interchanges get name signs, routes are drawn in their line colours on
  the roads, buses carry a plate in their line colour, and a compass shows north.
- **3D** (`view3d.js`): MapLibre GL with OpenFreeMap's free vector tiles and 3D buildings. Buses are
  a real low-poly city bus model (`models/bus.glb`, from Quaternius' CC0 *LowPoly Public Transport
  Pack*, see `models/CREDITS.md`) drawn with three.js (0.160.1, loaded from unpkg) as a MapLibre
  custom layer, all buses in a few instanced draw calls. The body is painted in the line colour;
  windows, windscreen, an amber destination display at the front, headlights and red tail lights
  make the direction obvious. A bus is never shorter than about 80 px on screen, so it reads when
  zoomed out; only zoomed well in (zoom 18+) is it true to size (12 m), and where a building hides a bus it shows faintly through it. A pill above the roof
  says "line → destination". Soft shadow, wheels that turn while driving, a slight bob and lean in
  turns; after sunset the headlights light up the road ahead; in a queue the sign and lights blink
  red/amber; buses probably in a tunnel are see-through. Reduced-motion settings turn the animation
  off. Tap a bus or its label for the bus window. If three.js or the model can't be loaded, the
  buses fall back to simple block models. The location button (top right) shows you as a blue dot
  and follows you while it is on.

Both files load only the first time the view is opened.

## Route variants

A line can have several route variants. The main route is the outbound variant with the most
trips (from Entur's Journey Planner, `serviceJourneys` per journey pattern; most stops if that is
unavailable). Variants with under 15 % of the busiest variant's trips are treated as detours (e.g.
line 26 along Sandviken instead of through Fløyfjellstunnelen): they are not drawn as routes or
tracks, and a bus following one, well away from the regular route, is marked "Omkjøring via …"
(list, map bubble, bus window, game HUD). All variants still count for tunnels, stops and termini;
regular variants (e.g. a stop served in one direction only) are drawn. In 3D, shop and café icons are hidden
(street names and public transport stops stay).

## Bussjakt (bus game, phase 1)

`jakt.html` is a mobile game: check in on the bus you're on ("Jeg er på bussen"), and the phone
confirms you're following it using Entur real-time positions (within 120 m for 30 s and 150 m).
Rides earn stop and landmark cards, daily treasures (the same 15 for everyone, seeded by date),
stretches you "take" (strength = rides in the last 14 days), badges and levels. Zen mode (black
screen, hold 2 s to leave) gives +25 %. Everything is stored on the phone (IndexedDB); the GPS
track is never stored or sent. Design: `docs/superpowers/specs/2026-12-09-busspill-design.md`.
During the ride the panel shows a live score: each poll does a dry run of the final scoring on what
has been recorded so far (in memory only), with toasts for stops, cards, treasures and new
stretches, a ghost segment on the XP bar, and the bus as a line badge on the map with the ridden
route, the stops passed and the next stop (the map follows the bus until you drag it).

Code: `jakt/geo.js`, `jakt/data.js`, `jakt/ride.js`, `jakt/game.js`, `jakt/live.js`, `jakt/store.js`, `jakt/ui.js`.
Tests: `npm install`, then `npm test` (unit) and `npm run e2e` (browser, mocked data, fake GPS;
`E2E_ONLY=<text>` runs only matching tests, `HUD_SHOTS=<dir>` saves screenshots of the ride HUD).
On iPhone the page must stay open with the screen on during a ride (web pages get no GPS in the
background).
