"""Shared pieces of the landing/campsite search tools: settings from .env, the
Swedish 1 m elevation model (Lantmäteriet Markhöjdmodell, STAC + download
cache) and the water mask.

The DTM tiles are 5 x 10 km, 1 m, float32 COGs in SWEREF99 TM (EPSG:3006),
nodata -9999. Water is a flattened surface in them: an exactly constant 3 x 3
neighbourhood in a connected area of at least 1500 m² (or nodata).
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path

import numpy as np
import requests
import tifffile
from pyproj import Transformer
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parents[2]
STAC = "https://api.lantmateriet.se/stac-hojd/v1"
UA = {"User-Agent": "ytan-landing"}
TO_TM = Transformer.from_crs("EPSG:4326", "EPSG:3006", always_xy=True)
TO_LL = Transformer.from_crs("EPSG:3006", "EPSG:4326", always_xy=True)


def env_value(name: str) -> str | None:
    """An environment variable, else the value of NAME=... in the repo's .env."""
    if os.environ.get(name):
        return os.environ[name]
    env = ROOT / ".env"
    if env.exists():
        for line in env.read_text(encoding="utf-8").splitlines():
            m = re.match(rf"^{re.escape(name)}=(.*)$", line.strip())
            if m:
                v = m.group(1).strip().strip('"').strip("'")
                return v or None
    return None


DATA = Path(env_value("LANDING_DATA_DIR") or ROOT / "storage" / "landing")
DEM_DIR = DATA / "dem"


# Building extracts of extract_buildings.py: OSM, and Lantmäteriet Topografi 50
# (CC0, has the small houses in the countryside that OSM often lacks - one
# example shore had its nearest OSM building 1022 m away, Topografi 50 one at 53 m).
BUILDING_FILES = ("buildings-sweden.npz", "buildings-t50.npz")


def building_points(min_area_m2: float = 20.0) -> tuple[np.ndarray, np.ndarray]:
    """(xy TM float64, kind) of every building of all extracts present; footprints
    under min_area_m2 (sheds, boat houses) left out, points (area 0) kept."""
    xy, kind = [], []
    for name in BUILDING_FILES:
        f = DATA / name
        if not f.exists():
            continue
        b = np.load(f)
        keep = (b["area"] == 0) | (b["area"] >= min_area_m2)
        xy.append(np.column_stack([b["x"], b["y"]]).astype(np.float64)[keep])
        kind.append(b["kind"][keep])
    if not xy:
        raise SystemExit(f"no building extract in {DATA} - run extract_buildings.py")
    return np.concatenate(xy), np.concatenate(kind)


def _auth() -> tuple[str, str]:
    user, password = env_value("LANTMATERIET_USER"), env_value("LANTMATERIET_PASSWORD")
    if not user or not password:
        raise SystemExit("LANTMATERIET_USER/LANTMATERIET_PASSWORD missing in .env")
    return user, password


class DemTiles:
    """Finds and caches DTM tiles (index of tile id -> href/bbox in DEM_DIR/index.json)."""

    def __init__(self) -> None:
        DEM_DIR.mkdir(parents=True, exist_ok=True)
        self.index_file = DEM_DIR / "index.json"
        self.index = json.loads(self.index_file.read_text()) if self.index_file.exists() else {}

    def _lookup(self, x: float, y: float):
        for tid, t in self.index.items():
            b = t["bbox"]
            if b[0] <= x < b[2] and b[1] <= y < b[3]:
                return tid, t["href"], tuple(b)
        return None

    def tile_for(self, lat: float, lng: float):
        """(tile id, href, (minx, miny, maxx, maxy)) of the tile containing the point, or None."""
        x, y = TO_TM.transform(lng, lat)
        hit = self._lookup(x, y)
        if hit:
            return hit
        d = 0.0005
        r = requests.get(f"{STAC}/collections/dtm-cog/items",
                         params={"bbox": f"{lng - d},{lat - d},{lng + d},{lat + d}", "limit": 10},
                         headers=UA, timeout=60)
        r.raise_for_status()
        for f in r.json()["features"]:
            a = f["assets"]["data"]
            self.index[f["id"]] = {"href": a["href"], "bbox": a["proj:bbox"]}
        self.index_file.write_text(json.dumps(self.index))
        return self._lookup(x, y)

    def load(self, tid: str, href: str) -> np.ndarray:
        """Elevations in metres (NaN = nodata); downloads the tile once."""
        p = DEM_DIR / f"{tid}.tif"
        if not p.exists():
            auth = _auth()
            for attempt in range(3):
                try:
                    r = requests.get(href, auth=auth, headers=UA, timeout=300)
                    r.raise_for_status()
                    tmp = p.with_suffix(".tmp")
                    tmp.write_bytes(r.content)
                    tmp.replace(p)
                    break
                except Exception as e:  # noqa: BLE001
                    print("download retry", tid, e, file=sys.stderr)
                    time.sleep(5)
            else:
                raise RuntimeError(f"tile {tid} could not be downloaded")
        with tifffile.TiffFile(p) as tf:
            page = tf.pages[0]
            arr = page.asarray().astype(np.float32)
            nod = page.tags.get("GDAL_NODATA")
            if nod is not None:
                arr[arr == float(nod.value)] = np.nan
        return arr


def water_mask(z: np.ndarray) -> np.ndarray:
    """Nodata or flattened water surface (exactly constant 3x3 neighbourhood, component >= 1500 m²)."""
    water = np.isnan(z)
    zf = np.where(water, -9999, z)
    const = (ndi.maximum_filter(zf, 3) - ndi.minimum_filter(zf, 3)) == 0
    lab, n = ndi.label(const)
    if n:
        sizes = np.bincount(lab.ravel())
        big = sizes >= 1500
        big[0] = False
        water |= big[lab]
    return water
