// What the bus map (index.html) asks Entur for, kept small. Entur's vehicle API does not compress its
// answers: every byte counts on mobile data. Pure functions, no network. Classic script (like
// linesearch.js); the tests import it for its side effect and use globalThis.BusFeed.
//
// Positions: short field names (the names are over 40 % of an answer), and three kinds of question in
// one request: all buses on the chosen lines, one bus by id, and the rest of the region: now and then
// everything, in between only the buses that have reported since the last time (`maxDataAge`).
// Trips: the vehicle API says which trips have real-time data and which bus runs them; the times come
// from Journey Planner, which has the same real-time times and does compress (5 lines: 0.2 MB, not 5).
(() => {
  const VEHICLE = `i: vehicleId t: destinationName f: originName b: bearing d: delay u: lastUpdated s: vehicleStatus q: inCongestion c: occupancyStatus
    o: operator { r: operatorRef n: name } j: serviceJourney { id } m: monitoredCall { o: order a: vehicleAtStop }
    l: line { r: lineRef c: publicCode n: lineName } p: location { a: latitude o: longitude }`;
  const toVehicle = x => ({
    vehicleId: x.i, destinationName: x.t, originName: x.f, bearing: x.b, delay: x.d, lastUpdated: x.u, vehicleStatus: x.s, inCongestion: x.q, occupancyStatus: x.c,
    operator: x.o ? { operatorRef: x.o.r, name: x.o.n } : null, serviceJourney: x.j || null, monitoredCall: x.m ? { order: x.m.o, vehicleAtStop: x.m.a } : null,
    line: x.l ? { lineRef: x.l.r, publicCode: x.l.c, lineName: x.l.n } : null, location: x.p ? { latitude: x.p.a, longitude: x.p.o } : null
  });

  // refs: lineRefs wanted in full · bus: a vehicle id wanted whatever its line
  // region: null, "full", or the age in seconds of the reports wanted
  function vehiclesQuery(codespace, { refs = [], bus = null, region = null }) {
    const cs = `codespaceId: ${JSON.stringify(codespace)}`, parts = [];
    if (region) parts.push(`all: vehicles(${cs}${region === "full" ? "" : `, maxDataAge: "PT${Math.ceil(region)}S"`}) { ${VEHICLE} }`);
    if (region !== "full") {
      refs.forEach((r, i) => parts.push(`l${i}: vehicles(${cs}, lineRef: ${JSON.stringify(r)}) { ${VEHICLE} }`));
      if (bus) parts.push(`bus: vehicles(${cs}, vehicleId: ${JSON.stringify(bus)}) { ${VEHICLE} }`);
    }
    return parts.length ? `{ ${parts.join("\n")} }` : null;
  }

  // Every entry of the feed as last heard. The feed has one per trip, so a bus can have several; the
  // page picks the one that applies (currentEntries), and needs them all to pick right when only
  // some of them come again. A full answer replaces the lot; a line's or a bus's answer replaces that
  // line's or bus's; a «reported lately» answer only adds.
  const entryKey = v => `${v.vehicleId}|${v.serviceJourney?.id ?? v.line?.lineRef ?? ""}`;
  function mergeVehicles(known, data, { refs = [], bus = null, region = null }) {
    const list = k => Array.isArray(data?.[k]) ? data[k].map(toVehicle) : null;
    const all = list("all"), out = region === "full" && all ? new Map() : new Map(known);
    const replace = (vs, mine) => { if (!vs) return; for (const [k, v] of out) if (mine(v)) out.delete(k); for (const v of vs) out.set(entryKey(v), v); };
    if (region !== "full") {
      refs.forEach((r, i) => replace(list("l" + i), v => v.line?.lineRef === r));
      if (bus) replace(list("bus"), v => v.vehicleId === bus);
    }
    for (const v of all || []) out.set(entryKey(v), v);
    return out;
  }

  // ---------- Trips ----------
  const TIMES = (order, name) => `p: ${order} ad: aimedDepartureTime ed: expectedDepartureTime dd: actualDepartureTime aa: aimedArrivalTime ea: expectedArrivalTime da: actualArrivalTime q: ${name} { name }`;
  const HEAD = "j: serviceJourney { id date } i: vehicleId s: vehicleStatus x: cancellation f: originName t: destinationName";
  const tt = (codespace, refs, sel) => `{ ${refs.map((r, i) => `t${i}: timetables(codespaceId: ${JSON.stringify(codespace)}, lineRef: ${JSON.stringify(r)}) { ${sel} }`).join("\n")} }`;
  const tripsQuery = (codespace, refs) => tt(codespace, refs, HEAD);
  const tripsWithTimesQuery = (codespace, refs) => tt(codespace, refs, `${HEAD} c: calls { ${TIMES("order", "stopPoint")} }`);
  // Journey Planner answers with all the line's trips, which pays off when many of them are wanted.
  // Many areas only send the trips that are running: then the vehicle API's own times are less data.
  const FEW_TRIPS = 15;
  const useJourneyPlanner = heads => heads.length > FEW_TRIPS && heads.every(h => h.j?.id && /^\d{4}-\d\d-\d\d$/.test(h.j.date || ""));
  const datesOf = heads => [...new Set(heads.map(h => h.j.date))].sort();
  // lines: [{ ref, dates }]
  const timesQuery = lines => `{ ${lines.map(({ ref, dates }, i) => `l${i}: line(id: ${JSON.stringify(ref)}) { serviceJourneys { id ${dates.map((d, k) =>
    `d${k}: estimatedCalls(date: "${d}") { ${TIMES("stopPositionInPattern", "quay")} }`).join(" ")} } }`).join("\n")} }`;

  // Both sources → one trip in the vehicle API's own shape (what the page's toJourney reads).
  // Journey Planner gives the first stop an arrival and the last one a departure: not real, dropped.
  function trip(head, calls, orderFrom) {
    return {
      serviceJourney: { id: head.j?.id }, vehicleId: head.i, vehicleStatus: head.s, cancellation: head.x, originName: head.f, destinationName: head.t,
      calls: calls.map((c, i) => {
        const first = i === 0, last = i === calls.length - 1 && !first;
        return { order: c.p + orderFrom, stopPoint: { name: c.q?.name || "" },
          aimedDepartureTime: last ? null : c.ad, expectedDepartureTime: last ? null : c.ed, actualDepartureTime: last ? null : c.dd,
          aimedArrivalTime: first ? null : c.aa, expectedArrivalTime: first ? null : c.ea, actualArrivalTime: first ? null : c.da };
      })
    };
  }
  const tripsWithTimes = list => (list || []).map(h => trip(h, h.c || [], 0));
  function joinTimes(heads, line, dates) {
    const byId = new Map((line?.serviceJourneys || []).map(s => [s.id, s]));
    return heads.map(h => { const calls = byId.get(h.j.id)?.["d" + dates.indexOf(h.j.date)]; return calls?.length ? trip(h, [...calls].sort((a, b) => a.p - b.p), 1) : null; }).filter(Boolean);
  }

  globalThis.BusFeed = { vehiclesQuery, mergeVehicles, toVehicle, tripsQuery, tripsWithTimesQuery, timesQuery, useJourneyPlanner, datesOf, tripsWithTimes, joinTimes, FEW_TRIPS };
})();
