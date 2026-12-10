<?php

declare(strict_types=1);

namespace Ytan;

use Dotenv\Dotenv;
use League\CommonMark\GithubFlavoredMarkdownConverter;
use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use PDO;
use Slim\App as SlimApp;
use Slim\Factory\AppFactory;
use Throwable;
use Ytan\Database\Connection;
use Ytan\Domain\Area\AreaRepository;
use Ytan\Domain\Poi\PoiRepository;
use Ytan\Domain\Route\RouteRepository;
use Ytan\Domain\Settings\SettingsRepository;
use Ytan\Domain\Tour\TourRepository;
use Ytan\Domain\User\UserRepository;
use Ytan\Domain\Weather\WeatherForecastRepository;
use Ytan\Exception\ApiException;
use Ytan\Http\Controllers\AdminController;
use Ytan\Http\Controllers\AreaController;
use Ytan\Http\Controllers\AuthController;
use Ytan\Http\Controllers\GeocodingController;
use Ytan\Http\Controllers\GpxExportController;
use Ytan\Http\Controllers\GpxImportController;
use Ytan\Http\Controllers\PoiController;
use Ytan\Http\Controllers\RouteController;
use Ytan\Http\Controllers\RouteMergeController;
use Ytan\Http\Controllers\RouteSplitController;
use Ytan\Http\Controllers\SettingsController;
use Ytan\Http\Controllers\TourController;
use Ytan\Http\Controllers\TranslationController;
use Ytan\Http\Controllers\UserController;
use Ytan\Http\Controllers\RadarController;
use Ytan\Http\Controllers\RadarSettingsController;
use Ytan\Http\Controllers\WindController;
use Ytan\Http\Controllers\WindSettingsController;
use Ytan\Http\Controllers\WeatherController;
use Ytan\Http\Controllers\WsiController;
use Ytan\Http\Middleware\AppVersionMiddleware;
use Ytan\Http\Controllers\LighthouseDuplicateController;
use Ytan\Http\Controllers\LighthouseImportController;
use Ytan\Domain\Poi\LighthouseDuplicateRepository;
use Ytan\Service\DataSourceText;
use Ytan\Service\LighthouseDuplicateService;
use Ytan\Http\Middleware\AuthMiddleware;
use Ytan\Http\Middleware\CompressionMiddleware;
use Ytan\Http\Middleware\ContentSecurityPolicyMiddleware;
use Ytan\Domain\LighthouseImport\LighthouseImportRepository;
use Ytan\Service\LighthouseImportService;
use Ytan\Service\LighthouseList\NgaMsiLightMapper;
use Ytan\Service\NgaMsi\CurlNgaMsiClient;
use Ytan\Service\NgaMsiImportService;
use Ytan\Http\Middleware\CorsMiddleware;
use Ytan\Service\GpxImportService;
use Ytan\Service\AuthService;
use Ytan\Service\RequestThrottle;
use Ytan\Service\JwtSecret;
use Ytan\Service\CaptchaService;
use Ytan\Service\CurlJsonHttpClient;
use Ytan\Service\GeocodingService;
use Ytan\Service\ImageReconciliationService;
use Ytan\Service\ImageStorageService;
use Ytan\Service\MailService;
use Ytan\Service\StaticMapImageService;
use Ytan\Service\TourDocumentService;
use Ytan\Service\TourNotificationService;
use Ytan\Service\TranslationRepository;
use Ytan\Service\TranslationUsageScanner;
use Ytan\Service\Translator;
use Ytan\Service\Weather\OpenMeteoWeatherProvider;
use Ytan\Service\Weather\SmhiWeatherProvider;
use Ytan\Service\Weather\WeatherRegionResolver;
use Ytan\Service\WeatherService;
use Ytan\Service\RadarJobRunner;
use Ytan\Service\RadarTileService;
use Ytan\Service\WindDataService;
use Ytan\Service\WsiRenderer;
use Ytan\Domain\Watch\WatchLinkRepository;
use Ytan\Service\UserGuideService;
use Ytan\Service\WatchKeyVault;
use Ytan\Http\Controllers\WatchController;

