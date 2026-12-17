"""ICON's triangular grids -> regular lat/lon fields.

Since 2026-12-01 opendata.dwd.de has all ICON models only on their native
icosahedral grid: one value per triangle cell, the cell centres in two
separate time-invariant files (CLAT, CLON, degrees). Every point of the
target grid takes the nearest cell - for ICON-D2 that is what the DWD's own
regular files were made with, and the 0.25 degree grid of the global model is
coarser than its cells. The index (KD tree on the unit sphere) is built once
per model and cached next to the other storage files.

ICON-EU and ICON-D2 go onto the grids of the DWD's former regular files.
"""

from __future__ import annotations

import logging
import os
import re
import urllib.error
from dataclasses import dataclass

import numpy as np
from scipy.spatial import cKDTree

from . import dwd, grib2
from .grib2 import Field

log = logging.getLogger("ytanwind")

EARTH_RADIUS_KM = 6371.0


@dataclass(frozen=True)
class Grid:
    """Native cells of a model and the regular grid they are put on."""
    cells: int
    lat0: float
    lon0: float
    res: float
    rows: int
    cols: int
    # farther from every cell centre than this = outside the model (NaN); None = covered everywhere
    max_km: float | None
    index_file: str


GRIDS = {
    # 721 x 1441: the last column repeats the first, so a block at the date line needs no wrap
    "gl": Grid(2_949_120, -90.0, -180.0, 0.25, 721, 1441, None, "icon-global-index.npy"),
    "eu": Grid(768_608, 29.5, -23.5, 0.0625, 657, 1377, 8.0, "icon-eu-index.npy"),
    # cells 2.2 km wide; the domain is a rotated rectangle that leaves ~15 % of the lat/lon box empty
    "d2": Grid(542_040, 43.18, -3.94, 0.02, 746, 1215, 2.5, "icon-d2-index.npy"),
}


def _unit_vectors(lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    la, lo = np.radians(lat.astype(np.float64)), np.radians(lon.astype(np.float64))
    return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], axis=-1)


def _fetch_coordinate(model: dwd.Model, var: str) -> np.ndarray:
    """CLAT/CLON of the newest run that has the file (it comes with every run, always the same)."""
    html = dwd.http_get(model.runs_folder(var), timeout=30).decode("utf-8", "replace")
    for run in sorted(re.findall(r'href="(\d{4}-\d\d-\d\dT\d\d(?:%3A|:)00/)"', html), reverse=True):
        try:
            return grib2.decode_unstructured(
                dwd.http_get(model.runs_folder(var) + run + "s/" + dwd.filename(0), timeout=120))
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise  # 404 = this run is still being uploaded
    raise grib2.Grib2Error(f"no {var} file for {model.lower} on the server")


def build_index(grid: Grid, lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    """(rows, cols) int32: for every point of the regular grid the nearest cell, -1 = outside the model."""
    if len(lat) != grid.cells or len(lon) != grid.cells:
        raise grib2.Grib2Error("ICON grid has %d cells, expected %d" % (len(lat), grid.cells))
    tree = cKDTree(_unit_vectors(lat, lon))
    glat = grid.lat0 + np.arange(grid.rows) * grid.res
    glon = grid.lon0 + np.arange(grid.cols) * grid.res
    dist, idx = tree.query(_unit_vectors(np.repeat(glat, grid.cols), np.tile(glon, grid.rows)), workers=-1)
    if grid.max_km is not None:
        idx = np.where(dist * EARTH_RADIUS_KM <= grid.max_km, idx, -1)
    return idx.reshape(grid.rows, grid.cols).astype(np.int32)


def load_index(storage: str, model: dwd.Model) -> np.ndarray:
    """The cached index, built from the DWD's CLAT/CLON files on first use."""
    grid = GRIDS[model.key]
    path = os.path.join(storage, grid.index_file)
    try:
        idx = np.load(path)
        if idx.shape == (grid.rows, grid.cols):
            return idx
    except (OSError, ValueError):
        pass
    log.info("building the regridding index of %s (one time)", model.lower)
    idx = build_index(grid, _fetch_coordinate(model, "clat"), _fetch_coordinate(model, "clon"))
    tmp = path + ".tmp.npy"
    np.save(tmp, idx)
    os.replace(tmp, path)
    return idx


def to_field(model: dwd.Model, values: np.ndarray, index: np.ndarray) -> Field:
    """Cell values -> Field on the model's regular grid (row 0 = south)."""
    grid = GRIDS[model.key]
    if len(values) != grid.cells:
        raise grib2.Grib2Error("%s field has %d cells, expected %d" % (model.lower, len(values), grid.cells))
    out = values[index].astype(np.float32)
    out[index < 0] = np.nan
    if model.key == "gl":
        out[:, -1] = out[:, 0]  # same point on the sphere: a tie in the nearest-cell search must not leave a seam
    return Field(out, grid.lat0, grid.lon0, grid.res, grid.res)
