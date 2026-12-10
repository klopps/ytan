<?php

declare(strict_types=1);

namespace Ytan\Http\Controllers;

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Ytan\Exception\ValidationException;
use Ytan\Service\Landing\LandingCandidates;

/**
 * Backend of the admin map /admin/landing (templates/admin-landing.php): the
 * landing-site candidates of tools/landing/scan_tile.py and the user's test
 * sites, for judging the rules by eye. Read only, admin only; on a system
 * without LANDING_DATA_DIR/candidates (prod) everything is empty.
 */
final class LandingAdminController extends BaseController
{
    /** Largest box with single candidates (degrees per side) - beyond that only the tile overview. */
    public const MAX_BOX_DEGREES = 0.6;
    public const MAX_CANDIDATES = 5000;

    public function __construct(private readonly LandingCandidates $candidates)
    {
    }

    /** GET /admin/landing/candidates?south&west&north&east[&min_score][&min_island_ha] */
    public function candidates(Request $request, Response $response): Response
    {
        $this->requireAdmin($request);
        $params = $request->getQueryParams();
        $box = [];
        foreach (['south', 'west', 'north', 'east'] as $name) {
            if (!isset($params[$name]) || !is_numeric($params[$name])) {
                throw new ValidationException('south, west, north and east are required.');
            }
            $box[$name] = (float) $params[$name];
        }
        if ($box['north'] < $box['south'] || $box['east'] < $box['west']) {
            throw new ValidationException('The box is empty.');
        }
        $minScore = max(0, min(100, (int) ($params['min_score'] ?? 0)));
        $minIsland = is_numeric($params['min_island_ha'] ?? null) ? max(0.0, min(1000.0, (float) $params['min_island_ha'])) : 0.0;
        $tooLarge = $box['north'] - $box['south'] > self::MAX_BOX_DEGREES || $box['east'] - $box['west'] > self::MAX_BOX_DEGREES;
        $result = $tooLarge
            ? ['candidates' => [], 'truncated' => false]
            : $this->candidates->inBox($box['south'], $box['west'], $box['north'], $box['east'], $minScore, self::MAX_CANDIDATES, $minIsland);
        $sites = array_values(array_filter(
            $this->candidates->testSites(),
            fn (array $s) => $s['lat'] >= $box['south'] && $s['lat'] <= $box['north'] && $s['lng'] >= $box['west'] && $s['lng'] <= $box['east']
        ));

        return $this->json($response, ['data' => [
            'available' => $this->candidates->available(),
            'too_large' => $tooLarge,
            'tiles' => $this->candidates->tiles(),
            'sites' => $sites,
        ] + $result]);
    }
}
