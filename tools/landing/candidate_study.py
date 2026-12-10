"""What does the shore within 30 m of a known site look like? (todo.md step 2, candidates)

The first scan put a candidate on the flattest cell of every 100 m of passing
shore, which found "--" sites as often as good ones: next to a steep site there
is nearly always some flat cell. This measures, per test site / pair, the shore
cells (scan_tile.shore_data(), cached) within RADIUS_M of the site:

  pass_frac   share of them that pass the slope rule (window median, admin window)
  run_m       longest connected run of passing cells (cells within 2 m), metres
  med5/med10  smallest median h10 over +-5 / +-10 m of shore among them
  wet         median wet30 of the passing cells (reed/soft ground indicator)

and prints the groups side by side ("++", "+-", "-- steil", "-- weich", pairs)
so the candidate rule can be chosen from data. Results -> study.npz.

Usage: python tools/landing/candidate_study.py [report]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import landing_common as lc  # noqa: E402
import landing_rules as lr  # noqa: E402
import scan_tile as stl  # noqa: E402

RADIUS_M = 30.0
OUT = lc.DATA / "study.npz"
METRICS = ("pass_frac", "run_m", "med5", "med10", "wet")


def group_of(code: str, reason: str) -> str:
    if code != "--":
        return code
    r = reason.lower()
    return "-- steil" if "steil" in r or "fels" in r else "-- weich"


def sites_by_tile(tiles: lc.DemTiles):
    sites = json.loads((lc.DATA / "sites.json").read_text(encoding="utf-8"))
    rows = [(s["id"], group_of(s["code"], s["reason"]), s["lat"], s["lng"]) for s in sites["testset"]]
    rows += [(p["id"], "pair", p["lat"], p["lng"]) for p in sites["pairs"]]
    out = {}
    for sid, grp, lat, lng in rows:
        x, y = lc.TO_TM.transform(lng, lat)
        hit = tiles._lookup(x, y)
        if hit and (lc.DEM_DIR / f"{hit[0]}.tif").exists():
            out.setdefault(hit[0], []).append((sid, grp, x, y))
    return out


def longest_run(cells: np.ndarray) -> int:
    if len(cells) < 2:
        return len(cells)
    pairs = cKDTree(cells).query_pairs(2.0, output_type="ndarray")
    if not len(pairs):
        return 1
    g = coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(cells), len(cells)))
    _, lab = connected_components(g, directed=False)
    return int(np.bincount(lab).max())


def measure(rules: dict):
    tiles = lc.DemTiles()
    rows = []
    limit = rules["max_slope_pct"] / 100.0 * 10.0
    for k, (tid, sites) in enumerate(sorted(sites_by_tile(tiles).items())):
        t = tiles.index[tid]
        minx, _miny, _maxx, maxy = t["bbox"]
        laser = stl.lrd.LaserTiles()
        laser.ensure_area(t["bbox"])
        cells, h10, wet30, _phantom = stl.shore_data(tid, t["href"], t["bbox"], tiles, laser)
        tree = cKDTree(cells)
        xy = np.column_stack([minx + cells[:, 1] + 0.5, maxy - cells[:, 0] - 0.5])
        xtree = cKDTree(xy)
        for sid, grp, x, y in sites:
            near = np.array(xtree.query_ball_point([x, y], RADIUS_M), dtype=int)
            if not len(near):
                rows.append((sid, grp, *([np.nan] * len(METRICS))))
                continue
            meds = {}
            for w in (rules["window_m"], 5.0, 10.0):
                vals = []
                for nb in tree.query_ball_point(cells[near], w):
                    v = h10[nb]
                    v = v[~np.isnan(v)]
                    vals.append(np.median(v) if len(v) else np.nan)
                meds[w] = np.array(vals)
            ok = np.nan_to_num(meds[rules["window_m"]], nan=99) < limit
            run = longest_run(cells[near[ok]]) if ok.any() else 0
            wet = np.nanmedian(wet30[near[ok]]) if ok.any() else np.nan
            rows.append((sid, grp, ok.mean(), float(run), np.nanmin(meds[5.0]), np.nanmin(meds[10.0]), wet))
        print(f"{k + 1} {tid}: {len(sites)} sites", flush=True)
    ids = np.array([r[0] for r in rows])
    grps = np.array([r[1] for r in rows])
    vals = np.array([r[2:] for r in rows], dtype=float)
    np.savez(OUT, ids=ids, groups=grps, values=vals)


def report() -> None:
    d = np.load(OUT)
    grps, vals, ids = d["groups"], d["values"], d["ids"]
    order = ["++", "+-", "pair", "-- steil", "-- weich"]
    print(f"{'':10s}" + "".join(f"{g:>16s}" for g in order))
    for j, m in enumerate(METRICS):
        cells = []
        for g in order:
            v = vals[grps == g, j]
            v = v[~np.isnan(v)]
            cells.append(f"{np.percentile(v, 25):5.1f}/{np.median(v):5.1f}/{np.percentile(v, 75):5.1f}" if len(v) else "-")
        print(f"{m:10s}" + "".join(f"{c:>16s}" for c in cells))
    print("(25th percentile / median / 75th percentile)")
    print("\n'--' sites:")
    for i in np.where(np.char.startswith(grps.astype(str), "--"))[0]:
        print(f"  {ids[i]:5d} {grps[i]:9s} " + " ".join(f"{m}={vals[i, j]:.2f}" for j, m in enumerate(METRICS)))


if __name__ == "__main__":
    if "report" not in sys.argv:
        measure(lr.load_rules())
    report()
