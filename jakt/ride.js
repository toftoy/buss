// Check-in and ride: the player picks the bus, the phone confirms it is following it.
// Pure state machine: every function returns a new ride object.
import { dist, bearing, angleDiff, project } from "./geo.js";

export const RIDE = { CANDIDATE_M: 80, FOLLOW_M: 120, CONFIRM_MS: 30000, CONFIRM_MOVE_M: 150, MAX_MISSES: 3, FROZEN_MS: 40000, TUNNEL_JUMP_M: 800 };
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9æøå]/g, "");

export function candidates(me, vehicles, myHeading = null) {
  return vehicles
    .map(vehicle => ({ vehicle, distance: dist(me, vehicle) }))
    .filter(c => c.distance <= RIDE.CANDIDATE_M)
    .map(c => ({ ...c, score: c.distance + (myHeading != null && c.vehicle.bearing != null && angleDiff(myHeading, c.vehicle.bearing) > 90 ? 60 : 0) }))
    .sort((a, b) => a.score - b.score)
    .map(({ vehicle, distance }) => ({ vehicle, distance }));
}

export function startRide(vehicle, now) {
  return { id: `${now}-${vehicle.vehicleId}`, vehicleId: vehicle.vehicleId, line: vehicle.line, dest: vehicle.dest, startedAt: now,
    state: "pending", followMs: 0, followM: 0, misses: 0, lastMe: null, lastBus: null, lastStepAt: null,
    busStillSince: null, frozenFrom: null, tunnelPassages: 0, zen: false, samples: [], endedAt: null, endReason: null };
}
export const endRide = (ride, now, reason) => ride.state === "ended" ? ride : { ...ride, state: "ended", endedAt: now, endReason: reason };
export const setZen = (ride, on) => ({ ...ride, zen: !!on });

export function stepRide(ride, { now, me, bus, atTerminus }) {
  if (ride.state === "ended") return { ride, event: null };
  if (!bus) return { ride: { ...ride, lastStepAt: now }, event: "paused" };
  const r = { ...ride, samples: ride.samples };
  const busPt = { lat: bus.lat, lon: bus.lon };
  // While the bus's position stands still (a queue, a stop, or a tunnel where its GPS froze),
  // misses don't count: the player may be fine. If it stood still for 40 s and then reappears
  // far away, it went through a tunnel.
  const moved = r.lastBus ? dist(busPt, r.lastBus) : Infinity;
  if (moved < 15) { if (r.busStillSince == null) { r.busStillSince = r.lastStepAt ?? now; r.frozenFrom = r.lastBus; } }
  else {
    if (r.frozenFrom && r.busStillSince != null && now - r.busStillSince >= RIDE.FROZEN_MS && dist(busPt, r.frozenFrom) >= RIDE.TUNNEL_JUMP_M) r.tunnelPassages++;
    r.busStillSince = null; r.frozenFrom = null;
  }
  const still = r.busStillSince != null;
  let event = null;
  const near = me && dist(me, busPt) <= RIDE.FOLLOW_M;
  if (near) {
    r.misses = 0;
    if (r.lastStepAt != null) r.followMs += now - r.lastStepAt;
    if (r.lastMe) r.followM += dist(me, r.lastMe);
    if (r.state === "pending" && r.followMs >= RIDE.CONFIRM_MS && r.followM >= RIDE.CONFIRM_MOVE_M) { r.state = "confirmed"; event = "confirmed"; }
  } else if (still || !me) event = "uncertain";
  else {
    r.misses++; event = "miss";
    if (r.misses >= RIDE.MAX_MISSES) return { ride: { ...r, state: "ended", endedAt: now, endReason: "left", lastStepAt: now }, event: "ended" };
  }
  if (r.state === "confirmed") r.samples = [...r.samples, { t: now, lat: bus.lat, lon: bus.lon, zen: r.zen }];
  r.lastMe = me || r.lastMe; r.lastBus = busPt; r.lastStepAt = now;
  if (atTerminus && r.state === "confirmed") return { ride: { ...r, state: "ended", endedAt: now, endReason: "terminus" }, event: "ended" };
  return { ride: r, event };
}

export function atTerminus(bus, patterns) {
  const dest = norm(bus.dest);
  return patterns.some(p => { const last = p.quays.at(-1); const n = norm(last.name);
    return n && dest && (n.startsWith(dest) || dest.startsWith(n)) && dist(bus, last) < 150; });
}

export const segmentKey = (line, a, b) => `${line}:${[a, b].sort().join("~")}`;

// Stops and segments the bus passed while the ride was confirmed, on the best-fitting pattern
export function summarize(ride, patterns) {
  const base = { id: ride.id, line: ride.line, vehicleId: ride.vehicleId, dest: ride.dest, startedAt: ride.startedAt, endedAt: ride.endedAt,
    tunnelPassages: ride.tunnelPassages, allZen: ride.samples.length > 0 && ride.samples.every(s => s.zen),
    path: ride.samples.map(s => ({ lat: s.lat, lon: s.lon, zen: s.zen })), stops: [], segments: [] };
  if (ride.samples.length < 2) return base;
  let best = null;
  for (const p of patterns) {
    const pr = ride.samples.map(s => project(s, p.xy, p.cum));
    const mean = pr.reduce((a, x) => a + x.dist, 0) / pr.length;
    if (!best || mean < best.mean) best = { p, pr, mean };
  }
  if (!best || best.mean > 150) return base;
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
