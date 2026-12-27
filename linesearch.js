// Line search for «Mine linjer» on the bus map (index.html). Pure functions, no network: the page
// hands in the region's line catalogue (Journey Planner) and the lines seen in live traffic.
// Classic script (like regions.js) so the page can load it without modules; the tests import it
// for its side effect and use globalThis.LineSearch.
(() => {
  // Lower case, accents dropped (é → e), but æ, ø and å kept: they are letters of their own in
  // Norwegian. The ASCII form (æ → ae, ø → o, å → a) lets «asane» find «Åsane».
  const keep = s => String(s ?? "").normalize("NFC").toLowerCase()
    .replace(/[^æøå]/gu, ch => ch.normalize("NFD").replace(/\p{M}/gu, ""));
  const ascii = s => keep(s).replace(/æ/g, "ae").replace(/ø/g, "o").replace(/å/g, "a");
  const words = s => keep(s).split(/[^a-z0-9æøå]+/).filter(Boolean);
  const byCode = (a, b) => String(a).localeCompare(String(b), "nb", { numeric: true });
  // What a line number looks like: «3», «50E», «N30»
  const CODE_RE = /^[0-9A-ZÆØÅ]{1,6}$/;
  const codeOf = raw => String(raw ?? "").trim().toUpperCase().replace(/\s+/g, "");
  const isCode = raw => CODE_RE.test(codeOf(raw));
  // A query that is plainly a line number (has a digit), for the «Legg til linje X» fallback row
  const looksLikeNumber = raw => isCode(raw) && /\d/.test(codeOf(raw));
  // A public code «Mine linjer» can hold as it is: written the way addLine writes it (no lower case,
  // spaces or hyphens, e.g. NOR's «4 N» or «18-472»), so the chip matches the buses' code
  const addable = code => typeof code === "string" && CODE_RE.test(code) && codeOf(code) === code;

  // One searchable entry per public code
  function prepare({ code, name = "", mode = "bus", id = null, stops = null }) {
    const w = words(name);
    return { code, name, mode, id, stops, words: w, ascii: w.map(ascii), lcode: code.toLowerCase() };
  }

  // Journey Planner `lines` → entries. Only the region's ordinary lines (`${codespace}:Line:`): the
  // flexible ones («Skyss Bestilling») have no line number to follow. Lines sharing a public code
  // (some regions have several «12») become one entry, as «Mine linjer» goes by public code.
  // Each line's stops are kept as numbers into one shared list of names: { lines, stops }.
  function buildCatalogue(lines, codespace) {
    const byPc = new Map(), stops = [], stopNo = new Map();
    const no = n => { if (!stopNo.has(n)) { stopNo.set(n, stops.length); stops.push(n); } return stopNo.get(n); };
    for (const l of lines || []) {
      const code = String(l?.publicCode ?? "").trim();
      if (!addable(code) || !String(l.id || "").startsWith(`${codespace}:Line:`)) continue;
      const cur = byPc.get(code), at = (l.quays || []).map(q => String(q?.name || "").trim()).filter(Boolean).map(no);
      // id: the first line's (route, trips and deviations ask for one line); the buses' own lineRef wins when one is out
      if (!cur) byPc.set(code, { code, name: String(l.name || "").trim(), mode: l.transportMode || "bus", id: l.id, stops: [...new Set(at)] });
      else {
        cur.stops = [...new Set([...cur.stops, ...at])];
        if (l.name && !cur.name.split(" / ").includes(l.name.trim())) cur.name = cur.name ? `${cur.name} / ${l.name.trim()}` : l.name.trim();
      }
    }
    return { lines: [...byPc.values()].sort((a, b) => byCode(a.code, b.code)), stops };
  }

  // Catalogue entries plus lines seen in traffic that the catalogue lacks (or all of them, when
  // the catalogue could not be fetched). live: Map code -> { n, name }
  function merge(catalogue, live) {
    const out = (catalogue || []).map(prepare), have = new Set(out.map(e => e.code));
    for (const [code, x] of live || []) if (!have.has(code) && addable(code)) { out.push(prepare({ code, name: x.name || "" })); have.add(code); }
    return out;
  }

  // 0 exact line number · 1 line number starts with it · 2 every word starts a word of the name
  // (or is the number) · 3 the same, but a word only inside one (compound names) · -1 no match
  function score(e, q) {
    if (q.code && e.code.toUpperCase() === q.code) return 0;
    if (q.code && e.code.toUpperCase().startsWith(q.code)) return 1;
    if (!q.words.length) return -1;
    let inside = false;
    for (const w of q.words) {
      if (e.lcode === w || (w.length < e.lcode.length && e.lcode.startsWith(w) && /\d/.test(w))) continue;
      const list = /[æøå]/.test(w) ? e.words : e.ascii;
      if (list.some(x => x.startsWith(w))) continue;
      if (w.length >= 3 && list.some(x => x.includes(w))) { inside = true; continue; }
      return -1;
    }
    return inside ? 3 : 2;
  }

  // The stops whose name has every word of the query, best first: Map stop number -> true when each
  // word starts a word of the name, false when one is only inside («krysset» in «Tertneskrysset»)
  const stopWords = names => (names || []).map(n => { const w = words(n); return { words: w, ascii: w.map(ascii) }; });
  function stopHits(prepared, q) {
    const out = new Map();
    if (!q.words.length || q.words.join("").length < 3) return out;
    prepared.forEach((st, i) => {
      let starts = true;
      for (const w of q.words) {
        const list = /[æøå]/.test(w) ? st.words : st.ascii;
        if (list.some(x => x.startsWith(w))) continue;
        if (w.length >= 3 && list.some(x => x.includes(w))) starts = false; else return;
      }
      out.set(i, starts);
    });
    return out;
  }

  // entries: from merge(). stops: { names, prepared: stopWords(names) }, to also find the lines that
  // stop at a place (after the ones named for it): score 4, or 5 when only inside a word; `via` = that stop. liveCount: Map code -> number of buses in traffic now.
  // Best first; among equals the lines in traffic now, then shorter numbers, then by number.
  function search(entries, raw, { liveCount = new Map(), stops = null, limit = 40 } = {}) {
    const text = String(raw ?? "").trim();
    if (!text) return [];
    const code = codeOf(text);
    const q = { code: CODE_RE.test(code) ? code : null, words: words(text) };
    const hits = [], at = stops ? stopHits(stops.prepared, q) : new Map();
    for (const e of entries) {
      let s = score(e, q), via = null;
      if (s < 0 && at.size && e.stops) {
        const i = e.stops.find(i => at.get(i)) ?? e.stops.find(i => at.has(i));
        if (i !== undefined) { via = stops.names[i]; s = at.get(i) ? 4 : 5; }
      }
      if (s >= 0) hits.push({ e, s, via, n: liveCount.get(e.code) || 0 });
    }
    hits.sort((a, b) => a.s - b.s || (b.n > 0) - (a.n > 0) || (a.s === 1 ? a.e.code.length - b.e.code.length : 0) || byCode(a.e.code, b.e.code));
    return hits.slice(0, limit).map(h => ({ ...h.e, score: h.s, live: h.n, ...(h.via ? { via: h.via } : {}) }));
  }

  globalThis.LineSearch = { keep, ascii, words, codeOf, isCode, looksLikeNumber, addable, prepare, buildCatalogue, merge, search, stopWords };
})();
