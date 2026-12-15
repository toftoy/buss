// Check-in and ride: the player picks the bus, the phone confirms it is following it.
// Pure state machine: every function returns a new ride object.
import { dist, bearing, angleDiff, project } from "./geo.js";

export const RIDE = {
  CANDIDATE_M: 80, FOLLOW_M: 120, CONFIRM_MS: 30000, CONFIRM_MOVE_M: 150, MAX_MISSES: 3, FROZEN_MS: 40000, TUNNEL_JUMP_M: 800,
  STILL_M: 15,                  // the bus's position moved less than this since the last update: it stands still
  // The feed's positions lag (median ~13.5 s for buses in service), so the real bus is up to speed × lag
  // further on. That much extra distance is tolerated, within these caps:
  LAG_MAX_MS: 30000,            // lag counted at most 30 s; older positions add no more slack
  MAX_BUS_MPS: 25,              // speed estimate capped at 25 m/s (90 km/h)
  ASSUMED_MPS: 8,               // speed when there is no estimate yet (check-in, first poll): ~30 km/h
  LAG_SLACK_MAX_M: 250,         // following: at most FOLLOW_M + 250 m
  CANDIDATE_SLACK_MAX_M: 120,   // check-in: at most CANDIDATE_M + 120 m
  STILL_MAX_MS: 5 * 60000,      // a bus standing still excuses misses for at most 5 min (some freeze for half an hour)
  RESUME_MAX_MS: 10 * 60000     // a ride not updated for 10 min (page closed) is over when the page opens again
};
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9æøå]/g, "");

// Extra metres to tolerate because the position was reported `now - bus.updated` ago and the bus
// has driven on since. Without `now` or a timestamp, no slack.
export function lagSlack(bus, now, speed, maxM) {
  const lag = now != null && bus.updated > 0 && now > bus.updated ? Math.min(now - bus.updated, RIDE.LAG_MAX_MS) : 0;
  return Math.min(maxM, (speed ?? RIDE.ASSUMED_MPS) * lag / 1000);
}

export function candidates(me, vehicles, myHeading = null, now = null) {
  return vehicles
    .map(vehicle => ({ vehicle, distance: dist(me, vehicle) }))
    .filter(c => c.distance <= RIDE.CANDIDATE_M + lagSlack(c.vehicle, now, null, RIDE.CANDIDATE_SLACK_MAX_M))
    .map(c => ({ ...c, score: c.distance + (myHeading != null && c.vehicle.bearing != null && angleDiff(myHeading, c.vehicle.bearing) > 90 ? 60 : 0) }))
    .sort((a, b) => a.score - b.score)
    .map(({ vehicle, distance }) => ({ vehicle, distance }));
}

export function startRide(vehicle, now) {
  return { id: `${now}-${vehicle.vehicleId}`, vehicleId: vehicle.vehicleId, line: vehicle.line, lineRef: vehicle.lineRef || "", dest: vehicle.dest, startedAt: now,
    // where the bus was when the player checked in: the ride counts from there once confirmed, even when
    // confirmation came late (tunnels without GPS, the app in the background, a lagging feed)
    board: vehicle.lat != null && vehicle.lon != null ? { t: now, lat: vehicle.lat, lon: vehicle.lon, zen: false } : null,
    state: "pending", early: [], followMs: 0, followM: 0, misses: 0, lastMe: null, lastBus: null, lastBusUpdated: null, busSpeed: null, lastStepAt: null,
    busStillSince: null, frozenFrom: null, tunnelPassages: 0, zen: false, samples: [], endedAt: null, endReason: null };
}
export const endRide = (ride, now, reason) => ride.state === "ended" ? ride : { ...ride, state: "ended", early: [], endedAt: now, endReason: reason };   // never confirmed: the early part goes
export const setZen = (ride, on) => ({ ...ride, zen: !!on });
// A ride left alone (page closed) for over RESUME_MAX_MS is over: it ends where it was last seen.
export function expireIfStale(ride, now) {
  const last = ride.lastStepAt ?? ride.startedAt;
  return ride.state !== "ended" && now - last > RIDE.RESUME_MAX_MS ? endRide(ride, last, "stale") : ride;
}

