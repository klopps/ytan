"""Height profiles at the waterline: how a shore rises from the water.

For every shore cell (land cell touching water) of a shore stretch the profile
runs inland along the shore normal (away from the nearest water) and is sampled
every 0.5 m from the elevation model. Heights are above the local water level.

Measured per shore cell:
  h2, h5, h10   height 2 / 5 / 10 m inland
  step1         largest rise over 1 m within the first 10 m (a rock step)
  step2         largest rise over 2 m within the first 10 m
  slope5        mean slope over the first 5 m, degrees
  wet30         distance inland until the ground is 0.3 m above the water (LENGTH_M if never):
                reed beds and marsh are LAND in the elevation model, but a wide strip at water level

The marker of a known site is placed approximately (its distance to the shore
means nothing), so a site is first snapped to the nearest shore cell and the
stretch is every shore cell within SEGMENT_M of that one. A site counts by its
BEST cell (a landing needs one good place, not a good stretch).
"""
from __future__ import annotations

import numpy as np
from scipy import ndimage as ndi

STEP_M = 0.5
LENGTH_M = 12.0
SNAP_M = 60
SEGMENT_M = 20
WINDOW = 90  # half window (m) around a site

METRICS = ["h2", "h5", "h10", "step1", "step2", "slope5", "wet30"]
WET_M = 0.3


def _water_level(z: np.ndarray, water: np.ndarray, r: int, c: int) -> float:
    """Median elevation of the flattened water within 40 m, else the 5th percentile of the shore cells."""
    rr, cc = np.ogrid[:z.shape[0], :z.shape[1]]
    near = ((rr - r) ** 2 + (cc - c) ** 2) <= 40 * 40
    w = z[water & near & ~np.isnan(z)]
    if w.size:
        return float(np.median(w))
    land = ~water & ~np.isnan(z)
    shore = land & ndi.binary_dilation(water, structure=np.ones((3, 3), bool))
    s = z[shore & near]
    return float(np.percentile(s, 5)) if s.size else float("nan")


def profiles(z: np.ndarray, water: np.ndarray, r: int, c: int):
    """Profile metrics of the shore stretch around (r, c) in tile array z.

    Returns (metrics array [n_cells, len(METRICS)], cell rows/cols in the tile, distance of each cell
    to the snapped shore cell in m) or None without a shore.
    """
    H, W = z.shape
    r0, r1, c0, c1 = max(r - WINDOW, 0), min(r + WINDOW, H), max(c - WINDOW, 0), min(c + WINDOW, W)
    zw = z[r0:r1, c0:c1]
    ww = water[r0:r1, c0:c1]
    rr, cc = r - r0, c - c0
    land = ~ww
    shore = land & ndi.binary_dilation(ww, structure=np.ones((3, 3), bool))
    pts = np.argwhere(shore)
    if not len(pts):
        return None
    d = np.sqrt(((pts - [rr, cc]) ** 2).sum(1))
    if d.min() > SNAP_M:
        return None
    snap = pts[d.argmin()]
    dsnap = np.sqrt(((pts - snap) ** 2).sum(1))
    seg, dseg = pts[dsnap <= SEGMENT_M], dsnap[dsnap <= SEGMENT_M]

    wl = _water_level(zw, ww, *snap)
    if np.isnan(wl):
        return None
    # distance to water over land; its gradient points inland
    dist = ndi.distance_transform_edt(land)
    ds = ndi.gaussian_filter(dist, 2.0)
    gy, gx = np.gradient(ds)
    zf = np.where(ww | np.isnan(zw), wl, zw)

    t = np.arange(0, LENGTH_M + STEP_M / 2, STEP_M)
    out = []
    for pr, pc in seg:
        ny, nx = gy[pr, pc], gx[pr, pc]
        norm = np.hypot(ny, nx)
        if norm < 1e-6:
            out.append([np.nan] * len(METRICS))
            continue
        ny, nx = ny / norm, nx / norm
        ys, xs = pr + t * ny, pc + t * nx
        inside = (ys >= 0) & (ys <= zw.shape[0] - 1) & (xs >= 0) & (xs <= zw.shape[1] - 1)
        h = ndi.map_coordinates(zf, [ys, xs], order=1, mode="nearest") - wl
        # stop where the profile runs into water again (narrow islets) or leaves the window
        wet = ndi.map_coordinates(ww.astype(np.float32), [ys, xs], order=0, mode="nearest") > 0.5
        stop = np.argmax(~inside | (wet & (t > 1.0))) if np.any(~inside | (wet & (t > 1.0))) else len(t)
        h = np.where(np.arange(len(t)) < stop, h, np.nan)
        at = lambda m: h[int(round(m / STEP_M))]  # noqa: E731
        n10 = int(round(10 / STEP_M))
        k1, k2 = int(round(1 / STEP_M)), int(round(2 / STEP_M))
        seg10 = h[: n10 + 1]
        step1 = np.nanmax(seg10[k1:] - seg10[:-k1]) if np.sum(~np.isnan(seg10)) > k1 else np.nan
        step2 = np.nanmax(seg10[k2:] - seg10[:-k2]) if np.sum(~np.isnan(seg10)) > k2 else np.nan
        h0, h5 = h[0], at(5)
        slope5 = float(np.degrees(np.arctan((h5 - h0) / 5.0))) if not np.isnan(h5) else np.nan
        dry = np.where(h >= WET_M)[0]
        wet30 = float(t[dry[0]]) if len(dry) else (LENGTH_M if np.sum(~np.isnan(h)) == len(t) else np.nan)
        out.append([at(2), h5, at(10), step1, step2, slope5, wet30])
    return np.array(out, float), seg + [r0, c0], dseg


def site_summary(m: np.ndarray) -> dict:
    """Best value per metric over the stretch (lowest = flattest)."""
    res = {k: float(np.nanmin(m[:, i])) if np.any(~np.isnan(m[:, i])) else np.nan for i, k in enumerate(METRICS)}
    return res
