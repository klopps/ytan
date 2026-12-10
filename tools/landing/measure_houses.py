"""Houses near the sites of profiles.npz (test set, pairs, random shore cells),
from the OSM buildings of extract_buildings.py - straight-line distances, no
line of sight yet (that needs a surface model).

Measured per site:
  near_any    distance to the nearest building (m)
  near_home   distance to the nearest house/cabin/residential building (m)
  n100/n200/n500   number of buildings within 100/200/500 m

Sheds of under MIN_AREA_M2 are ignored (boat houses and sheds stand on many
good beaches; building nodes without a footprint count).

Usage: python tools/landing/measure_houses.py [report]
  -> {LANDING_DATA_DIR}/houses.npz, then the tables
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import landing_common as lc  # noqa: E402
import measure_profiles as mp  # noqa: E402

MIN_AREA_M2 = 20.0
METRICS = ["near_any", "near_home", "n100", "n200", "n500"]


def site_xy(meta) -> np.ndarray:
    sites = json.loads((lc.DATA / "sites.json").read_text(encoding="utf-8"))
    pos = {s["id"]: (s["lat"], s["lng"]) for s in sites["testset"]}
    pos.update({p["id"]: (p["lat"], p["lng"]) for p in sites["pairs"] if p["id"] not in pos})
    index = lc.DemTiles().index
    xy = np.full((len(meta), 2), np.nan)
    for i, (kind, _c, _r, sid) in enumerate(meta):
        if kind == "random":
            tid, r, c = str(sid).split(":")
            minx, _miny, _maxx, maxy = index[tid]["bbox"]
            xy[i] = (minx + int(c) + 0.5, maxy - int(r) - 0.5)
        else:
            lat, lng = pos[int(sid)]
            xy[i] = lc.TO_TM.transform(lng, lat)
    return xy


def main() -> None:
    meta = [tuple(m) for m in np.load(lc.DATA / "profiles.npz", allow_pickle=True)["meta"]]
    bxy, kind = lc.building_points(MIN_AREA_M2)
    home = kind == 1
    all_tree, home_tree = cKDTree(bxy), cKDTree(bxy[home])
    xy = site_xy(meta)
    out = np.column_stack([
        all_tree.query(xy)[0],
        home_tree.query(xy)[0],
        *[np.array([len(v) for v in all_tree.query_ball_point(xy, r)], float) for r in (100, 200, 500)],
    ])
    np.savez(lc.DATA / "houses.npz", houses=out, meta=np.array(meta, dtype=object), metrics=np.array(METRICS))
    report(out, meta)


def report(x: np.ndarray, meta) -> None:
    kind = np.array([m[0] for m in meta])
    code = np.array([m[1] for m in meta])
    groups = {"++": code == "++", "+-": code == "+-", "--": code == "--", "pair": kind == "pair", "random": kind == "random"}
    print("n:", {g: int(v.sum()) for g, v in groups.items()})
    print(f"\n{'metric':9s} " + " ".join(f"{g:>7s}" for g in groups) + "   AUC ++ vs +-   pair vs random   (median; AUC = P(first has fewer/farther houses))")
    for j, k in enumerate(METRICS):
        v = x[:, j]
        s = -v if k.startswith("near") else v  # mp.auc = P(first lower)
        print(f"{k:9s} " + " ".join(f"{np.nanmedian(v[g]):7.0f}" for g in groups.values()) +
              f"   {mp.auc(s[groups['++']], s[groups['+-']]):.2f}           {mp.auc(s[groups['pair']], s[groups['random']]):.2f}")
    print("\ntest sites (" + " ".join(METRICS) + "):")
    for i in np.where(kind == "test")[0]:
        print(f"  {code[i]} {meta[i][3]:5d} {meta[i][2][:26]:26s} " + " ".join(f"{v:6.0f}" for v in x[i]))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "report":
        d = np.load(lc.DATA / "houses.npz", allow_pickle=True)
        report(d["houses"], [tuple(m) for m in d["meta"]])
    else:
        main()
