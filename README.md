# Bussene i Bergen

Live map of Skyss buses in Bergen, with lines 12, 19, 26 and 27 highlighted.

Live: https://toftoy.github.io/buss/ (GitHub Pages, served from `main`). You can also open `index.html` directly in a browser.
Positions come from Entur's open real-time vehicle API
(`api.entur.io/realtime/v2/vehicles/graphql`, codespace `SKY`) and refresh every 10 seconds.
No API key is needed. To change the favourite lines, edit `FAVORITES` at the top of the script.

## Views

- **Kart**: geographic map with route lines for the favourite lines.
- **Linjekart**: one strip per line, like a metro map. Stops come from Entur's Journey Planner API;
  buses are placed between stops (↓ towards the last stop, ↑ towards the first).

## Tunnels

GPS doesn't work in tunnels, so a bus in Fløyfjellstunnelen stops reporting new positions.
When a bus's last position is near a tunnel portal, it was heading into the tunnel, and no new
position has arrived for 40 s, the page marks it as "trolig i tunnelen" (dashed marker) and
estimates its position from time at ~45 km/h. Portal coordinates are approximate: adjust
`TUNNELS` at the top of the script if detection misfires.
