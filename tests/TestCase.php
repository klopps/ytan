<?php

declare(strict_types=1);

namespace Ytan\Tests;

use PDO;
use League\CommonMark\GithubFlavoredMarkdownConverter;
use PHPUnit\Framework\TestCase as BaseTestCase;
use Ytan\Database\Connection;
use Ytan\Domain\Area\AreaRepository;
use Ytan\Domain\Poi\PoiRepository;
use Ytan\Domain\Route\RouteRepository;
use Ytan\Domain\Tour\TourRepository;
use Ytan\Service\ImageStorageService;
use Ytan\Service\StaticMapImageService;
use Ytan\Service\TourDocumentService;
use Ytan\Service\Translator;

/**
 * Base class for tests that touch the database (tests/Integration/*).
 * Every test method runs inside a transaction that's rolled back in
 * tearDown(), so tests never need to clean up after themselves and never
 * see another test's leftover rows - regardless of test order.
 *
 * tests/bootstrap.php has already pointed DB_DATABASE at the dedicated
 * `<name>_test` database before this class (or Connection::fromEnv())
 * is ever touched - see bin/setup-test-db.php for how that database gets
 * its structure.
 */
abstract class TestCase extends BaseTestCase
{
    private static ?PDO $sharedPdo = null;
    protected PDO $pdo;

    protected function setUp(): void
    {
        parent::setUp();

        if (self::$sharedPdo === null) {
            self::$sharedPdo = Connection::fromEnv();
        }
        $this->pdo = self::$sharedPdo;
        $this->pdo->beginTransaction();
    }

    protected function tearDown(): void
    {
        if ($this->pdo->inTransaction()) {
            $this->pdo->rollBack();
        }

        parent::tearDown();
    }

    /**
     * @return int the new user's id
     */
    /**
     * The rows migration 036 seeds into data_source (the test database is a
     * structure-only clone, so it starts without them): needed wherever a
     * lighthouse_import entry or a lighthouse refers to a source.
     */
    protected function seedDataSources(): void
    {
        $this->pdo->exec(
            "INSERT IGNORE INTO data_source (code, name, url, license, license_url, attribution) VALUES
             ('dk', 'Dansk Fyrliste', 'https://www.soefartsstyrelsen.dk/', 'keine ausdrückliche Lizenz', NULL, 'Dansk Fyrliste, Søfartsstyrelsen'),
             ('nga', 'NGA List of Lights', 'https://msi.nga.mil/', 'Public Domain', 'https://www.law.cornell.edu/uscode/text/17/105', 'NGA List of Lights'),
             ('ngaapi', 'NGA List of Lights (MSI)', 'https://msi.nga.mil/', 'Public Domain', 'https://www.law.cornell.edu/uscode/text/17/105', 'NGA List of Lights, MSI'),
             ('osm', 'OpenStreetMap / OpenSeaMap', 'https://www.openstreetmap.org/', 'ODbL 1.0', 'https://opendatacommons.org/licenses/odbl/1-0/', '© OpenStreetMap-Mitwirkende'),
             ('fi', 'Väylävirasto (Finland)', 'https://vayla.fi/', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/', 'Väylävirasto'),
             ('no', 'Kystverket (Norway)', 'https://www.kystverket.no/', 'NLOD 2.0', 'https://data.norge.no/nlod/en/2.0', 'Kystverket')"
        );
    }

    protected function createUser(array $overrides = []): int
    {
        $data = array_merge([
            'username' => 'user_' . bin2hex(random_bytes(4)),
            'email' => bin2hex(random_bytes(4)) . '@example.test',
            'firstname' => 'Test',
            'lastname' => 'User',
            'is_admin' => 0,
            'tour_create' => 0,
            'tour_publish' => 0,
            'tour_manage' => 0,
            'tour_copy' => 0,
            'route_view_recording' => 0,
            'export_routes_own' => 0,
            'export_routes_public' => 0,
            'ai_use' => 0,
            'status_mail' => 0,
        ], $overrides);

        $stmt = $this->pdo->prepare(
            'INSERT INTO user (username, email, firstname, lastname, is_admin, tour_create, tour_publish, tour_manage, tour_copy, route_view_recording, export_routes_own, export_routes_public, ai_use, status_mail, password)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)'
        );
        $stmt->execute([
            $data['username'],
            $data['email'],
            $data['firstname'],
            $data['lastname'],
            $data['is_admin'],
            $data['tour_create'],
            $data['tour_publish'],
            $data['tour_manage'],
            $data['tour_copy'],
            $data['route_view_recording'],
            $data['export_routes_own'],
            $data['export_routes_public'],
            $data['ai_use'],
            $data['status_mail'],
        ]);

        return (int) $this->pdo->lastInsertId();
    }

    /**
     * @return int the new route's id
     */
    protected function createRoute(int $userId, array $overrides = []): int
    {
        $data = array_merge([
            'name' => 'Test Route ' . bin2hex(random_bytes(3)),
            'description' => '',
            'length' => 1000,
            'points' => '[]',
            'public' => 0,
            'color' => '#BF409F',
            'recorded_at' => null,
            'recording_duration_seconds' => null,
        ], $overrides);

        $stmt = $this->pdo->prepare(
            'INSERT INTO route (user_id, name, description, length, points, public, color, recorded_at, recording_duration_seconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([
            $userId,
            $data['name'],
            $data['description'],
            $data['length'],
            $data['points'],
            $data['public'],
            $data['color'],
            $data['recorded_at'],
            $data['recording_duration_seconds'],
        ]);

        return (int) $this->pdo->lastInsertId();
    }

