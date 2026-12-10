<?php
/**
 * Writes the known sites the landing tools check their rules against to
 * {LANDING_DATA_DIR}/sites.json (dev database of .env):
 *   testset: landing sites (type 2) whose description starts with a code -
 *            "++" good landing with a tent spot nearby, "+-" good landing
 *            without one, "--" looks good but does not work; the rest of
 *            that first line is the reason
 *   pairs:   landing sites with an overnight POI (types 1/10/11) within 50 m
 *   pois:    every POI of types 1/2/10/11 (to keep random shore samples away)
 *   rules:   the landing rules' thresholds set on /admin/settings (LandingRules)
 *
 * Usage: php tools/landing/export_sites.php
 */
declare(strict_types=1);

$root = dirname(__DIR__, 2);
require $root . '/vendor/autoload.php';
Dotenv\Dotenv::createImmutable($root)->load();
$pdo = Ytan\Database\Connection::fromEnv();
$dir = (string) (getenv('LANDING_DATA_DIR') ?: ($_ENV['LANDING_DATA_DIR'] ?? ''));
if ($dir === '') {
    $dir = $root . '/storage/landing';
}
if (!is_dir($dir)) {
    mkdir($dir, 0775, true);
}

$testset = [];
$rows = $pdo->query("SELECT id, name, latitude la, longitude lo, description d FROM poi
    WHERE poitype_id = 2 AND TRIM(description) REGEXP '^(\\\\+\\\\+|\\\\+-|--)'")->fetchAll(PDO::FETCH_ASSOC);
foreach ($rows as $r) {
    $first = trim((string) strtok(ltrim((string) $r['d']), "\n"));
    $testset[] = ['id' => (int) $r['id'], 'code' => substr($first, 0, 2), 'reason' => trim(substr($first, 2)),
        'name' => $r['name'], 'lat' => (float) $r['la'], 'lng' => (float) $r['lo']];
}

$pois = array_map(fn ($r) => ['id' => (int) $r['id'], 'type' => (int) $r['t'], 'lat' => (float) $r['la'], 'lng' => (float) $r['lo']],
    $pdo->query('SELECT id, poitype_id t, latitude la, longitude lo FROM poi WHERE poitype_id IN (1,2,10,11)')->fetchAll(PDO::FETCH_ASSOC));

$camps = array_values(array_filter($pois, fn ($p) => $p['type'] !== 2));
$pairs = [];
foreach ($pois as $l) {
    if ($l['type'] !== 2) {
        continue;
    }
    foreach ($camps as $c) {
        if (abs($c['lat'] - $l['lat']) > 0.001) {
            continue;
        }
        if (Ytan\Service\GeometryService::distanceMeters($l['lat'], $l['lng'], $c['lat'], $c['lng']) <= 50) {
            $pairs[] = ['id' => $l['id'], 'lat' => $l['lat'], 'lng' => $l['lng'], 'camp_id' => $c['id'], 'camp_type' => $c['type']];
            break;
        }
    }
}

// the admin's thresholds (/admin/settings, LandingRules) - landing_rules.py reads them from here
$rules = (new Ytan\Domain\Settings\SettingsRepository($pdo))->landingRules();
file_put_contents($dir . '/sites.json', json_encode(['rules' => $rules, 'testset' => $testset, 'pairs' => $pairs, 'pois' => $pois], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
$codes = array_count_values(array_column($testset, 'code'));
printf("testset %d (%s), pairs %d, pois %d -> %s/sites.json\n", count($testset),
    implode(', ', array_map(fn ($k, $v) => "$k $v", array_keys($codes), $codes)), count($pairs), count($pois), $dir);
