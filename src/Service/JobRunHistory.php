<?php

declare(strict_types=1);

namespace Ytan\Service;

use DateTimeImmutable;
use DateTimeZone;
use Ytan\Service\Log\LogRotation;

/**
 * Failed runs of the scheduled jobs during the last 24 hours, also those that
 * have worked again since - AdminHealthService only sees each job's LAST run.
 * For the daily status mail (StatusMailService).
 *
 * Read from the logs the schedulers write: storage/logs/jobs.log (this
 * server's cron, tools/ytan_jobs.py: "... ERROR wind ended with exit code 1
 * after 3.2 s") and storage/logs/worker/{id}/worker.log (tools/ytan_worker.py:
 * "... wind: exit 1 in 3.2 s, upload ok"). Only a worker's current log reaches
 * the server, so right after its rotation a few hours can be missing.
 */
final class JobRunHistory
{
    public const WINDOW_SECONDS = 86400;

    /** @param string $timezone of the time stamps in these logs (local time of the server and of the workers) */
    public function __construct(private readonly string $logDir, private readonly string $timezone = StatusMailService::TIMEZONE)
    {
    }

    /** @return list<array{job: string, worker: ?string, count: int, last: int}> worker null = this server */
    public function failures(int $now): array
    {
        $found = [];

        $serverLog = $this->logDir . '/jobs.log';
        $archives = LogRotation::archives($serverLog);
        // the newest archive too: the current log may have been rotated an hour ago
        foreach (array_filter([end($archives) ?: null, $serverLog]) as $file) {
            $this->collect($file, '/^(\S+ \S+) ERROR ([\w-]+) ended with exit code -?\d+/', null, $now, $found);
        }
        foreach (glob($this->logDir . '/worker/*/worker.log') ?: [] as $file) {
            // a run whose result could not be uploaded did not reach the server either
            $this->collect($file, '/^(\S+ \S+) (?:\w+ )?([\w-]+): exit (?:(?!0 in)-?\d+ in .*|0 in .*upload FAILED)/', basename(dirname($file)), $now, $found);
        }
        ksort($found);

        return array_values($found);
    }

    /** @param array<string, array{job: string, worker: ?string, count: int, last: int}> $found */
    private function collect(string $file, string $pattern, ?string $worker, int $now, array &$found): void
    {
        $zone = new DateTimeZone($this->timezone);
        foreach (@file($file, FILE_IGNORE_NEW_LINES) ?: [] as $line) {
            if (preg_match($pattern, $line, $m) !== 1) {
                continue;
            }
            $time = DateTimeImmutable::createFromFormat('Y-m-d H:i:s', $m[1], $zone);
            if ($time === false || $now - $time->getTimestamp() > self::WINDOW_SECONDS) {
                continue;
            }
            $key = $m[2] . '|' . $worker;
            $found[$key] = [
                'job' => $m[2],
                'worker' => $worker,
                'count' => ($found[$key]['count'] ?? 0) + 1,
                'last' => max($found[$key]['last'] ?? 0, $time->getTimestamp()),
            ];
        }
    }
}
