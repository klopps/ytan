"""Every OpenStreetMap building of a country as centre point + footprint area,
for "houses near a landing / tent spot" (shore_houses.py).

Reads the Geofabrik extract of the water index (.env WATER_PBF_DIR, default
storage/water/pbf) and writes {LANDING_DATA_DIR}/buildings-COUNTRY.npz:
x, y (SWEREF99 TM, m), area (m², 0 for building nodes), kind (0 = other,
1 = house/residential/cabin/... = someone may live there).

Usage: tools/landing/.venv/Scripts/python tools/landing/extract_buildings.py [sweden]
       tools/landing/.venv/Scripts/python tools/landing/extract_buildings.py topografi50

topografi50: Lantmäteriet "Topografi 50 Nedladdning, vektor" (open data, CC0),
theme byggnadsverk - byggnadsverk_sverige.zip ordered in Geotorget (the download
link only works in the signed-in browser) and put into
{LANDING_DATA_DIR}/topografi50/. Writes buildings-t50.npz in the same format:
the building points (1.5 million, mostly "Byggnad, storleksklass 1" - the small
houses OSM often lacks) with area 0, and every vertex of the footprints in
towns (layer byggnad) with the footprint's area, so a large building counts
from its walls, not its centre. Not buildings someone lives or watches from
(wind shelters, wind turbines, towers, lighthouses, rest huts, ...) are left out.
The full Byggnad product of Lantmäteriet is not used: its order needs a reason
and a personal identity number.
"""
from __future__ import annotations

import os
import sqlite3
import struct
import sys
import time
import zipfile
from pathlib import Path

import numpy as np
import osmium
from pyproj import Transformer

sys.path.insert(0, str(Path(__file__).resolve().parent))
from landing_common import DATA, ROOT, env_value  # noqa: E402

TO_TM = Transformer.from_crs("EPSG:4326", "EPSG:3006", always_xy=True)
HOMES = {"house", "residential", "detached", "cabin", "semidetached_house", "terrace", "apartments", "farm", "hut", "bungalow", "static_caravan"}


def main(country: str) -> None:
    pbf = Path(env_value("WATER_PBF_DIR") or ROOT / "storage" / "water" / "pbf") / f"{country}-latest.osm.pbf"
    lng, lat, area, kind = [], [], [], []
    t0 = time.time()
    fp = osmium.FileProcessor(str(pbf)).with_locations().with_filter(osmium.filter.KeyFilter("building"))
    for o in fp:
        b = o.tags.get("building")
        k = 1 if b in HOMES else 0
        if o.is_node():
            lng.append(o.location.lon)
            lat.append(o.location.lat)
            area.append(0.0)
            kind.append(k)
        elif o.is_way() and len(o.nodes) >= 4:
            try:
                xs = np.array([n.lon for n in o.nodes])
                ys = np.array([n.lat for n in o.nodes])
            except osmium.InvalidLocationError:
                continue
            x, y = TO_TM.transform(xs, ys)
            a = 0.5 * abs(np.dot(x[:-1], y[1:]) - np.dot(x[1:], y[:-1]))
            lng.append(float(xs[:-1].mean()))
            lat.append(float(ys[:-1].mean()))
            area.append(float(a))
            kind.append(k)
        if len(lng) % 500000 == 0 and lng:
            print(f"{len(lng)} buildings, {time.time() - t0:.0f}s", flush=True)
    x, y = TO_TM.transform(np.array(lng), np.array(lat))
    DATA.mkdir(parents=True, exist_ok=True)
    out = DATA / f"buildings-{country}.npz"
    tmp = out.with_suffix(".tmp.npz")
    np.savez(tmp, x=x.astype(np.float32), y=y.astype(np.float32), area=np.array(area, np.float32), kind=np.array(kind, np.uint8))
    os.replace(tmp, out)
    print(f"{len(x)} buildings ({int(np.sum(kind))} homes) -> {out}, {time.time() - t0:.0f}s")


T50_SKIP = {"Vindkraftverk", "Vindskydd", "Torn", "Väderkvarn", "Klockstapel", "Skyddsvärn", "Fyrbyggnad",
            "Raststuga", "Kåta"}
