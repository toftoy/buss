// Weather for the 3D view, from MET Norway (api.met.no): pure helpers plus a small cached fetcher.
// A classic script that sets globalThis.Weather (like regions.js), so view3d.js can use it after
// loadFile() and the node tests can import it for the side effect.
//   Nowcast (Nordic area, radar): precipitation rate now and every 5 min for ~90 min.
//   Locationforecast: used where nowcast has no coverage; also gives cloud_area_fraction.
// Terms: at most 4 decimals in coordinates, respect Expires, keep the request volume low.
(() => {
  const NOWCAST = "https://api.met.no/weatherapi/nowcast/2.0/complete";
  const FORECAST = "https://api.met.no/weatherapi/locationforecast/2.0/compact";
  const GRID = { lat: 0.025, lon: 0.045 };      // ~2.8 km × 2.5 km cells at 60° N
  const WIDE_KM = 6;                             // a view wider than this gets 5 sample points
  const WET = 0.1;                               // mm/h: below this counts as dry ("opphold")
  const rad = x => x * Math.PI / 180, deg = x => x * 180 / Math.PI;
  const r4 = x => Math.round(x * 1e4) / 1e4;

  // ---------- Grid ----------
  // The cell a point is in; its centre (4 decimals) is what we ask met.no for, and its key is the cache key.
  function cellOf(lat, lon) {
    const i = Math.floor(lat / GRID.lat), j = Math.floor(lon / GRID.lon);
    const cLat = r4((i + 0.5) * GRID.lat), cLon = r4((j + 0.5) * GRID.lon);
    return { key: `${cLat.toFixed(4)},${cLon.toFixed(4)}`, lat: cLat, lon: cLon };
  }
  function distKm(a, b) {
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h));
  }
  // Where to sample the weather for a view: the centre only when zoomed in; when the view is wider
  // than WIDE_KM, also four points halfway from the centre towards the corners. corners =
  // [topLeft, topRight, bottomRight, bottomLeft] on the ground. Points that share a cell are merged.
  function samplePoints(centre, corners, wideKm = WIDE_KM) {
    const pts = [centre];
    if (corners?.length === 4) {
      const width = Math.max(distKm(corners[0], corners[1]), distKm(corners[3], corners[2]));
      if (width > wideKm) for (const c of corners) pts.push({ lat: (centre.lat + c.lat) / 2, lon: (centre.lon + c.lon) / 2 });
    }
    const seen = new Set(), out = [];
    for (const p of pts) {
      const cell = cellOf(p.lat, p.lon);
      if (seen.has(cell.key)) continue;
      seen.add(cell.key); out.push({ lat: p.lat, lon: p.lon, cell });
    }
    return out;
  }

  // ---------- Sun ----------
  // Solar elevation and azimuth (degrees; azimuth clockwise from north), NOAA's approximation:
  // good to a fraction of a degree, no refraction.
  function solarPosition(date, lat, lon) {
    const ms = +date, jd = ms / 864e5 + 2440587.5, T = (jd - 2451545) / 36525;
    const L0 = ((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360 + 360) % 360;
    const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    const C = Math.sin(rad(M)) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(rad(2 * M)) * (0.019993 - 0.000101 * T) + Math.sin(rad(3 * M)) * 0.000289;
    const omega = 125.04 - 1934.136 * T, lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(rad(omega));
    const eps = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(rad(omega));
    const decl = Math.asin(Math.sin(rad(eps)) * Math.sin(rad(lambda)));
    const y = Math.tan(rad(eps) / 2) ** 2;
    const eqTime = 4 * deg(y * Math.sin(2 * rad(L0)) - 2 * e * Math.sin(rad(M)) + 4 * e * y * Math.sin(rad(M)) * Math.cos(2 * rad(L0))
      - 0.5 * y * y * Math.sin(4 * rad(L0)) - 1.25 * e * e * Math.sin(2 * rad(M)));      // minutes
    const utcMin = ((ms % 864e5) + 864e5) % 864e5 / 6e4;
    const ha = rad((utcMin + eqTime + 4 * lon) / 4 - 180), phi = rad(lat);
    const cosZ = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha);
    const elevation = 90 - deg(Math.acos(Math.max(-1, Math.min(1, cosZ))));
    const azimuth = (deg(Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi))) + 180 + 360) % 360;
    return { elevation, azimuth };
  }
  // 1 in daylight (sun 4° up or more), 0 at night (sun 8° or more below the horizon), smooth between
  function daylight(elevation) {
    const t = Math.max(0, Math.min(1, (elevation + 8) / 12));
    return t * t * (3 - 2 * t);
  }

  // ---------- Precipitation ----------
  // Share of the particles shown for a precipitation rate (mm/h): 0.1 → ~0.14, 1 → ~0.45, 5+ → 1
  const rateToDensity = rate => rate == null || rate < 0.05 ? 0 : Math.min(1, Math.sqrt(rate / 5));
  // 0 = rain, 1 = snow, 0.5 = sleet
  function precipKind(temp, symbol) {
    const s = String(symbol || "");
    if (/sleet/.test(s)) return 0.5;
    if (/snow/.test(s)) return 1;
    if (/rain/.test(s)) return temp != null && temp <= 1 ? 1 : 0;
    return temp != null && temp <= 1 ? 1 : 0;
  }
  const cloudOfSymbol = s => {
    s = String(s || "");
    if (/^clearsky/.test(s)) return 0;
    if (/^fair/.test(s)) return 0.2;
    if (/^partlycloudy/.test(s)) return 0.5;
    if (/^fog/.test(s)) return 1;
    if (/showers/.test(s)) return 0.7;
    return s ? 0.95 : 0.5;       // cloudy, rain, snow, sleet, thunder…; unknown: half
  };
  // Inverse-distance weighting: pts [{ x, y, v }] (any units, e.g. screen pixels) → value at (x, y).
  // Power 3 (the 3D view's shader does the same) keeps a shower local instead of smearing it out.
  function idw(x, y, pts, power = 3) {
    let sw = 0, sv = 0;
    for (const p of pts) {
      const d2 = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d2 < 1e-9) return p.v;
      const w = 1 / (power === 2 ? d2 : Math.pow(d2, power / 2));
      sw += w; sv += w * p.v;
    }
    return sw ? sv / sw : 0;
  }

  // ---------- Clouds and showers (3D view) ----------
  // How far the wind has carried something in `seconds`: metres { x: east, y: north }. windFrom is
  // where the wind comes from (degrees, meteorological), so it moves towards windFrom + 180°.
  function driftOf(windFrom, windSpeed, seconds) {
    if (windFrom == null || !(windSpeed > 0)) return { x: 0, y: 0 };
    const to = rad(windFrom + 180), d = windSpeed * seconds;
    return { x: Math.sin(to) * d, y: Math.cos(to) * d };
  }
  // Cloud shadow coverage (0..1) for a cell summary: none in fog (no sun to cast them, and the fog
  // pass already greys the view); at least 0.8 where it is precipitating (the shower's own cloud).
  function shadeCover(s) {
    if (!s || s.fog) return 0;
    const c = Math.max(0, Math.min(1, s.cloud ?? 0.5));
    return s.rate >= WET ? Math.max(c, 0.8) : c;
  }
  // Strength (0..1) of the rain shafts drawn for a cell: 0 when dry (below WET), 0.35 at 0.1 mm/h,
  // 1 from 4 mm/h
  const showerOf = s => !s || !(s.rate >= WET) ? 0 : Math.min(1, 0.35 + 0.65 * Math.sqrt((s.rate - WET) / (4 - WET)));

  // ---------- Parsing ----------
  // Compact summary of one cell: { src, t, rate, windFrom, windSpeed, symbol, cloud, fog, kind, series: [{ t, r }] }
  function parseNowcast(json, now = Date.now()) {
    const ts = json?.properties?.timeseries;
    if (!Array.isArray(ts) || !ts.length) return null;
    let i = 0;
    for (let k = 0; k < ts.length; k++) if (Date.parse(ts[k].time) <= now) i = k;
    const first = ts[0].data || {}, d = first.instant?.details || {}, cur = ts[i].data?.instant?.details || {};
    const rate = cur.precipitation_rate ?? d.precipitation_rate;
    if (rate == null) return null;                // no radar here right now: use the forecast
    const symbol = first.next_1_hours?.summary?.symbol_code || "";
    const series = [];
    for (let k = i; k < ts.length; k++) {
      const r = ts[k].data?.instant?.details?.precipitation_rate;
      if (r != null) series.push({ t: Date.parse(ts[k].time), r });
    }
    return finish({ src: "nowcast", t: d.air_temperature ?? null, rate, windFrom: d.wind_from_direction ?? null, windSpeed: d.wind_speed ?? null,
      symbol, cloud: cloudOfSymbol(symbol), series });
  }
  function parseForecast(json, now = Date.now()) {
    const ts = json?.properties?.timeseries;
    if (!Array.isArray(ts) || !ts.length) return null;
    let i = 0;
    for (let k = 0; k < ts.length; k++) if (Date.parse(ts[k].time) <= now) i = k;
    const data = ts[i].data || {}, d = data.instant?.details || {};
    const n1 = data.next_1_hours || data.next_6_hours || {};
    const symbol = n1.summary?.symbol_code || "";
    const amount = n1.details?.precipitation_amount;
    const rate = data.next_1_hours ? amount ?? 0 : (amount ?? 0) / 6;
    const series = [];
    // hourly steps: good enough for "regn fra ca." when there is no nowcast
    for (let k = i; k < Math.min(ts.length, i + 3); k++) {
      const a = ts[k].data?.next_1_hours?.details?.precipitation_amount;
      if (a != null) series.push({ t: k === i ? now : Date.parse(ts[k].time), r: a });
    }
    return finish({ src: "forecast", t: d.air_temperature ?? null, rate, windFrom: d.wind_from_direction ?? null, windSpeed: d.wind_speed ?? null,
      symbol, cloud: d.cloud_area_fraction != null ? d.cloud_area_fraction / 100 : cloudOfSymbol(symbol), series });
  }
  function finish(s) {
    s.fog = /^fog/.test(s.symbol);
    s.kind = precipKind(s.t, s.symbol);
    return s;
  }

  // ---------- Text ----------
  const KIND_WORD = k => k >= 0.75 ? "snø" : k > 0.25 ? "sludd" : "regn";
  const osloTime = (() => {
    let f = null;
    return ms => {
      try {
        f ||= new Intl.DateTimeFormat("nb-NO", { timeZone: "Europe/Oslo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
        const p = f.formatToParts(new Date(ms));
        return `${p.find(x => x.type === "hour").value}:${p.find(x => x.type === "minute").value}`;
      } catch { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }
    };
  })();
  // "opphold ca. 22:40" when it is wet now and dries up within 90 min; "regn fra ca. 22:40" when it is
  // dry now and starts within 90 min; "" otherwise. Times rounded to 5 minutes.
  function changeText(series, now, kind = 0, fmt = osloTime) {
    if (!series?.length) return "";
    const wetNow = series[0].r >= WET;
    for (const p of series) {
      if (p.t - now > 90 * 60000) break;
      if (p.t <= now) continue;
      if ((p.r >= WET) !== wetNow) {
        const t = Math.round(p.t / 300000) * 300000;
        return wetNow ? `opphold ca. ${fmt(t)}` : `${KIND_WORD(kind)} fra ca. ${fmt(t)}`;
      }
    }
    return "";
  }
  // Norwegian words for the weather now. The measured rate decides whether it is precipitating, so
  // the word agrees with «opphold ca.» / «… fra ca.» (changeText): the symbol code covers the next
  // hour and can say showers while it is dry right now.
  //  - wet now (rate ≥ 0.1 mm/h): the current kind (regn/sludd/snø) with the symbol's intensity and
  //    «byger» when the symbol is of that kind, else an intensity from the rate;
  //  - dry now: only the cloud part of the symbol (klart, lettskyet, delvis skyet, skyet, tåke).
  // Without a rate the symbol alone decides.
  function conditionText(symbol, rate, kind) {
    const s = String(symbol || "").replace(/_(day|night|polartwilight)$/, "");
    const symWhat = /sleet/.test(s) ? "sludd" : /snow/.test(s) ? "snø" : /rain/.test(s) ? "regn" : "";
    const wet = rate != null ? rate >= WET : !!symWhat;
    if (wet) {
      const what = rate != null ? KIND_WORD(kind) : symWhat;
      if (what === symWhat) {
        const light = /^light/.test(s), heavy = /^heavy/.test(s);
        if (/showers/.test(s)) return (light ? "lette " : heavy ? "kraftige " : "") + what + "byger";
        return (light ? "lett " : heavy ? "kraftig " : "") + what;
      }
      return (rate < 0.5 ? "lett " : rate >= 4 ? "kraftig " : "") + what;
    }
    if (/^fog/.test(s)) return "tåke";
    const sky = { clearsky: "klart", fair: "lettskyet", partlycloudy: "delvis skyet", cloudy: "skyet" }[s];
    if (sky) return sky;
    if (/showers/.test(s)) return "delvis skyet";     // showers come with breaks in the cloud
    return s ? "skyet" : "";                           // rain, sleet, snow, thunder later in the hour
  }
  const tempText = t => t == null ? "" : `${Math.round(t) < 0 ? "−" : ""}${Math.abs(Math.round(t))}°`;
  // «Vær ved Torget: 5° · regn · opphold ca. 22:40»
  function chipText(place, s, now = Date.now(), fmt = osloTime) {
    if (!s) return "";
    const parts = [tempText(s.t), conditionText(s.symbol, s.rate, s.kind), changeText(s.series, now, s.kind, fmt)].filter(Boolean);
    return `Vær ved ${place || "kartsenteret"}: ${parts.join(" · ")}`;
  }

  // ---------- Sky ----------
  const mixHex = (a, b, t) => {
    const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
    const ch = s => Math.round(((pa >> s) & 255) + ((((pb >> s) & 255) - ((pa >> s) & 255)) * t));
    return "#" + ((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, "0");
  };
  // MapLibre sky for a cloud cover (0..1) and fog; the night darkening is done over the whole scene
  function skyFor(cloud = 0, fog = false, dusk = 0) {
    const c = Math.max(0, Math.min(1, fog ? 1 : cloud));
    let sky = mixHex("#5f9fe0", "#9aa5b1", c), horizon = mixHex("#d6ebff", "#d4d8dc", c);
    if (dusk > 0) horizon = mixHex(horizon, "#f0a36b", dusk * (1 - c * 0.7));
    return { "sky-color": sky, "horizon-color": horizon, "fog-color": fog ? "#c9ced3" : horizon,
      "sky-horizon-blend": fog ? 0.9 : 0.5, "horizon-fog-blend": fog ? 0.9 : 0.5, "fog-ground-blend": fog ? 0.2 : 0.8, "atmosphere-blend": 0 };
  }

  // ---------- Fetching ----------
  // fetcher.update(points) fetches what isn't cached (at most maxPerView requests per call) and
  // returns the points with their cell summaries: [{ lat, lon, cell, s }]. Nowcast first; where it
  // has no coverage (HTTP 422, or no radar value) the locationforecast is used, and the cell is
  // remembered as "no nowcast" until the nowcast's Expires (or 6 h for a 422).
  // Cache: in memory and in storage (localStorage, every access guarded), keyed by endpoint + cell,
  // valid until the response's Expires. Revalidation with If-Modified-Since is left to the browser's
  // HTTP cache: met.no answers a CORS preflight without Allow-Headers, so the header can't be sent by hand.
  function createFetcher({ fetch: fetchFn = (...a) => fetch(...a), storage = null, now = () => Date.now(), maxPerView = 5 } = {}) {
    const mem = new Map();          // "nc:key" / "lf:key" -> { exp, s } (s null = no data there)
    // After a network error, 429 or 5xx: no requests at all for a while, 2 min doubling to 30 min;
    // reset by the next successful answer
    const backoff = { until: 0, ms: 0 };
    const fail = () => { backoff.ms = backoff.ms ? Math.min(30 * 60000, backoff.ms * 2) : 2 * 60000; backoff.until = now() + backoff.ms; };
    const pending = new Map();      // "nc:key" -> promise
    const PREFIX = "wx1.";
    const sget = k => { try { const v = storage?.getItem(PREFIX + k); return v ? JSON.parse(v) : null; } catch { return null; } };
    const sset = (k, v) => { try { storage?.setItem(PREFIX + k, JSON.stringify(v)); } catch {} };
    // drop stale entries from earlier visits
    try {
      const old = [];
      for (let i = 0; i < (storage?.length || 0); i++) {
        const k = storage.key(i);
        if (!k?.startsWith(PREFIX)) continue;
        let v = null; try { v = JSON.parse(storage.getItem(k)); } catch {}
        if (!v || !(v.exp > now())) old.push(k);
      }
      for (const k of old) storage.removeItem(k);
    } catch {}
    const cached = ck => {
      let e = mem.get(ck);
      if (!e) { e = sget(ck); if (e) mem.set(ck, e); }
      if (!e) return null;
      if (e.exp > now()) return e;
      mem.delete(ck); try { storage?.removeItem(PREFIX + ck); } catch {}     // expired: don't let storage grow
      return null;
    };
    let requests = 0;
    const expiresOf = res => {
      const e = Date.parse(res.headers?.get?.("Expires") || "");
      return Math.max(now() + 60000, isNaN(e) ? now() + 10 * 60000 : e);
    };
    async function get(kind, cell, budget) {
      const ck = `${kind}:${cell.key}`;
      const hit = cached(ck);
      if (hit) return hit;
      if (pending.has(ck)) return pending.get(ck);
      const url = `${kind === "nc" ? NOWCAST : FORECAST}?lat=${cell.lat.toFixed(4)}&lon=${cell.lon.toFixed(4)}`;
      if (backoff.until > now()) return null;
      if (budget.left <= 0) return null;
      budget.left--; requests++;
      const p = (async () => {
        try {
          const res = await fetchFn(url);
          if (res.status === 422 || res.status === 400) {      // outside the product's area
            backoff.ms = 0;
            const e = { exp: now() + 6 * 3600000, s: null }; mem.set(ck, e); sset(ck, e); return e;
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = await res.json();
          const s = kind === "nc" ? parseNowcast(json, now()) : parseForecast(json, now());
          const e = { exp: expiresOf(res), s };
          mem.set(ck, e); sset(ck, e); backoff.ms = 0;
          return e;
        } catch (err) {
          fail();                                              // network, 429, 5xx (other 4xx: same, harmless)
          return null;
        } finally { pending.delete(ck); }
      })();
      pending.set(ck, p);
      return p;
    }
    async function one(pt, budget) {
      const nc = await get("nc", pt.cell, budget);
      if (nc?.s) return nc.s;
      if (!nc) return null;                                    // not fetched (budget, error)
      const lf = await get("lf", pt.cell, budget);             // no nowcast here: forecast
      return lf?.s || null;
    }
    return {
      async update(points) {
        const budget = { left: maxPerView };
        // nowcasts in parallel; forecasts (rare) follow for the cells without nowcast
        const out = await Promise.all(points.map(async pt => ({ ...pt, s: await one(pt, budget) })));
        return out;
      },
      // what is already known for a point, without fetching
      peek(pt) { const nc = cached(`nc:${pt.cell.key}`); return nc?.s || (nc ? cached(`lf:${pt.cell.key}`)?.s || null : null); },
      get requests() { return requests; }
    };
  }

  globalThis.Weather = { GRID, WIDE_KM, WET, cellOf, distKm, samplePoints, solarPosition, daylight, rateToDensity, precipKind, cloudOfSymbol, idw, driftOf, shadeCover, showerOf,
    parseNowcast, parseForecast, changeText, conditionText, chipText, tempText, skyFor, createFetcher, osloTime };
})();
