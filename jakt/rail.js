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
  ON_M: 60,                     // … with every fix on the way within 60 m of the line (plus half the fix's accuracy;
                                //   a fix further off is skipped, not counted against the run)
  MAX_MPS: 35,                  // a stretch faster than 35 m/s is a glitch jump, not a ride: it never confirms
  METRO_ACC_M: 50,              // T-bane runs underground a lot: a fix less accurate than 50 m never counts there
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

// Departures are fetched only on the check-in tap, at most once a minute: one fetch at a time (a second
// tap shares it), a result reused for a minute unless the player has moved over 100 m, failures not kept.
// `fetch(me)` → list; `dist(a, b)` in metres.
export function departureCache(fetch, distM, { ttlMs = RAIL.FETCH_MS, moveM = 100 } = {}) {
  let hit = null, inflight = null;
  return function get(me, now) {
    if (hit && now - hit.at < ttlMs && distM(me, hit.me) <= moveM) return Promise.resolve(hit.list);
    if (inflight) return inflight;
    return inflight = (async () => {
      try { const list = await fetch(me); hit = { at: now, me, list }; return list; }
      catch { return []; }
      finally { inflight = null; }
    })();
  };
}

// The pattern to follow: the departure's own, else one in the same direction, else the first
export function pickPattern(patterns, ride) {
  const ok = (patterns || []).filter(p => p.quays?.length && p.xy?.length >= 2);
  return ok.find(p => p.id === ride.patternId) || ok.find(p => ride.direction && p.direction === ride.direction) || ok[0] || null;
}

// The active ride (stored while it runs, so a reload resumes it) holds where the player was put on the
// route: `samples` and `at`, as a bus ride holds its bus's positions; `pend` (metres along and time only)
// is dropped once confirmed. None of it is kept when the ride is saved (summary.path is left out).
export function startRailRide(dep, now) {
  return { id: `${now}-${dep.sj}`, kind: "rail", vehicleId: dep.sj, line: dep.line, lineRef: dep.lineRef, dest: dep.dest, mode: dep.mode,
    colour: railColour(dep), patternId: dep.patternId || null, direction: dep.direction || "", stopId: dep.stopId || null, startedAt: now,
    state: "pending", followMs: 0, followM: 0, misses: 0, lastStepAt: null, tunnelPassages: 0, zen: false, samples: [],
    endedAt: null, endReason: null, pend: [], maxD: null, lastD: null, lastT: null, sampleD: null, lastFixAt: null, nearTunnel: false, at: null };
}

// Where on the route the player is (for the map marker): a point on the line and the way it goes there
export function routePoint(p, d) {
  const a = pointAt(p.xy, p.cum, d, p.origin), b = pointAt(p.xy, p.cum, Math.min(d + 20, p.cum.at(-1)), p.origin);
  const c = d + 20 > p.cum.at(-1) ? pointAt(p.xy, p.cum, Math.max(0, d - 20), p.origin) : null;
  return { lat: a.lat, lon: a.lon, bearing: c ? bearing(c, a) : bearing(a, b) };
}