T50_HOMES = {"Byggnad, storleksklass 1", "Herrgård", "Slott", "Enslig stuga i fjällen", "Bostad"}


def _wkb(blob: bytes) -> bytes:
    """The WKB part of a GeoPackage geometry blob (header 'GP', version, flags, srs id, envelope)."""
    if blob[:2] != b"GP":
        raise ValueError("not a GeoPackage geometry")
    env = (blob[3] >> 1) & 7
    return blob[8 + (0, 32, 48, 48, 64)[env]:]


def _rings(wkb: bytes) -> list[np.ndarray]:
    """Rings (n x 2) of a WKB Polygon / MultiPolygon (2D)."""
    out: list[np.ndarray] = []

    def polygon(off: int) -> int:
        bo = "<" if wkb[off] == 1 else ">"
        typ, = struct.unpack_from(bo + "I", wkb, off + 1)
        if typ % 1000 != 3:
            raise ValueError(f"WKB type {typ}, expected Polygon")
        n, = struct.unpack_from(bo + "I", wkb, off + 5)
        off += 9
        for _ in range(n):
            k, = struct.unpack_from(bo + "I", wkb, off)
            out.append(np.frombuffer(wkb, np.dtype(bo + "f8"), 2 * k, off + 4).reshape(k, 2))
            off += 4 + 16 * k
        return off

    bo = "<" if wkb[0] == 1 else ">"
    typ, = struct.unpack_from(bo + "I", wkb, 1)
    if typ % 1000 == 3:
        polygon(0)
    elif typ % 1000 == 6:
        n, = struct.unpack_from(bo + "I", wkb, 5)
        off = 9
        for _ in range(n):
            off = polygon(off)
    else:
        raise ValueError(f"WKB type {typ}, expected (Multi)Polygon")
    return out


def topografi50() -> None:
    src = DATA / "topografi50"
    gpkg = src / "byggnadsverk_sverige.gpkg"
    if not gpkg.exists():
        zipped = src / "byggnadsverk_sverige.zip"
        if not zipped.exists():
            raise SystemExit(f"{zipped} missing - order Topografi 50 (byggnadsverk) in Geotorget and put it there")
        zipfile.ZipFile(zipped).extract(gpkg.name, src)
    t0 = time.time()
    db = sqlite3.connect(gpkg)
    xs, ys, area, kind = [], [], [], []
    skipped = 0
    for blob, typ in db.execute("SELECT geom, objekttyp FROM byggnadspunkt"):
        if typ in T50_SKIP:
            skipped += 1
            continue
        wkb = _wkb(blob)
        bo = "<" if wkb[0] == 1 else ">"
        x, y = struct.unpack_from(bo + "dd", wkb, 5)
        xs.append(x)
        ys.append(y)
        area.append(0.0)
        kind.append(1 if typ in T50_HOMES else 0)
    points = len(xs)
    footprints = 0
    for blob, typ in db.execute("SELECT geom, objekttyp FROM byggnad"):
        rings = _rings(_wkb(blob))
        if not rings:
            continue
        a = 0.0
        for i, r in enumerate(rings):
            ra = 0.5 * abs(np.dot(r[:-1, 0], r[1:, 1]) - np.dot(r[1:, 0], r[:-1, 1]))
            a += ra if i == 0 else -ra    # holes of a single polygon; good enough for a size threshold
        v = np.concatenate([r[:-1] for r in rings])
        xs.extend(v[:, 0].tolist())
        ys.extend(v[:, 1].tolist())
        area.extend([max(a, 0.0)] * len(v))
        kind.extend([1 if typ in T50_HOMES else 0] * len(v))
        footprints += 1
    out = DATA / "buildings-t50.npz"
    tmp = out.with_suffix(".tmp.npz")
    np.savez(tmp, x=np.array(xs, np.float32), y=np.array(ys, np.float32), area=np.array(area, np.float32),
             kind=np.array(kind, np.uint8))
    os.replace(tmp, out)
    print(f"{points} building points ({skipped} skipped), {footprints} footprints = {len(xs) - points} vertices "
          f"-> {out}, {time.time() - t0:.0f}s")


if __name__ == "__main__":
    arg = sys.argv[1] if len(sys.argv) > 1 else "sweden"
    topografi50() if arg == "topografi50" else main(arg)
