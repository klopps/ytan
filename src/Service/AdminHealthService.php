<?php

declare(strict_types=1);

namespace Ytan\Service;

use PDO;
use Ytan\Domain\Settings\SettingsRepository;
use Ytan\Service\Log\LogFileService;
use Ytan\Service\Overpass\OsmImportJob;
use Ytan\Service\Water\WaterIndexAge;

/**
 * Problems for the /admin dashboard's "Probleme" card (AdminHealthController,
 * GET /api/v1/admin/health): failed or no longer running scheduled jobs,
 * stale rain radar / wind data, a YTAN worker that stopped reporting, a
 * failed OSM import, cleanup cron jobs that obviously never run, mails that
 * could not be sent, and errors in the web server's / PHP's error log during
 * the last 24 hours. The daily status mail (StatusMailService) lists the same.
 *
 * Everything comes from what the jobs already write (storage/{radar,wind}/
 * status.json + manifest.json, storage/workers/{id}/worker-status.json, the OSM import's
 * status, storage/logs/*.log modification times) and one COUNT on
 * weather_forecast - nothing is fetched from outside, so the dashboard can
 * call it on every load.
 *
 * An issue = ['severity' => error|warning|info, 'code' => 'radar.stale', 'vars' => [...], 'page' => 'radar'|null];
 * the dashboard translates `code` (admin.health.*) and links `page` (/admin/{page}).
 */
final class AdminHealthService
{
    /** Cron runs tools/ytan_jobs.py every 5 minutes; no heartbeat (storage/jobs-heartbeat.json) for longer = cron is not running. */
    public const CRON_SILENT_SECONDS = 15 * 60;
    /** The radar job writes status.json on every run (also "nothing new", "paused"), the longest fetch interval is 15 min. */
    public const RADAR_SILENT_SECONDS = 20 * 60;
    /** Newest radar observation older than this = warning, older than RADAR_STALE_ERROR_SECONDS = error. */
    public const RADAR_STALE_SECONDS = 30 * 60;
    public const RADAR_STALE_ERROR_SECONDS = 3 * 3600;
    /** The wind job runs once per quarter hour. */
    public const WIND_SILENT_SECONDS = 45 * 60;
    /** Wind data older than the run interval plus this = no new model run arrived (DWD runs every 3 h, ~2 h until complete). */
    public const WIND_STALE_EXTRA_SECONDS = 4 * 3600;
    /** A failed/interrupted OSM import is shown this long after its last status update. */
    public const OSM_SHOWN_SECONDS = 7 * 86400;
    /** bin/cleanup-weather-data.php deletes rows older than 7 days - older ones mean its cron entry is missing. */
    public const WEATHER_ROW_MAX_DAYS = 8;
    /** The PHP cleanups run once per UTC day (tools/ytan_jobs.py). */
    public const CLEANUP_SILENT_SECONDS = 2 * 86400;
    /** Error log entries younger than this are reported. */
    public const ERROR_LOG_WINDOW_SECONDS = 86400;
    /** Only the end of an error log is read (it can be huge). */
    public const ERROR_LOG_TAIL_BYTES = 524288;

    public function __construct(
        private readonly string $rootDir,
        private readonly SettingsRepository $settings,
        private readonly PDO $db,
        /** @var list<string> PHP's error_log + the error logs of .env's ADMIN_LOG_FILES (see errorLogFiles()) */
        private readonly array $errorLogs = [],
    ) {
    }

    /**
     * The service with the error logs of this host, the same for the dashboard
     * and the CLI (bin/status-mail.php). storage/logs/error.log is named
     * explicitly: on prod PHP's error_log is set by public/.user.ini, which the
     * CLI does not read - the status mail would miss the PHP errors.
     */
    public static function fromEnv(string $rootDir, SettingsRepository $settings, PDO $db): self
    {
        $files = self::errorLogFiles((string) ini_get('error_log'), LogFileService::parseExtraFiles((string) ($_ENV['ADMIN_LOG_FILES'] ?? '')));
        $own = $rootDir . '/storage/logs/error.log';
        if (is_file($own) && !in_array(realpath($own), array_map('realpath', $files), true)) {
            $files[] = $own;
        }

        return new self($rootDir, $settings, $db, $files);
    }