// One poll. `me`: the phone's fix (null: none fresh); `fixAt`: when it came (a fix seen before counts
// for nothing: no sample, no miss); `acc`: its accuracy in metres; `good`: accurate (≤ 100 m) and not
// near a tunnel; `tunnel`: the fix is near a tunnel; `hidden`: the page was hidden since the last sample.
// Without a good fix nothing counts either way: a tunnel, or only a cell-tower guess.
// Samples are the player's fixes put on the route (one per new fix), never further back than the last one,
// so GPS jitter adds no metres; a real reversal is a miss (BACK_M).
export function stepRailRide(ride, { now, me, fixAt = null, acc = 0, good = true, tunnel = false, hidden = false, pattern }) {
  if (ride.state === "ended") return { ride, event: null };
  if (!pattern) return { ride: { ...ride, lastStepAt: now }, event: "paused" };   // no route yet
  const fresh = fixAt == null || ride.lastFixAt == null || fixAt > ride.lastFixAt;
  if (me && !fresh) return { ride: { ...ride, lastStepAt: now }, event: null };     // the same fix again
  const wasNearTunnel = ride.nearTunnel;
  const r = { ...ride, lastFixAt: fixAt ?? ride.lastFixAt, nearTunnel: !!(me && tunnel) };
  if (ride.mode === "metro" && acc > RAIL.METRO_ACC_M) good = false;
  if (!me || !good) return { ride: { ...r, lastStepAt: now }, event: "uncertain" };
  // only the route from a little behind the last position to as far as a tram could have got since:
  // a loop's other pass is not this one
  const lo = r.lastD == null ? -Infinity : r.lastD - RAIL.BACK_M - 100, hi = r.lastD == null ? Infinity : r.lastD + RAIL.MAX_MPS * (now - r.lastT) / 1000 + 200;
  const pr = project(me, pattern.xy, pattern.cum, pattern.origin, lo, hi), d = pr.d;
  const miss = event => {
    r.misses++; r.lastStepAt = now;
    if (r.misses >= RAIL.MAX_MISSES) return { ride: { ...r, state: "ended", endedAt: now, endReason: "left" }, event: "ended" };
    return { ride: r, event };
  };
  if (pr.dist > RAIL.OFF_M) { if (r.pend) r.pend = []; return miss("miss"); }
  if (r.maxD != null && r.maxD - d >= RAIL.BACK_M) { if (r.pend) r.pend = []; return miss("wrongway"); }
  r.misses = 0;
  // a gap with a jump along the route: a tunnel, unless the phone was just put away somewhere else
  if (r.lastD != null && now - r.lastT >= RAIL.TUNNEL_GAP_MS && d - r.lastD >= RAIL.TUNNEL_JUMP_M && (!hidden || wasNearTunnel)) r.tunnelPassages++;
  r.maxD = Math.max(r.maxD ?? d, d); r.lastD = d; r.lastT = now;
  const zen = r.zen, sd = Math.max(r.sampleD ?? d, d), at = routePoint(pattern, sd);
  r.at = at;
  let event = null;
  if (r.state === "pending") {
    if (r.lastStepAt != null) r.followMs += now - r.lastStepAt;
    if (pr.dist <= RAIL.ON_M + (acc || 0) / 2) {   // further off: skipped, the run goes on
      r.pend = [...r.pend, { d, t: now }].slice(-RAIL.PEND_KEEP);
      const k = r.pend.find(x => { const m = d - x.d, v = m / Math.max(1, (now - x.t) / 1000); return m >= RAIL.CONFIRM_M && v >= RAIL.CONFIRM_MPS && v <= RAIL.MAX_MPS; });
      r.followM = Math.max(0, d - Math.min(...r.pend.map(x => x.d)));
      if (k) {
        // the stretch that confirmed the ride counts: it was ridden. So does the stop the departure was
        // picked at, when the run began just after it (the first fix comes a poll after boarding).
        const board = r.stopId && pattern.quays.find(x => x.stopPlaceId === r.stopId);
        const from = routePoint(pattern, board && k.d >= board.d && k.d - board.d <= RAIL.STOP_M ? board.d : k.d);
        r.state = "confirmed"; event = "confirmed"; delete r.pend;
        r.sampleD = d; r.at = routePoint(pattern, d);
        r.samples = [{ t: k.t, lat: from.lat, lon: from.lon, zen }, { t: now, lat: r.at.lat, lon: r.at.lon, zen }];
      }
    }
  } else { r.sampleD = sd; r.samples = [...r.samples, { t: now, lat: at.lat, lon: at.lon, zen }]; }
  r.lastStepAt = now;
  const last = pattern.quays.at(-1);
  if (r.state === "confirmed" && last && d >= last.d - RAIL.TERMINUS_M && dist(me, last) <= RAIL.TERMINUS_M) {
    // the tram stops there: the last stop counts even if the last fix came a little short of it
    if (r.sampleD < last.d) { const end = routePoint(pattern, last.d); r.samples = [...r.samples, { t: now, lat: end.lat, lon: end.lon, zen }]; }
    return { ride: { ...r, state: "ended", endedAt: now, endReason: "terminus" }, event: "ended" };
  }
  return { ride: r, event };
}

// Before confirmation: how far along (0–1), and the numbers shown
export function railConfirmProgress(ride) {
  const m = Math.min(ride.followM, RAIL.CONFIRM_M);
  return { m: Math.round(m), mOf: RAIL.CONFIRM_M, f: m / RAIL.CONFIRM_M };
}
