"""Deterministic landing rules on the measurements of measure_profiles.py.

A known site's marker is placed approximately - the good place can be 10-30 m
beside it (4573: marker on a rock nose, the sandy beach right next to it). So a
site is judged by its BEST short piece of shore: every shore cell within
REACH_M of the snapped cell is the centre of a window of the cells within
window_m of it, the window's value is the median over its cells, and the site
is a landing when at least one window passes. (REACH_M only matters for judging
the test markers; the precompute judges every shore cell itself.)

A window is NOT a landing when
  steep:  the ground 10 m inland is max_slope_pct percent of 10 m or more above
          the water (h10; the user's limit for landing and carrying the boat up,
          2026-11-29: 25 % - 15 % rejected the ideal sandy beaches 4573/4574), or
  reed:   a reed belt of reed_laser_m or more along the profile, from the laser
          point cloud (laser_reed.py) - judged in scan_tile.py only, not here
          (the wet30 + IR-image rule it replaced on 2026-11-30 failed on the
          user's reed test sites).
Very low, bare shores (gravel spits, flat rock) pass.

A landing is a place to stay overnight when, in addition, a tent fits (a dry
3 x 3 m spot with a slope <= tent_slope_deg within tent_walk_m walk,
shore_tent.py -> tent.npz) and no building stands within house_min_m
(measure_houses.py -> houses.npz). Those two files are measured with fixed
settings (tent slopes 4/6/8/10 degrees, 50 m walk), so the report uses the
measured slope closest to the rule's.

The thresholds are the admin's (/admin/settings, PHP LandingRules), which
export_sites.php writes into sites.json as "rules"; DEFAULTS (= LandingRules::
defaults()) apply when sites.json has none.

Usage: python landing_rules.py [profiles.npz | profiles-testset.npz] [--sweep]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import landing_common as lc  # noqa: E402
import measure_profiles as mp  # noqa: E402
import shore_image as si  # noqa: E402
import shore_profile as sp  # noqa: E402

REACH_M = 3.0
DEFAULTS = {"max_slope_pct": 25, "reed_laser_m": 10.0, "window_m": 3.0, "min_run_m": 35,
            "tent_slope_deg": 6, "tent_walk_m": 50, "house_min_m": 200}

P = {k: i for i, k in enumerate(sp.METRICS)}
I = {k: i for i, k in enumerate(si.METRICS)}


def load_rules() -> dict:
    """The admin's thresholds from sites.json, missing keys from DEFAULTS."""
    rules = dict(DEFAULTS)
    p = lc.DATA / "sites.json"
    if p.exists():
        rules.update({k: v for k, v in (json.loads(p.read_text(encoding="utf-8")).get("rules") or {}).items() if k in DEFAULTS})
    return rules


def windows(prof: np.ndarray, img: np.ndarray, coords: np.ndarray, dists: np.ndarray,
            reach_m: float, window_m: float):
    """Median profile/image values of every window (centre within reach_m of the snapped cell)."""
    centres = np.where(dists <= reach_m)[0]
    wp, wi = [], []
    for k in centres:
        sel = np.sqrt(((coords - coords[k]) ** 2).sum(1)) <= window_m
        with np.errstate(all="ignore"):
            wp.append(np.nanmedian(prof[sel], axis=0))
            wi.append(np.nanmedian(img[sel], axis=0))
    return np.array(wp), np.array(wi)


def verdict(wp: np.ndarray, wi: np.ndarray, rules: dict) -> np.ndarray:
    """Per window: '' = landing ok, else 'steep' (the reed rule needs the laser point cloud and
    is judged by scan_tile.py/laser_reed.py only)."""
    out = np.full(len(wp), "", dtype=object)
    slope_pct = np.nan_to_num(wp[:, P["h10"]], nan=0) / 10.0 * 100.0
    out[slope_pct >= rules["max_slope_pct"]] = "steep"
    return out


def judge_sites(d, rules: dict, reach_m: float = REACH_M) -> np.ndarray:
    """Per site: '' when any window passes, else the most frequent reason among its windows."""
    res = []
    for prof, img, rc, dist in zip(d["cells"], d["imgc"], d["coords"], d["dists"]):
        wp, wi = windows(prof, img, rc, dist, reach_m, rules["window_m"])
        v = verdict(wp, wi, rules) if len(wp) else np.array(["none"], dtype=object)
        if np.any(v == ""):
            res.append("")
        else:
            vals, cnt = np.unique(v, return_counts=True)
            res.append(vals[cnt.argmax()])
    return np.array(res, dtype=object)


