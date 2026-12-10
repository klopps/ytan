<?php

declare(strict_types=1);

namespace Ytan\Service\Landing;

/**
 * Thresholds of the deterministic landing rules (todo.md "Suche nach Anlande-
 * und Zeltplätzen", tools/landing/landing_rules.py): stored as JSON in
 * app_settings.landing_rules (NULL = defaults()), edited on /admin/settings and
 * written into sites.json by tools/landing/export_sites.php, from where the
 * precompute reads them. normalize() is the one place that decides what a
 * valid rule set is - every value is clamped to RANGES.
 *
 * A short piece of shore (window_m to either side of a shore cell, median over
 * its cells) is NOT a landing when
 *   - the ground 10 m inland is max_slope_pct percent of 10 m or more above
 *     the water (too steep to land and carry the boat up), or
 *   - a reed belt of reed_laser_m or more stands along the profile inland:
 *     flat ground at water level with vegetation returns 0.3-3.5 m above it in
 *     Lantmäteriet's laser point cloud (tools/landing/laser_reed.py; replaced
 *     the IR-image rule on 2026-11-30 - at 10 m it catches 59 % of the reed
 *     belts wider than 10 m the user marked, at 3 % false alarms on "++").
 * and a precomputed candidate needs at least min_run_m connected shore cells
 * that pass (tools/landing/scan_tile.py) - counted in 1 m cells along the
 * shore, so on a ragged or diagonal shore the real length is shorter. 35
 * (2026-11-29, candidate_study.py) keeps 97 % of the "++" test sites and drops
 * 60 % of the steep "--"; 30 still lets 70 % of the steep ones through.
 *
 * A landing is a place to stay overnight when
 *   - a tent fits: a 3 x 3 m piece of dry ground (>= 0.5 m above the water)
 *     with a slope <= tent_slope_deg can be walked to within tent_walk_m
 *     (tools/landing/shore_tent.py), and
 *   - no building (OSM, sheds under 20 m² ignored) stands within house_min_m
 *     (tools/landing/measure_houses.py) - measured 2026-11-29 the strongest
 *     sign: it separates "++" from "+-" (mostly harbours/villages) almost fully.
 */
final class LandingRules
{
    /** [min, max] per setting. */
    public const RANGES = [
        'max_slope_pct' => [5, 50],
        'reed_laser_m' => [2.0, 60.0],
        'window_m' => [1.0, 10.0],
        'min_run_m' => [3, 100],
        'tent_slope_deg' => [2, 15],
        'tent_walk_m' => [10, 200],
        'house_min_m' => [0, 2000],
    ];

    private const INTEGERS = ['max_slope_pct', 'min_run_m', 'tent_slope_deg', 'tent_walk_m', 'house_min_m'];

    /** @return array<string, int|float> */
    public static function defaults(): array
    {
        return [
            'max_slope_pct' => 25,
            'reed_laser_m' => 10.0,
            'window_m' => 3.0,
            'min_run_m' => 35,
            'tent_slope_deg' => 6,
            'tent_walk_m' => 50,
            'house_min_m' => 200,
        ];
    }

    /**
     * @param array<string, mixed>|null $input
     * @return array<string, int|float>
     */
    public static function normalize(?array $input): array
    {
        $defaults = self::defaults();
        $input ??= [];
        $rules = [];
        foreach (self::RANGES as $key => [$min, $max]) {
            $value = $input[$key] ?? null;
            $number = is_numeric($value) && is_finite((float) $value) ? (float) $value : (float) $defaults[$key];
            $number = max($min, min($max, $number));
            $rules[$key] = in_array($key, self::INTEGERS, true) ? (int) round($number) : round($number, 2);
        }

        return $rules;
    }
}
