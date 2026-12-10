// Storage on the phone (IndexedDB). Phase 2 adds syncing to a server behind this same interface.
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function openStore(name = "jakt") {
  const open = indexedDB.open(name, 1);
  open.onupgradeneeded = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    if (!db.objectStoreNames.contains("rides")) db.createObjectStore("rides", { keyPath: "id" });
  };
  const db = await req(open);
  const tx = (store, mode = "readonly") => db.transaction(store, mode).objectStore(store);
  const get = async key => (await req(tx("kv").get(key))) ?? null;
  const put = (key, value) => req(tx("kv", "readwrite").put(value, key));
  return {
    getState: () => get("state"),
    saveState: state => put("state", state),
    addRide: summary => req(tx("rides", "readwrite").put(summary)),
    listRides: async () => (await req(tx("rides").getAll())).sort((a, b) => b.endedAt - a.endedAt),
    getActive: () => get("active"),
    // What has been explored: stop positions and stretch shapes, once each (explore.js)
    getExplore: () => get("explore"),
    saveExplore: geo => put("explore", geo),
    setActive: ride => put("active", ride ?? null),
    getCache: async key => { const c = await get("cache:" + key); return c && c.until > Date.now() ? c.value : null; },
    setCache: (key, value, ttlMs) => put("cache:" + key, { value, until: Date.now() + ttlMs })
  };
}
