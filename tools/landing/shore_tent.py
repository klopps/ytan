"""Room for a tent near a landing, from the 1 m elevation model.

A tent needs a piece of ground of about 3 x 3 m that is flat, dry and that one
can walk to from the landing with boat and gear. Per site (snapped to the
nearest shore cell like shore_profile.py):

  tent cells    land cells whose 3 x 3 m neighbourhood is all flat (slope of the
                smoothed DTM <= the threshold) and at least DRY_M above the water
                (no wet ground, no storm surge)
  walkable      land cells with a slope <= WALK_SLOPE_DEG; the way from the
                landing is the shortest 8-neighbour path over walkable cells
                (scipy's Dijkstra), so a cliff or a water channel between the
                landing and a flat spot counts as a detour or as no way at all

Measured for each threshold of TENT_SLOPES:
  dist_S   walking distance from the landing to the nearest tent cell (m;
           MAX_WALK_M + 1 when none can be reached within MAX_WALK_M)
  area_S   number of tent cells (m²) reachable within MAX_WALK_M
"""
from __future__ import annotations

import numpy as np
from scipy import ndimage as ndi
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra

import shore_profile as sp

TENT_SLOPES = (4, 6, 8, 10)  # degrees
WALK_SLOPE_DEG = 30.0
DRY_M = 0.5
MAX_WALK_M = 50.0
START_M = 10.0  # shore cells within this distance of the snapped cell are the landing (markers are approximate)
WINDOW = 70     # half window (m): MAX_WALK_M + START_M + margin

METRICS = [f"dist_{s}" for s in TENT_SLOPES] + [f"area_{s}" for s in TENT_SLOPES]


def slope_deg(z: np.ndarray) -> np.ndarray:
    """Slope of the DTM smoothed over ~1 m, degrees."""
    gy, gx = np.gradient(ndi.gaussian_filter(z, 1.0))
    return np.degrees(np.arctan(np.hypot(gx, gy)))


def walk_distances(walkable: np.ndarray, starts: np.ndarray) -> np.ndarray:
    """Shortest 8-neighbour path length from any start cell over walkable cells (inf = not reachable)."""
    H, W = walkable.shape
    idx = np.arange(H * W).reshape(H, W)
    rows, cols, wts = [], [], []
    for dr, dc, w in ((0, 1, 1.0), (1, 0, 1.0), (1, 1, np.sqrt(2)), (1, -1, np.sqrt(2))):
        a = walkable[max(-dr, 0):H - max(dr, 0), max(-dc, 0):W - max(dc, 0)]
        b = walkable[max(dr, 0):H - max(-dr, 0) or None, max(dc, 0):W - max(-dc, 0) or None]
        ia = idx[max(-dr, 0):H - max(dr, 0), max(-dc, 0):W - max(dc, 0)]
        ib = idx[max(dr, 0):H - max(-dr, 0) or None, max(dc, 0):W - max(-dc, 0) or None]
        ok = a & b
        rows.append(ia[ok])
        cols.append(ib[ok])
        wts.append(np.full(ok.sum(), w))
    g = coo_matrix((np.concatenate(wts), (np.concatenate(rows), np.concatenate(cols))), shape=(H * W, H * W)).tocsr()
    d = dijkstra(g, directed=False, indices=idx[starts[:, 0], starts[:, 1]], limit=MAX_WALK_M + 1, min_only=True)
    return d.reshape(H, W)


def tent_metrics(z: np.ndarray, water: np.ndarray, r: int, c: int) -> list[float] | None:
    """METRICS for the site at tile row/col (r, c), or None without a shore nearby."""
    H, W = z.shape
    r0, r1, c0, c1 = max(r - WINDOW, 0), min(r + WINDOW, H), max(c - WINDOW, 0), min(c + WINDOW, W)
    zw, ww = z[r0:r1, c0:c1], water[r0:r1, c0:c1]
    land = ~ww & ~np.isnan(zw)
    shore = land & ndi.binary_dilation(ww, structure=np.ones((3, 3), bool))
    pts = np.argwhere(shore)
    if not len(pts):
        return None
    d = np.sqrt(((pts - [r - r0, c - c0]) ** 2).sum(1))
    if d.min() > sp.SNAP_M:
        return None
    snap = pts[d.argmin()]
    starts = pts[np.sqrt(((pts - snap) ** 2).sum(1)) <= START_M]
    wl = sp._water_level(zw, ww, *snap)
    if np.isnan(wl):
        return None
    zf = np.where(land, zw, wl)
    slope = slope_deg(zf)
    walkable = land & (slope <= WALK_SLOPE_DEG)
    walkable[starts[:, 0], starts[:, 1]] = True
    dist = walk_distances(walkable, starts)
    dry = land & (zf - wl >= DRY_M)
    square = np.ones((3, 3), bool)
    dists, areas = [], []
    for s in TENT_SLOPES:
        tent = ndi.binary_erosion(dry & (slope <= s), structure=square)
        reach = tent & (dist <= MAX_WALK_M)
        dists.append(float(dist[reach].min()) if reach.any() else MAX_WALK_M + 1)
        areas.append(float(reach.sum()))
    return dists + areas
