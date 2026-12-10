"""Width of the reed belt at the waterline, from the colour-infrared orthophoto.

The user's limits (2026-11-29): from 1 m of reed landing gets difficult, from
4 m it is impossible. wet30 (shore_profile.py) is NOT that width - it is how far
the ground stays below 0.3 m, which good, slowly rising beaches share - so the
belt is measured directly: along the shore normal of every shore cell, in the
CIR image at its own 0.5 m, the green pixels (NDVI relative to the open water
of the same image, see shore_image.py) that are connected to the waterline:
  belt_water  seawards from the shore cell, while green (reed standing in the
              water; gaps up to GAP_M allowed, a belt may start within GAP_M of
              the waterline because image and elevation model are ~1 m apart)
  belt_land   inland, while green AND below LOW_M above the water (reed/marsh
              on land at water level; a green bank higher up is firm ground)

Usage: python tools/landing/reed_belt.py           measure test set + pairs -> reed-belt.npz, report
       python tools/landing/reed_belt.py report    report again from reed-belt.npz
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
import landing_rules as lr  # noqa: E402
import measure_profiles as mp  # noqa: E402
import shore_image as si  # noqa: E402
import shore_profile as sp  # noqa: E402

SEA_M = 20.0    # how far the profile runs out into the water
LAND_M = 12.0   # and inland
STEP_M = 0.5    # = the image's resolution
GAP_M = 1.0
LOW_M = 0.3
REACH_M = 3.0   # a test site counts by its best cell within this of the snapped one (landing_rules.REACH_M)
T = np.arange(-SEA_M, LAND_M + STEP_M / 2, STEP_M)
I0 = int(round(SEA_M / STEP_M))   # index of t = 0 (the shore cell)


def ray_profiles(z: np.ndarray, water: np.ndarray, cells: np.ndarray, minx: float, maxy: float):
    """Relative NDVI, height above the water and the water mask along the shore normal of every cell.

    cells = tile rows/cols, within ~HALF - SEA_M of their mean. Returns (rel, h, wet), each
    [n_cells, len(T)] (NaN/True outside the image), or None without an image."""
    cr, cc = (int(v) for v in np.round(cells.mean(axis=0)))
    r0, c0 = cr - si.HALF, cc - si.HALF
    n = 2 * si.HALF
    if r0 < 0 or c0 < 0 or r0 + n > z.shape[0] or c0 + n > z.shape[1]:
        return None
    im = si.fetch_ir_raw(int(minx + c0), int(maxy - r0))
    if im is None:
        return None
    nir, red = im[..., 0], im[..., 1]
    ndvi = (nir - red) / np.maximum(nir + red, 1.0)
    zw, ww = z[r0:r0 + n, c0:c0 + n], water[r0:r0 + n, c0:c0 + n]
    k = int(round(1 / si.RES))
    up = lambda m: np.repeat(np.repeat(m, k, 0), k, 1)  # noqa: E731
    open_water = up(ww & (ndi.distance_transform_edt(ww) > 20))
    pool = ndvi[open_water] if open_water.sum() > 200 else ndvi[up(ww)]
    if pool.size <= 200:
        return None
    rel = (ndvi - float(np.percentile(pool, 20))).astype(np.float32)
    # signed distance (positive on land), smoothed: its gradient is the shore normal pointing inland
    sd = ndi.gaussian_filter((ndi.distance_transform_edt(~ww) - ndi.distance_transform_edt(ww)).astype(np.float32), 2.0)
    gy, gx = np.gradient(sd)
    wz = zw[ww & ~np.isnan(zw)]
    wl = float(np.median(wz)) if wz.size else float(np.nanpercentile(zw, 5))
    zf = np.where(np.isnan(zw), wl, zw)
    rc = cells - [r0, c0]
    ny, nx = gy[rc[:, 0], rc[:, 1]], gx[rc[:, 0], rc[:, 1]]
    norm = np.hypot(ny, nx)
    ok = norm > 1e-6
    ny, nx = np.where(ok, ny / np.maximum(norm, 1e-9), 0), np.where(ok, nx / np.maximum(norm, 1e-9), 0)
    ys = rc[:, 0, None] + T[None, :] * ny[:, None]
    xs = rc[:, 1, None] + T[None, :] * nx[:, None]
    # cell (row r) centre lies at r + 0.5 m from the window edge = image pixel (r + 0.5) / RES - 0.5
    py, px = (ys + 0.5) / si.RES - 0.5, (xs + 0.5) / si.RES - 0.5
    relp = ndi.map_coordinates(rel, [py.ravel(), px.ravel()], order=0, mode="constant", cval=np.nan).reshape(ys.shape)
    hp = ndi.map_coordinates(zf, [ys.ravel(), xs.ravel()], order=1, mode="constant", cval=np.nan).reshape(ys.shape) - wl
    wet = ndi.map_coordinates(ww.astype(np.float32), [ys.ravel(), xs.ravel()], order=0, mode="constant",
                              cval=1).reshape(ys.shape) > 0.5
    relp[~ok] = np.nan
    return relp, hp, wet


def _run(seq: np.ndarray, gap: int) -> int:
    """Number of steps up to the last True that is reached with gaps of at most `gap` False steps."""
    last, miss = -1, 0
    for k, g in enumerate(seq):
        if g:
            last, miss = k, 0
        else:
            miss += 1
            if miss > gap:
                break
    return last + 1


def belts(relp: np.ndarray, hp: np.ndarray, wet: np.ndarray, green: float, gap_m: float = GAP_M,
          low_m: float = LOW_M) -> np.ndarray:
    """[n, 2]: belt_water_m, belt_land_m per cell (see module doc); NaN without image data."""
    gap = int(round(gap_m / STEP_M))
    out = np.full((len(relp), 2), np.nan)
    for i in range(len(relp)):
        r = relp[i]
        if np.isnan(r[I0]):
            continue
        g = np.nan_to_num(r, nan=-9) > green
        sea = g[I0 - 1::-1] & (wet[i, I0 - 1::-1] | (np.nan_to_num(hp[i, I0 - 1::-1], nan=9) < low_m))
        land = g[I0:] & (np.nan_to_num(hp[i, I0:], nan=9) < low_m)
        out[i] = _run(sea, gap) * STEP_M, _run(land, gap) * STEP_M
    return out


def site_value(cells: np.ndarray, dists: np.ndarray, v: np.ndarray, window_m: float) -> float:
    """Best (smallest) window median of v among the cells within REACH_M of the snapped cell."""
    best = np.nan
    for k in np.where(dists <= REACH_M)[0]:
        sel = np.sqrt(((cells - cells[k]) ** 2).sum(1)) <= window_m
        vals = v[sel][~np.isnan(v[sel])]
        if len(vals):
            m = float(np.median(vals))
            best = m if np.isnan(best) else min(best, m)
    return best


def main() -> None:
    sites = json.loads((lc.DATA / "sites.json").read_text(encoding="utf-8"))
    tiles = lc.DemTiles()
    test_ids = {s["id"] for s in sites["testset"]}
    samples = [("test", s["code"], s["reason"], s["id"], s["lat"], s["lng"]) for s in sites["testset"]]
    samples += [("pair", "pair", "", p["id"], p["lat"], p["lng"]) for p in sites["pairs"]
                if p["id"] not in test_ids and mp.SWEDEN[0] <= p["lng"] <= mp.SWEDEN[2] and mp.SWEDEN[1] <= p["lat"] <= mp.SWEDEN[3]]
    by_tile: dict[str, dict] = {}
    for s in samples:
        t = tiles.tile_for(s[4], s[5])
        if t:
            by_tile.setdefault(t[0], {"href": t[1], "bbox": t[2], "sites": []})["sites"].append(s)
    meta, cl, dl, rl, hl, wl_ = [], [], [], [], [], []
    t0 = time.time()
    for ti, (tid, t) in enumerate(by_tile.items()):
        z = tiles.load(tid, t["href"])
        minx, _miny, _maxx, maxy = t["bbox"]
        water = lc.water_mask(z)
        for kind, code, reason, sid, lat, lng in t["sites"]:
            x, y = lc.TO_TM.transform(lng, lat)
            res = sp.profiles(z, water, int(maxy - y), int(x - minx))
            if res is None:
                continue
            _m, cells, dists = res
            keep = dists <= 10
            prof = ray_profiles(z, water, cells[keep], minx, maxy)
            if prof is None:
                continue
            meta.append((kind, code, reason, sid))
            cl.append(cells[keep]); dl.append(dists[keep]); rl.append(prof[0]); hl.append(prof[1]); wl_.append(prof[2])
        print(f"{ti + 1}/{len(by_tile)} {tid} {time.time() - t0:.0f}s", flush=True)
    obj = lambda xs: np.array(xs + [None], dtype=object)[:-1]  # noqa: E731
    np.savez(lc.DATA / "reed-belt.npz", meta=np.array(meta, dtype=object), cells=obj(cl), dists=obj(dl),
             rel=obj(rl), h=obj(hl), wet=obj(wl_))
    report()


def report() -> None:
    d = np.load(lc.DATA / "reed-belt.npz", allow_pickle=True)
    meta = [tuple(m) for m in d["meta"]]
    kind, code, groups = lr.groups_of(meta)
    groups["-- Schilf"] = np.array([m[1] == "--" and "schilf" in m[2].lower() for m in meta])
    w = lr.load_rules()["window_m"]
    print(f"n: " + ", ".join(f"{g} {int(s.sum())}" for g, s in groups.items() if s.any()))
    for green in (0.25, 0.4, 0.55):
        v = np.array([[site_value(c, ds, b[:, j], w) for j in range(3)]
                      for c, ds, b in ((c, ds, np.column_stack([bb, bb.sum(1)]))
                                       for c, ds, bb in ((c, ds, belts(r, h, wt, green))
                                                         for c, ds, r, h, wt in zip(d["cells"], d["dists"], d["rel"], d["h"], d["wet"])))])
        print(f"\ngreen > {green}: share of sites with belt >= 1 m / >= 4 m (water | land | total)")
        print(f"{'group':10s} " + " ".join(f"{p:>13s}" for p in ("water", "land", "total")))
        for g, s in groups.items():
            if s.any():
                print(f"{g:10s} " + " ".join(f"{np.mean(v[s, j] >= 1):6.0%}/{np.mean(v[s, j] >= 4):5.0%}" for j in range(3)))
        print("test sites (water land total):")
        for i in np.where(kind == "test")[0]:
            print(f"  {meta[i][1]} {meta[i][3]:5d} {meta[i][2][:28]:28s} " + " ".join(f"{x:5.1f}" for x in v[i]))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "report":
        report()
    else:
        main()
