<?php

declare(strict_types=1);

namespace Ytan\Tests\Integration;

use Ytan\Exception\ForbiddenException;
use Ytan\Exception\ValidationException;
use Ytan\Http\Controllers\LandingAdminController;
use Ytan\Service\Landing\LandingCandidates;
use Ytan\Tests\RemovesDirectories;

/**
 * /admin/landing: candidates of tools/landing/scan_tile.py from a temporary
 * LANDING_DATA_DIR (two tiles), filtered by box and score, the bounds cache,
 * the test sites, and an empty answer without data.
 */
final class LandingAdminControllerTest extends ControllerTestCase
{
    use RemovesDirectories;

    private string $dir;
    private array $admin;

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = sys_get_temp_dir() . '/ytan-landing-' . bin2hex(random_bytes(4));
        mkdir($this->dir . '/candidates', 0777, true);
        $this->writeTile('650_40', [
            ['lat' => 59.10, 'lng' => 15.10, 'score' => 80, 'overnight' => 'tent', 'reed_m' => 0.0, 'island_ha' => 0.3],
            ['lat' => 59.11, 'lng' => 15.11, 'score' => 45, 'overnight' => 'none', 'reed_m' => null, 'island_ha' => null],
            ['lat' => 59.12, 'lng' => 15.12, 'score' => 60, 'overnight' => 'tent', 'island_ha' => 4.0],
        ]);
        $this->writeTile('660_50', [
            ['lat' => 60.00, 'lng' => 16.00, 'score' => 90, 'overnight' => 'poi', 'poi_id' => 7],
        ]);
        file_put_contents($this->dir . '/sites.json', json_encode(['testset' => [
            ['id' => 11, 'code' => '++', 'reason' => '', 'name' => 'Bay', 'lat' => 59.105, 'lng' => 15.105],
            ['id' => 12, 'code' => '--', 'reason' => 'Schilf 20 m', 'name' => 'Far', 'lat' => 61.0, 'lng' => 17.0],
        ]]));
        $this->admin = $this->authPayload($this->createUser(['is_admin' => 1]), ['is_admin' => true]);
    }

    protected function tearDown(): void
    {
        $this->rmrf($this->dir);
        parent::tearDown();
    }

    private function writeTile(string $tile, array $candidates): void
    {
        file_put_contents($this->dir . "/candidates/$tile.json", json_encode(['tile' => $tile, 'candidates' => $candidates]));
    }

    private function fetch(array $query, ?string $dir = null): array
    {
        $controller = new LandingAdminController(new LandingCandidates($dir ?? $this->dir));

        return $this->decode($controller->candidates($this->request('GET', '/x', $this->admin, null, $query), $this->response()))['data'];
    }

    public function testOnlyAdmins(): void
    {
        $controller = new LandingAdminController(new LandingCandidates($this->dir));
        $user = $this->authPayload($this->createUser());
        $this->expectException(ForbiddenException::class);
        $controller->candidates($this->request('GET', '/x', $user, null, ['south' => 59, 'west' => 15, 'north' => 59.2, 'east' => 15.2]), $this->response());
    }

    public function testBoxIsRequired(): void
    {
        $this->expectException(ValidationException::class);
        $this->fetch(['south' => 59]);
    }

    public function testCandidatesAndSitesInTheBox(): void
    {
        $data = $this->fetch(['south' => 59.0, 'west' => 15.0, 'north' => 59.2, 'east' => 15.2]);
        $this->assertTrue($data['available']);
        $this->assertFalse($data['too_large']);
        $this->assertSame([80, 45, 60], array_column($data['candidates'], 'score'));
        $this->assertSame('650_40', $data['candidates'][0]['tile']);
        $this->assertSame([11], array_column($data['sites'], 'id'));
        $this->assertCount(2, $data['tiles']);
        $this->assertTrue(is_file($this->dir . '/candidates/' . LandingCandidates::BOUNDS_FILE));
    }

    public function testMinScoreFilters(): void
    {
        $data = $this->fetch(['south' => 59.0, 'west' => 15.0, 'north' => 59.2, 'east' => 15.2, 'min_score' => 50]);
        $this->assertSame([80, 60], array_column($data['candidates'], 'score'));
    }

    public function testMinIslandHidesSmallIslandsButKeepsMainland(): void
    {
        $data = $this->fetch(['south' => 59.0, 'west' => 15.0, 'north' => 59.2, 'east' => 15.2, 'min_island_ha' => 1]);
        $this->assertSame([45, 60], array_column($data['candidates'], 'score'));
    }

    public function testATooLargeBoxGivesOnlyTheTiles(): void
    {
        $data = $this->fetch(['south' => 58.0, 'west' => 14.0, 'north' => 61.0, 'east' => 17.0]);
        $this->assertTrue($data['too_large']);
        $this->assertSame([], $data['candidates']);
        $this->assertSame(['650_40', '660_50'], array_column($data['tiles'], 'tile'));
        $this->assertSame([3, 1], array_column($data['tiles'], 'count'));
    }

    public function testAChangedFileRefreshesTheCachedBounds(): void
    {
        $this->fetch(['south' => 59.0, 'west' => 15.0, 'north' => 59.2, 'east' => 15.2]);
        $this->writeTile('650_40', [['lat' => 59.50, 'lng' => 15.50, 'score' => 70, 'overnight' => 'tent', 'note' => 'longer file']]);
        clearstatcache();
        $data = $this->fetch(['south' => 59.4, 'west' => 15.4, 'north' => 59.6, 'east' => 15.6]);
        $this->assertSame([70], array_column($data['candidates'], 'score'));
    }

    public function testNoDataDirectory(): void
    {
        $data = $this->fetch(['south' => 59.0, 'west' => 15.0, 'north' => 59.2, 'east' => 15.2], $this->dir . '/missing');
        $this->assertFalse($data['available']);
        $this->assertSame([], $data['candidates']);
        $this->assertSame([], $data['tiles']);
    }
}
