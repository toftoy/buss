// Rail without real-time positions (Bybanen, Oslo trikk and T-bane): the player picks a departure
// from a stop nearby, and the phone's own GPS confirms the ride by following the line's route.
// Pure: every function returns new objects; nothing is fetched or stored here.
import { dist, bearing, project, pointAt } from "./geo.js";

export const RAIL = {
  STOP_M: 150,                  // check-in: tram/metro stops within 150 m
  PER_GROUP: 2,                 // departures kept per line and direction
  PAST_MS: 3 * 60000,           // departures up to 3 min ago still show (the player boards, then checks in)
  FETCH_MS: 60000,              // departures are fetched at most once a minute
  CONFIRM_M: 300,               // confirmed after 300 m along the route in the right direction …
  CONFIRM_MPS: 4,               // … at an average of at least 4 m/s (faster than walking) …
  ON_M: 60,                     // … with every fix on the way within 60 m of the line
  OFF_M: 150,                   // a good fix further off the route than this is a miss
  BACK_M: 300,                  // so is one 300 m or more back along the route from the furthest point reached
  MAX_MISSES: 3,
  PEND_KEEP: 30,                // fixes kept for the confirmation window (5 min at one per 10 s; only metres along and time)
  TUNNEL_GAP_MS: 40000,         // no good fix for 40 s, then one 800 m further along the route: a tunnel passage
  TUNNEL_JUMP_M: 800,
  TERMINUS_M: 150               // within 150 m of the pattern's last stop: the ride ends there
};

// «Bybanen» in Bergen, else «Trikk» or «T-bane» by mode
export function railName(dep) {
  const cs = String(dep.lineRef || "").split(":")[0];
  if (dep.mode === "metro") return "T-bane";
  return cs === "SKY" ? "Bybanen" : "Trikk";
}
export const BYBANEN_RED = "#c8102e";   // Entur gives Bybanen no colour
export const railColour = dep => dep.colour || (railName(dep) === "Bybanen" ? BYBANEN_RED : null);

// «om 3 min», «nå», «gikk for 2 min siden»
export function whenText(time, now) {
  const min = Math.round((time - now) / 60000);
  return min > 0 ? `om ${min} min` : min === 0 ? "nå" : `gikk for ${-min} min siden`;
}
export const departureText = (dep, now) => `${railName(dep)} ${dep.line} mot ${dep.dest} · ${whenText(dep.time, now)}`;

// Departures from the stops nearby, grouped by line and direction (nearest stop first, then time),
// the next PER_GROUP of each; one departure is one service journey, even if two stops list it.
export function groupDepartures(list, now, perGroup = RAIL.PER_GROUP) {
  const seen = new Set(), groups = new Map();
  const ok = list.filter(d => d.time >= now - RAIL.PAST_MS && !seen.has(d.sj) && seen.add(d.sj))
    .sort((a, b) => a.time - b.time);
  for (const d of ok) {
    const k = `${d.lineRef}|${d.direction || d.dest}`;
    if (!groups.has(k)) groups.set(k, []);
    const g = groups.get(k);
    if (g.length < perGroup) g.push(d);
  }
  return [...groups.values()].sort((a, b) => a[0].distance - b[0].distance || a[0].time - b[0].time
    || String(a[0].line).localeCompare(String(b[0].line), "nb", { numeric: true })).flat();
}

// The pattern to follow: the departure's own, else one in the same direction, else the first
export function pickPattern(patterns, ride) {
  const ok = (patterns || []).filter(p => p.quays?.length && p.xy?.length >= 2);
  return ok.find(p => p.id === ride.patternId) || ok.find(p => ride.direction && p.direction === ride.direction) || ok[0] || null;
}

export function startRailRide(dep, now) {
  return { id: `${now}-${dep.sj}`, kind: "rail", vehicleId: dep.sj, line: dep.line, lineRef: dep.lineRef, dest: dep.dest, mode: dep.mode,
    colour: railColour(dep), patternId: dep.patternId || null, direction: dep.direction || "", stopId: dep.stopId || null, startedAt: now,
    state: "pending", followMs: 0, followM: 0, misses: 0, lastStepAt: null, tunnelPassages: 0, zen: false, samples: [],
    endedAt: null, endReason: null, pend: [], maxD: null, lastD: null, lastT: null, at: null };
}