    /** @return list<array{severity: string, code: string, vars: array<string, mixed>, page: ?string}> */
    public function issues(?int $now = null): array
    {
        $now ??= time();
        $storage = $this->rootDir . '/storage';
        $lists = $this->settings->jobWorkers();
        $issues = [];

        $this->checkCron($storage, $now, $issues);
        $this->checkRadar($storage, $now, $issues);
        $this->checkWind($storage, $now, $issues);
        $this->checkWorker($storage, $lists, $now, $issues);
        $this->checkOsmImport($now, $issues);
        $this->checkWeather($now, $issues);
        $this->checkWaterIndex($storage, $now, $issues);
        $this->checkCleanup($storage, $now, $issues);
        $this->checkMail($storage, $now, $issues);
        $this->checkStatusMail($now, $issues);
        $this->checkErrorLogs($now, $issues);

        $order = ['error' => 0, 'warning' => 1, 'info' => 2];
        usort($issues, fn ($a, $b) => $order[$a['severity']] <=> $order[$b['severity']]);

        return $issues;
    }

    private static function add(array &$issues, string $severity, string $code, array $vars = [], ?string $page = null): void
    {
        $issues[] = ['severity' => $severity, 'code' => $code, 'vars' => $vars, 'page' => $page];
    }

    private static function iso(int $time): string
    {
        return gmdate('Y-m-d\TH:i:s\Z', $time);
    }

    private static function time(mixed $value): ?int
    {
        $time = is_string($value) && $value !== '' ? strtotime($value) : false;

        return $time === false ? null : $time;
    }

    private static function json(string $file): ?array
    {
        $data = is_file($file) ? json_decode((string) @file_get_contents($file), true) : null;

        return is_array($data) ? $data : null;
    }

    private function checkCron(string $storage, int $now, array &$issues): void
    {
        // tools/ytan_jobs.py writes storage/jobs-heartbeat.json on every tick (jobs.log only gets
        // warnings - its age said nothing, found on prod 2026-11-12)
        $modified = self::time(self::json($storage . '/jobs-heartbeat.json')['tick'] ?? null);
        if ($modified === null) {
            self::add($issues, 'error', 'cron.never', [], 'logs');
        } elseif ($now - $modified > self::CRON_SILENT_SECONDS) {
            self::add($issues, 'error', 'cron.silent', ['since' => self::iso($modified)], 'logs');
        }
    }

    private function checkRadar(string $storage, int $now, array &$issues): void
    {
        $radar = $this->settings->radarSettings();
        $pausedUntil = self::time($radar['paused_until'] ?? null);
        if (!empty($radar['paused_forever'])) {
            self::add($issues, 'info', 'radar.paused_forever', [], 'radar');

            return;
        }
        if ($pausedUntil !== null && $pausedUntil > $now) {
            self::add($issues, 'info', 'radar.paused', ['until' => self::iso($pausedUntil)], 'radar');

            return;
        }

        $last = self::json($storage . '/radar/status.json')['last_run'] ?? null;
        $start = self::time($last['start'] ?? null);
        if (!is_array($last) || $start === null) {
            self::add($issues, 'warning', 'radar.never', [], 'radar');
        } else {
            if (($last['outcome'] ?? '') === 'failed') {
                self::add($issues, 'error', 'radar.failed', ['time' => $last['end'] ?? $last['start'], 'error' => (string) ($last['error'] ?? '')], 'radar');
            }
            if ($now - $start > self::RADAR_SILENT_SECONDS) {
                self::add($issues, 'error', 'radar.silent', ['since' => self::iso($start)], 'radar');
            }
        }

        $manifest = self::json($storage . '/radar/manifest.json');
        $observed = self::time($manifest['latest_observation'] ?? null);
        if ($observed === null) {
            self::add($issues, 'warning', 'radar.no_data', [], 'radar');
        } elseif ($now - $observed > self::RADAR_STALE_SECONDS) {
            $severity = $now - $observed > self::RADAR_STALE_ERROR_SECONDS ? 'error' : 'warning';
            self::add($issues, $severity, 'radar.stale', ['since' => self::iso($observed)], 'radar');
        }
    }

