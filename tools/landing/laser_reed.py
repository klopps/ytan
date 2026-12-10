"""Reed rule from Lantmäteriet's Laserdata Skog (airborne laser point cloud, free, CC BY 4.0).

Why laser: the reed belt is LAND in the elevation model (flat, at water level), and
in the spring orthophotos dead reed looks like rock or water - neither the IR image
(veg_land3) nor texture/colour separated it on the test set (2026-11-30, 33 reed
sites marked by the user with their width). The laser point cloud has returns from
the standing reed above the ground.

Per shore cell, a profile from the cell landward along the shore normal:
  low zone  samples whose ground (DTM) is below the water level + LOW_M, or water,
            from the waterline until the ground rises (gaps <= GAP_M allowed)
  reed_m    samples of the low zone where the reed density (share of reed cells in
            a 5 x 5 m neighbourhood) is >= DENSITY; a reed cell = a 1 m cell with
            at least one non-ground, non-water return 0.3..3.5 m above its base
            (DTM on land, the water level on water) and a low base
The value of a cell is the median over the cells within WINDOW_M along the shore
(the test used three parallel profiles 10 m apart). A cell is reed when its value
>= rules["reed_laser_m"]. Measured on the test set (laser_reed3.py study,
2026-11-30) at 10 m: reed belts > 10 m wide 59 % caught (those without a width
80 %), 5-10 m 33 %, <= 4 m 17 %; false alarms "++" 3 %, "+-" 7 %, other "--" 8 %.
The estimated value correlates with the user's widths at r = 0.66.

The point cloud is read with HTTP range requests from the COPC files (STAC
collection dsm-skoglig-copc, same login as the elevation model), or from a local
copy in DATA/laser when there is one. ReedField reads per DTM tile only the 250 m
blocks the profiles need and caches the vegetation raster (VEG_DIR) - reading per
candidate took ~25 min per tile (2026-11-30). Tiles are 2.5 x 2.5 km,
scanned 2018-2023 between autumn and spring; where several scans overlap the newest
is used. No laser data = no reed verdict (the candidate stays).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import requests
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).resolve().parent))
import landing_common as lc  # noqa: E402

COLLECTION = "dsm-skoglig-copc"
LOW_M = 1.0        # low zone: ground below the water level + this
GAP_M = 3          # the low zone may be interrupted for this many metres
DENSITY = 0.1      # share of reed cells in 5 x 5 m for a profile sample to count as reed
VEG_MIN_M, VEG_MAX_M = 0.3, 3.5
PROFILE_M = 120    # longest profile (beyond it the belt is wider than any rule needs)
WINDOW_M = 10.0    # median over the shore cells within this
IGNORED_CLASSES = (2, 7, 9, 18)   # ground, low noise, water, high noise
INDEX_FILE = lc.DATA / "laser" / "index.json"
HTTP_THREADS = 8

_patched = [False]


def _patch_laspy_auth() -> None:
    """laspy's COPC reader opens its own HTTP sessions per worker thread - give them the login."""
    if _patched[0]:
        return
    import laspy.copc as lcp
    orig = lcp.requests_retry_session

    def session(*a, **k):
        s = orig(*a, **k)
        s.auth = lc._auth()
        s.headers.update(lc.UA)
        return s

    lcp.requests_retry_session = session
    _patched[0] = True


class LaserTiles:
    """Index of the laser tiles (id -> href, TM bbox, scan date), filled per area from STAC."""

    def __init__(self) -> None:
        INDEX_FILE.parent.mkdir(parents=True, exist_ok=True)
        self.index = json.loads(INDEX_FILE.read_text()) if INDEX_FILE.exists() else {"areas": [], "tiles": {}}

    def ensure_area(self, bbox_tm) -> None:
        """Loads the tiles intersecting a TM box (e.g. a DTM tile) once."""
        key = [int(v) for v in bbox_tm]
        if key in self.index["areas"]:
            return
        x0, y0, x1, y1 = bbox_tm
        lng0, lat0 = lc.TO_LL.transform(x0, y0)
        lng1, lat1 = lc.TO_LL.transform(x1, y1)
        lng2, lat2 = lc.TO_LL.transform(x0, y1)
        lng3, lat3 = lc.TO_LL.transform(x1, y0)
        bb = f"{min(lng0, lng2)},{min(lat0, lat3)},{max(lng1, lng3)},{max(lat1, lat2)}"
        url, params = f"{lc.STAC}/collections/{COLLECTION}/items", {"bbox": bb, "limit": 100}
        while url:
            r = requests.get(url, params=params, headers=lc.UA, timeout=60)
            r.raise_for_status()
            j = r.json()
            for f in j["features"]:
                a = f["assets"]["data"]
                b = a.get("proj:bbox") or f["properties"].get("proj:bbox")
                if b:
                    self.index["tiles"][f["id"]] = {"href": a["href"], "bbox": b[:4] if len(b) == 4 else [b[0], b[1], b[3], b[4]],
                                                    "date": f["properties"]["datetime"][:10]}
            url = next((l["href"] for l in j.get("links", []) if l.get("rel") == "next"), None)
            params = None
        self.index["areas"].append(key)
        tmp = INDEX_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.index))
        tmp.replace(INDEX_FILE)

    def covering(self, box) -> list[dict]:
        """Tiles intersecting a TM box, newest scan first."""
        x0, y0, x1, y1 = box
        hits = [t for t in self.index["tiles"].values()
                if t["bbox"][0] < x1 and t["bbox"][2] > x0 and t["bbox"][1] < y1 and t["bbox"][3] > y0]
        return sorted(hits, key=lambda t: t["date"], reverse=True)


