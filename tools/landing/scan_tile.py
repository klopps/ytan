"""Precompute landing candidates for whole DTM tiles (todo.md step 2, first cut).

Land and water first: the DTM's water mask, plus its phantom land turned into water
(surface(), laser_reed.ReedField.phantom_land(): low "land" without laser ground points,
connected to the water - the DTM interpolates over water and joined rocks to islands).
For every shore cell of a tile (land cell touching water):
  1. height profile inland along the shore normal (as shore_profile.py, but
     vectorised over the whole tile): h10 and wet30
  2. window median over the shore cells within window_m (as landing_rules.py)
  3. landing rule: not steep (h10 >= max_slope_pct % of 10 m)
  4. reed rule (laser_reed.py, Lantmäteriet's laser point cloud read by HTTP range
     requests): reed length along the profile >= reed_laser_m = a reed cell; reed
     cells are skipped, a candidate with only reed within REED_REACH_M is dropped
     (replaced the IR-image rule wet30 + veg_land3 on 2026-11-30: it caught 12 % of
     the wide reed belts the user marked; the laser rule 59 %, at 3 % false alarms)
Passing cells are joined into stretches (shore cells within 2 m of each other),
stretches shorter than min_run_m (admin) dropped, long ones cut every SPLIT_M; each piece
is one candidate, placed on the cell with the lowest h10 median over +-5 m.
The profiles are cached per tile (shore_data(), {LANDING_DATA_DIR}/shore/).
Per candidate: a preliminary score (score()), room for a tent (shore_tent.py, with the rule's
slope and walk), nearest building (buildings-sweden.npz) and the nearest
overnight POI (types 1/10/11 from sites.json). Overnight class:
  poi   an overnight POI within 50 m
  tent  a tent spot and no building within house_min_m
  none  otherwise
island_ha = size of the island the candidate is on (None = mainland or cut by the tile
edge), not a rule - the admin map /admin/landing filters on it.

Output {LANDING_DATA_DIR}/candidates/{tile}.json (one file per tile, written
via a temp file). Thresholds = landing_rules.load_rules() (the admin's).

Usage: python tools/landing/scan_tile.py [TILE_ID ...]   (default: every cached tile)
       python tools/landing/scan_tile.py --check            recall at the test set
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import landing_common as lc  # noqa: E402
import landing_rules as lr  # noqa: E402
import laser_reed as lrd  # noqa: E402
import shore_profile as sp  # noqa: E402
import shore_tent as st  # noqa: E402

SPLIT_M = 100.0       # a long passing stretch gives one candidate per this many metres
# A landing needs a passing stretch of at least rules["min_run_m"] shore cells (cells within
# 2 m connected; admin setting, LandingRules). candidate_study.py, 2026-11-29, at 35: keeps
# 97 % of "++", 100 % of "+-", 78 % of the pairs and drops 60 % of the steep "--" (next to a
# steep site there is mostly only a short flat bit); 3 cells (the first cut) let nearly
# every "--" through.
RANK_WINDOW_M = 5.0   # the candidate sits on the cell with the lowest h10 median over +-5 m
REED_REACH_M = 30     # reed rule: stretch cells within this of the candidate are judged
POI_OVERNIGHT_M = 50.0
OUT_DIR = lc.DATA / "candidates"
SHORE_DIR = lc.DATA / "shore"   # cache of shore_profiles() per tile (the slow part, ~50 s a tile)
SHORE_VERSION = 3               # bump when shore_profiles()/surface() compute differently (2/3: phantom land)


def surface(tid: str, z: np.ndarray, bbox, laser: "lrd.LaserTiles"):
    """(z, water, phantom) of a tile with the DTM's phantom land (laser_reed.PHANTOM_M: flat
    "land" interpolated over water, joining rocks to islands) turned into water at the level
    of the nearest water."""
    minx, _miny, _maxx, maxy = bbox
    water = lc.water_mask(z)
    field = lrd.ReedField(tid, z, water, minx, maxy, laser, LASER_WORKERS)
    phantom = field.phantom_land()
    z2 = z.copy()
    z2[phantom] = field.wl[phantom]
    del field
    return z2, water | phantom, phantom


def shore_data(tid: str, href: str, bbox, tiles: "lc.DemTiles", laser: "lrd.LaserTiles"):
    """(cells, h10, wet30, phantom mask) of a tile from the cache, computed and stored when missing/stale."""
    f = SHORE_DIR / f"{tid}.npz"
    if f.exists():
        with np.load(f) as d:      # closed again - Windows refuses to replace an open file
            if int(d["version"]) == SHORE_VERSION:
                shape = tuple(int(v) for v in d["shape"])
                phantom = np.unpackbits(d["phantom"])[:shape[0] * shape[1]].reshape(shape).astype(bool)
                return d["cells"].astype(np.int64), d["h10"].astype(float), d["wet30"].astype(float), phantom
    z, water, phantom = surface(tid, tiles.load(tid, href), bbox, laser)
    cells, _wl, h10, wet30 = shore_profiles(z, water)
    SHORE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = SHORE_DIR / f"{tid}.tmp.npz"
    np.savez(tmp, version=SHORE_VERSION, cells=cells.astype(np.int32),
             h10=h10.astype(np.float32), wet30=wet30.astype(np.float32),
             shape=np.array(phantom.shape), phantom=np.packbits(phantom))
    os.replace(tmp, f)
    return cells, h10, wet30, phantom


def shore_profiles(z: np.ndarray, water: np.ndarray):
    """Shore cells (N x 2 rows/cols), water level, h10 and wet30 per shore cell."""
    land = ~water
    shore = land & ndi.binary_dilation(water, structure=np.ones((3, 3), bool))
    cells = np.argwhere(shore)
    # water level = elevation of the nearest water cell (water is flattened in the DTM; nodata water -> median)
    finite_water = water & ~np.isnan(z)
    fallback = float(np.median(z[finite_water])) if finite_water.any() else 0.0
    _, (ir, ic) = ndi.distance_transform_edt(land, return_indices=True)
    wl = z[ir[cells[:, 0], cells[:, 1]], ic[cells[:, 0], cells[:, 1]]]
    wl = np.where(np.isnan(wl), fallback, wl)
    del ir, ic
    # shore normal = gradient of the smoothed distance to water, read only at the shore cells
    dist = ndi.distance_transform_edt(land).astype(np.float32)
    ds = ndi.gaussian_filter(dist, 2.0)
    del dist
    gy, gx = np.gradient(ds)
    ny, nx = gy[cells[:, 0], cells[:, 1]], gx[cells[:, 0], cells[:, 1]]
    del ds, gy, gx
    norm = np.hypot(ny, nx)
    ok = norm > 1e-6
    ny, nx = np.where(ok, ny / np.maximum(norm, 1e-9), 0), np.where(ok, nx / np.maximum(norm, 1e-9), 0)
    t = np.arange(0, sp.LENGTH_M + sp.STEP_M / 2, sp.STEP_M)
    ys = cells[:, 0, None] + t[None, :] * ny[:, None]
    xs = cells[:, 1, None] + t[None, :] * nx[:, None]
    zf = np.where(np.isnan(z), np.float32(fallback), z)
    h = ndi.map_coordinates(zf, [ys.ravel(), xs.ravel()], order=1, mode="nearest").reshape(ys.shape) - wl[:, None]
    wet = ndi.map_coordinates(water.astype(np.uint8), [ys.ravel(), xs.ravel()], order=0, mode="nearest").reshape(ys.shape) > 0
    inside = (ys >= 0) & (ys <= z.shape[0] - 1) & (xs >= 0) & (xs <= z.shape[1] - 1)
    stop_mask = ~inside | (wet & (t[None, :] > 1.0))
    stop = np.where(stop_mask.any(1), stop_mask.argmax(1), len(t))
    valid = np.arange(len(t))[None, :] < stop[:, None]
    h = np.where(valid, h, np.nan)
    i10 = int(round(10 / sp.STEP_M))
    h10 = h[:, i10]
    dry = (h >= sp.WET_M) & valid
    wet30 = np.where(dry.any(1), t[dry.argmax(1)], np.where(stop == len(t), sp.LENGTH_M, np.nan))
    h10[~ok] = np.nan
    return cells, wl, h10, wet30


def window_median(cells: np.ndarray, values: np.ndarray, radius: float) -> np.ndarray:
    tree = cKDTree(cells)
    out = np.full(len(cells), np.nan)
    for i, nb in enumerate(tree.query_ball_point(cells, radius)):
        v = values[nb]
        v = v[~np.isnan(v)]
        if len(v):
            out[i] = np.median(v)
    return out


def stretches(cells: np.ndarray, min_run: float) -> list[np.ndarray]:
    """Index groups of cells connected within 2 m, long ones cut into SPLIT_M pieces."""
    if not len(cells):
        return []
    tree = cKDTree(cells)
    pairs = tree.query_pairs(2.0, output_type="ndarray")
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    g = coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(cells), len(cells)))
    n, lab = connected_components(g, directed=False)
    groups = []
    for k in range(n):
        idx = np.where(lab == k)[0]
        if len(idx) < min_run:
            continue
        if len(idx) * 1.0 <= SPLIT_M:
            groups.append(idx)
            continue
        # order along the stretch by its main axis, cut into pieces
        p = cells[idx] - cells[idx].mean(0)
        axis = np.linalg.svd(p, full_matrices=False)[2][0]
        order = idx[np.argsort(p @ axis)]
        pieces = int(np.ceil(len(order) / SPLIT_M))
        groups.extend(np.array_split(order, pieces))
    return groups


REED_DROPPED = [0]        # candidates removed by the reed rule (per process, for the log)
LASER_WORKERS = 4         # laser blocks read at the same time


def reed_check(near: np.ndarray, best: int, reed: np.ndarray, m5: np.ndarray, rules: dict):
    """(cell to place the candidate on, its reed length in m) or (None, None) when every cell near
    it is reed (laser_reed.py: reed length along the profile >= reed_laser_m). `reed` holds the
    length per shore cell (NaN = no laser data: not reed, the candidate stays)."""
    r = reed[near]
    bad = r >= rules["reed_laser_m"]
    if bad.all():
        return None, None
    ok = near[~bad]
    if best not in ok:
        best = int(ok[np.nanargmin(np.nan_to_num(m5[ok], nan=99))])
    v = reed[best]
    return best, None if np.isnan(v) else float(v)


def island_areas(water: np.ndarray):
    """Function (row, col) -> land area in hectares of the piece of land (8-connected) the
    cell belongs to, or None when that piece touches the tile edge (mainland, or an island
    the tile cuts - its size is unknown). For judging small, exposed rock islands
    (user finding 2026-12-01); filtered on the admin map /admin/landing."""
    lab, _ = ndi.label(~water, structure=np.ones((3, 3), bool))
    sizes = np.bincount(lab.ravel())
    edge = np.zeros(len(sizes), bool)
    edge[np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))] = True

    def area(r: int, c: int):
        k = lab[r, c]
        if k == 0 or edge[k]:
            return None
        return round(float(sizes[k]) / 10000.0, 3)

    return area


def score(h10: float, wet30: float | None, run_m: float, tent_area: int | None, building_m: float,
          limit_h10: float) -> int:
    """Preliminary ranking 0..100, higher = better (no labels to fit it yet, see todo.md).

    low shore (h10 relative to the slope limit) 35, short wet strip at water level (wet30:
    reed/soft ground is wide; "++" median 4 m, soft "--" 6.5) 20, long passing stretch 15,
    room for a tent 15, distance to the nearest building 15."""
    s = 35 * (1 - min(max(h10, 0) / limit_h10, 1))
    s += 20 * (1 - min(max(((wet30 if wet30 is not None else 30) - 4) / 8, 0), 1))
    s += 15 * min(run_m / SPLIT_M, 1)
    s += 15 * min((tent_area or 0) / 50, 1)
    s += 15 * min(building_m / 500, 1)
    return int(round(s))


def scan(tid: str, href: str, bbox, rules: dict, bld: tuple, pois: tuple, tiles: "lc.DemTiles") -> list[dict]:
    minx, _miny, _maxx, maxy = bbox
    laser = lrd.LaserTiles()
    laser.ensure_area(bbox)
    cells, h10, wet30, phantom = shore_data(tid, href, bbox, tiles, laser)
    z = tiles.load(tid, href)
    water = lc.water_mask(z)
    if phantom.any():        # same correction as surface(), without redoing the laser part
        _, (iy, ix) = ndi.distance_transform_edt(~water, return_indices=True)
        z[phantom] = z[iy[phantom], ix[phantom]]
        del iy, ix
        water |= phantom
    w = rules["window_m"]
    m10 = window_median(cells, h10, w)
    mwet = window_median(cells, wet30, w)
    steep = np.nan_to_num(m10, nan=99) / 10.0 * 100.0 >= rules["max_slope_pct"]
    passing = np.where(~steep)[0]
    m5 = np.full(len(cells), np.nan)
    m5[passing] = window_median(cells[passing], h10[passing], RANK_WINDOW_M)
    limit_h10 = rules["max_slope_pct"] / 100.0 * 10.0
    groups = [passing[g] for g in stretches(cells[passing], rules["min_run_m"])]
    bests = [idx[np.nanargmin(np.nan_to_num(m5[idx], nan=99))] for idx in groups]
    # reed rule (laser point cloud): one vegetation raster per tile, all candidates at once
    nears = [idx[np.abs(cells[idx] - cells[best]).max(1) <= REED_REACH_M] for idx, best in zip(groups, bests)]
    reed = np.full(len(cells), np.nan, np.float32)
    if nears:
        judged = np.unique(np.concatenate(nears))
        field = lrd.ReedField(tid, z, water, minx, maxy, laser, LASER_WORKERS)
        reed[judged] = field.lengths(cells[judged], rules["reed_laser_m"])
        del field
    reed_results = [reed_check(near, best, reed, m5, rules) for near, best in zip(nears, bests)]
    island_ha = island_areas(water)
    out = []
    btree, bhome_tree = bld
    ptree, pmeta = pois
    saved = (st.MAX_WALK_M, st.TENT_SLOPES)
    st.MAX_WALK_M, st.TENT_SLOPES = float(rules["tent_walk_m"]), (int(rules["tent_slope_deg"]),)
    try:
        for k, idx in enumerate(groups):
            best, reed_m = reed_results[k]
            if best is None:
                REED_DROPPED[0] += 1
                continue
            r, c = cells[best]
            x, y = minx + c + 0.5, maxy - r - 0.5
            lng, lat = lc.TO_LL.transform(x, y)
            tent = st.tent_metrics(z, water, int(r), int(c))
            tent_dist = tent[0] if tent else None
            near_b = float(btree.query([x, y])[0])
            pd, pi = ptree.query([x, y])
            poi = pmeta[pi] if pd <= POI_OVERNIGHT_M else None
            has_tent = tent_dist is not None and tent_dist <= rules["tent_walk_m"]
            cls = "poi" if poi else "tent" if has_tent and near_b >= rules["house_min_m"] else "none"
            h = float(np.nan_to_num(m5[best], nan=m10[best]))
            wet = None if np.isnan(mwet[best]) else round(float(mwet[best]), 1)
            area = None if not tent else int(tent[1])
            out.append({
                "lat": round(lat, 6), "lng": round(lng, 6), "length_m": int(len(idx)),
                "h10": round(h, 2), "wet30": wet,
                "tent_dist_m": None if tent_dist is None else round(tent_dist, 1),
                "tent_area_m2": area,
                "building_m": int(near_b), "overnight": cls, "poi_id": poi,
                "reed_m": None if reed_m is None else round(reed_m, 1),
                "island_ha": island_ha(int(r), int(c)),
                "score": score(h, wet, len(idx), area if has_tent else None, near_b, limit_h10),
            })
    finally:
        st.MAX_WALK_M, st.TENT_SLOPES = saved
    return out


def load_context():
    bxy, _kind = lc.building_points(20.0)
    btree = cKDTree(bxy)
    sites = json.loads((lc.DATA / "sites.json").read_text(encoding="utf-8"))
    camps = [p for p in sites["pois"] if p["type"] in (1, 10, 11)]
    pxy = np.array([lc.TO_TM.transform(p["lng"], p["lat"]) for p in camps])
    return (btree, None), (cKDTree(pxy), [p["id"] for p in camps]), sites


def main(tile_ids: list[str]) -> None:
    rules = lr.load_rules()
    bld, pois, _ = load_context()
    tiles = lc.DemTiles()
    if not tile_ids:
        tile_ids = sorted(p.stem for p in lc.DEM_DIR.glob("*.tif"))
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    for k, tid in enumerate(tile_ids):
        t = tiles.index[tid]
        cands = scan(tid, t["href"], t["bbox"], rules, bld, pois, tiles)
        tmp = OUT_DIR / f"{tid}.json.tmp"
        tmp.write_text(json.dumps({"tile": tid, "bbox": t["bbox"], "rules": rules, "candidates": cands}), encoding="utf-8")
        os.replace(tmp, OUT_DIR / f"{tid}.json")
        n = {c: sum(1 for x in cands if x["overnight"] == c) for c in ("poi", "tent", "none")}
        print(f"{k + 1}/{len(tile_ids)} {tid}: {len(cands)} candidates {n}, reed dropped so far {REED_DROPPED[0]}, "
              f"{time.time() - t0:.0f}s", flush=True)


def check() -> None:
    """How many test sites / pairs have a candidate (of the right class) within 30 m."""
    files = sorted(OUT_DIR.glob("[0-9]*_[0-9]*.json"))  # not .bounds.json (cache of /admin/landing)
    cands = [c for f in files for c in json.loads(f.read_text(encoding="utf-8"))["candidates"]]
    cx, cy = lc.TO_TM.transform(np.array([c["lng"] for c in cands]), np.array([c["lat"] for c in cands]))
    cxy = np.column_stack([cx, cy])
    tree = cKDTree(cxy)
    sites = json.loads((lc.DATA / "sites.json").read_text(encoding="utf-8"))
    covered = [(f, json.loads(f.read_text(encoding="utf-8"))["bbox"]) for f in files]

    def inside(x, y):
        return any(b[0] <= x < b[2] and b[1] <= y < b[3] for _, b in covered)

    print(f"{len(cands)} candidates in {len(files)} tiles")
    rows = {}
    for s in sites["testset"]:
        x, y = lc.TO_TM.transform(s["lng"], s["lat"])
        if not inside(x, y):
            continue
        d, i = tree.query([x, y])
        hit = d <= 30
        rows.setdefault(s["code"], []).append((hit, hit and cands[i]["overnight"] != "none", s["id"], s["reason"], d,
                                               cands[i].get("score") if hit else None))
    for code, rs in rows.items():
        sc = [r[5] for r in rs if r[5] is not None]
        print(f"{code}: {len(rs)} sites, candidate within 30 m {np.mean([r[0] for r in rs]):.0%}, "
              f"with overnight {np.mean([r[1] for r in rs]):.0%}, score of the hits median "
              f"{np.median(sc) if sc else float('nan'):.0f}")
        for hit, night, sid, reason, d, s_ in rs:
            if (code == "--") == hit or (code == "++" and not night) or (code == "+-" and night):
                print(f"    {sid:5d} {reason[:28]:28s} nearest candidate {d:5.0f} m, overnight {night}, score {s_}")
    allsc = np.array([c.get("score", 0) for c in cands])
    print("score of all candidates: " + ", ".join(f">={t}: {np.mean(allsc >= t):.0%}" for t in (40, 50, 60, 70)))


if __name__ == "__main__":
    if "--check" in sys.argv:
        check()
    else:
        main([a for a in sys.argv[1:] if not a.startswith("--")])
