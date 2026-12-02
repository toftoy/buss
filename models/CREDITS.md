# 3D models

## bus.glb

The bus in the 3D view (`view3d.js`).

- **Original model:** "Bus" from the *LowPoly Public Transport Pack* (Feb 2017) by
  **Quaternius** (https://quaternius.com, https://www.patreon.com/quaternius).
- **Licence:** CC0 1.0 Universal (CC0 1.0) Public Domain Dedication —
  https://creativecommons.org/publicdomain/zero/1.0/ . No attribution is required; we credit
  Quaternius anyway. The pack's own `License.txt` reads:

  ```
  LowPoly Models by @Quaternius
  Consider supporting me on Patreon, even $1 helps me a lot!
  https://www.patreon.com/quaternius

  License:
  CC0 1.0 Universal (CC0 1.0)
  Public Domain Dedication
  https://creativecommons.org/publicdomain/zero/1.0/
  ```

- **Where we got it:** the original pack's site (quaternius.com / OpenGameArt) was not reachable
  from our build machine, so the files came from public mirrors of the unmodified pack:
  `quaternius/public-transport/Bus.obj` + `Bus.mtl` in https://github.com/ladybug-tools/3d-models,
  checked against `FreeModels by Quaternius[Patreon]/Vehicles/Public Transport Pack - Feb 2017/`
  (same `Bus.mtl`, plus the pack's `License.txt` and preview) in
  https://github.com/beep2bleep/FreeAssetsByKenneyNLandQuaternius.

**Our changes** (made by `build-bus.mjs`, released under the same CC0 terms): converted OBJ → GLB;
turned so the front points along +X; scaled to a real city bus (12 m × 2.55 m × 3.05 m); stretched
the passenger section so the window row is longer while the nose and rear keep their shape; split
the materials into parts the page can colour per line (body, lower body, roof, windows, windscreen,
headlights, tail lights); made one symmetric wheel with a light hub (drawn four times, so it can
spin) at 1 m diameter, and dark wheel-arch panels behind the wheels; added an amber destination
display on the windscreen and on the front edge of the roof, and an air-conditioning box on the
roof. Concave faces are triangulated with earcut.