BLOCK_M = 250          # the vegetation raster is read and cached in blocks of this size
NO_DATA = 255          # vegetation raster value: no laser tile covers the cell
CACHE_VERSION = 2      # bump when the vegetation/ground rasters are computed differently (2: + ground)
# Phantom land (user finding 2026-12-01, 57.46885, 16.71979: a candidate on a 15 m² rock with
# 6.7 m of water to the island): the DTM interpolates where the laser has no ground return,
# i.e. over water, and joins rocks to islands by flat "land" 0-0.2 m above the water. Low DTM
# land (< water level + PHANTOM_M) without a laser ground point within SUPPORT_M that is
# connected to the water counts as water (phantom_land()).
PHANTOM_M = 1.0
SUPPORT_M = 2          # ground support radius (cells); ~0.5-1 ground points per m², so 5 x 5 m never empty on land
VEG_DIR = lc.DATA / "laser" / "veg"


def _open_reader(t: dict):
    """CopcReader of a laser tile: the local copy in DATA/laser if there is one, else HTTP ranges."""
    import laspy
    name = t["href"].rsplit("/", 1)[-1]           # y23b031-65800_4475_25.copc.laz
    for local in (lc.DATA / "laser" / name, lc.DATA / "laser" / name[1:]):   # copies saved by id, without the "y"
        if local.exists():
            return laspy.CopcReader.open(str(local))
    _patch_laspy_auth()
    return laspy.CopcReader(laspy.copc.HttpRangeStream(t["href"]), http_num_threads=HTTP_THREADS)


