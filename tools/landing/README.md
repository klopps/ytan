# Landing and campsite search (dev only)

Tools for the planned search for kayak landing sites with a tent spot nearby
(todo.md "Suche nach Anlande- und Zeltplätzen"). Decision 2026-11-29: a
**deterministic rule chain** (landing -> tent space -> no houses in sight),
thresholds tuned on the user's test set - no trained model. This directory
holds the measurements the rules will be built on; first country is Sweden.

## Setup

```bat
cd tools\landing
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

`.env` (repo root):

- `LANTMATERIET_USER` / `LANTMATERIET_PASSWORD` - Lantmäteriet Geotorget login.
  The 1 m elevation model (Markhöjdmodell) is found anonymously through the STAC
  API (`https://api.lantmateriet.se/stac-hojd/v1`, collection `dtm-cog`), but
  the download from `dl1.lantmateriet.se` needs Basic Auth AND the free product
  "Markhöjdmodell Nedladdning, grid 1+" ordered in Geotorget (403 otherwise).
- `LANDING_DATA_DIR` - cache of tiles, images and results (here
  `D:\Daten\ytan\storage\landing`; default `storage/landing`). A tile is ~150 MB
  on disk, 65 tiles ~10 GB.

The orthophotos (`https://minkarta.lantmateriet.se/map/ortofoto`, layer
`Ortofoto_IR` = colour infrared) need no account.

The laser point cloud for the reed rule ("Laserdata Nedladdning, skog", STAC
collection `dsm-skoglig-copc`, free, CC BY 4.0 - name Lantmäteriet as the
source) needs the same login AND that product ordered in Geotorget. It is read
by HTTP range requests, ONE query per laser tile over the 250 m blocks the reed
profiles need (a query per block was ~2 s, a whole 2.5 km tile ~18 s; a local
copy `LANDING_DATA_DIR/laser/{id}.copc.laz` is used instead when present, ~1 s).
Tile index cached in `LANDING_DATA_DIR/laser/index.json`, the resulting
vegetation raster per DTM tile in `LANDING_DATA_DIR/laser/veg/{tile}.npz` (only
blocks not read yet are fetched on a rescan; bump `CACHE_VERSION` in
`laser_reed.py` when it is computed differently). The same pass counts the
ground points (class 2) per cell: low DTM "land" (< water level + 1 m) without a
ground point within 2 m (or without laser coverage) that is connected to the
water is turned into water (`ReedField.phantom_land()`, `scan_tile.surface()`,
mask cached with the shore profiles) - the DTM interpolates over water, joined
small rocks to islands with flat "land" and left parts of the open sea unflattened.

## Files

- `landing_common.py` - settings, DTM tiles (STAC lookup + download cache,
  `index.json`), water mask (water is an exactly flat surface in the DTM).
- `shore_profile.py` - height profile inland from every shore cell along the
  shore normal: height after 2/5/10 m, largest rise over 1/2 m, slope over 5 m,
  `wet30` = how far the ground stays below 0.3 m above the water.
- `shore_image.py` - vegetation at the waterline from the CIR orthophoto
  (NDVI relative to the open water of the same image: in front of the shore,
  on the bank, further inland; brightness of the bank). No longer used by the
  rules (dead spring reed looks like rock in these images).
- `laser_reed.py` - the reed rule: length of the reed belt along the profile
  inland, from vegetation returns in the laser point cloud over the flat zone
  at water level; used by `scan_tile.py`.
- `export_sites.php` - writes `sites.json`: the user's test set (landing site
  POIs whose description starts with `++` good with tent spot / `+-` good
  without / `--` looks good but does not work, reason after the code), the
  pairs "landing site with overnight POI within 50 m", all POIs of types
  1/2/10/11. `php tools/landing/export_sites.php`. New test sites are
  recorded in the app with the admins' "landing examples" toolbar tool
  (profile switch; `public/js/landing-example.js`): one click + `++`/`+-`/`--`,
  after `--` a second click = reed width (`-- Schilf N m`) or a typed reason;
  each becomes a private type-2 POI "TRAINING POI TYPE 2".
- `measure_profiles.py` - measures the test set, the Swedish pairs and random
  shore points (>= 300 m from any of those POIs) and prints how well each
  measure separates them. `.venv\Scripts\python measure_profiles.py [testset | report]`
  (full run ~20-30 min for 65 tiles; `testset` only the test set; `report`
  only the tables from the saved `profiles.npz`).
- `landing_rules.py` - the rules on `profiles.npz` (+ `tent.npz`/`houses.npz`
  for the overnight part): share rejected per group and the test sites judged
  wrongly. Thresholds = the admin's (/admin/settings, `LandingRules`), taken
  from `sites.json`. `--sweep` tries other slope limits and marker reaches.
- `shore_tent.py` / `measure_tent.py` - room for a tent: dry (>= 0.5 m above
  water) 3 x 3 m spots with a slope <= 4/6/8/10 degrees and the walking
  distance to them over ground of at most 30 degrees (Dijkstra) -> `tent.npz`.
- `extract_buildings.py` - every OSM building of Sweden (centre, footprint
  area, home or not) from the water index's Geofabrik extract
  (`WATER_PBF_DIR`) -> `buildings-sweden.npz` (3.9 M buildings, ~5 min).
  `extract_buildings.py topografi50` adds Lantmäteriet's Topografi 50
  (open data, CC0, theme byggnadsverk: `byggnadsverk_sverige.zip`, ordered in
  Geotorget - the link only works in the signed-in browser - and put into
  `{LANDING_DATA_DIR}/topografi50/`) -> `buildings-t50.npz` (1.55 M building
  points + the vertices of 91,000 footprints in towns, 5 s). OSM lacks many
  small houses in the countryside; `landing_common.building_points()` merges
  both extracts for `scan_tile.py` and `measure_houses.py`. The full
  "Byggnad" product is not used: its order needs a reason and a personal
  identity number.
- `measure_houses.py` - distance to the nearest building / home and the number
  within 100/200/500 m (sheds under 20 m² ignored) -> `houses.npz`.

## Findings so far

See todo.md. In short: the marker position of a known site means nothing, a
site is snapped to the nearest shore cell and summarised as the MEDIAN over
±10 m of shore (the minimum always finds some flat cell); "--" sites are two
opposite cases - steep (measurable: height 10 m inland) and reed/soft ground
(flat in the DTM, a wide strip at water level; the reed itself only shows in
the laser point cloud, not in the spring orthophotos).
For staying overnight the nearest building decides ("++" vs "+-" AUC 0.99),
while some flat 3 x 3 m spot within 50 m exists almost everywhere.