    /**
     * Builds a minimal decoded-JWT-shaped auth payload, as
     * BaseController::requireAuthUser()/etc. expect on the "auth" request
     * attribute - for tests that call a controller method directly rather
     * than going through AuthMiddleware.
     */
    protected function authPayload(int $userId, array $overrides = []): array
    {
        return array_merge([
            'sub' => $userId,
            'username' => 'user' . $userId,
            'email' => 'user' . $userId . '@example.test',
            'firstname' => 'Test',
            'lastname' => 'User',
            'is_admin' => false,
            'tour_create' => false,
            'tour_publish' => false,
            'tour_manage' => false,
            'tour_copy' => false,
            'route_view_recording' => false,
            'export_routes_own' => false,
            'export_routes_public' => false,
            'ai_use' => false,
        ], $overrides);
    }

    /**
     * A TourDocumentService wired like App.php's, with whatever a test needs
     * of its own passed in (named arguments) and fresh repositories / a temp
     * map cache for the rest. Used to be the same 12-argument constructor
     * call copied into five test classes.
     */
    protected function tourDocuments(
        ?TourRepository $tours = null,
        ?ImageStorageService $poiImages = null,
        ?ImageStorageService $areaImages = null,
        ?RouteRepository $routes = null,
        ?PoiRepository $pois = null,
        ?AreaRepository $areas = null,
        ?string $mapsDir = null,
    ): TourDocumentService {
        $root = dirname(__DIR__);
        $images = $poiImages ?? new ImageStorageService(sys_get_temp_dir() . '/ytan-test-images');

        return new TourDocumentService(
            $tours ?? new TourRepository($this->pdo),
            $routes ?? new RouteRepository($this->pdo),
            $pois ?? new PoiRepository($this->pdo),
            $areas ?? new AreaRepository($this->pdo),
            $images,
            $areaImages ?? $images,
            new StaticMapImageService($mapsDir ?? sys_get_temp_dir() . '/ytan-test-maps', ''),
            new GithubFlavoredMarkdownConverter(),
            $root . '/public/markers',
            new Translator($root . '/resources/i18n', 'de'),
            $root . '/public/images/ytan-logo.png',
            'https://example.com',
        );
    }
}
