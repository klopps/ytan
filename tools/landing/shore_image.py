"""Vegetation at the waterline from Lantmäteriet's colour-infrared orthophoto.

Reed and soft, overgrown banks are as flat as the best landings in the
elevation model; what tells them apart is green growth right at and in front
of the waterline. The CIR image has R = near infrared, G = red, B = green, so
NDVI = (R - G) / (R + G). It is tone-mapped (open water ~ -0.6, forest only
~0..0.3), so values are taken RELATIVE to the open water of the same image
(its 20th percentile) rather than as absolute thresholds.

Measured over the pixels within BAND_M of the shore stretch (the cells
shore_profile.py measured), split by the DTM's water mask:
  veg_water5    mean relative NDVI of water pixels 0-5 m from the shore (reed belt)
  veg_water15   same 5-15 m out
  green_water5  share of those 0-5 m water pixels that look like vegetation
  veg_land3     mean relative NDVI of land pixels 0-3 m from the shore (overgrown bank)
  veg_land10    same 3-10 m inland
  bright_land3  mean brightness of land 0-3 m (bare rock/gravel is bright)
"""
from __future__ import annotations

import io
import time
from pathlib import Path

import numpy as np
import requests
from PIL import Image
from scipy import ndimage as ndi

import landing_common as lc

WMS = "https://minkarta.lantmateriet.se/map/ortofoto"
RES = 0.5          # m per image pixel; averaged 2 x 2 to the DTM's 1 m grid
HALF = 40          # m, half size of the image around the stretch centre
GREEN_REL = 0.25   # relative NDVI above which a water pixel counts as vegetation
IR_DIR = lc.DATA / "ir"

METRICS = ["veg_water5", "veg_water15", "green_water5", "veg_land3", "veg_land10", "bright_land3"]


def fetch_ir(x0: int, y1: int) -> np.ndarray | None:
    """CIR image of the 2*HALF m square with upper left corner (x0, y1) in SWEREF99 TM, as float RGB at 1 m."""
    im = fetch_ir_raw(x0, y1)
    if im is None:
        return None
    k = int(round(1 / RES))
    return im.reshape(2 * HALF, k, 2 * HALF, k, 3).mean(axis=(1, 3))


def fetch_ir_raw(x0: int, y1: int) -> np.ndarray | None:
    """As fetch_ir(), at the image's own RES (0.5 m): pixel (i, j) covers the tile cell (r0 + i*RES, c0 + j*RES)."""
    IR_DIR.mkdir(parents=True, exist_ok=True)
    px = int(2 * HALF / RES)
    p = IR_DIR / f"h{x0}_{y1}.png"
    if not p.exists():
        url = (f"{WMS}?service=WMS&version=1.1.1&request=GetMap&layers=Ortofoto_IR&styles=&srs=EPSG:3006"
               f"&bbox={x0},{y1 - 2 * HALF},{x0 + 2 * HALF},{y1}&width={px}&height={px}&format=image/png")
        for _ in range(3):
            try:
                r = requests.get(url, headers=lc.UA, timeout=60)
                r.raise_for_status()
                Image.open(io.BytesIO(r.content)).verify()
                p.write_bytes(r.content)
                break
            except Exception:  # noqa: BLE001
                time.sleep(3)
        else:
            return None
    return np.asarray(Image.open(p).convert("RGB")).astype(np.float32)


CELL_R = 6  # m, radius around each shore cell for the per-cell image metrics


