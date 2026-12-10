"""Measure the room for a tent (shore_tent.py) at the same sites as profiles.npz
(test set, pairs, random shore cells) and show how well it separates them.

The test that matters: "++" (good landing WITH a tent spot nearby) against
"+-" (good landing WITHOUT one), and the pairs (landing with an overnight POI
within 50 m) against random shore cells.

Usage: python tools/landing/measure_tent.py [report]
  (no argument) measure -> {LANDING_DATA_DIR}/tent.npz, then the tables
  report        tables again from tent.npz
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import landing_common as lc  # noqa: E402
import measure_profiles as mp  # noqa: E402
import shore_tent as st  # noqa: E402


def main() -> None:
    meta = [tuple(m) for m in np.load(lc.DATA / "profiles.npz", allow_pickle=True)["meta"]]
    sites = json.loads((lc.DATA / "sites.json").read_text(encoding="utf-8"))
    pos = {s["id"]: (s["lat"], s["lng"]) for s in sites["testset"]}
    pos.update({p["id"]: (p["lat"], p["lng"]) for p in sites["pairs"] if p["id"] not in pos})
    tiles = lc.DemTiles()
    by_tile: dict[str, list] = {}
    hrefs: dict[str, tuple] = {}
    for i, (kind, _code, _reason, sid) in enumerate(meta):
        if kind == "random":
            tid, r, c = str(sid).split(":")
            by_tile.setdefault(tid, []).append((i, ("rc", int(r), int(c))))
        else:
            lat, lng = pos[int(sid)]
            t = tiles.tile_for(lat, lng)
            hrefs[t[0]] = (t[1], t[2])
            by_tile.setdefault(t[0], []).append((i, ("ll", lat, lng)))
    for tid in by_tile:
        if tid not in hrefs:
            t = tiles.index[tid]
            hrefs[tid] = (t["href"], tuple(t["bbox"]))
    out = np.full((len(meta), len(st.METRICS)), np.nan)
    t0 = time.time()
    for ti, (tid, items) in enumerate(by_tile.items()):
        href, (minx, _miny, _maxx, maxy) = hrefs[tid]
        z = tiles.load(tid, href)
        water = lc.water_mask(z)
        for i, (how, a, b) in items:
            if how == "rc":
                r, c = a, b
            else:
                x, y = lc.TO_TM.transform(b, a)
                r, c = int(maxy - y), int(x - minx)
            m = st.tent_metrics(z, water, r, c)
            if m is not None:
                out[i] = m
        print(f"{ti + 1}/{len(by_tile)} {tid} {time.time() - t0:.0f}s", flush=True)
        del z, water
    np.savez(lc.DATA / "tent.npz", tent=out, meta=np.array(meta, dtype=object), metrics=np.array(st.METRICS))
    report(out, meta)


def report(x: np.ndarray, meta) -> None:
    kind = np.array([m[0] for m in meta])
    code = np.array([m[1] for m in meta])
    groups = {"++": code == "++", "+-": code == "+-", "--": code == "--", "pair": kind == "pair", "random": kind == "random"}
    print("n:", {g: int(v.sum()) for g, v in groups.items()})
    print(f"\n{'metric':9s} " + " ".join(f"{g:>7s}" for g in groups) + "   AUC ++ vs +-   pair vs random   (median; AUC = P(first better))")
    for j, k in enumerate(st.METRICS):
        v = x[:, j]
        # mp.auc = P(first LOWER): distance lower = better; area higher = better -> negate
        s = v if k.startswith("dist") else -v
        print(f"{k:9s} " + " ".join(f"{np.nanmedian(v[g]):7.0f}" for g in groups.values()) +
              f"   {mp.auc(s[groups['++']], s[groups['+-']]):.2f}           {mp.auc(s[groups['pair']], s[groups['random']]):.2f}")
    print(f"\nshare with a tent cell within {st.MAX_WALK_M:g} m walk:")
    for j, k in enumerate(st.METRICS[:len(st.TENT_SLOPES)]):
        print(f"  {k:8s} " + " ".join(f"{g} {np.mean(x[sel, j] <= st.MAX_WALK_M):4.0%}" for g, sel in groups.items()))
    print("\ntest sites (" + " ".join(st.METRICS) + "):")
    for i in np.where(kind == "test")[0]:
        print(f"  {code[i]} {meta[i][3]:5d} {meta[i][2][:26]:26s} " + " ".join(f"{v:5.0f}" for v in x[i]))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "report":
        d = np.load(lc.DATA / "tent.npz", allow_pickle=True)
        report(d["tent"], [tuple(m) for m in d["meta"]])
    else:
        main()
