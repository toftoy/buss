import { test } from "node:test";
import assert from "node:assert/strict";
import { nearTunnel, tunnelList } from "../tunnels.js";

const mem = obj => ({ getItem: k => (k in obj ? obj[k] : null) });

test("nearTunnel: on the line, at a portal and mid-tunnel yes; a few hundred metres off no", () => {
  const list = [{ name: "T", pts: [[60.39, 5.33], [60.40, 5.33]], radius: 300 }];
  assert.equal(nearTunnel({ lat: 60.395, lon: 5.33 }, list), true);          // middle of the tunnel
  assert.equal(nearTunnel({ lat: 60.3875, lon: 5.33 }, list), true);         // ~280 m before the south portal
  assert.equal(nearTunnel({ lat: 60.395, lon: 5.335 }, list), true);         // ~275 m beside it
  assert.equal(nearTunnel({ lat: 60.395, lon: 5.34 }, list), false);         // ~550 m beside it
  assert.equal(nearTunnel({ lat: 60.38, lon: 5.33 }, list), false);          // 1.1 km south
  assert.equal(nearTunnel(null, list), false);
});

test("tunnelList: the bus map's cached tunnels first, else Fløyfjellstunnelen in Bergen only", () => {
  const real = [{ name: "Damsgårdstunnelen", pts: [[60.37, 5.31], [60.38, 5.32]], radius: 300 }];
  assert.deepEqual(tunnelList(mem({ "bb.tunnels.v1": JSON.stringify({ t: 1, list: real }) }), "SKY"), real);
  assert.equal(tunnelList(mem({}), "SKY")[0].name, "Fløyfjellstunnelen");
  assert.equal(nearTunnel({ lat: 60.40, lon: 5.336 }, tunnelList(mem({}), "SKY")), true);   // inside Fløyfjellet
  assert.deepEqual(tunnelList(mem({}), "ATB"), []);
  assert.equal(tunnelList(mem({ "bb.tunnels.v1": "not json" }), "SKY")[0].name, "Fløyfjellstunnelen");
});
