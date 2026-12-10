<?php

declare(strict_types=1);

namespace Ytan\Service\Landing;

/**
 * The landing-site candidates of tools/landing/scan_tile.py (dev only, todo.md
 * "Suche nach Anlande- und Zeltplätzen") for the admin map /admin/landing:
 * {LANDING_DATA_DIR}/candidates/{tile}.json (one file per 10 km elevation tile,
 * {tile, bbox, rules, candidates: [{lat, lng, score, overnight, ...}]}) and the
 * user's test sites from sites.json. Nothing is stored in the database.
 *
 * A box query reads only the files whose candidates can lie in it: the lat/lng
 * bounds per file are kept in candidates/.bounds.json, rebuilt for a file whose
 * size or modification time changed (all 74 files are ~26 MB of JSON).
 */
final class LandingCandidates
{
    public const BOUNDS_FILE = '.bounds.json';

    /** @var array<string, array{mtime: int, size: int, south: float, west: float, north: float, east: float, count: int}>|null */
    private ?array $bounds = null;

    public function __construct(private readonly string $dataDir)
    {
    }

    public function available(): bool
    {
        return is_dir($this->candidateDir());
    }

    /**
     * Per tile: bounds and number of candidates (for the overview at low zoom).
     *
     * @return list<array{tile: string, south: float, west: float, north: float, east: float, count: int}>
     */
    public function tiles(): array
    {
        $out = [];
        foreach ($this->bounds() as $tile => $b) {
            if ($b['count'] > 0) {
                $out[] = ['tile' => (string) $tile, 'south' => $b['south'], 'west' => $b['west'],
                    'north' => $b['north'], 'east' => $b['east'], 'count' => $b['count']];
            }
        }

        return $out;
    }

    /**
     * Candidates inside the box with a score >= $minScore and, when $minIslandHa > 0, not on an
     * island smaller than that (island_ha null = mainland or unknown: kept); at most $limit,
     * the best ones when there are more.
     *
     * @return array{candidates: list<array<string, mixed>>, truncated: bool}
     */
    public function inBox(float $south, float $west, float $north, float $east, int $minScore, int $limit, float $minIslandHa = 0.0): array
    {
        $found = [];
        foreach ($this->bounds() as $tile => $b) {
            if ($b['count'] === 0 || $b['north'] < $south || $b['south'] > $north || $b['east'] < $west || $b['west'] > $east) {
                continue;
            }
            foreach ($this->readCandidates((string) $tile) as $c) {
                $lat = (float) ($c['lat'] ?? 0);
                $lng = (float) ($c['lng'] ?? 0);
                $island = $c['island_ha'] ?? null;
                if ($minIslandHa > 0 && is_numeric($island) && (float) $island < $minIslandHa) {
                    continue;
                }
                if ($lat >= $south && $lat <= $north && $lng >= $west && $lng <= $east && (int) ($c['score'] ?? 0) >= $minScore) {
                    $c['tile'] = (string) $tile;
                    $found[] = $c;
                }
            }
        }
        $truncated = count($found) > $limit;
        if ($truncated) {
            usort($found, fn (array $a, array $b) => ($b['score'] ?? 0) <=> ($a['score'] ?? 0));
            $found = array_slice($found, 0, $limit);
        }

        return ['candidates' => $found, 'truncated' => $truncated];
    }

    /**
     * The user's test sites (sites.json "testset": id, code ++/+-/--, reason, name, lat, lng).
     *
     * @return list<array<string, mixed>>
     */
    public function testSites(): array
    {
        $file = $this->dataDir . '/sites.json';
        if (!is_file($file)) {
            return [];
        }
        $data = json_decode((string) file_get_contents($file), true);
        $out = [];
        foreach (is_array($data['testset'] ?? null) ? $data['testset'] : [] as $s) {
            if (is_array($s) && isset($s['lat'], $s['lng'])) {
                $out[] = [
                    'id' => (int) ($s['id'] ?? 0),
                    'code' => (string) ($s['code'] ?? ''),
                    'reason' => (string) ($s['reason'] ?? ''),
                    'name' => (string) ($s['name'] ?? ''),
                    'lat' => (float) $s['lat'],
                    'lng' => (float) $s['lng'],
                ];
            }
        }

        return $out;
    }

    private function candidateDir(): string
    {
        return $this->dataDir . '/candidates';
    }

    /** @return list<array<string, mixed>> */
    private function readCandidates(string $tile): array
    {
        $file = $this->candidateDir() . '/' . $tile . '.json';
        if (!is_file($file)) {
            return [];
        }
        $data = json_decode((string) file_get_contents($file), true);
        $list = is_array($data['candidates'] ?? null) ? $data['candidates'] : [];

        return array_values(array_filter($list, 'is_array'));
    }

    /** @return array<string, array{mtime: int, size: int, south: float, west: float, north: float, east: float, count: int}> */
    private function bounds(): array
    {
        if ($this->bounds !== null) {
            return $this->bounds;
        }
        $dir = $this->candidateDir();
        if (!is_dir($dir)) {
            return $this->bounds = [];
        }
        $cacheFile = $dir . '/' . self::BOUNDS_FILE;
        $cached = is_file($cacheFile) ? json_decode((string) file_get_contents($cacheFile), true) : null;
        $cached = is_array($cached) ? $cached : [];
        $bounds = [];
        $changed = false;
        foreach (glob($dir . '/*.json') ?: [] as $file) {
            $tile = basename($file, '.json');
            if (!preg_match('/^[0-9]+_[0-9]+$/', $tile)) {
                continue;
            }
            $mtime = (int) filemtime($file);
            $size = (int) filesize($file);
            $old = $cached[$tile] ?? null;
            if (is_array($old) && ($old['mtime'] ?? null) === $mtime && ($old['size'] ?? null) === $size) {
                $bounds[$tile] = $old;
                continue;
            }
            $south = $west = INF;
            $north = $east = -INF;
            $candidates = $this->readCandidates($tile);
            foreach ($candidates as $c) {
                $south = min($south, (float) $c['lat']);
                $north = max($north, (float) $c['lat']);
                $west = min($west, (float) $c['lng']);
                $east = max($east, (float) $c['lng']);
            }
            $bounds[$tile] = $candidates
                ? ['mtime' => $mtime, 'size' => $size, 'south' => $south, 'west' => $west, 'north' => $north, 'east' => $east, 'count' => count($candidates)]
                : ['mtime' => $mtime, 'size' => $size, 'south' => 0.0, 'west' => 0.0, 'north' => 0.0, 'east' => 0.0, 'count' => 0];
            $changed = true;
        }
        if ($changed || count($bounds) !== count($cached)) {
            // a cache only - a directory that is not writable just means rebuilding it next time
            @file_put_contents($cacheFile, json_encode($bounds));
        }
        ksort($bounds);

        return $this->bounds = $bounds;
    }
}