// `meNew`: the phone had an accurate fix very recently. Without one (a tunnel: no GPS,
// or only a coarse cell-tower guess) the player can't be shown to have left the bus, so no miss counts.
export function stepRide(ride, { now, me, bus, atTerminus, meNew = true }) {
  if (ride.state === "ended") return { ride, event: null };
  if (!bus) return { ride: { ...ride, lastStepAt: now }, event: "paused" };
  const r = { ...ride, samples: ride.samples };
  const busPt = { lat: bus.lat, lon: bus.lon };
  // While the bus's position stands still (a queue, a stop, or a tunnel where its GPS froze),
  // misses don't count: the player may be fine. If it stood still for 40 s and then reappears
  // far away, it went through a tunnel.
  const moved = r.lastBus ? dist(busPt, r.lastBus) : Infinity;
  // The bus's speed, from its own last two reports (for the lag tolerance)
  if (r.lastBus && r.lastBusUpdated > 0 && bus.updated > r.lastBusUpdated)
    r.busSpeed = Math.min(RIDE.MAX_BUS_MPS, moved / ((bus.updated - r.lastBusUpdated) / 1000));
  if (moved < RIDE.STILL_M) { if (r.busStillSince == null) { r.busStillSince = r.lastStepAt ?? now; r.frozenFrom = r.lastBus; } }
  else {
    if (r.frozenFrom && r.busStillSince != null && now - r.busStillSince >= RIDE.FROZEN_MS && dist(busPt, r.frozenFrom) >= RIDE.TUNNEL_JUMP_M) r.tunnelPassages++;
    r.busStillSince = null; r.frozenFrom = null;
  }
  // Standing still excuses misses only for STILL_MAX_MS: some buses report one position for half an hour.
  const still = r.busStillSince != null && now - r.busStillSince < RIDE.STILL_MAX_MS;
  let event = null;
  const near = me && dist(me, busPt) <= RIDE.FOLLOW_M + lagSlack(bus, now, r.busSpeed, RIDE.LAG_SLACK_MAX_M);
  if (near) {
    r.misses = 0;
    if (r.lastStepAt != null) r.followMs += now - r.lastStepAt;
    // Distance followed = how far the BUS drove with the player near it (the phone's GPS jitters
    // 10–30 m per fix, which would add up next to a waiting bus).
    if (moved >= RIDE.STILL_M && moved !== Infinity) r.followM += moved;
    // From boarding: while pending, the steps near the bus are kept aside; confirmation makes them the ride's
    if (r.state === "pending") r.early = [...(r.early || []), { t: now, lat: bus.lat, lon: bus.lon, zen: r.zen }];
    if (r.state === "pending" && r.followMs >= RIDE.CONFIRM_MS && r.followM >= RIDE.CONFIRM_MOVE_M) { r.state = "confirmed"; event = "confirmed"; r.samples = [...(r.board ? [r.board] : []), ...r.early]; r.early = []; }
  } else if (still || !me || !meNew) event = "uncertain";
  else {
    r.misses++; event = "miss";
    if (r.misses >= RIDE.MAX_MISSES) return { ride: { ...r, state: "ended", early: [], endedAt: now, endReason: "left", lastStepAt: now }, event: "ended" };
  }
  if (r.state === "confirmed" && event !== "confirmed") r.samples = [...r.samples, { t: now, lat: bus.lat, lon: bus.lon, zen: r.zen }];
  r.lastMe = me || r.lastMe; r.lastBus = busPt; r.lastBusUpdated = bus.updated || null; r.lastStepAt = now;
  if (atTerminus && r.state === "confirmed") return { ride: { ...r, state: "ended", endedAt: now, endReason: "terminus" }, event: "ended" };
  return { ride: r, event };
}

export function atTerminus(bus, patterns) {
  const dest = norm(bus.dest);
  return patterns.some(p => { const last = p.quays.at(-1); if (!last) return false; const n = norm(last.name);
    return n && dest && (n.startsWith(dest) || dest.startsWith(n)) && dist(bus, last) < 150; });
}

export const segmentKey = (line, a, b) => `${line}:${[a, b].sort().join("~")}`;

// The pattern the samples fit best: { p, pr: projections of the samples, mean: mean metres off },
// or null (no samples, no usable route data, or off every pattern by more than 150 m on average)
// `proj` lets the live score reuse projections of samples it has seen before (same result).
export function fitPattern(samples, patterns, proj = (s, p) => project(s, p.xy, p.cum, p.origin)) {
  if (samples.length < 2) return null;
  let best = null;
  for (const p of patterns) {
    if (!p.quays?.length || !(p.xy?.length >= 2)) continue;   // broken route data
    const pr = samples.map(s => proj(s, p));
    const mean = pr.reduce((a, x) => a + x.dist, 0) / pr.length;
    if (!best || mean < best.mean) best = { p, pr, mean };
  }
  return best && best.mean <= 150 ? best : null;
}

// Stops and segments the bus passed while the ride was confirmed, on the best-fitting pattern.
// `fit` can be passed in when the caller already has it (the live score reuses it for the map).
export function summarize(ride, patterns, fit = fitPattern(ride.samples, patterns)) {
  const base = { id: ride.id, line: ride.line, vehicleId: ride.vehicleId, dest: ride.dest, startedAt: ride.startedAt, endedAt: ride.endedAt,
    ...(ride.mode ? { mode: ride.mode } : {}),   // rail rides (rail.js): tram or metro
    tunnelPassages: ride.tunnelPassages, allZen: ride.samples.length > 0 && ride.samples.every(s => s.zen),
    path: ride.samples.map(s => ({ t: s.t, lat: s.lat, lon: s.lon, zen: s.zen })), stops: [], segments: [] };
  const best = ride.samples.length < 2 ? null : fit;
  if (!best) return base;
  const ds = best.pr.map(x => x.d), forward = ds.at(-1) >= ds[0];
  const lo = Math.min(...ds) - 30, hi = Math.max(...ds) + 30;
  let stops = best.p.quays.filter(q => q.d >= lo && q.d <= hi);
  if (!forward) stops = stops.reverse();
  // zen flag of a stop = zen of the first sample at or past it in travel direction
  const zenAt = d => { const i = ds.findIndex(x => forward ? x >= d - 30 : x <= d + 30); return ride.samples[i < 0 ? ride.samples.length - 1 : i].zen; };
  base.stops = stops.map(q => ({ id: q.stopPlaceId, name: q.name, lat: q.lat, lon: q.lon, zen: zenAt(q.d) }));
  for (let i = 1; i < base.stops.length; i++) {
    const a = base.stops[i - 1], b = base.stops[i];
    if (a.id !== b.id) base.segments.push({ key: segmentKey(ride.line, a.id, b.id), line: ride.line, a: a.id, b: b.id, zen: b.zen });
  }
  return base;
}
