"""Measure the waterline height profiles (shore_profile.py) at the known sites and
at random shore points, and show how well each measure separates them.

Groups: the user's test set (++ / +- / --, sites.json from export_sites.php),
the pairs "landing site with overnight POI within 50 m" in Sweden, and random
shore cells of the same tiles at least 300 m from any POI of types 1/2/10/11.

Usage: python tools/landing/measure_profiles.py [testset | report]
  (no argument) everything -> {LANDING_DATA_DIR}/profiles.npz and tables on stdout
  testset       only the user's test set (quick) -> profiles-testset.npz
  report        tables again from profiles.npz, nothing measured
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).resolve().parent))
import landing_common as lc  # noqa: E402
import shore_image as si  # noqa: E402
import shore_profile as sp  # noqa: E402

RANDOM_PER_TILE = 40
POI_CLEARANCE_M = 300
SWEDEN = (10.5, 55.0, 24.5, 69.5)  # lng/lat box, the STAC search answers nothing outside Sweden anyway


def auc(pos: np.ndarray, neg: np.ndarray) -> float:
    """Probability that a random pos is LOWER than a random neg (low = flat = good); ties count half."""
    pos, neg = pos[~np.isnan(pos)], neg[~np.isnan(neg)]
    if not len(pos) or not len(neg):
        return float("nan")
    allv = np.concatenate([pos, neg])
    ranks = np.argsort(np.argsort(allv, kind="mergesort"), kind="mergesort") + 1.0
    # average ranks for ties
    _, inv, cnt = np.unique(allv, return_inverse=True, return_counts=True)
    sums = np.bincount(inv, ranks)
    ranks = (sums / cnt)[inv]
    rp = ranks[: len(pos)].sum()
    u = rp - len(pos) * (len(pos) + 1) / 2
    return 1.0 - u / (len(pos) * len(neg))


def main(testset_only: bool = False) -> None:
    sites = json.loads((lc.DATA / "sites.json").read_text(encoding="utf-8"))
    tiles = lc.DemTiles()
    samples = [("test", s["code"], s["reason"], s["id"], s["lat"], s["lng"]) for s in sites["testset"]]
    test_ids = {s["id"] for s in sites["testset"]}
    if not testset_only:
        samples += [("pair", "pair", "", p["id"], p["lat"], p["lng"]) for p in sites["pairs"]
                    if p["id"] not in test_ids and SWEDEN[0] <= p["lng"] <= SWEDEN[2] and SWEDEN[1] <= p["lat"] <= SWEDEN[3]]
    by_tile: dict[str, dict] = {}
    for s in samples:
        t = tiles.tile_for(s[4], s[5])
        if t:
            by_tile.setdefault(t[0], {"href": t[1], "bbox": t[2], "sites": []})["sites"].append(s)
    poi_xy = np.array([lc.TO_TM.transform(p["lng"], p["lat"]) for p in sites["pois"]])
    print(f"{sum(len(t['sites']) for t in by_tile.values())} sites in {len(by_tile)} tiles", flush=True)

    rng = np.random.default_rng(42)
    rows, meta = [], []
    t0 = time.time()
    for ti, (tid, t) in enumerate(by_tile.items()):
        z = tiles.load(tid, t["href"])
        minx, miny, maxx, maxy = t["bbox"]
        water = lc.water_mask(z)
        H, W = z.shape

        def measure(r: int, c: int):
            res = sp.profiles(z, water, r, c)
            if res is None:
                return None
            near = res[1][res[2] <= 10]  # image metrics over the same ±10 m stretch the profiles are summarised on
            return res[0], res[2], si.metrics(water, near, minx, maxy), res[1], si.cell_metrics(water, res[1], minx, maxy)

        for kind, code, reason, sid, lat, lng in t["sites"]:
            x, y = lc.TO_TM.transform(lng, lat)
            m = measure(int(maxy - y), int(x - minx))
            if m is None:
                print("  no shore near", kind, sid)
                continue
            rows.append(m)
            meta.append((kind, code, reason, sid))
        # random shore cells away from every known POI
        shore = ~water & ndi.binary_dilation(water, structure=np.ones((3, 3), bool))
        near = (poi_xy[:, 0] > minx - POI_CLEARANCE_M) & (poi_xy[:, 0] < maxx + POI_CLEARANCE_M) & \
               (poi_xy[:, 1] > miny - POI_CLEARANCE_M) & (poi_xy[:, 1] < maxy + POI_CLEARANCE_M)
        excl = np.zeros_like(water)
        for x, y in poi_xy[near]:
            r, c = int(maxy - y), int(x - minx)
            excl[max(r - POI_CLEARANCE_M, 0):max(r + POI_CLEARANCE_M + 1, 0),
                 max(c - POI_CLEARANCE_M, 0):max(c + POI_CLEARANCE_M + 1, 0)] = True
        cand = np.argwhere(shore & ~excl) if not testset_only else np.empty((0, 2), int)
        cand = cand[(cand[:, 0] > 100) & (cand[:, 0] < H - 100) & (cand[:, 1] > 100) & (cand[:, 1] < W - 100)]
        if len(cand):
            for r, c in cand[rng.choice(len(cand), size=min(RANDOM_PER_TILE, len(cand)), replace=False)]:
                m = measure(int(r), int(c))
                if m is not None:
                    rows.append(m)
                    meta.append(("random", "rnd", "", f"{tid}:{r}:{c}"))
        print(f"{ti + 1}/{len(by_tile)} {tid} {time.time() - t0:.0f}s", flush=True)
        del z, water

    cells, dists, coords, imgc = (np.empty(len(rows), dtype=object) for _ in range(4))
    for i, (m, d, _, rc, ic) in enumerate(rows):
        cells[i], dists[i], coords[i], imgc[i] = m, d, rc, ic
    img = np.array([row[2] for row in rows], float)
    np.savez(lc.DATA / ("profiles-testset.npz" if testset_only else "profiles.npz"), cells=cells, dists=dists, img=img,
             coords=coords, imgc=imgc, meta=np.array(meta, dtype=object),
             metrics=np.array(sp.METRICS), img_metrics=np.array(si.METRICS))
    report(cells, dists, meta, img)


def aggregate(cells, dists, radius: float, stat: str) -> np.ndarray:
    """Per site and metric: statistic over the shore cells within radius of the snapped cell."""
    out = np.full((len(cells), len(sp.METRICS)), np.nan)
    for i, (m, d) in enumerate(zip(cells, dists)):
        sel = m[d <= radius]
        if not len(sel):
            continue
        with np.errstate(all="ignore"):
            if stat == "min":
                out[i] = np.nanmin(sel, axis=0)
            else:
                out[i] = np.nanpercentile(sel, float(stat[1:]), axis=0)
    return out


def report(cells, dists, meta, img=None) -> None:
    kind = np.array([m[0] for m in meta])
    code = np.array([m[1] for m in meta])
    if img is not None:
        report_image(img, meta)
    groups = {"++": code == "++", "+-": code == "+-", "--": code == "--", "pair": kind == "pair", "random": kind == "random"}
    good = groups["++"] | groups["+-"]
    print("n:", {g: int(v.sum()) for g, v in groups.items()})
    print("\nAUC good(++,+-) vs --   [pair vs random]   by stretch radius and statistic over its cells")
    print(f"{'metric':8s} " + " ".join(f"{f'r{r} {s}':>14s}" for r in (5, 10, 20) for s in ("min", "p25", "p50")))
    for i, k in enumerate(sp.METRICS):
        line = []
        for r in (5, 10, 20):
            for s in ("min", "p25", "p50"):
                X = aggregate(cells, dists, r, s)
                line.append(f"{auc(X[good, i], X[groups['--'], i]):.2f} [{auc(X[groups['pair'], i], X[groups['random'], i]):.2f}]")
        print(f"{k:8s} " + " ".join(f"{v:>14s}" for v in line))
    X = aggregate(cells, dists, 10, "p50")
    print("\nmedians (r10 p50) " + " ".join(f"{g:>7s}" for g in groups))
    for i, k in enumerate(sp.METRICS):
        print(f"{k:17s} " + " ".join(f"{np.nanmedian(X[g, i]):7.2f}" for g in groups.values()))
    print("\ntest sites (r10 p50: h2 h5 h10 step1 step2 slope5):")
    for i in np.where(kind == "test")[0]:
        print(f"  {meta[i][1]} {meta[i][3]:5d} {meta[i][2][:26]:26s} " + " ".join(f"{X[i, j]:5.2f}" for j in range(len(sp.METRICS))))


STEEP_WORDS = ("steil", "felsen")


def report_image(img, meta) -> None:
    """Image metrics: good vs the soft (non-steep) -- sites, which the profiles cannot see."""
    kind = np.array([m[0] for m in meta])
    code = np.array([m[1] for m in meta])
    steep = (code == "--") & np.array([any(w in m[2].lower() for w in STEEP_WORDS) for m in meta])
    soft = (code == "--") & ~steep
    good = (code == "++") | (code == "+-")
    print(f"\nimage metrics (high = green); n good {good.sum()}, soft -- {soft.sum()}, steep -- {steep.sum()}")
    print(f"{'metric':13s} {'good':>6s} {'soft':>6s} {'steep':>6s} {'pair':>6s} {'random':>6s}   AUC soft vs good  steep vs good  pair vs random(low=pair)")
    for i, k in enumerate(si.METRICS):
        v = img[:, i]
        med = [np.nanmedian(v[g]) for g in (good, soft, steep, kind == "pair", kind == "random")]
        # auc() = P(first lower than second): soft greener than good -> auc(good, soft)
        print(f"{k:13s} " + " ".join(f"{x:6.2f}" for x in med) +
              f"   {auc(v[good], v[soft]):.2f}              {auc(v[good], v[steep]):.2f}           {auc(v[kind == 'pair'], v[kind == 'random']):.2f}")
    print("test sites (" + " ".join(si.METRICS) + "):")
    for i in np.where(kind == "test")[0]:
        print(f"  {meta[i][1]} {meta[i][3]:5d} {meta[i][2][:26]:26s} " + " ".join(f"{x:6.2f}" for x in img[i]))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "report":
        d = np.load(lc.DATA / "profiles.npz", allow_pickle=True)
        report(d["cells"], d["dists"], [tuple(m) for m in d["meta"]], d["img"] if "img" in d else None)
    else:
        main(testset_only=len(sys.argv) > 1 and sys.argv[1] == "testset")