    private function checkWind(string $storage, int $now, array &$issues): void
    {
        $wind = $this->settings->windSettings();
        if (empty($wind['enabled'])) {
            return;
        }

        $last = self::json($storage . '/wind/status.json')['last_run'] ?? null;
        $start = self::time($last['start'] ?? null);
        if (!is_array($last) || $start === null) {
            self::add($issues, 'warning', 'wind.never', [], 'wind');
        } else {
            if (($last['outcome'] ?? '') === 'failed') {
                self::add($issues, 'error', 'wind.failed', ['time' => $last['end'] ?? $last['start'], 'error' => (string) ($last['error'] ?? '')], 'wind');
            }
            if ($now - $start > self::WIND_SILENT_SECONDS) {
                self::add($issues, 'error', 'wind.silent', ['since' => self::iso($start)], 'wind');
            }
        }

        $manifest = self::json($storage . '/wind/manifest.json');
        $generated = self::time($manifest['generated'] ?? null);
        if ($generated === null) {
            self::add($issues, 'warning', 'wind.no_data', [], 'wind');
        } elseif ($now - $generated > (int) ($wind['run_interval_hours'] ?? 3) * 3600 + self::WIND_STALE_EXTRA_SECONDS) {
            $hours = is_array($manifest['hours'] ?? null) ? $manifest['hours'] : [];
            $until = self::time(end($hours) ?: null);
            // the forecast no longer reaches the present = the layer shows nothing at all
            $severity = $until !== null && $until < $now ? 'error' : 'warning';
            self::add($issues, $severity, 'wind.stale', ['since' => self::iso($generated), 'until' => $until !== null ? self::iso($until) : null], 'wind');
        }
    }

    /**
     * The workers (JobPlacement): per job nobody alive and able (error) or a stand-in at work (warning),
     * per worker silent / reporting an error / a failed job / a name used by two systems / a stranger.
     *
     * @param array<string, list<array{id: string, enabled: bool}>> $lists
     */
    private function checkWorker(string $storage, array $lists, int $now, array &$issues): void
    {
        $workers = JobPlacement::workers($storage, $now);
        $heartbeats = JobPlacement::heartbeats($workers);
        $serverTick = JobPlacement::serverTick($storage);
        $listed = [];
        foreach (JobPlacement::JOBS as $job) {
            $enabled = array_values(array_filter($lists[$job] ?? [], fn ($e) => $e['enabled']));
            $others = array_values(array_filter(array_column($enabled, 'id'), fn ($id) => $id !== JobPlacement::SERVER));
            if ($others === []) {
                continue; // the server alone: the cron checks cover it
            }
            foreach ($others as $id) {
                $listed[$id] = true;
            }
            $active = JobPlacement::activeWorker($job, $lists[$job], $heartbeats, $serverTick, $now);
            if ($active === null) {
                self::add($issues, 'error', 'worker.none_alive', ['job' => $job, 'workers' => implode(', ', $others)], $job);
            } elseif ($active !== $enabled[0]['id']) {
                self::add($issues, 'warning', 'worker.failover', ['job' => $job, 'active' => $active, 'first' => $enabled[0]['id']], $job);
            }
        }
        $registered = array_column($this->settings->workerRegistry(), 'id');
        foreach ($workers as $id => $report) {
            $status = $report['status'];
            $page = array_key_first(array_filter($lists, fn ($list) => in_array($id, array_column($list, 'id'), true))) ?? 'wind';
            if ($report['conflict'] !== null) {
                self::add($issues, 'error', 'worker.name_conflict', ['worker' => $id, 'host' => (string) ($report['conflict']['host'] ?? '')], $page);
            }
            if (!in_array($id, $registered, true)) {
                self::add($issues, 'warning', 'worker.unknown', ['worker' => $id, 'host' => (string) ($status['host'] ?? '')], $page);
                continue;
            }
            if (!isset($listed[$id]) || $status === null) {
                continue;
            }
            if ($status['stale']) {
                self::add($issues, 'warning', 'worker.silent', ['worker' => $id, 'since' => (string) ($status['tick'] ?? ''), 'host' => (string) ($status['host'] ?? '')], $page);
            }
            if (!empty($status['error'])) {
                self::add($issues, 'error', 'worker.error', ['worker' => $id, 'error' => (string) $status['error']], $page);
            }
            foreach (($status['jobs'] ?? []) as $job => $entry) {
                if (is_array($entry) && !empty($entry['ran']) && (($entry['code'] ?? 0) !== 0 || empty($entry['published']))) {
                    self::add($issues, 'error', 'worker.job_failed', ['worker' => $id, 'job' => (string) $job, 'code' => $entry['code'] ?? null,
                        'published' => !empty($entry['published'])], in_array($job, JobPlacement::JOBS, true) ? (string) $job : $page);
                }
            }
        }
    }