def cell_metrics(water: np.ndarray, cells: np.ndarray, minx: float, maxy: float) -> np.ndarray:
    """Image metrics per shore cell (tile rows/cols), each over the pixels within CELL_R m of the cell.

    Returns [n_cells, len(METRICS)] (NaN where the image is missing or too few pixels).
    """
    out = np.full((len(cells), len(METRICS)), np.nan)
    cr, cc = (int(v) for v in np.round(cells.mean(axis=0)))
    r0, c0 = cr - HALF, cc - HALF
    if r0 < 0 or c0 < 0 or r0 + 2 * HALF > water.shape[0] or c0 + 2 * HALF > water.shape[1]:
        return out
    im = fetch_ir(int(minx + c0), int(maxy - r0))
    if im is None:
        return out
    nir, red = im[..., 0], im[..., 1]
    ndvi = (nir - red) / np.maximum(nir + red, 1.0)
    bright = im.mean(axis=2)
    ww = water[r0:r0 + 2 * HALF, c0:c0 + 2 * HALF]
    land = ~ww
    d_land = ndi.distance_transform_edt(land)
    d_water = ndi.distance_transform_edt(ww)
    open_water = ww & (d_water > 20)
    pool = ndvi[open_water] if open_water.sum() > 50 else ndvi[ww]
    if pool.size <= 50:
        return out
    rel = ndvi - float(np.percentile(pool, 20))
    yy, xx = np.ogrid[-CELL_R:CELL_R + 1, -CELL_R:CELL_R + 1]
    disk = (yy ** 2 + xx ** 2 <= CELL_R ** 2).astype(np.float32)

    def local_mean(mask: np.ndarray, v: np.ndarray):
        n = ndi.convolve(mask.astype(np.float32), disk, mode="constant")
        s = ndi.convolve(np.where(mask, v, 0).astype(np.float32), disk, mode="constant")
        return np.where(n >= 5, s / np.maximum(n, 1), np.nan)

    w5 = ww & (d_water <= 5)
    w15 = ww & (d_water > 5) & (d_water <= 15)
    l3 = land & (d_land <= 3)
    l10 = land & (d_land > 3) & (d_land <= 10)
    maps = [local_mean(w5, rel), local_mean(w15, rel), local_mean(w5, (rel > GREEN_REL).astype(np.float32)),
            local_mean(l3, rel), local_mean(l10, rel), local_mean(l3, bright)]
    rc = cells - [r0, c0]
    ok = (rc[:, 0] >= 0) & (rc[:, 0] < 2 * HALF) & (rc[:, 1] >= 0) & (rc[:, 1] < 2 * HALF)
    for j, m in enumerate(maps):
        out[ok, j] = m[rc[ok, 0], rc[ok, 1]]
    return out


def metrics(water: np.ndarray, cells: np.ndarray, minx: float, maxy: float) -> list[float]:
    """Image metrics around the shore cells (tile rows/cols) of one stretch, as one value each."""
    nan = [np.nan] * len(METRICS)
    cr, cc = (int(v) for v in np.round(cells.mean(axis=0)))
    r0, c0 = cr - HALF, cc - HALF
    if r0 < 0 or c0 < 0 or r0 + 2 * HALF > water.shape[0] or c0 + 2 * HALF > water.shape[1]:
        return nan
    im = fetch_ir(int(minx + c0), int(maxy - r0))
    if im is None:
        return nan
    nir, red = im[..., 0], im[..., 1]
    ndvi = (nir - red) / np.maximum(nir + red, 1.0)
    bright = im.mean(axis=2)
    ww = water[r0:r0 + 2 * HALF, c0:c0 + 2 * HALF]
    land = ~ww
    d_land = ndi.distance_transform_edt(land)     # land pixel -> distance to water
    d_water = ndi.distance_transform_edt(ww)      # water pixel -> distance to land
    near = np.zeros_like(ww)
    for r, c in cells - [r0, c0]:
        near[max(r - 15, 0):r + 16, max(c - 15, 0):c + 16] = True
    open_water = ww & (d_water > 20)
    base = float(np.percentile(ndvi[open_water], 20)) if open_water.sum() > 50 else float(np.percentile(ndvi[ww], 20)) if ww.sum() > 50 else np.nan
    rel = ndvi - base

    def mean(mask: np.ndarray, v: np.ndarray) -> float:
        return float(v[mask].mean()) if mask.sum() >= 5 else np.nan

    w5 = near & ww & (d_water <= 5)
    w15 = near & ww & (d_water > 5) & (d_water <= 15)
    l3 = near & land & (d_land <= 3)
    l10 = near & land & (d_land > 3) & (d_land <= 10)
    return [mean(w5, rel), mean(w15, rel), float((rel[w5] > GREEN_REL).mean()) if w5.sum() >= 5 else np.nan,
            mean(l3, rel), mean(l10, rel), mean(l3, bright)]
