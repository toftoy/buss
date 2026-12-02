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
  meet and cross where they really do. Junctions start from their real positions and are pulled
  toward horizontal, vertical and 45° directions. Drag to pan, scroll or pinch to zoom. Buses are
  placed between stops with an arrow showing their direction.

## Tunnels

GPS doesn't work in tunnels, so a bus in Fløyfjellstunnelen stops reporting new positions.
When a bus's last position is near a tunnel portal, it was heading into the tunnel, and no new
position has arrived for 40 s, the page marks it as "trolig i tunnelen" (dashed marker) and
estimates its position from time at ~45 km/h. Portal coordinates are approximate: adjust
`TUNNELS` at the top of the script if detection misfires.

## Deviation messages

The panel shows current deviation messages (avvik) for the chosen lines, the same messages as in
the Skyss app. They come from Entur's Journey Planner (`line { situations { … } }`) and refresh
every 2 minutes. Lines with active messages get a "!" on their button.