    private function checkOsmImport(int $now, array &$issues): void
    {
        $status = (new OsmImportJob($this->rootDir))->status();
        $updated = self::time($status['updated'] ?? $status['finished'] ?? $status['started'] ?? null);
        if ($status === [] || $updated === null || $now - $updated > self::OSM_SHOWN_SECONDS) {
            return;
        }
        $page = OsmImportJob::TOOLS[$status['tool'] ?? '-'][2] ?? null;
        $vars = ['tool' => (string) ($status['tool'] ?? ''), 'country' => (string) ($status['country'] ?? $status['label'] ?? ''),
            'time' => self::iso($updated), 'message' => (string) ($status['message'] ?? '')];
        $state = $status['state'] ?? '';
        if ($state === 'failed') {
            self::add($issues, 'warning', 'osm.failed', $vars, $page);
        } elseif ($state === 'interrupted') {
            self::add($issues, 'info', 'osm.interrupted', $vars, $page);
        } elseif ($state === 'done' && !empty($status['failed_tiles'])) {
            self::add($issues, 'warning', 'osm.failed_tiles', $vars + ['count' => count((array) $status['failed_tiles'])], $page);
        }
    }

    private function checkWeather(int $now, array &$issues): void
    {
        $stmt = $this->db->prepare('SELECT COUNT(*) FROM weather_forecast WHERE fetched_at < ?');
        $stmt->execute([gmdate('Y-m-d H:i:s', $now - self::WEATHER_ROW_MAX_DAYS * 86400)]);
        $count = (int) $stmt->fetchColumn();
        if ($count > 0) {
            self::add($issues, 'warning', 'weather.old_rows', ['count' => $count, 'days' => self::WEATHER_ROW_MAX_DAYS], 'logs');
        }
    }

    /**
     * The water index (storage/water/water-index.json, built by hand once a year - docs/water-index.md): a hint
     * when it is older than 12 months (yellow tile = warning, up to 13 months), an error beyond 13 months (red tile).
     * No index at all is no problem here (the dashboard tile says "kein Index"; every distance is then null).
     */
    private function checkWaterIndex(string $storage, int $now, array &$issues): void
    {
        $meta = self::json($storage . '/water/water-index.json');
        $age = WaterIndexAge::describe(isset($meta['version']) ? (string) $meta['version'] : null, new \DateTimeImmutable('@' . $now));
        if ($age === null || $age['state'] === 'ok') {
            return;
        }
        self::add($issues, $age['state'] === 'warn' ? 'warning' : 'error', $age['state'] === 'warn' ? 'waterindex.aging' : 'waterindex.outdated',
            ['built' => $age['built_at'], 'months' => $age['age_months']]);
    }

