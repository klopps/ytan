"""One wind run: newest complete ICON runs -> blocks -> manifest.

storage/wind/
  manifest.json            what the client loads first (atomically replaced)
  status.json              last run, last processing, size (shown on /admin/radar)
  .lock
  runs/{runId}/            runId = publication time, YYYYmmddHHMM
    L0/{hhh}.bin.gz        hhh = index into manifest "hours"
    L1/{hhh}/{bx}_{by}.bin.gz
    L2/{hhh}/{bx}_{by}.bin.gz
A finished run is published by renaming runs/{runId}.tmp; an older run stays
for RETAIN_MINUTES after being replaced, so a client holding the previous
manifest can still load its blocks.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import numpy as np

from . import arome, blocks, dwd, grib2, icon_grid, meps
from .settings import WindSettings
from ytanjob import directory_size, write_json_atomic  # tools/ytanjob.py (path set in __init__.py)

log = logging.getLogger("ytanwind")

RETAIN_MINUTES = 30
VAR_UV = ("u_10m", "v_10m")
VAR_GUST = "vmax_10m"
# coverage of the models, (south, west, north, east); ICON-D2's is its valid area less the edge
EU_AREA = (29.5, -23.5, 70.5, 62.5)
D2_AREA = (43.18 + 0.24, -3.94 + 0.24, 58.08 - 0.24, 20.34 - 0.24)
WORLD_AREA = (-90.0, -180.0, 90.0, 180.0)
# ICON global (13 km) is only the fallback outside ICON-EU, and only this far ahead: its files are 3x the size of ICON-EU's
GLOBAL_MAX_HOURS = 72


def intersects(area: tuple[float, float, float, float], regions: list[dict]) -> bool:
    s, w, n, e = area
    return any(r["south"] < n and r["north"] > s and r["west"] < e and r["east"] > w for r in regions)


def covers(area: tuple[float, float, float, float], regions: list[dict]) -> bool:
    """Every region lies completely inside the area."""
    s, w, n, e = area
    return all(r["south"] >= s and r["north"] <= n and r["west"] >= w and r["east"] <= e for r in regions)


def iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%MZ")


def iso_sec(t: datetime | None = None) -> str:
    return (t or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")




@dataclass
class Hour:
    valid: datetime
    eu: int | None = None   # forecast hour of the model's run, None = this model has no data for the hour
    d2: int | None = None
    gl: int | None = None
    meps: int | None = None  # index into the MEPS run's time axis (hourly from the run time)
    arome: int | None = None  # hours after the AROME run's start


@dataclass
class Plan:
    eu_run: datetime | None
    d2_run: datetime | None
    gl_run: datetime | None
    hours: list[Hour]
    meps_run: datetime | None = None
    arome_run: datetime | None = None


class Job:
    def __init__(self, storage: str, settings: WindSettings, force: bool = False, now: datetime | None = None):
        self.storage = storage
        self.s = settings
        self.force = force
        self.now = now or datetime.now(timezone.utc)
        self.runs_dir = os.path.join(storage, "runs")
        os.makedirs(self.runs_dir, exist_ok=True)
        self.stats = {"bytes_downloaded": 0, "files": 0}
        self.indexes: dict[str, np.ndarray] = {}  # regridding index per ICON model key, loaded for the models of the plan
        self.meps_source: meps.Source | None = None  # set by _run when the plan has a MEPS run
        self.arome_source: arome.Source | None = None
        self.source_stats: dict[str, dict] = {"meps": {}, "arome": {}}  # download per extra source (status.json)

    # -- planning ---------------------------------------------------------

    def window(self) -> tuple[datetime, datetime]:
        first = self.now.replace(minute=0, second=0, microsecond=0) - timedelta(hours=1)
        return first, first + timedelta(hours=1 + self.s.horizon_hours)

    def plan(self) -> Plan | None:
        first, last = self.window()
        regions = self.s.padded_regions()
        variables = VAR_UV + ((VAR_GUST,) if self.s.gusts else ())
        interval = self.s.run_interval_hours
        eu_run, eu_steps = None, []
        if intersects(EU_AREA, regions):
            eu = dwd.latest_complete_run(dwd.ICON_EU, self.now, first, last, variables, interval)
            if eu is None:
                return None
            eu_run, eu_steps = eu
        d2_run, d2_steps = None, []
        if self.s.fine and intersects(D2_AREA, regions):
            d2 = dwd.latest_complete_run(dwd.ICON_D2, self.now, first, last, variables, interval)
            if d2 is not None:
                d2_run, d2_steps = d2
        gl_run, gl_steps = None, []
        if self.s.world and not covers(EU_AREA, regions):
            gl_last = min(last, first + timedelta(hours=1 + GLOBAL_MAX_HOURS))
            gl = dwd.latest_complete_run(dwd.ICON_GLOBAL, self.now, first, gl_last, variables, 6, 4)
            if gl is not None:
                gl_run, gl_steps = gl
        # the timeline is ICON-EU's; outside Europe's coverage ICON global's
        timeline = [(eu_run + timedelta(hours=s)) for s in eu_steps] if eu_run else                    [(gl_run + timedelta(hours=s)) for s in gl_steps] if gl_run else []
        if not timeline:
            return None
        meps_run, meps_steps = None, []
        if self.s.meps and intersects(meps.AREA, regions):
            found = meps.latest_complete_run(self.now, first, last, interval)
            if found is not None:
                meps_run, meps_steps = found
        arome_run, arome_steps = None, []
        if self.s.arome and intersects(arome.AREA, regions):
            found = arome.latest_complete_run(self.now, first, last, interval, stats=self.source_stats["arome"])
            if found is not None:
                arome_run, arome_steps = found
        d2_by_valid = {d2_run + timedelta(hours=s): s for s in d2_steps} if d2_run else {}
        gl_by_valid = {gl_run + timedelta(hours=s): s for s in gl_steps} if gl_run else {}
        eu_by_valid = {eu_run + timedelta(hours=s): s for s in eu_steps} if eu_run else {}
        meps_by_valid = {meps_run + timedelta(hours=s): s for s in meps_steps} if meps_run else {}
        arome_by_valid = {arome_run + timedelta(hours=s): s for s in arome_steps} if arome_run else {}
        hours = [Hour(v, eu_by_valid.get(v), d2_by_valid.get(v), gl_by_valid.get(v), meps_by_valid.get(v),
                      arome_by_valid.get(v)) for v in timeline]
        if not any(h.meps is not None for h in hours):
            meps_run = None
        if not any(h.arome is not None for h in hours):
            arome_run = None
        return Plan(eu_run, d2_run, gl_run, hours, meps_run, arome_run)

    # -- one hour ---------------------------------------------------------

    def fetch_field(self, model: dwd.Model, run: datetime, step: int, var: str) -> grib2.Field:
        data = dwd.http_get(model.url(run, step, var))
        self.stats["bytes_downloaded"] += len(data)
        self.stats["files"] += 1
        return icon_grid.to_field(model, grib2.decode_unstructured(data), self.indexes[model.key])

    def fetch_channels(self, model: dwd.Model, run: datetime, step: int) -> list[grib2.Field]:
        fields = [self.fetch_field(model, run, step, v) for v in VAR_UV]
        if self.s.gusts:
            if step == 0:
                # vmax_10m is a maximum over the past hour: step 0 carries no usable value
                f0 = fields[0]
                fields.append(grib2.Field(np.hypot(f0.values, fields[1].values).astype(np.float32),
                                          f0.lat0, f0.lon0, f0.dlat, f0.dlon))
            else:
                fields.append(self.fetch_field(model, run, step, VAR_GUST))
        return fields

    def process_hour(self, tmp: str, index: int, hour: Hour, plan: Plan, l1_blocks: list, l2_blocks: list) -> dict:
        eu = self.fetch_channels(dwd.ICON_EU, plan.eu_run, hour.eu) if hour.eu is not None else None
        d2 = None
        if hour.d2 is not None and plan.d2_run is not None:
            try:
                d2 = [blocks.trim_d2(f) for f in self.fetch_channels(dwd.ICON_D2, plan.d2_run, hour.d2)]
            except Exception as e:  # a missing fine field only costs resolution for this hour
                log.warning("ICON-D2 step %d unusable (%s), using ICON-EU for this hour", hour.d2, e)
        mp = None
        if hour.meps is not None and self.meps_source is not None:
            try:
                mp = self.meps_source.fields(hour.meps, self.s.gusts)
            except Exception as e:
                log.warning("MEPS step %d unusable (%s), using ICON for this hour", hour.meps, e)
        ar = None
        if hour.arome is not None and self.arome_source is not None:
            try:
                ar = self.arome_source.fields(hour.arome, self.s.gusts)
            except Exception as e:
                log.warning("AROME step %d unusable (%s), using the other models for this hour", hour.arome, e)
        gl = None
        if hour.gl is not None and plan.gl_run is not None:
            try:
                gl = self.fetch_channels(dwd.ICON_GLOBAL, plan.gl_run, hour.gl)
            except Exception as e:
                if eu is None:
                    raise  # nothing else to show for this hour
                log.warning("ICON global step %d unusable (%s), using ICON-EU only for this hour", hour.gl, e)
        if eu is None and gl is None:
            raise RuntimeError("hour %s has no data" % hour.valid)
        channels = len((eu or gl))
        # per channel the fields in order of preference: the finer model wins where it has a value
        l1_sources = [[f for f in ((eu[k] if eu else None), (gl[k] if gl else None)) if f is not None] for k in range(channels)]
        # L2: ICON-D2, then MEPS, then AROME (their windows leave out what D2 covers anyway), then the L1 models
        l2_sources = [[f for f in ((d2[k] if d2 else None), (mp[k] if mp else None), (ar[k] if ar else None))
                       if f is not None] + l1_sources[k] for k in range(channels)]
        regions = self.s.padded_regions()
        written = 0
        meta = None
        area = WORLD_AREA if gl else EU_AREA
        overview = blocks.overview(regions, l1_sources, area)
        if overview is not None:
            meta, data = overview
            written += self.write(os.path.join(tmp, "L0"), f"{index:03d}.bin.gz", blocks.pack(data))
        for level, wanted, sources in ((blocks.L1, l1_blocks, l1_sources), (blocks.L2, l2_blocks, l2_sources)):
            folder = os.path.join(tmp, level.name, f"{index:03d}")
            for bx, by in wanted:
                data = blocks.build_block(level, bx, by, regions, sources)
                if data is not None:
                    written += self.write(folder, f"{bx}_{by}.bin.gz", blocks.pack(data))
        return {"index": index, "bytes": written, "l0": meta}

    @staticmethod
    def write(folder: str, name: str, data: bytes) -> int:
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, name), "wb") as f:
            f.write(data)
        return len(data)

    # -- run --------------------------------------------------------------

    def run(self) -> dict | None:
        started = iso_sec()
        status = self.read_status()
        trigger = (status.get("running") or {}).get("trigger") or ("manual" if self.force else "cron")
        try:
            outcome, info = self._run()
        except Exception as e:
            self.write_status(status, {"start": started, "end": iso_sec(), "outcome": "failed",
                                       "trigger": trigger, "error": str(e)[:300]}, None)
            raise
        ended = iso_sec()
        self.write_status(status, {"start": started, "end": ended, "outcome": outcome, "trigger": trigger},
                          dict(info, start=started, end=ended) if info else None)
        return info

    def _run(self) -> tuple[str, dict | None]:
        if not self.s.enabled:
            log.info("wind job switched off in /admin/radar")
            try:
                os.remove(self.manifest_path())  # no manifest = the layer says "no wind data"
            except OSError:
                pass
            return "disabled", None
        plan = self.plan()
        if plan is None:
            log.warning("no complete ICON run found for the regions")
            self.cleanup(self.read_manifest())
            return "no_data", None
        manifest = self.read_manifest()
        key = {"eu": f"{plan.eu_run:%Y%m%d%H}" if plan.eu_run else None,
               "d2": f"{plan.d2_run:%Y%m%d%H}" if plan.d2_run else None,
               "gl": f"{plan.gl_run:%Y%m%d%H}" if plan.gl_run else None,
               "meps": f"{plan.meps_run:%Y%m%d%H}" if plan.meps_run else None,
               "arome": f"{plan.arome_run:%Y%m%d%H}" if plan.arome_run else None,
               "signature": self.s.signature()}
        # The hours are not part of the key: the window moves on every full hour,
        # which made the job redo the whole area (~600 MB download) hourly without
        # any new model run (measured 2026-11-06: 36 runs a day, blocking ~20 % of
        # the rain radar's ticks). The app shows the current hour of the manifest
        # itself; until the next model run the horizon only shrinks by its interval.
        if not self.force and manifest and manifest.get("key") == key:
            log.info("runs unchanged (EU %s, D2 %s, MEPS %s, AROME %s, global %s)",
                     key["eu"], key["d2"], key["meps"], key["arome"], key["gl"])
            self.cleanup(manifest)
            return "unchanged", None

        t0 = time.monotonic()
        run_id = self.now.strftime("%Y%m%d%H%M")
        tmp = os.path.join(self.runs_dir, run_id + ".tmp")
        final = os.path.join(self.runs_dir, run_id)
        for p in (tmp, final):
            shutil.rmtree(p, ignore_errors=True)
        os.makedirs(tmp)

        for model, run in ((dwd.ICON_EU, plan.eu_run), (dwd.ICON_D2, plan.d2_run), (dwd.ICON_GLOBAL, plan.gl_run)):
            if run:
                self.indexes[model.key] = icon_grid.load_index(self.storage, model)
        l1 = blocks.block_points(blocks.L1, WORLD_AREA if plan.gl_run else EU_AREA, self.s.padded_regions())
        l2 = blocks.block_points(blocks.L2, D2_AREA, self.s.padded_regions()) if plan.d2_run else []
        self.meps_source = None
        if plan.meps_run:
            # MEPS leaves out what ICON-D2 covers (D2 wins there anyway) - only when D2 is really in this run
            exclude = D2_AREA if plan.d2_run else None
            src = meps.Source(plan.meps_run, self.s.padded_regions()[0], exclude, self.source_stats["meps"])
            cov = src.coverage()
            if cov is not None:
                self.meps_source = src
                box = (cov.lat0, cov.lon0, cov.lat1, cov.lon0 + (cov.values.shape[1] - 1) * cov.dlon)
                l2 = sorted(set(l2) | set(blocks.block_points(blocks.L2, box, self.s.padded_regions())))
        self.arome_source = None
        if plan.arome_run:
            src = arome.Source(plan.arome_run, self.s.padded_regions()[0], D2_AREA if plan.d2_run else None,
                               self.source_stats["arome"])
            cov = src.coverage()
            if cov is not None:
                self.arome_source = src
                box = (cov.lat0, cov.lon0, cov.lat1, cov.lon0 + (cov.values.shape[1] - 1) * cov.dlon)
                l2 = sorted(set(l2) | set(blocks.block_points(blocks.L2, box, self.s.padded_regions())))
        log.info("EU %s, D2 %s, MEPS %s, AROME %s, global %s, %d hours, %d L1 and %d L2 candidate blocks",
                 key["eu"], key["d2"], key["meps"] if self.meps_source else None,
                 key["arome"] if self.arome_source else None, key["gl"], len(plan.hours), len(l1), len(l2))

        def task(item):
            i, hour = item
            return self.process_hour(tmp, i, hour, plan, l1, l2)

        try:
            with ThreadPoolExecutor(max_workers=self.s.workers) as ex:
                results = list(ex.map(task, enumerate(plan.hours)))
        except Exception:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
        l0 = next((r["l0"] for r in results if r["l0"]), None)
        levels = {"L0": dict(l0 or {}),
                  "L1": {"res": blocks.L1.deg, "size": blocks.SIZE, "blocks": self.present(tmp, "L1", l1)},
                  "L2": {"res": blocks.L2.deg, "size": blocks.SIZE, "blocks": self.present(tmp, "L2", l2)}}
        new_manifest = {
            "run": run_id, "generated": iso(self.now), "key": key,
            "sources": {"eu": key["eu"], "d2": key["d2"], "gl": key["gl"], "meps": key["meps"] if self.meps_source else None,
                        "arome": key["arome"] if self.arome_source else None},
            "hours": [iso(h.valid) for h in plan.hours],
            "scale": {"uv": list(blocks.UV_RANGE), "gust": list(blocks.GUST_RANGE), "nodata": blocks.NODATA},
            "channels": self.s.channels, "levels": levels,
        }
        os.rename(tmp, final)
        if manifest and manifest.get("run") != run_id:
            old = os.path.join(self.runs_dir, str(manifest.get("run")))
            if os.path.isdir(old):
                os.utime(old, None)  # its retention time starts now
        self.write_manifest(new_manifest)
        self.cleanup(new_manifest)
        elapsed = time.monotonic() - t0
        extra = self.source_stats
        info = {"eu_run": key["eu"], "d2_run": key["d2"], "gl_run": key["gl"],
                "meps_run": key["meps"] if self.meps_source else None,
                "arome_run": key["arome"] if self.arome_source else None, "hours": len(plan.hours),
                "seconds": round(elapsed, 1),
                "bytes_downloaded": self.stats["bytes_downloaded"] + sum(s.get("bytes_downloaded", 0) for s in extra.values()),
                "files_downloaded": self.stats["files"] + sum(s.get("files", 0) for s in extra.values()),
                # what the extra sources (MEPS, AROME) downloaded of the total above
                "traffic": {name: {"bytes": s.get("bytes_downloaded", 0), "files": s.get("files", 0)}
                            for name, s in extra.items() if s},
                "bytes_written": sum(r["bytes"] for r in results),
                "regions": [r.get("name", "") for r in self.s.regions]}
        log.info("published %s in %.1f s (%.0f MB downloaded, %.1f MB written)", run_id, elapsed,
                 info["bytes_downloaded"] / 1e6, info["bytes_written"] / 1e6)
        return "processed", info

    @staticmethod
    def present(run_dir: str, level: str, wanted: list[tuple[int, int]]) -> list[str]:
        """Blocks of the level that exist in the run (some wanted ones carry no data)."""
        first = os.path.join(run_dir, level, "000")
        if not os.path.isdir(first):
            return []
        have = {n[:-len(".bin.gz")] for n in os.listdir(first)}
        return sorted(f"{bx}_{by}" for bx, by in wanted if f"{bx}_{by}" in have)

    # -- status, manifest, cleanup ----------------------------------------

    def status_path(self) -> str:
        return os.path.join(self.storage, "status.json")

    def read_status(self) -> dict:
        try:
            with open(self.status_path(), encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def mark_running(self, trigger: str) -> None:
        status = self.read_status()
        status["running"] = {"start": iso_sec(), "pid": os.getpid(), "trigger": trigger}
        self._write_json(self.status_path(), status)

    def write_status(self, status: dict, last_run: dict, processed: dict | None) -> None:
        status = dict(status)
        status.pop("running", None)
        status["last_run"] = last_run
        if processed is not None:
            status["last_processing"] = processed
        # Most quarter-hour runs end at once ("unchanged"): walking every block
        # file for them was the bulk of such a run. Measured after processing,
        # otherwise at most hourly.
        try:
            age = datetime.now(timezone.utc) - datetime.strptime(
                str(status.get("storage_measured_at")), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        except ValueError:
            age = None
        if processed is not None or "storage_bytes" not in status or age is None or age >= timedelta(hours=1):
            status["storage_bytes"] = directory_size(self.storage)
            status["storage_measured_at"] = iso_sec()
        self._write_json(self.status_path(), status)

    @staticmethod
    def _write_json(path: str, data: dict) -> None:
        write_json_atomic(path, data, separators=(",", ":"))

    def manifest_path(self) -> str:
        return os.path.join(self.storage, "manifest.json")

    def read_manifest(self) -> dict | None:
        try:
            with open(self.manifest_path(), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    def write_manifest(self, manifest: dict) -> None:
        self._write_json(self.manifest_path(), manifest)

    def cleanup(self, manifest: dict | None) -> None:
        current = str(manifest.get("run")) if manifest else None
        limit = time.time() - RETAIN_MINUTES * 60
        for name in os.listdir(self.runs_dir):
            if name == current:
                continue
            path = os.path.join(self.runs_dir, name)
            # .tmp dirs are leftovers of a crashed run (an hour old at the earliest)
            age_limit = time.time() - 3600 if name.endswith(".tmp") else limit
            if os.path.getmtime(path) < age_limit:
                shutil.rmtree(path, ignore_errors=True)