class ReedField:
    """Reed lengths for the shore cells of ONE DTM tile.

    The vegetation raster (returns 0.3..3.5 m above the base per 1 m cell, uint8, NO_DATA
    without laser) covers the DTM tile and is read only in the BLOCK_M blocks a profile
    needs; the blocks read are kept in VEG_DIR/{tile}.npz, so a rescan (other thresholds)
    reads only what is still missing. The water level is the level of the NEAREST water
    body (lakes of one tile lie at different heights)."""

    def __init__(self, tid: str, z: np.ndarray, water: np.ndarray, minx: float, maxy: float,
                 tiles: LaserTiles, workers: int = 4) -> None:
        self.tid, self.z, self.water, self.minx, self.maxy = tid, z, water, minx, maxy
        self.tiles, self.workers = tiles, workers
        shape = z.shape
        if water.any():
            dist, (iy, ix) = ndi.distance_transform_edt(~water, return_indices=True)
            self.wl = z[iy, ix].astype(np.float32)
            del iy, ix
            self.ds = ndi.gaussian_filter(dist.astype(np.float32), 2.0)
            del dist
        else:
            self.wl = np.full(shape, np.nan, np.float32)
            self.ds = np.zeros(shape, np.float32)
        self.low = water | (np.isfinite(z) & (z < self.wl + LOW_M))
        self.nb = (-(-shape[0] // BLOCK_M), -(-shape[1] // BLOCK_M))
        self.file = VEG_DIR / f"{tid}.npz"
        self.veg, self.done = np.zeros(shape, np.uint8), np.zeros(self.nb, bool)
        self.ground = np.zeros(shape, np.uint8)     # laser ground points (class 2) per cell, capped at 254
        if self.file.exists():
            with np.load(self.file) as d:     # closed again - Windows refuses to replace an open file
                if int(d["version"]) == CACHE_VERSION and d["veg"].shape == shape:
                    self.veg, self.done, self.ground = d["veg"], d["done"], d["ground"]
        self.dens = None

    def _samples(self, cells: np.ndarray):
        t = np.arange(PROFILE_M)
        h, w = self.ds.shape
        r, c = cells[:, 0], cells[:, 1]
        # shore normal = gradient of the smoothed distance to water (central differences, as np.gradient)
        rp, rm = np.minimum(r + 1, h - 1), np.maximum(r - 1, 0)
        cp, cm = np.minimum(c + 1, w - 1), np.maximum(c - 1, 0)
        ny = (self.ds[rp, c] - self.ds[rm, c]) / np.maximum(rp - rm, 1)
        nx = (self.ds[r, cp] - self.ds[r, cm]) / np.maximum(cp - cm, 1)
        norm = np.maximum(np.hypot(ny, nx), 1e-9)
        ny, nx = ny / norm, nx / norm
        ys =np.clip(np.round(cells[:, 0, None] + t[None, :] * ny[:, None]).astype(int), 0, self.z.shape[0] - 1)
        xs = np.clip(np.round(cells[:, 1, None] + t[None, :] * nx[:, None]).astype(int), 0, self.z.shape[1] - 1)
        return ys, xs

    @staticmethod
    def _low_lengths(lowp: np.ndarray) -> np.ndarray:
        """Low zone per profile: up to the last low sample before more than GAP_M non-low ones in a row."""
        n = lowp.shape[1]
        run = np.lib.stride_tricks.sliding_window_view(~lowp, GAP_M + 1, axis=1).all(2)
        brk = np.where(run.any(1), run.argmax(1) + GAP_M, n)
        t = np.arange(n)
        return np.where(lowp & (t[None, :] < brk[:, None]), t + 1, 0).max(1)

    def _block_box(self, br: int, bc: int):
        """TM box (x0, y0, x1, y1) of a block."""
        r0, c0 = br * BLOCK_M, bc * BLOCK_M
        r1, c1 = min(r0 + BLOCK_M, self.z.shape[0]), min(c0 + BLOCK_M, self.z.shape[1])
        return self.minx + c0, self.maxy - r1, self.minx + c1, self.maxy - r0

    def _read_tile(self, i: int, cover: list, todo: list) -> None:
        """Vegetation counts from laser tile cover[i] into the todo blocks, for the cells whose
        newest covering scan it is (the tiles are sorted newest first). ONE query over the
        blocks it touches - a query per 250 m block cost ~2 s over HTTP, a whole tile ~18 s."""
        import laspy
        t = cover[i]
        b = t["bbox"]
        mine = []
        for br, bc in todo:
            x0, y0, x1, y1 = self._block_box(br, bc)
            if x0 < b[2] and x1 > b[0] and y0 < b[3] and y1 > b[1]:
                mine.append((br, bc))
        if not mine:
            return
        boxes = np.array([self._block_box(*k) for k in mine])
        qx0, qy0 = max(boxes[:, 0].min(), b[0]), max(boxes[:, 1].min(), b[1])
        qx1, qy1 = min(boxes[:, 2].max(), b[2]), min(boxes[:, 3].max(), b[3])
        with _open_reader(t) as rd:
            p = rd.query(laspy.Bounds(mins=np.array([qx0, qy0]), maxs=np.array([qx1, qy1])))
        x, y = np.asarray(p.x), np.asarray(p.y)
        # cells inside this tile and not covered by a newer one
        k = (x >= b[0]) & (x < b[2]) & (y >= b[1]) & (y < b[3])
        for n in cover[:i]:
            nb = n["bbox"]
            k &= ~((x >= nb[0]) & (x < nb[2]) & (y >= nb[1]) & (y < nb[3]))
        cc, rr = (x[k] - self.minx).astype(np.int64), (self.maxy - y[k]).astype(np.int64)
        pz, cls = np.asarray(p.z)[k], np.asarray(p.classification)[k]
        del p, x, y
        h, w = self.z.shape
        k = (cc >= 0) & (rr >= 0) & (cc < w) & (rr < h)
        cc, rr, pz, cls = cc[k], rr[k], pz[k], cls[k]
        want = np.zeros(self.nb, bool)
        want[tuple(np.array(mine).T)] = True
        k = want[rr // BLOCK_M, cc // BLOCK_M]
        cc, rr, pz, cls = cc[k], rr[k], pz[k], cls[k]
        g = cls == 2
        cells, counts = np.unique(rr[g] * w + cc[g], return_counts=True)
        self.ground.flat[cells] = np.minimum(counts, 254).astype(np.uint8)
        k = ~np.isin(cls, IGNORED_CLASSES)
        cc, rr, pz = cc[k], rr[k], pz[k]
        zc = self.z[rr, cc]
        base = np.where(self.water[rr, cc] | ~np.isfinite(zc), self.wl[rr, cc], zc)
        hv = pz - base
        k = (hv >= VEG_MIN_M) & (hv <= VEG_MAX_M)
        cells, counts = np.unique(rr[k] * w + cc[k], return_counts=True)
        # each cell belongs to exactly one tile, so the threads never write the same cell
        self.veg.flat[cells] = np.minimum(counts, NO_DATA - 1).astype(np.uint8)

    def _ensure_blocks(self, blocks: set) -> None:
        todo = sorted(b for b in blocks if not self.done[b])
        if not todo:
            return
        boxes = np.array([self._block_box(*k) for k in todo])
        cover = self.tiles.covering((boxes[:, 0].min(), boxes[:, 1].min(), boxes[:, 2].max(), boxes[:, 3].max()))
        for br, bc in todo:              # NO_DATA where no laser tile covers the cell, else 0 until counted
            r0, c0 = br * BLOCK_M, bc * BLOCK_M
            x0, y0, x1, y1 = self._block_box(br, bc)
            cx = x0 + 0.5 + np.arange(int(x1 - x0))
            cy = y1 - 0.5 - np.arange(int(y1 - y0))
            covered = np.zeros((len(cy), len(cx)), bool)
            for t in cover:
                tb = t["bbox"]
                covered |= ((cy >= tb[1]) & (cy < tb[3]))[:, None] & ((cx >= tb[0]) & (cx < tb[2]))[None, :]
            self.veg[r0:r0 + len(cy), c0:c0 + len(cx)] = np.where(covered, 0, NO_DATA)
            self.ground[r0:r0 + len(cy), c0:c0 + len(cx)] = 0
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(self.workers) as ex:
            list(ex.map(lambda i: self._read_tile(i, cover, todo), range(len(cover))))
        for k in todo:
            self.done[k] = True
        VEG_DIR.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_name(self.file.stem + ".tmp.npz")
        np.savez_compressed(tmp, veg=self.veg, done=self.done, ground=self.ground, version=CACHE_VERSION)
        tmp.replace(self.file)
        self.dens = None

    def phantom_land(self) -> np.ndarray:
        """Cells the DTM shows as land that are water (see PHANTOM_M): low land without a
        laser ground point within SUPPORT_M (or without laser coverage), connected to the
        water. Reads (and caches) the blocks of all low land."""
        shape = self.z.shape
        if not self.water.any():
            return np.zeros(shape, bool)
        low = ~self.water & np.isfinite(self.z) & (self.z < self.wl + PHANTOM_M)
        if not low.any():
            return np.zeros(shape, bool)
        rr, cc = np.nonzero(low)
        self._ensure_blocks(set(zip((rr // BLOCK_M).tolist(), (cc // BLOCK_M).tolist())))
        size = 2 * SUPPORT_M + 1
        support = ndi.maximum_filter(self.ground, size=size) > 0
        # no laser coverage = no support either: the DTM's open sea beyond the survey is not
        # always flattened, and a reach limit made a false shore in the middle of it
        cand = low & ~support
        # only phantom land that is connected to the water (not a dry hollow in a forest)
        lab, _ = ndi.label(cand | self.water, structure=np.ones((3, 3), bool))
        wet = np.zeros(lab.max() + 1, bool)
        wet[np.unique(lab[self.water])] = True
        wet[0] = False
        return cand & wet[lab]

    def lengths(self, cells: np.ndarray, threshold: float) -> np.ndarray:
        """Reed length (m, median over the given cells within WINDOW_M) per shore cell; NaN where
        the cell has no laser data. Cells whose low zone (DTM only) is shorter than the
        threshold count 0 without reading the point cloud."""
        reed = np.zeros(len(cells), np.float32)
        if not len(cells) or not self.water.any():
            return reed
        ys, xs = self._samples(cells)
        low = self._low_lengths(self.low[ys, xs])
        need = np.where(low >= threshold)[0]
        if len(need):
            t = np.arange(PROFILE_M)
            inz = t[None, :] < low[need, None]
            py, px = ys[need][inz], xs[need][inz]
            blocks = set()
            for dy in (-2, 2):          # the 5 x 5 density filter reaches 2 cells
                for dx in (-2, 2):
                    by = np.clip(py + dy, 0, self.z.shape[0] - 1) // BLOCK_M
                    bx = np.clip(px + dx, 0, self.z.shape[1] - 1) // BLOCK_M
                    blocks.update(zip(by.tolist(), bx.tolist()))
            self._ensure_blocks(blocks)
            if self.dens is None:
                self.dens = ndi.uniform_filter(((self.veg > 0) & (self.veg != NO_DATA) & self.low)
                                               .astype(np.float32), 5)
            reedp = self.dens[ys[need], xs[need]] >= DENSITY
            reed[need] = (reedp & inz).sum(1)
            nodata = self.veg[cells[need, 0], cells[need, 1]] == NO_DATA
            reed[need[nodata]] = np.nan
        from scipy.spatial import cKDTree
        tree = cKDTree(cells)
        out = np.full(len(cells), np.nan, np.float32)
        for i, nb in enumerate(tree.query_ball_point(cells, WINDOW_M)):
            v = reed[nb]
            v = v[np.isfinite(v)]
            if len(v) and np.isfinite(reed[i]):
                out[i] = np.median(v)
        return out