def groups_of(meta):
    kind = np.array([m[0] for m in meta])
    code = np.array([m[1] for m in meta])
    steep_words = np.array([any(w in m[2].lower() for w in mp.STEEP_WORDS) for m in meta])
    return kind, code, {
        "++": code == "++", "+-": code == "+-",
        "-- steil": (code == "--") & steep_words, "-- weich": (code == "--") & ~steep_words,
        "pair": kind == "pair", "random": kind == "random",
    }


def main(name: str, sweep: bool) -> None:
    d = np.load(lc.DATA / name, allow_pickle=True)
    meta = [tuple(m) for m in d["meta"]]
    kind, code, groups = groups_of(meta)
    rules = load_rules()
    if sweep:
        print("sweep: share rejected per group (max slope, reach)")
        print(f"{'rule':24s} " + " ".join(f"{g:>9s}" for g in groups))
        for reach in (3, 6, 10):
            for s in (10, 12, 15, 18, 22):
                v = judge_sites(d, dict(rules, max_slope_pct=s), reach_m=reach)
                print(f"slope >= {s:<3g}% reach {reach:<3g}  " +
                      " ".join(f"{np.mean(v[sel] != ''):9.0%}" if sel.any() else f"{'-':>9s}" for sel in groups.values()))
        print()
    v = judge_sites(d, rules)
    print(f"rules: best window (±{rules['window_m']:g} m) within {REACH_M:g} m; steep h10 >= {rules['max_slope_pct']} % of 10 m "
          f"(reed: scan_tile.py --check)")
    print(f"{'group':9s} {'n':>5s} {'rejected':>9s}")
    for g, sel in groups.items():
        if sel.any():
            x = v[sel]
            print(f"{g:9s} {sel.sum():5d} {np.mean(x != ''):9.0%}")
    print("\ntest sites judged wrongly:")
    for i in np.where(kind == "test")[0]:
        if (code[i] == "--") != (v[i] != ""):
            print(f"  {code[i]} {meta[i][3]:5d} {meta[i][2][:30]:30s} -> {v[i] or 'ok'}")
    overnight_report(v == "", meta, groups, code, kind, rules)


def overnight_report(land_ok: np.ndarray, meta, groups, code, kind, rules: dict) -> None:
    """Share of sites that are landings AND places to stay overnight (needs tent.npz and houses.npz)."""
    if not (lc.DATA / "tent.npz").exists() or not (lc.DATA / "houses.npz").exists():
        print("\n(no tent.npz/houses.npz - run measure_tent.py and measure_houses.py for the overnight rules)")
        return
    import shore_tent as st
    tent = np.load(lc.DATA / "tent.npz", allow_pickle=True)
    houses = np.load(lc.DATA / "houses.npz", allow_pickle=True)
    slope = min(st.TENT_SLOPES, key=lambda s: abs(s - rules["tent_slope_deg"]))
    tent_ok = tent["tent"][:, list(tent["metrics"]).index(f"dist_{slope}")] <= rules["tent_walk_m"]
    house_ok = houses["houses"][:, 0] >= rules["house_min_m"]
    ok = land_ok & tent_ok & house_ok
    print(f"\novernight: landing AND tent spot (slope <= {slope} deg, walk <= {rules['tent_walk_m']} m) "
          f"AND no building within {rules['house_min_m']} m")
    print(f"{'group':9s} {'n':>5s} {'overnight':>10s} {'no tent':>8s} {'houses':>7s}")
    for g, sel in groups.items():
        if sel.any():
            print(f"{g:9s} {sel.sum():5d} {np.mean(ok[sel]):10.0%} {np.mean(~tent_ok[sel]):8.0%} {np.mean(~house_ok[sel]):7.0%}")
    print("test sites judged wrongly (++ = overnight, +- / -- = not):")
    for i in np.where(kind == "test")[0]:
        if (code[i] == "++") != ok[i]:
            why = "landing" if not land_ok[i] else "no tent" if not tent_ok[i] else "houses" if not house_ok[i] else "ok"
            print(f"  {code[i]} {meta[i][3]:5d} {meta[i][2][:30]:30s} -> {why}")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    main(args[0] if args else "profiles.npz", "--sweep" in sys.argv)