final class App
{
    public static function create(string $rootDir): SlimApp
    {
        if (is_file($rootDir . '/.env')) {
            Dotenv::createImmutable($rootDir)->load();
        }

        // Connects on first use - requests that never query (tiles, wind blocks) skip it.
        $pdo = new \Ytan\Database\LazyPdo(fn () => Connection::fromEnv());

        $appName = $_ENV['APP_NAME'] ?? 'YTAN';
        $appUrl = rtrim($_ENV['APP_URL'] ?? '', '/');

        $supportedLocales = array_map('trim', explode(',', $_ENV['SUPPORTED_LOCALES'] ?? 'en,de'));
        $locale = Translator::resolveLocale(
            $supportedLocales,
            // "settings" = the cookie's name before 2026-10-16 (public/js/settings.js).
            $_COOKIE['ytan_settings'] ?? $_COOKIE['settings'] ?? null,
            $_SERVER['HTTP_ACCEPT_LANGUAGE'] ?? null
        );
        $translator = new Translator($rootDir . '/resources/i18n', $locale);

        // Throws if JWT_SECRET is missing (no public fallback secret any more).
        $jwtKey = JwtSecret::key($_ENV['JWT_SECRET'] ?? null);

        $userRepository = new UserRepository($pdo);
        $mailService = new MailService(
            $_ENV['MAIL_HOST'] ?? '',
            (int) ($_ENV['MAIL_PORT'] ?? 587),
            $_ENV['MAIL_USERNAME'] ?? '',
            $_ENV['MAIL_PASSWORD'] ?? '',
            $_ENV['MAIL_FROM'] ?? '',
            $_ENV['MAIL_ENCRYPTION'] ?? 'tls',
            $appName,
            $appUrl,
            $rootDir,
            $locale,
            $supportedLocales
        );
        $authService = new AuthService(
            $userRepository,
            $jwtKey,
            (int) ($_ENV['JWT_TTL_SECONDS'] ?? 86400),
            $mailService,
            $appUrl
        );

        $c = new LazyContainer();
        self::registerServices($c, $rootDir, $pdo, $translator, $locale, $appName, $appUrl, $jwtKey, $userRepository, $mailService, $authService);

        // Route callables [SomeController::class, 'method'] are resolved
        // through $c, i.e. only for the route that matched.
        AppFactory::setContainer($c);
        $app = AppFactory::create();

        // When the app isn't served from the web root (e.g. Apache/XAMPP
        // serving this whole project as http://localhost/ytan/public/
        // instead of a vhost whose document root IS public/), routes like
        // "/" or "/api/v1/..." need the request's subdirectory prefix
        // stripped before Slim tries to match them against it.
        $scriptDir = str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? ''));
        $baseUrl = ($scriptDir === '' || $scriptDir === '/') ? '' : $scriptDir;
        if ($baseUrl !== '') {
            $app->setBasePath($baseUrl);
        }

        $app->addBodyParsingMiddleware();
        // No cross-origin access unless .env lists origins (the app itself is same-origin).
        $app->add(new CorsMiddleware($_ENV['ALLOWED_ORIGINS'] ?? ''));
        $app->add(new AppVersionMiddleware((int) ($_ENV['MIN_APP_VERSION_CODE'] ?? 0)));
        $app->add(new AuthMiddleware($authService));
        $app->add(new ContentSecurityPolicyMiddleware($baseUrl));
        // Inside compression: the tag is taken from the uncompressed body, a 304 is never zipped.
        $app->add(new \Ytan\Http\Middleware\ETagMiddleware());
        // Added after (= runs around) the middlewares above, so it compresses their final body.
        $app->add(new CompressionMiddleware());
        $app->addRoutingMiddleware();

        $displayErrors = ($_ENV['APP_DEBUG'] ?? 'false') === 'true';
        $errorMiddleware = $app->addErrorMiddleware($displayErrors, true, true);
        $errorMiddleware->setDefaultErrorHandler(
            function (Request $request, Throwable $exception) use ($app, $displayErrors) {
                [$status, $payload] = self::errorPayload($exception, $displayErrors);

                $response = $app->getResponseFactory()->createResponse($status);
                $response->getBody()->write(json_encode($payload));

                return $response->withHeader('Content-Type', 'application/json');
            }
        );

        self::registerRoutes($app, $c, $rootDir, $appName, $baseUrl, $translator);

        return $app;
    }

    /**
     * Everything the routes need, built on demand (LazyContainer): a request
     * only creates the controller of its route and what that needs. Shared
     * pieces are registered by class name, the per-entity image stores by
     * 'images.<entity>'. A new controller needs an entry here (AppWiringTest
     * fails for a route whose class has none).
     */
    private static function registerServices(
        LazyContainer $c,
        string $rootDir,
        PDO $pdo,
        Translator $translator,
        string $locale,
        string $appName,
        string $appUrl,
        string $jwtKey,
        UserRepository $userRepository,
        MailService $mailService,
        AuthService $authService,
    ): void {
        $c->set(UserRepository::class, fn () => $userRepository);
        $c->set(MailService::class, fn () => $mailService);

        $c->set(TourRepository::class, fn () => new TourRepository($pdo));
        $c->set(PoiRepository::class, fn () => new PoiRepository($pdo));
        $c->set(RouteRepository::class, fn () => new RouteRepository($pdo));
        $c->set(AreaRepository::class, fn () => new AreaRepository($pdo));
        $c->set(SettingsRepository::class, fn () => new SettingsRepository($pdo));
        $c->set(\Ytan\Http\Controllers\AdminHealthController::class, fn ($c) => new \Ytan\Http\Controllers\AdminHealthController(
            new \Ytan\Service\AdminHealthService($rootDir, $c->get(SettingsRepository::class), $pdo, \Ytan\Service\AdminHealthService::errorLogFiles(
                (string) ini_get('error_log'),
                \Ytan\Service\Log\LogFileService::parseExtraFiles((string) ($_ENV['ADMIN_LOG_FILES'] ?? ''))
            )),
        ));
        $c->set(LighthouseImportRepository::class, fn () => new LighthouseImportRepository($pdo));
        $c->set(RequestThrottle::class, fn () => new RequestThrottle($pdo));
        $c->set(CaptchaService::class, fn () => new CaptchaService($jwtKey));
        $c->set(TourNotificationService::class, fn ($c) => new TourNotificationService($c->get(UserRepository::class), $c->get(MailService::class), $appUrl));
        // One ImageStorageService instance per entity type - the class
        // itself is entity-agnostic, only the storage subdirectory differs.
        foreach (['tour', 'poi', 'route', 'area'] as $entity) {
            $c->set("images.$entity", fn () => new ImageStorageService($rootDir . "/storage/$entity-images"));
        }
        $c->set(CurlJsonHttpClient::class, fn () => new CurlJsonHttpClient());
        $c->set(GeocodingService::class, fn ($c) => new GeocodingService($rootDir . '/storage/geocoding-cache', $c->get(CurlJsonHttpClient::class), $locale));

        $c->set(\Ytan\Service\Water\WaterDistanceService::class, fn () => new \Ytan\Service\Water\WaterDistanceService(
            $rootDir . '/storage/water/water-index.bin',
            $rootDir . '/storage/water/water-index.json'
        ));
        $c->set(\Ytan\Service\Water\PoiWaterDistanceService::class, fn ($c) => new \Ytan\Service\Water\PoiWaterDistanceService(
            $c->get(\Ytan\Service\Water\WaterDistanceService::class),
            new \Ytan\Domain\Poi\PoiWaterDistanceRepository($pdo),
            $c->get(SettingsRepository::class)
        ));
        $c->set(\Ytan\Http\Controllers\WaterIndexAdminController::class, fn ($c) => new \Ytan\Http\Controllers\WaterIndexAdminController(
            $c->get(\Ytan\Service\Water\WaterDistanceService::class),
            new \Ytan\Domain\Water\WaterCorrectionRepository($pdo),
            $c->get(\Ytan\Service\Water\PoiWaterDistanceService::class),
            $rootDir . '/storage/water/water-corrections.json',
            \Ytan\Service\Log\ImportLog::file($rootDir, 'water-corrections')
        ));
        $c->set(\Ytan\Http\Controllers\LandingAdminController::class, fn ($c) => new \Ytan\Http\Controllers\LandingAdminController(
            new \Ytan\Service\Landing\LandingCandidates(($_ENV['LANDING_DATA_DIR'] ?? '') !== '' ? (string) $_ENV['LANDING_DATA_DIR'] : $rootDir . '/storage/landing')
        ));
        $c->set(PoiController::class, fn ($c) => new PoiController($c->get(PoiRepository::class), $c->get('images.poi'), $c->get(\Ytan\Service\Water\PoiWaterDistanceService::class)));
        $c->set(RouteController::class, fn ($c) => new RouteController(
            $c->get(RouteRepository::class),
            $c->get(TourRepository::class),
            $c->get(CaptchaService::class),
            $c->get(TourNotificationService::class),
            $c->get('images.route')
        ));
        $c->set(TourController::class, fn ($c) => new TourController(
            $c->get(TourRepository::class),
            $c->get('images.tour'),
            new TourDocumentService(
                $c->get(TourRepository::class),
                $c->get(RouteRepository::class),
                $c->get(PoiRepository::class),
                $c->get(AreaRepository::class),
                $c->get('images.poi'),
                $c->get('images.area'),
                new StaticMapImageService(
                    $rootDir . '/storage/static-maps-cache',
                    $_ENV['MAPS_STATIC_API_KEY'] ?? ''
                ),
                new GithubFlavoredMarkdownConverter(),
                $rootDir . '/public/markers',
                // Fixed to German rather than the request-resolved $locale above -
                // the rest of the document's text (e.g. "Länge") is hardcoded
                // German too, so this keeps it internally consistent.
                new Translator($rootDir . '/resources/i18n', 'de'),
                $rootDir . '/public/images/ytan-logo.png',
                $appUrl
            )
        ));
        $c->set(AreaController::class, fn ($c) => new AreaController($c->get(AreaRepository::class), $c->get('images.area')));
        $c->set(\Ytan\Http\Controllers\MapChangesController::class, fn ($c) => new \Ytan\Http\Controllers\MapChangesController(
            new \Ytan\Domain\MapChangeRepository($pdo),
            $c->get(PoiRepository::class),
            $c->get(RouteRepository::class),
            $c->get(AreaRepository::class),
        ));
        $c->set(LighthouseImportController::class, fn ($c) => new LighthouseImportController(
            $c->get(LighthouseImportRepository::class),
            new LighthouseImportService($c->get(LighthouseImportRepository::class), $c->get(PoiRepository::class), $pdo),
            new NgaMsiImportService(
                new CurlNgaMsiClient(),
                $c->get(LighthouseImportRepository::class),
                new NgaMsiLightMapper(),
                $rootDir . '/storage/nga-msi-last-request'
            ),
            \Ytan\Service\Log\ImportLog::file($rootDir, 'lighthouse-import'),
            new \Ytan\Service\NationalLightsImportService(
                new \Ytan\Service\NationalLights\CurlNationalLightsClient(),
                $c->get(LighthouseImportRepository::class),
                new \Ytan\Service\LighthouseList\FinnishLightMapper(),
                new \Ytan\Service\LighthouseList\NorwegianLightMapper(),
                $rootDir . '/storage/national-lights-last-request'
            )
        ));
        $c->set(\Ytan\Domain\ClubImport\ClubImportRepository::class, fn () => new \Ytan\Domain\ClubImport\ClubImportRepository($pdo));
        $c->set(\Ytan\Http\Controllers\ClubImportController::class, fn ($c) => new \Ytan\Http\Controllers\ClubImportController(
            $c->get(\Ytan\Domain\ClubImport\ClubImportRepository::class),
            new \Ytan\Service\ClubImportService($c->get(\Ytan\Domain\ClubImport\ClubImportRepository::class), $c->get(PoiRepository::class), $pdo),
            \Ytan\Service\Log\ImportLog::file($rootDir, 'club-import')
        ));
        $c->set(\Ytan\Domain\ShelterImport\ShelterImportRepository::class, fn ($c) => new \Ytan\Domain\ShelterImport\ShelterImportRepository($pdo, $c->get(\Ytan\Service\Water\WaterDistanceService::class)));
        $c->set(\Ytan\Http\Controllers\ShelterImportController::class, function ($c) use ($rootDir, $pdo) {
            $staging = $c->get(\Ytan\Domain\ShelterImport\ShelterImportRepository::class);

            return new \Ytan\Http\Controllers\ShelterImportController(
                $staging,
                new \Ytan\Service\ShelterImportService($staging, $c->get(PoiRepository::class), $c->get(\Ytan\Service\Water\PoiWaterDistanceService::class), $pdo),
                new \Ytan\Service\ShelterSourceImportService($staging, [
                    new \Ytan\Service\ShelterList\GeoFaShelterSource(),
                    new \Ytan\Service\ShelterList\NvvShelterSource(),
                    new \Ytan\Service\ShelterList\KartverketShelterSource(),
                    new \Ytan\Service\ShelterList\LipasShelterSource(),
                ]),
                $c->get(\Ytan\Service\Water\WaterDistanceService::class),
                \Ytan\Service\Log\ImportLog::file($rootDir, 'shelter-import')
            );
        });
        $c->set(\Ytan\Domain\CampsiteImport\CampsiteImportRepository::class, fn ($c) => new \Ytan\Domain\CampsiteImport\CampsiteImportRepository($pdo, $c->get(\Ytan\Service\Water\WaterDistanceService::class)));
        $c->set(\Ytan\Http\Controllers\CampsiteImportController::class, function ($c) use ($rootDir, $pdo) {
            $staging = $c->get(\Ytan\Domain\CampsiteImport\CampsiteImportRepository::class);

            return new \Ytan\Http\Controllers\CampsiteImportController(
                $staging,
                new \Ytan\Service\CampsiteImportService($staging, $c->get(PoiRepository::class), $c->get(\Ytan\Service\Water\PoiWaterDistanceService::class), $pdo),
                $c->get(\Ytan\Service\Water\WaterDistanceService::class),
                \Ytan\Service\Log\ImportLog::file($rootDir, 'campsite-import')
            );
        });
        $c->set(LighthouseDuplicateController::class, fn ($c) => new LighthouseDuplicateController(
            new LighthouseDuplicateService(
                $c->get(PoiRepository::class),
                new LighthouseDuplicateRepository($pdo),
                $c->get('images.poi'),
                $pdo
            )
        ));
        $c->set(\Ytan\Http\Controllers\OsmImportJobController::class, fn ($c) => new \Ytan\Http\Controllers\OsmImportJobController(
            new \Ytan\Service\Overpass\OsmImportJob($rootDir),
            fn (string $log) => \Ytan\Service\Log\ImportLog::file($rootDir, $log)
        ));
        $c->set(\Ytan\Http\Controllers\LogController::class, fn ($c) => new \Ytan\Http\Controllers\LogController(
            new \Ytan\Service\Log\LogFileService(
                $rootDir . '/storage/logs',
                (string) ini_get('error_log'),
                \Ytan\Service\Log\LogFileService::parseExtraFiles((string) ($_ENV['ADMIN_LOG_FILES'] ?? ''))
            )
        ));
        $c->set(AdminController::class, fn ($c) => new AdminController(
            new ImageReconciliationService([
                'tour' => ['repository' => $c->get(TourRepository::class), 'images' => $c->get('images.tour')],
                'poi' => ['repository' => $c->get(PoiRepository::class), 'images' => $c->get('images.poi')],
                'route' => ['repository' => $c->get(RouteRepository::class), 'images' => $c->get('images.route')],
                'area' => ['repository' => $c->get(AreaRepository::class), 'images' => $c->get('images.area')],
            ]),
            $c->get(PoiRepository::class),
            $c->get(RouteRepository::class),
            $c->get(AreaRepository::class),
            $c->get(TourRepository::class),
            $c->get(UserRepository::class),
            $c->get(\Ytan\Service\Water\WaterDistanceService::class),
        ));
        $c->set(AuthController::class, fn ($c) => new AuthController($authService, $userRepository, $mailService, $appUrl, $c->get(RequestThrottle::class)));
        $c->set(\Ytan\Service\AccountDeletionService::class, fn ($c) => new \Ytan\Service\AccountDeletionService($pdo, $c->get(TourRepository::class), [
            'tour' => $c->get('images.tour'),
            'route' => $c->get('images.route'),
            'area' => $c->get('images.area'),
            'poi' => $c->get('images.poi'),
        ]));
        $c->set(UserController::class, fn ($c) => new UserController($userRepository, $mailService, $authService, $appUrl, $c->get(\Ytan\Service\AccountDeletionService::class)));
        $c->set(\Ytan\Http\Controllers\AccountDeletionController::class, fn ($c) => new \Ytan\Http\Controllers\AccountDeletionController(
            $userRepository,
            $c->get(\Ytan\Service\AccountDeletionService::class),
            $mailService,
            $appUrl,
            $c->get(RequestThrottle::class),
        ));
        $c->set(RadarController::class, fn () => new RadarController(new RadarTileService($rootDir . '/storage/radar')));
        $c->set(WindSettingsController::class, fn ($c) => new WindSettingsController($c->get(SettingsRepository::class), $rootDir . '/storage/radar', $rootDir . '/storage/wind', new RadarJobRunner($rootDir, 'wind')));
        $c->set(\Ytan\Http\Controllers\WorkerSettingsController::class, fn ($c) => new \Ytan\Http\Controllers\WorkerSettingsController($c->get(SettingsRepository::class), $rootDir . '/storage'));
        $c->set(WindController::class, fn () => new WindController(new WindDataService($rootDir . '/storage/wind')));
        $c->set(WsiController::class, fn () => new WsiController(new WsiRenderer($rootDir . '/public/images/wsi')));
        $c->set(SettingsController::class, fn ($c) => new SettingsController($c->get(SettingsRepository::class)));
        $c->set(RadarSettingsController::class, fn ($c) => new RadarSettingsController($c->get(SettingsRepository::class), $rootDir . '/storage/radar', new RadarJobRunner($rootDir)));
        $c->set(GpxExportController::class, fn ($c) => new GpxExportController($c->get(RouteRepository::class), $c->get(TourRepository::class), $c->get(SettingsRepository::class), $appName));
        $c->set(RouteSplitController::class, fn ($c) => new RouteSplitController($c->get(RouteRepository::class), $c->get(TourRepository::class), $c->get('images.route'), $pdo));
        $c->set(RouteMergeController::class, fn ($c) => new RouteMergeController($c->get(RouteRepository::class), $c->get(TourRepository::class), $c->get('images.route'), $c->get(SettingsRepository::class), $c->get(TourNotificationService::class), $pdo));
        $c->set(\Ytan\Http\Controllers\AutorouteController::class, fn ($c) => new \Ytan\Http\Controllers\AutorouteController(
            new \Ytan\Service\Water\Autorouter($c->get(\Ytan\Service\Water\WaterDistanceService::class)),
            $userRepository,
            $c->get(SettingsRepository::class),
            $c->get(RequestThrottle::class)
        ));
        $c->set(\Ytan\Http\Controllers\WaterReachController::class, function ($c) use ($rootDir, $userRepository) {
            $water = $c->get(\Ytan\Service\Water\WaterDistanceService::class);
            $weather = $c->get(WeatherService::class);
            $tides = $c->get('tides.routecheck');

            return new \Ytan\Http\Controllers\WaterReachController(
                new \Ytan\Service\Water\WaterReach($water, new \Ytan\Service\Water\Autorouter($water)),
                $userRepository,
                $c->get(SettingsRepository::class),
                $c->get(RequestThrottle::class),
                // reach with wind and current: the wind job's blocks, the weather forecast as the fallback
                new \Ytan\Service\Wind\WindSampler($rootDir . '/storage/wind', fn (float $lat, float $lng) => $weather->getForecast($lat, $lng)),
                new \Ytan\Service\Tide\TidalRiver(
                    fn (float $lat, float $lng, int $maxMeters) => $water->nearestSea($lat, $lng, $maxMeters),
                    fn (float $lat, float $lng, ?array $coast, int $from, int $to, int $maxStation) => $tides->tide($lat, $lng, $coast, $from, $to, $maxStation),
                ),
            );
        });
        $c->set(GpxImportController::class, fn ($c) => new GpxImportController($c->get(RouteRepository::class), $c->get(TourRepository::class), $c->get(PoiRepository::class), new GpxImportService(), $pdo, \Ytan\Service\Log\ImportLog::file($rootDir, 'gpx-import'), new \Ytan\Service\Water\AutorouteApplier(
            new \Ytan\Service\Water\Autorouter($c->get(\Ytan\Service\Water\WaterDistanceService::class)),
            $userRepository,
            $c->get(SettingsRepository::class)
        )));
        $c->set(TranslationController::class, fn () => new TranslationController(
            new TranslationRepository($rootDir . '/resources/i18n'),
            new TranslationUsageScanner($rootDir)
        ));
        $c->set(WeatherService::class, fn ($c) => new WeatherService(
            new WeatherForecastRepository($pdo),
            new WeatherRegionResolver($c->get(GeocodingService::class)),
            new OpenMeteoWeatherProvider($c->get(CurlJsonHttpClient::class)),
            new SmhiWeatherProvider($c->get(CurlJsonHttpClient::class)),
            new \Ytan\Service\Weather\FmiWeatherProvider(new \Ytan\Service\Tide\CurlTideHttp()),
            new \Ytan\Service\Weather\WeatherFailureMemory($rootDir . '/storage/weather-failures'),
        ));
        // tide times of the national services (DE, DK, NL, IE, UK, NO, PT, ES-Galicia), then YTAN's own harmonic
        // prediction from TICON-4 gauge constants (worldwide), then TidesAtlas for French places TICON has no
        // gauge near - the Routencheck adds Open-Meteo as the last source, the weather
        // timeline keeps Open-Meteo's own curve when none of them has a gauge
        $c->set('tides.national.sources', function ($c) use ($rootDir) {
            $tideCache = new \Ytan\Service\Tide\TideCache($rootDir . '/storage/tide-cache');
            $tideHttp = new \Ytan\Service\Tide\CurlTideHttp();

            return [
                new \Ytan\Service\Tide\BshTideSource($rootDir . '/storage/tide-cache', $c->get(CurlJsonHttpClient::class)),
                new \Ytan\Service\Tide\DmiTideSource($tideCache, $tideHttp),
                new \Ytan\Service\Tide\RwsTideSource($tideCache, $tideHttp),
                new \Ytan\Service\Tide\MarineInstituteTideSource($tideCache, $tideHttp),
                // UK: free Discovery tier, key in .env, no caching allowed
                new \Ytan\Service\Tide\UkhoTideSource((string) ($_ENV['UKHO_API_KEY'] ?? ''), $tideHttp),
                new \Ytan\Service\Tide\KartverketTideSource($tideCache, $tideHttp),
                // PT: undocumented internal API of hidrografico.pt (user's decision 2026-11-15)
                new \Ytan\Service\Tide\IhTideSource($tideCache, $tideHttp),
                // ES, Galicia only: MeteoGalicia MeteoSIX v5, personal free key in .env
                new \Ytan\Service\Tide\MeteoGaliciaTideSource((string) ($_ENV['METEOSIX_API_KEY'] ?? ''), $tideCache, $tideHttp),
                // worldwide: own prediction from TICON-4 (CC BY 4.0, resources/tide/ticon4.json, bin/build-ticon.php)
                new \Ytan\Service\Tide\TiconTideSource($rootDir . '/resources/tide/ticon4.json'),
                // FR: TidesAtlas Free Web plan (25 requests/day, cached; user's decision 2026-11-16)
                new \Ytan\Service\Tide\TidesAtlasTideSource((string) ($_ENV['TIDESATLAS_API_KEY'] ?? ''), $tideCache, $tideHttp),
            ];
        });
        $c->set(WeatherController::class, fn ($c) => new WeatherController(
            $c->get(WeatherService::class),
            $c->get(RequestThrottle::class),
            new \Ytan\Service\Tide\WeatherTideOverlay(new \Ytan\Service\Tide\TideService($c->get('tides.national.sources'))),
            $c->get(SettingsRepository::class),
        ));

        // tide times of the Routencheck and the etmal reach with current: national sources
        // first, Open-Meteo everywhere else
        $c->set('tides.routecheck', function ($c) use ($rootDir) {
            $weather = $c->get(WeatherService::class);

            return new \Ytan\Service\Tide\TideService([
                ...$c->get('tides.national.sources'),
                // FR model (Licence Ouverte): only where no gauge source answered; 2-10 s per
                // request, times approximate - so not in the weather timeline's list
                new \Ytan\Service\Tide\IfremerMarsTideSource(
                    new \Ytan\Service\Tide\TideCache($rootDir . '/storage/tide-cache'),
                    new \Ytan\Service\Tide\CurlTideHttp(),
                ),
                new \Ytan\Service\Tide\OpenMeteoTideSource(fn (float $lat, float $lng) => $weather->getForecast($lat, $lng)),
            ]);
        });

        // Routencheck (routencheck.md): traffic light + AI text for a route and day.
        $c->set(\Ytan\Service\Ai\AiClient::class, fn () => \Ytan\Service\Ai\AnthropicAiClient::fromEnv());
        $c->set(\Ytan\Domain\Ai\AiUsageRepository::class, fn () => new \Ytan\Domain\Ai\AiUsageRepository($pdo));
        $c->set(\Ytan\Service\Ai\RouteBriefingService::class, function ($c) use ($rootDir, $translator) {
            $water = $c->get(\Ytan\Service\Water\WaterDistanceService::class);
            $pois = $c->get(PoiRepository::class);
            $weather = $c->get(WeatherService::class);
            $typeLabel = fn (int $type) => $translator->t('app.poitype.' . $type);
            // river gauges of the German federal waterways (high water hint)
            $gauges = new \Ytan\Service\River\PegelonlineGauges(
                new \Ytan\Service\Tide\CurlTideHttp(),
                new \Ytan\Service\Tide\TideCache($rootDir . '/storage/tide-cache'),
            );
            $tides = $c->get('tides.routecheck');

            return new \Ytan\Service\Ai\RouteBriefingService(
                new \Ytan\Service\Ai\RouteBriefingBuilder(
                    fn (float $lat, float $lng) => $weather->getForecast($lat, $lng),
                    fn (array $position, float $bearing) => $water->openWaterAlong($position[0], $position[1], $bearing),
                    fn (float $south, float $north, float $west, float $east, array $types, ?int $userId) => array_map(
                        fn (array $poi) => $poi + ['type_label' => $typeLabel((int) $poi['poitype_id'])],
                        $pois->findInBox($south, $north, $west, $east, $types, $userId)
                    ),
                    fn (float $lat, float $lng, int $maxMeters) => $water->flowAt($lat, $lng, $maxMeters),
                    fn (float $lat, float $lng, int $maxMeters) => $water->nearestSea($lat, $lng, $maxMeters),
                    fn (float $lat, float $lng, ?array $coast, int $from, int $to, int $maxStation) => $tides->tide($lat, $lng, $coast, $from, $to, $maxStation),
                    fn (float $lat, float $lng, int $maxMeters) => $gauges->nearest($lat, $lng, $maxMeters),
                ),
                $c->get(\Ytan\Service\Ai\AiClient::class),
                new \Ytan\Service\Ai\AiTextCache($rootDir . '/storage/ai-cache'),
                $c->get(\Ytan\Domain\Ai\AiUsageRepository::class),
                $c->get(SettingsRepository::class),
                new \Ytan\Service\Log\LogWriter($rootDir . '/storage/logs/ai.log'),
            );
        });
        $c->set(\Ytan\Http\Controllers\AiBriefingController::class, fn ($c) => new \Ytan\Http\Controllers\AiBriefingController(
            $c->get(RouteRepository::class),
            $c->get(UserRepository::class),
            $c->get(SettingsRepository::class),
            $c->get(\Ytan\Service\Ai\RouteBriefingService::class),
            $translator->locale(),
        ));
        $c->set(\Ytan\Http\Controllers\AiAdminController::class, fn ($c) => new \Ytan\Http\Controllers\AiAdminController(
            $c->get(SettingsRepository::class),
            $c->get(\Ytan\Domain\Ai\AiUsageRepository::class),
            $c->get(\Ytan\Service\Ai\AiClient::class),
        ));
        $c->set(GeocodingController::class, fn ($c) => new GeocodingController($c->get(GeocodingService::class), $c->get(RequestThrottle::class)));
        $c->set(WatchController::class, fn ($c) => new WatchController(new WatchLinkRepository($pdo), $c->get(RouteRepository::class), $c->get(TourRepository::class), new WatchKeyVault((string) $_ENV['JWT_SECRET'])));

    }

    /**
     * Every route: API endpoints as [SomeController::class, 'method'] (built
     * through the container only when matched), server-rendered pages as
     * closures around $render/$renderAdmin.
     */
    private static function registerRoutes(
        SlimApp $app,
        LazyContainer $c,
        string $rootDir,
        string $appName,
        string $baseUrl,
        Translator $translator,
    ): void {
        $app->get('/api/v1/health', fn (Request $req, Response $res) => self::jsonOk($res, ['status' => 'ok']));

        // Content-Security-Policy violation reports (report-uri of
        // ContentSecurityPolicy): written to the PHP error log, shortened
        // and rate-limited per IP; always 204, also when throttled.
        $app->post('/api/v1/csp-report', function (Request $req, Response $res) use ($c) {
            try {
                $c->get(RequestThrottle::class)->hit(RequestThrottle::CSP_REPORT, (string) ($req->getServerParams()['REMOTE_ADDR'] ?? ''));
                $report = mb_substr(preg_replace('/\s+/', ' ', (string) $req->getBody()), 0, 2000);
                error_log('YTAN CSP violation: ' . $report);
            } catch (\Ytan\Exception\TooManyRequestsException) {
                // dropped
            }

            return $res->withStatus(204);
        });

        $app->post('/api/v1/auth/login', [AuthController::class, 'login']);
        $app->get('/api/v1/auth/me', [AuthController::class, 'me']);
        $app->get('/api/v1/auth/default-speed', [AuthController::class, 'defaultSpeed']);
        $app->put('/api/v1/auth/default-speed', [AuthController::class, 'setDefaultSpeed']);
        $app->get('/api/v1/auth/autoroute', [\Ytan\Http\Controllers\AutorouteController::class, 'preferences']);
        $app->put('/api/v1/auth/autoroute', [\Ytan\Http\Controllers\AutorouteController::class, 'savePreferences']);
        $app->post('/api/v1/routes/autoroute/check', [\Ytan\Http\Controllers\AutorouteController::class, 'check']);
        $app->post('/api/v1/routes/autoroute', [\Ytan\Http\Controllers\AutorouteController::class, 'route']);
        // Etmal: the user's distance per day and the reach lines over water (map context menu)
        $app->get('/api/v1/auth/etmal', [\Ytan\Http\Controllers\WaterReachController::class, 'etmal']);
        $app->put('/api/v1/auth/etmal', [\Ytan\Http\Controllers\WaterReachController::class, 'saveEtmal']);
        $app->post('/api/v1/water/reach', [\Ytan\Http\Controllers\WaterReachController::class, 'reach']);
        $app->get('/api/v1/auth/paddle-level', [\Ytan\Http\Controllers\AiBriefingController::class, 'paddleLevel']);
        $app->put('/api/v1/auth/paddle-level', [\Ytan\Http\Controllers\AiBriefingController::class, 'setPaddleLevel']);
        $app->post('/api/v1/auth/forgot-password', [AuthController::class, 'forgotPassword']);
        $app->post('/api/v1/auth/set-password', [AuthController::class, 'setPassword']);
        $app->put('/api/v1/auth/password', [AuthController::class, 'changePassword']);
        $app->post('/api/v1/auth/logout-all', [AuthController::class, 'logoutEverywhere']);
        $app->put('/api/v1/auth/profile', [AuthController::class, 'updateProfile']);
        $app->delete('/api/v1/auth/email-change', [AuthController::class, 'cancelEmailChange']);
        $app->post('/api/v1/auth/confirm-email-change', [AuthController::class, 'confirmEmailChange']);
        $app->get('/api/v1/auth/account-deletion', [\Ytan\Http\Controllers\AccountDeletionController::class, 'status']);
        $app->post('/api/v1/auth/account-deletion', [\Ytan\Http\Controllers\AccountDeletionController::class, 'requestDeletion']);
        $app->delete('/api/v1/auth/account-deletion', [\Ytan\Http\Controllers\AccountDeletionController::class, 'cancelDeletion']);
        $app->post('/api/v1/auth/confirm-account-deletion', [\Ytan\Http\Controllers\AccountDeletionController::class, 'confirmDeletion']);

        $app->get('/api/v1/pois', [PoiController::class, 'index']);
        $app->get('/api/v1/pois/bounds', [PoiController::class, 'bounds']);
        $app->get('/api/v1/pois/{id}', [PoiController::class, 'show']);
        $app->post('/api/v1/pois', [PoiController::class, 'create']);
        $app->put('/api/v1/pois/{id}', [PoiController::class, 'update']);
        $app->delete('/api/v1/pois/{id}', [PoiController::class, 'delete']);
        $app->post('/api/v1/pois/{id}/images', [PoiController::class, 'uploadImage']);
        $app->get('/api/v1/pois/{id}/images', [PoiController::class, 'listImages']);
        $app->get('/api/v1/pois/{id}/images/{imageId}', [PoiController::class, 'showImage']);
        $app->delete('/api/v1/pois/{id}/images/{imageId}', [PoiController::class, 'deleteImage']);

        $app->get('/api/v1/routes', [RouteController::class, 'index']);
        $app->get('/api/v1/routes/{id}', [RouteController::class, 'show']);
        $app->post('/api/v1/routes', [RouteController::class, 'create']);
        $app->put('/api/v1/routes/{id}', [RouteController::class, 'update']);
        $app->delete('/api/v1/routes/{id}', [RouteController::class, 'delete']);
        $app->post('/api/v1/routes/{id}/images', [RouteController::class, 'uploadImage']);
        $app->get('/api/v1/routes/{id}/images', [RouteController::class, 'listImages']);
        $app->get('/api/v1/routes/{id}/gpx', [GpxExportController::class, 'routeGpx']);
        $app->post('/api/v1/routes/{id}/briefing', [\Ytan\Http\Controllers\AiBriefingController::class, 'briefing']);
        $app->post('/api/v1/routes/{id}/split', [RouteSplitController::class, 'split']);
        $app->post('/api/v1/routes/{id}/merge', [RouteMergeController::class, 'merge']);
        $app->get('/api/v1/routes/{id}/images/{imageId}', [RouteController::class, 'showImage']);
        $app->delete('/api/v1/routes/{id}/images/{imageId}', [RouteController::class, 'deleteImage']);

        $app->get('/api/v1/tours', [TourController::class, 'index']);
        $app->get('/api/v1/tours/{id}', [TourController::class, 'show']);
        $app->post('/api/v1/tours', [TourController::class, 'create']);
        $app->put('/api/v1/tours/{id}', [TourController::class, 'update']);
        $app->delete('/api/v1/tours/{id}', [TourController::class, 'delete']);
        $app->post('/api/v1/tours/{id}/routes', [TourController::class, 'addRoute']);
        $app->delete('/api/v1/tours/{id}/routes/{routeId}', [TourController::class, 'removeRoute']);
        $app->put('/api/v1/tours/{id}/routes/order', [TourController::class, 'reorderRoutes']);
        $app->put('/api/v1/tours/{id}/publish', [TourController::class, 'publish']);
        $app->post('/api/v1/tours/{id}/copy', [TourController::class, 'copy']);
        $app->post('/api/v1/tours/{id}/images', [TourController::class, 'uploadImage']);
        $app->get('/api/v1/tours/{id}/images/{imageId}', [TourController::class, 'showImage']);
        $app->delete('/api/v1/tours/{id}/images/{imageId}', [TourController::class, 'deleteImage']);
        $app->put('/api/v1/tours/{id}/images/order', [TourController::class, 'reorderImages']);
        $app->get('/api/v1/tours/{id}/document', [TourController::class, 'document']);
        $app->get('/api/v1/tours/{id}/gpx', [GpxExportController::class, 'tourGpx']);
        $app->post('/api/v1/gpx/preview', [GpxImportController::class, 'preview']);
        $app->post('/api/v1/gpx/import', [GpxImportController::class, 'import']);

        $app->get('/api/v1/map/changes', [\Ytan\Http\Controllers\MapChangesController::class, 'changes']);
        $app->get('/api/v1/areas', [AreaController::class, 'index']);
        $app->get('/api/v1/areas/{id}', [AreaController::class, 'show']);
        $app->post('/api/v1/areas', [AreaController::class, 'create']);
        $app->put('/api/v1/areas/{id}', [AreaController::class, 'update']);
        $app->delete('/api/v1/areas/{id}', [AreaController::class, 'delete']);
        $app->post('/api/v1/areas/{id}/images', [AreaController::class, 'uploadImage']);
        $app->get('/api/v1/areas/{id}/images', [AreaController::class, 'listImages']);
        $app->get('/api/v1/areas/{id}/images/{imageId}', [AreaController::class, 'showImage']);
        $app->delete('/api/v1/areas/{id}/images/{imageId}', [AreaController::class, 'deleteImage']);

        $app->get('/api/v1/users', [UserController::class, 'index']);
        $app->get('/api/v1/users/{id}', [UserController::class, 'show']);
        $app->post('/api/v1/users', [UserController::class, 'create']);
        $app->put('/api/v1/users/{id}', [UserController::class, 'update']);
        $app->delete('/api/v1/users/{id}', [UserController::class, 'delete']);
        $app->put('/api/v1/users/{id}/password', [UserController::class, 'setPassword']);
        $app->post('/api/v1/users/{id}/send-reset', [UserController::class, 'sendResetEmail']);

        $app->get('/api/v1/wsi/{code}', [WsiController::class, 'show']);

        $app->get('/api/v1/weather', [WeatherController::class, 'show']);
        $app->get('/api/v1/radar/manifest', [RadarController::class, 'manifest']);
        $app->get('/api/v1/radar/tiles/{frame:[of][0-9-]+}/{z:[0-9]+}/{x:[0-9]+}/{y:[0-9]+}.png', [RadarController::class, 'tile']);
        // Wind overlay (tools/wind/): manifest, the L0 overview of an hour, and L1/L2 blocks
        $app->get('/api/v1/wind/manifest', [WindController::class, 'manifest']);
        $app->get('/api/v1/wind/{run:[0-9]{12}}/{level:L0}/{hour:[0-9]{3}}', [WindController::class, 'block']);
        $app->get('/api/v1/wind/{run:[0-9]{12}}/{level:L[12]}/{hour:[0-9]{3}}/{block:[0-9]+_[0-9]+}', [WindController::class, 'block']);
        $app->get('/api/v1/geocode/reverse', [GeocodingController::class, 'reverse']);

        $app->get('/api/v1/watch', [WatchController::class, 'status']);
        $app->post('/api/v1/watch/token', [WatchController::class, 'createToken']);
        $app->get('/api/v1/watch/settings-file', [WatchController::class, 'settingsFile']);
        $app->delete('/api/v1/watch/token', [WatchController::class, 'deleteToken']);
        $app->put('/api/v1/watch/route', [WatchController::class, 'setRoute']);
        $app->delete('/api/v1/watch/route', [WatchController::class, 'clearRoute']);
        $app->put('/api/v1/watch/colors', [WatchController::class, 'setColors']);
        $app->delete('/api/v1/watch/colors', [WatchController::class, 'resetColors']);
        $app->get('/api/v1/watch/device/route', [WatchController::class, 'deviceRoute']);
        $app->get('/api/v1/watch/payload', [WatchController::class, 'payload']);

        $app->put('/api/v1/settings/google-search-requires-login', [SettingsController::class, 'updateGoogleSearchRequiresLogin']);
        $app->put('/api/v1/settings/gpx-export-public', [SettingsController::class, 'updateGpxExportPublic']);
        $app->put('/api/v1/settings/water-distance-poitypes', [SettingsController::class, 'updateWaterDistancePoiTypes']);
        $app->put('/api/v1/settings/track-distance-filter', [SettingsController::class, 'updateTrackDistanceFilterPresets']);
        $app->put('/api/v1/settings/route-label-font-size-range', [SettingsController::class, 'updateRouteLabelFontSizeRange']);
        $app->put('/api/v1/settings/route-animation', [SettingsController::class, 'updateRouteAnimation']);
        $app->put('/api/v1/settings/ar', [SettingsController::class, 'updateAr']);
        $app->put('/api/v1/settings/route-merge', [SettingsController::class, 'updateRouteMerge']);
        $app->put('/api/v1/settings/etmal', [SettingsController::class, 'updateEtmal']);
        $app->put('/api/v1/settings/landing-rules', [SettingsController::class, 'updateLandingRules']);
        $app->put('/api/v1/settings/autoroute', [SettingsController::class, 'updateAutoroute']);
        $app->put('/api/v1/settings/route-smoothing', [SettingsController::class, 'updateRouteSmoothing']);
        $app->get('/api/v1/settings/radar', [RadarSettingsController::class, 'show']);
        $app->put('/api/v1/settings/radar', [RadarSettingsController::class, 'update']);
        $app->post('/api/v1/settings/radar/run', [RadarSettingsController::class, 'run']);
        $app->put('/api/v1/settings/radar/placement', [RadarSettingsController::class, 'placement']);
        $app->post('/api/v1/settings/radar/pause', [RadarSettingsController::class, 'pause']);
        $app->delete('/api/v1/settings/radar/pause', [RadarSettingsController::class, 'resume']);
        $app->get('/api/v1/settings/wind', [WindSettingsController::class, 'show']);
        $app->put('/api/v1/settings/wind', [WindSettingsController::class, 'update']);
        $app->post('/api/v1/settings/wind/run', [WindSettingsController::class, 'run']);
        $app->put('/api/v1/settings/wind/placement', [WindSettingsController::class, 'placement']);
        // Workers: the registry (unique names) and the priority list of workers per job (admin page /admin/workers)
        $app->get('/api/v1/settings/workers', [\Ytan\Http\Controllers\WorkerSettingsController::class, 'show']);
        $app->put('/api/v1/settings/workers', [\Ytan\Http\Controllers\WorkerSettingsController::class, 'update']);
        $app->post('/api/v1/settings/workers/{id}/reset', [\Ytan\Http\Controllers\WorkerSettingsController::class, 'reset']);
        $app->put('/api/v1/settings/ai', [\Ytan\Http\Controllers\AiAdminController::class, 'updateSettings']);
        $app->post('/api/v1/settings/ai/test', [\Ytan\Http\Controllers\AiAdminController::class, 'test']);
        $app->put('/api/v1/settings/briefing-rules', [\Ytan\Http\Controllers\AiAdminController::class, 'updateRules']);
        $app->get('/api/v1/admin/ai/usage', [\Ytan\Http\Controllers\AiAdminController::class, 'usage']);

        // Server-rendered pages: templates/{name}.php with $rootDir, $appName,
        // $baseUrl and $t (translation) plus the page's own variables
        // ($vars, extracted - a 't' entry replaces the default $t). Until
        // 2026-11-15 every page route repeated these eight lines.
        $render = function (Response $res, string $template, array $vars = []) use ($rootDir, $appName, $baseUrl, $translator): Response {
            $t = fn (string $key, array $vars = []) => $translator->t($key, $vars);
            extract($vars, EXTR_OVERWRITE);
            ob_start();
            require $rootDir . '/templates/' . $template . '.php';
            $res->getBody()->write(ob_get_clean());

            return $res->withHeader('Content-Type', 'text/html; charset=utf-8');
        };
        // The AdminLTE pages: the shell's sidebar needs $logLevel and $translateToolEnabled on every one.
        $renderAdmin = fn (Response $res, string $template, array $vars = []): Response => $render($res, $template, [
            'logLevel' => ($_ENV['APP_DEBUG'] ?? 'false') === 'true' ? 3 : 1,
            'translateToolEnabled' => ($_ENV['TRANSLATE_TOOL_ENABLED'] ?? 'false') === 'true',
        ] + $vars);
        $mapsApiKey = $_ENV['MAPS_API_KEY'] ?? '';

        $app->get('/', function (Request $req, Response $res) use ($rootDir, $appName, $baseUrl, $c, $translator) {
            ob_start();
            $mapsApiKey = $_ENV['MAPS_API_KEY'] ?? '';
            $mapsId = $_ENV['MAPS_ID'] ?? '';
            $logLevel = ($_ENV['APP_DEBUG'] ?? 'false') === 'true' ? 3 : 1;
            $googleSearchRequiresLogin = $c->get(SettingsRepository::class)->googleSearchRequiresLogin();
            $gpxExportPublic = $c->get(SettingsRepository::class)->gpxExportPublic();
            $trackDistanceFilterPresets = $c->get(SettingsRepository::class)->trackDistanceFilterPresets();
            $routeLabelFontSizeRange = $c->get(SettingsRepository::class)->routeLabelFontSizeRange();
            $routeAnimation = $c->get(SettingsRepository::class)->routeAnimationSettings();
            $arSettings = $c->get(SettingsRepository::class)->arSettings();
            $routeSmoothingShare = $c->get(SettingsRepository::class)->routeSmoothingSharePercent() / 100;
            $routeCheckEnabled = $c->get(SettingsRepository::class)->aiSettings()['enabled'];
            $appVersion = 'dev';
            $versionFile = $rootDir . '/VERSION';
            if (is_file($versionFile)) {
                $appVersion = trim(file_get_contents($versionFile));
            }
            $t = fn (string $key, array $vars = []) => $translator->t($key, $vars);
            require $rootDir . '/templates/app.php';
            $res->getBody()->write(ob_get_clean());

            return $res->withHeader('Content-Type', 'text/html; charset=utf-8');
        });

        $app->get('/sw.js', function (Request $req, Response $res) use ($rootDir, $baseUrl) {
            ob_start();
            require $rootDir . '/templates/sw.php';
            $res->getBody()->write(ob_get_clean());

            return $res->withHeader('Content-Type', 'application/javascript; charset=utf-8');
        });

        $app->get('/about', fn (Request $req, Response $res) => $render($res, 'about'));

        // Credits: every data source with its licence/attribution, server-rendered
        // (TidesAtlas' free plan requires its credit line in the page HTML itself).
        $app->get('/credits', function (Request $req, Response $res) use ($render, $translator, $c) {
            $t = fn (string $key, array $vars = []) => $translator->t($key, $vars);

            return $render($res, 'credits', ['dataSources' => array_map(
                fn (array $source) => DataSourceText::localize($source, $t),
                $c->get(LighthouseImportRepository::class)->usedDataSources()
            )]);
        });

        // End-user documentation (docs/user/{locale}/*.md, UserGuideService).
        // ?embed=1 is the in-app panel's iframe: same page without its own
        // header/back link.
        $app->get('/help', function (Request $req, Response $res) use ($render, $rootDir, $baseUrl, $translator) {
            $guide = new UserGuideService($rootDir . '/docs/user', new GithubFlavoredMarkdownConverter());
            $chapters = $guide->chapters($translator->locale(), $baseUrl);
            $guideInFallbackLocale = $guide->servedLocale($translator->locale()) !== $translator->locale();
            // The page's own texts (title, search, cover, ...) follow the language the guide is
            // actually written in; only the "not available in your language" note is in the UI language.
            $guideTranslator = $guideInFallbackLocale
                ? new Translator($rootDir . '/resources/i18n', $guide->servedLocale($translator->locale()))
                : $translator;

            return $render($res, 'help', [
                'chapters' => $chapters,
                'keywordIndex' => UserGuideService::keywordIndex($chapters),
                'guideInFallbackLocale' => $guideInFallbackLocale,
                'guideTranslator' => $guideTranslator,
                'embed' => ($req->getQueryParams()['embed'] ?? '') === '1',
                'tNote' => fn (string $key) => $translator->t($key),
                't' => fn (string $key, array $vars = []) => $guideTranslator->t($key, $vars),
            ]);
        });

        $app->get('/legal/imprint', fn (Request $req, Response $res) => $render($res, 'imprint'));
        $app->get('/legal/privacy', fn (Request $req, Response $res) => $render($res, 'privacy'));
        $app->get('/set-password', fn (Request $req, Response $res) => $render($res, 'set-password'));
        $app->get('/forgot-password', fn (Request $req, Response $res) => $render($res, 'forgot-password'));
        $app->get('/confirm-account-deletion', fn (Request $req, Response $res) => $render($res, 'confirm-account-deletion'));
        $app->get('/confirm-email', fn (Request $req, Response $res) => $render($res, 'confirm-email'));

        // All five /admin/* pages below share one AdminLTE shell
        // (templates/partials/admin-shell-header.php/-footer.php) - each
        // route computes $logLevel/$t/$translateToolEnabled (needed by the
        // shell's sidebar on every page, not just this one) plus its own
        // page-specific data, then requires its own thin template. New
        // admin tools should be added as their own route + template + one
        // entry in admin-shell-header.php's $adminNavItems array, not as a
        // growing pile of unrelated features crammed into one page.
        $app->get('/admin', fn (Request $req, Response $res) => $renderAdmin($res, 'admin'));
        $app->get('/api/v1/admin/dashboard-stats', [AdminController::class, 'dashboardStats']);
        $app->get('/api/v1/admin/health', [\Ytan\Http\Controllers\AdminHealthController::class, 'index']);

        // User management, moved out of the main SPA's drawer
        // (templates/admin-users.php, public/js/admin-users.js) - loads a
        // slim version of the main app (i18n/toast/confirm-dialog, but no
        // map/POIs/routes/areas/tours) directly into the existing,
        // unchanged admin-user.js panel. No opt-in flag needed (same
        // reasoning as /admin itself) - the /api/v1/users* endpoints are
        // already independently admin-gated server-side.
        $app->get('/admin/users', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-users'));

        // Dev-only translation editor (templates/translate.php,
        // public/js/translate.js) - writes directly to
        // resources/i18n/{en,de}.json, which every page injects into a
        // <script> tag on every request. Admin-JWT-gated like every other
        // admin endpoint (TranslationController::requireAdmin()), but that
        // alone isn't enough given how much larger this endpoint's blast
        // radius is than a typical admin action - it's additionally kept
        // off entirely unless explicitly enabled, so a deployed production
        // site is unreachable here even with a compromised admin token
        // (JWTs are valid for 10 years by default - see JWT_TTL_SECONDS).
        // Reachable via the /admin menu above, hence the nested path.
        if (($_ENV['TRANSLATE_TOOL_ENABLED'] ?? 'false') === 'true') {
            $app->get('/admin/translate', fn (Request $req, Response $res) => $renderAdmin($res, 'translate'));

            $app->get('/api/v1/translations', [TranslationController::class, 'index']);
            $app->put('/api/v1/translations', [TranslationController::class, 'update']);
        }

        // Admin tool: finds photo files/DB rows left behind by a bug or a
        // failed request (AdminController, ImageReconciliationService) -
        // reachable via the /admin menu above. No opt-in flag needed (see
        // AdminController's own doc comment): unlike the translate tool,
        // this action by construction only ever touches already-orphaned
        // files/rows, so the standard requireAdmin() gate is enough.
        $app->get('/admin/image-cleanup', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-image-cleanup'));
        $app->get('/api/v1/admin/image-orphans', [AdminController::class, 'scanImageOrphans']);
        $app->post('/api/v1/admin/image-orphans/delete', [AdminController::class, 'deleteImageOrphans']);

        // Admin tool: imports lighthouses from the staged entries of an official
        // lighthouse list (LighthouseImportController; the list itself is read
        // into the staging table by bin/import-lighthouse-list.php).
        $app->get('/admin/lighthouse-import', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-lighthouse-import', ['mapsApiKey' => $mapsApiKey]));
        $app->get('/api/v1/admin/lighthouse-import', [LighthouseImportController::class, 'index']);
        $app->get('/api/v1/admin/lighthouse-import/ids', [LighthouseImportController::class, 'ids']);
        $app->post('/api/v1/admin/lighthouse-import/nga', [LighthouseImportController::class, 'loadNga']);
        $app->post('/api/v1/admin/lighthouse-import/national', [LighthouseImportController::class, 'loadNational']);
        $app->post('/api/v1/admin/lighthouse-import', [LighthouseImportController::class, 'import']);
        $app->get('/api/v1/admin/lighthouse-import/export', [LighthouseImportController::class, 'exportFile']);
        $app->post('/api/v1/admin/lighthouse-import/file', [LighthouseImportController::class, 'importFile']);

        // Admin tool: the water index's lines as a map overlay, and the admin's
        // corrections of it (WaterIndexAdminController, WaterCorrections).
        $app->get('/admin/water', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-water', ['mapsApiKey' => $mapsApiKey]));
        // landing-site candidates of tools/landing (dev only, read from LANDING_DATA_DIR)
        $app->get('/admin/landing', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-landing', ['mapsApiKey' => $mapsApiKey]));
        $app->get('/api/v1/admin/landing/candidates', [\Ytan\Http\Controllers\LandingAdminController::class, 'candidates']);
        $app->get('/api/v1/admin/water/segments',[\Ytan\Http\Controllers\WaterIndexAdminController::class, 'segments']);
        $app->get('/api/v1/admin/water/corrections', [\Ytan\Http\Controllers\WaterIndexAdminController::class, 'index']);
        $app->post('/api/v1/admin/water/corrections', [\Ytan\Http\Controllers\WaterIndexAdminController::class, 'create']);
        $app->put('/api/v1/admin/water/corrections/{id:[0-9]+}', [\Ytan\Http\Controllers\WaterIndexAdminController::class, 'update']);
        $app->delete('/api/v1/admin/water/corrections/{id:[0-9]+}', [\Ytan\Http\Controllers\WaterIndexAdminController::class, 'delete']);
        $app->get('/api/v1/admin/water/corrections/export', [\Ytan\Http\Controllers\WaterIndexAdminController::class, 'exportFile']);
        $app->post('/api/v1/admin/water/corrections/file', [\Ytan\Http\Controllers\WaterIndexAdminController::class, 'importFile']);

        // Admin tool: canoe/kayak and rowing clubs from OpenStreetMap, staged
        // and imported as POIs of type 13 (ClubImportController).
        $app->get('/admin/club-import', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-club-import', ['mapsApiKey' => $mapsApiKey]));
        $app->get('/api/v1/admin/club-import', [\Ytan\Http\Controllers\ClubImportController::class, 'index']);
        $app->get('/api/v1/admin/club-import/ids', [\Ytan\Http\Controllers\ClubImportController::class, 'ids']);
        $app->post('/api/v1/admin/club-import', [\Ytan\Http\Controllers\ClubImportController::class, 'import']);
        $app->get('/api/v1/admin/club-import/export', [\Ytan\Http\Controllers\ClubImportController::class, 'exportFile']);
        $app->post('/api/v1/admin/club-import/file', [\Ytan\Http\Controllers\ClubImportController::class, 'importFile']);

        // Admin tool: shelters and huts near water from OpenStreetMap and the
        // official lists of DK/SE/NO/FI, staged and imported as POIs of type 10
        // (ShelterImportController).
        $app->get('/admin/shelter-import', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-shelter-import', ['mapsApiKey' => $mapsApiKey]));
        $app->get('/api/v1/admin/shelter-import', [\Ytan\Http\Controllers\ShelterImportController::class, 'index']);
        $app->get('/api/v1/admin/shelter-import/ids', [\Ytan\Http\Controllers\ShelterImportController::class, 'ids']);
        $app->post('/api/v1/admin/shelter-import/source', [\Ytan\Http\Controllers\ShelterImportController::class, 'loadSource']);
        $app->post('/api/v1/admin/shelter-import', [\Ytan\Http\Controllers\ShelterImportController::class, 'import']);
        $app->get('/api/v1/admin/shelter-import/export', [\Ytan\Http\Controllers\ShelterImportController::class, 'exportFile']);
        $app->post('/api/v1/admin/shelter-import/file', [\Ytan\Http\Controllers\ShelterImportController::class, 'importFile']);

        // Admin tool: campsites from OpenStreetMap (one European country per
        // load), filtered by their distance to water and imported as POIs of
        // type 11 or 1 (CampsiteImportController).
        $app->get('/admin/campsite-import', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-campsite-import', ['mapsApiKey' => $mapsApiKey]));
        $app->get('/api/v1/admin/campsite-import', [\Ytan\Http\Controllers\CampsiteImportController::class, 'index']);
        $app->get('/api/v1/admin/campsite-import/ids', [\Ytan\Http\Controllers\CampsiteImportController::class, 'ids']);
        // Loading from OpenStreetMap (campsites/clubs/shelters: a country, lighthouses: an area) in the background (OsmImportJobController).
        $app->post('/api/v1/admin/osm-import', [\Ytan\Http\Controllers\OsmImportJobController::class, 'start']);
        $app->get('/api/v1/admin/osm-import/status', [\Ytan\Http\Controllers\OsmImportJobController::class, 'status']);
        $app->post('/api/v1/admin/campsite-import', [\Ytan\Http\Controllers\CampsiteImportController::class, 'import']);
        $app->get('/api/v1/admin/campsite-import/export', [\Ytan\Http\Controllers\CampsiteImportController::class, 'exportFile']);
        $app->post('/api/v1/admin/campsite-import/file', [\Ytan\Http\Controllers\CampsiteImportController::class, 'importFile']);

        // Admin tool: finds lighthouses that lie close together and merges the
        // ones the admin says are the same (LighthouseDuplicateController).
        $app->get('/admin/lighthouse-duplicates', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-lighthouse-duplicates'));
        $app->get('/api/v1/admin/lighthouse-duplicates', [LighthouseDuplicateController::class, 'index']);
        $app->post('/api/v1/admin/lighthouse-duplicates/merge', [LighthouseDuplicateController::class, 'merge']);

        // Site-wide settings (currently just "Google search requires
        // login") - its own page so future settings have somewhere to go
        // without growing the dashboard into a dumping ground.
        $app->get('/admin/settings', function (Request $req, Response $res) use ($renderAdmin, $c) {
            $settings = $c->get(SettingsRepository::class);

            return $renderAdmin($res, 'admin-settings', [
                'googleSearchRequiresLogin' => $settings->googleSearchRequiresLogin(),
                'gpxExportPublic' => $settings->gpxExportPublic(),
                'trackDistanceFilterPresets' => $settings->trackDistanceFilterPresets(),
                'routeLabelFontSizeRange' => $settings->routeLabelFontSizeRange(),
                'routeAnimation' => $settings->routeAnimationSettings(),
                'routeMergeMidpointMeters' => $settings->routeMergeMidpointMeters(),
                'etmalKm' => $settings->etmalKm(),
                'landingRules' => $settings->landingRules(),
                'autorouteShoreMeters' => $settings->autorouteShoreMeters(),
                'autorouteShoreMaxMeters' => $settings->autorouteShoreMaxMeters(),
                'routeSmoothingSharePercent' => $settings->routeSmoothingSharePercent(),
                'arSettings' => $settings->arSettings(),
                'waterDistancePoiTypes' => $settings->waterDistancePoiTypes(),
            ]);
        });

        // Rain radar: the radar job's settings and its last runs (RadarSettingsController).
        $app->get('/admin/radar', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-radar', [
            'radarSettings' => $c->get(SettingsRepository::class)->radarSettings(),
            'jobWorkers' => $c->get(SettingsRepository::class)->jobWorkers(),
            'mapsApiKey' => $mapsApiKey,
        ]));

        // Log files: view (with auto-follow) and download the system's logs (LogController, LogFileService).
        $app->get('/admin/logs', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-logs'));
        $app->get('/api/v1/admin/logs', [\Ytan\Http\Controllers\LogController::class, 'index']);
        $app->get('/api/v1/admin/logs/read', [\Ytan\Http\Controllers\LogController::class, 'read']);
        $app->get('/api/v1/admin/logs/download', [\Ytan\Http\Controllers\LogController::class, 'download']);

        // Wind layer: the wind job's settings and its last runs (WindSettingsController).
        $app->get('/admin/wind', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-wind', [
            'windSettings' => $c->get(SettingsRepository::class)->windSettings(),
            'jobWorkers' => $c->get(SettingsRepository::class)->jobWorkers(),
            'mapsApiKey' => $mapsApiKey,
        ]));

        // YTAN workers: registry with unique names and the priority list per job (WorkerSettingsController).
        $app->get('/admin/workers', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-workers'));

        // Routencheck: switch, limit, connection test, token usage, traffic-light rules (AiAdminController).
        $app->get('/admin/ai', fn (Request $req, Response $res) => $renderAdmin($res, 'admin-ai', [
            'aiSettings' => $c->get(SettingsRepository::class)->aiSettings(),
            'briefingRules' => $c->get(SettingsRepository::class)->briefingRules(),
            'aiClient' => $c->get(\Ytan\Service\Ai\AiClient::class),
        ]));

        // Gestaltungs-Vergleichsseite (todo.md: "Standards für alle
        // Gestaltungselemente festlegen") - deliberately its OWN template,
        // not one of the AdminLTE-shell pages above (see
        // templates/admin-styleguide.php's own doc comment for why).
        $app->get('/admin/styleguide', fn (Request $req, Response $res) => $render($res, 'admin-styleguide'));
    }

    /**
     * Status and JSON body for a thrown exception. Unexpected exceptions
     * (anything that isn't an ApiException or one of Slim's HTTP exceptions -
     * a PDOException, a TypeError, ...) are written to PHP's error log, since
     * this handler replaces Slim's own logging, and answer with a generic
     * message: their text can contain SQL, table names or paths. With
     * APP_DEBUG the real message and the trace are sent.
     *
     * @return array{0: int, 1: array{error: array<string, mixed>}}
     */
    public static function errorPayload(Throwable $exception, bool $displayErrors): array
    {
        $expected = $exception instanceof ApiException || $exception instanceof \Slim\Exception\HttpSpecializedException;
        $status = match (true) {
            $exception instanceof ApiException => $exception->getStatusCode(),
            $exception instanceof \Slim\Exception\HttpSpecializedException => $exception->getCode(),
            default => 500,
        };
        if (!$expected || $status >= 500) {
            error_log('YTAN unhandled ' . $exception::class . ': ' . $exception);
        }

        $message = $expected || $displayErrors ? $exception->getMessage() : 'Internal server error.';
        $payload = ['error' => ['message' => $message]];
        if ($exception instanceof ApiException && $exception->getErrorCode() !== null) {
            $payload['error']['code'] = $exception->getErrorCode();
        }
        if ($exception instanceof \Ytan\Exception\PayloadException) {
            $payload['error'] = array_merge($payload['error'], $exception->getPayload());
        }
        if ($displayErrors && $status === 500) {
            $payload['error']['trace'] = explode("\n", $exception->getTraceAsString());
        }

        return [$status, $payload];
    }

    private static function jsonOk(Response $response, array $data): Response
    {
        $response->getBody()->write(json_encode($data));

        return $response->withHeader('Content-Type', 'application/json');
    }

    /**
     * Cache-busting suffix for a static asset, appended as a `?v=` query
     * string by templates (e.g. `<?= App::assetVersion($rootDir, '/css/style.css') ?>`).
     * public/css/js/lib files have no Cache-Control header, so browsers fall
     * back to heuristic caching that can keep serving a stale copy for a
     * long time after a deploy; changing the URL on every file edit forces
     * a fresh fetch regardless of that.
     */
    public static function assetVersion(string $rootDir, string $relativePath): string
    {
        $file = $rootDir . '/public' . $relativePath;

        return (string) (is_file($file) ? filemtime($file) : time());
    }
}