// Where on the route the player is (for the map marker): a point on the line and the way it goes there
export function routePoint(p, d) {
  const a = pointAt(p.xy, p.cum, d, p.origin), b = pointAt(p.xy, p.cum, Math.min(d + 20, p.cum.at(-1)), p.origin);
  const c = d + 20 > p.cum.at(-1) ? pointAt(p.xy, p.cum, Math.max(0, d - 20), p.origin) : null;
  return { lat: a.lat, lon: a.lon, bearing: c ? bearing(c, a) : bearing(a, b) };
}

// One poll. `me`: the phone's fix (null: none fresh); `good`: accurate (≤ 100 m) and not near a tunnel.
// Without a good fix nothing counts either way: a tunnel, or only a cell-tower guess.
// Samples are the player's fixes put on the route (one per poll), so GPS jitter adds no metres.
export function stepRailRide(ride, { now, me, good = true, pattern }) {
  if (ride.state === "ended") return { ride, event: null };
  if (!pattern) return { ride: { ...ride, lastStepAt: now }, event: "paused" };   // no route yet
  if (!me || !good) return { ride: { ...ride, lastStepAt: now }, event: "uncertain" };
  const r = { ...ride }, pr = project(me, pattern.xy, pattern.cum, pattern.origin), d = pr.d;
  const miss = () => {
    r.misses++; r.lastStepAt = now;
    if (r.misses >= RAIL.MAX_MISSES) return { ride: { ...r, state: "ended", endedAt: now, endReason: "left" }, event: "ended" };
    return { ride: r, event: "miss" };
  };
  if (pr.dist > RAIL.OFF_M) { r.pend = []; return miss(); }
  if (r.maxD != null && r.maxD - d >= RAIL.BACK_M) { r.pend = []; return miss(); }   // the wrong way
  r.misses = 0;
  if (r.lastD != null && now - r.lastT >= RAIL.TUNNEL_GAP_MS && d - r.lastD >= RAIL.TUNNEL_JUMP_M) r.tunnelPassages++;
  r.maxD = Math.max(r.maxD ?? d, d); r.lastD = d; r.lastT = now;
  const zen = r.zen, at = routePoint(pattern, d);
  r.at = at;
  let event = null;
  if (r.state === "pending") {
    if (r.lastStepAt != null) r.followMs += now - r.lastStepAt;
    if (pr.dist > RAIL.ON_M) r.pend = [];   // off the line a bit: the run starts again
    else {
      r.pend = [...r.pend, { d, t: now }].slice(-RAIL.PEND_KEEP);
      const k = r.pend.find(x => d - x.d >= RAIL.CONFIRM_M && (d - x.d) / Math.max(1, (now - x.t) / 1000) >= RAIL.CONFIRM_MPS);
      r.followM = Math.max(0, d - Math.min(...r.pend.map(x => x.d)));
      if (k) {
        // the stretch that confirmed the ride counts: it was ridden. So does the stop the departure was
        // picked at, when the run began just after it (the first fix comes a poll after boarding).
        const board = r.stopId && pattern.quays.find(x => x.stopPlaceId === r.stopId);
        const from = routePoint(pattern, board && k.d >= board.d && k.d - board.d <= RAIL.STOP_M ? board.d : k.d);
        r.state = "confirmed"; event = "confirmed"; r.pend = [];
        r.samples = [{ t: k.t, lat: from.lat, lon: from.lon, zen }, { t: now, lat: at.lat, lon: at.lon, zen }];
      }
    }
  } else r.samples = [...r.samples, { t: now, lat: at.lat, lon: at.lon, zen }];
  r.lastStepAt = now;
  const last = pattern.quays.at(-1);
  if (r.state === "confirmed" && last && d >= last.d - RAIL.TERMINUS_M && dist(me, last) <= RAIL.TERMINUS_M) {
    // the tram stops there: the last stop counts even if the last fix came a little short of it
    if (d < last.d) { const end = routePoint(pattern, last.d); r.samples = [...r.samples, { t: now, lat: end.lat, lon: end.lon, zen }]; }
    return { ride: { ...r, state: "ended", endedAt: now, endReason: "terminus" }, event: "ended" };
  }
  return { ride: r, event };
}

// Before confirmation: how far along (0–1), and the numbers shown
export function railConfirmProgress(ride) {
  const m = Math.min(ride.followM, RAIL.CONFIRM_M);
  return { m: Math.round(m), mOf: RAIL.CONFIRM_M, f: m / RAIL.CONFIRM_M };
}