    /** The daily PHP jobs of tools/ytan_jobs.py (JOBS, php=True) - name => script; their runs are in storage/jobs-status.json. */
    public const CLEANUP_JOBS = [
        'cleanup-weather' => 'bin/cleanup-weather-data.php',
        'cleanup-caches' => 'bin/cleanup-file-caches.php',
    ];

    private function checkCleanup(string $storage, int $now, array &$issues): void
    {
        $status = self::json($storage . '/jobs-status.json') ?? [];
        foreach (self::CLEANUP_JOBS as $job => $script) {
            $last = $status[$job]['last_run'] ?? null;
            $start = self::time($last['start'] ?? null);
            if (!is_array($last) || $start === null) {
                self::add($issues, 'warning', 'cleanup.never', ['script' => $script], 'logs');

                continue;
            }
            if (($last['outcome'] ?? '') === 'failed') {
                self::add($issues, 'error', 'cleanup.failed', ['script' => $script, 'time' => self::iso($start), 'code' => $last['exit_code'] ?? null], 'logs');
            }
            if ($now - $start > self::CLEANUP_SILENT_SECONDS) {
                self::add($issues, 'warning', 'cleanup.silent', ['script' => $script, 'since' => self::iso($start)], 'logs');
            }
        }
    }

    /** Mails that could not be sent in the last 24 hours (storage/logs/mail.log, written by MailService only then). */
    private function checkMail(string $storage, int $now, array &$issues): void
    {
        $count = 0;
        $last = null;
        foreach (@file($storage . '/logs/mail.log', FILE_IGNORE_NEW_LINES) ?: [] as $line) {
            if (preg_match('/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) ERROR (.*)$/', $line, $m) !== 1) {
                continue;
            }
            $time = self::time($m[1]);
            if ($time !== null && $now - $time <= self::ERROR_LOG_WINDOW_SECONDS) {
                $count++;
                $last = [$time, $m[2]];
            }
        }
        if ($last !== null) {
            self::add($issues, 'error', 'mail.failed', ['count' => $count, 'time' => self::iso($last[0]),
                'message' => mb_strimwidth($last[1], 0, 240, '…', 'UTF-8')], 'logs');
        }
    }

    /** The daily status mail itself did not go out although somebody is to get it. */
    private function checkStatusMail(int $now, array &$issues): void
    {
        $since = StatusMailService::overdueSince($this->settings->statusMailState(), $now);
        if ($since === null) {
            return;
        }
        $recipients = (int) $this->db->query("SELECT COUNT(*) FROM user WHERE is_admin = 1 AND status_mail = 1 AND email <> ''")->fetchColumn();
        if ($recipients > 0) {
            self::add($issues, 'error', 'statusmail.overdue', ['since' => self::iso($since)], 'logs');
        }
    }

    /**
     * The error logs to watch: PHP's error_log (if it is a file) and every
     * ADMIN_LOG_FILES entry with "error" in its file name (the web server's
     * error log; its access log is not an error log). Same files /admin/logs shows.
     *
     * @param list<string> $adminLogFiles
     * @return list<string>
     */
    public static function errorLogFiles(?string $phpErrorLog, array $adminLogFiles): array
    {
        $files = [];
        foreach ([$phpErrorLog, ...array_filter($adminLogFiles, fn ($f) => stripos(basename($f), 'error') !== false)] as $file) {
            if ($file !== null && $file !== '' && !in_array($file, $files, true)) {
                $files[] = $file;
            }
        }

        return $files;
    }

    /**
     * One entry of an error log: [time, level (error|warning|null), message] or null for a line
     * without a known timestamp (stack trace lines etc.). Formats: PHP's own error_log
     * ("[12-Nov-2026 19:51:00 UTC] PHP Fatal error:  ..."), Apache ("[Wed Nov 11 10:42:50.939098 2026]
     * [php:error] [pid ...] [client ...] PHP Fatal error: ...") and nginx ("2026/11/12 19:51:00 [error] ...").
     * Notices, "Deprecated" and lines without a level (error_log() calls, CSP reports) count as null.
     *
     * @return array{0: int, 1: ?string, 2: string}|null
     */
    public static function parseErrorLine(string $line): ?array
    {
        $level = null;
        if (preg_match('/^\[(\d{2}-\w{3}-\d{4} \d{2}:\d{2}:\d{2})(?: ([^\]]+))?\]\s*(.*)$/', $line, $m)) {
            $time = strtotime($m[1] . (isset($m[2]) && $m[2] !== '' ? ' ' . $m[2] : ''));
            $message = $m[3];
        } elseif (preg_match('/^\[\w{3} (\w{3} +\d{1,2} \d{2}:\d{2}:\d{2})(?:\.\d+)? (\d{4})\] \[(?:[\w-]*:)?(\w+)\]\s*(.*)$/', $line, $m)) {
            $time = strtotime($m[1] . ' ' . $m[2]);
            $level = in_array($m[3], ['error', 'crit', 'alert', 'emerg'], true) ? 'error' : ($m[3] === 'warn' ? 'warning' : null);
            $message = preg_replace('/^(\[[^\]]*\]\s*)+/', '', $m[4]);
        } elseif (preg_match('/^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}) \[(\w+)\]\s*(.*)$/', $line, $m)) {
            $time = strtotime(str_replace('/', '-', $m[1]));
            $level = in_array($m[2], ['error', 'crit', 'alert', 'emerg'], true) ? 'error' : ($m[2] === 'warn' ? 'warning' : null);
            $message = $m[3];
        } else {
            return null;
        }
        if ($time === false) {
            return null;
        }
        // the PHP message decides (Apache logs PHP warnings as [php:warn], deprecations as [php:notice])
        if (preg_match('/PHP (Fatal error|Parse error|Recoverable fatal error)|Uncaught /', $message)) {
            $level = 'error';
        } elseif (preg_match('/PHP Warning/', $message)) {
            $level = 'warning';
        } elseif (preg_match('/PHP (Notice|Deprecated)/', $message)) {
            $level = null;
        }

        return [$time, $level, trim($message)];
    }

    private function checkErrorLogs(int $now, array &$issues): void
    {
        $readable = 0;
        foreach ($this->errorLogs as $file) {
            clearstatcache(true, $file);
            if (!is_file($file) || !is_readable($file)) {
                continue;
            }
            $readable++;
            if ($now - (int) filemtime($file) > self::ERROR_LOG_WINDOW_SECONDS) {
                continue;
            }
            $size = (int) filesize($file);
            $handle = @fopen($file, 'rb');
            if ($handle === false) {
                continue;
            }
            fseek($handle, max(0, $size - self::ERROR_LOG_TAIL_BYTES));
            $text = (string) fread($handle, self::ERROR_LOG_TAIL_BYTES);
            fclose($handle);

            $errors = 0;
            $warnings = 0;
            $last = null;
            foreach (explode("\n", $text) as $line) {
                $entry = self::parseErrorLine(rtrim($line, "\r"));
                if ($entry === null || $entry[1] === null || $now - $entry[0] > self::ERROR_LOG_WINDOW_SECONDS) {
                    continue;
                }
                if ($entry[1] === 'error') {
                    $errors++;
                    $last = $entry;
                } else {
                    $warnings++;
                    $last = $errors === 0 ? $entry : $last;
                }
            }
            if ($last === null) {
                continue;
            }
            $message = mb_strimwidth(mb_scrub($last[2], 'UTF-8'), 0, 240, '…', 'UTF-8');
            self::add($issues, $errors > 0 ? 'error' : 'warning', $errors > 0 ? 'errorlog.errors' : 'errorlog.warnings', [
                'file' => basename($file), 'errors' => $errors, 'warnings' => $warnings, 'time' => self::iso($last[0]), 'message' => $message,
            ], 'logs');
        }
        if ($readable === 0) {
            self::add($issues, 'info', 'errorlog.none', [], 'logs');
        }
    }
}
