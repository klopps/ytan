#!/usr/bin/env php
<?php

declare(strict_types=1);

// The daily status mail to the admins with the right "Status-E-Mails
// empfangen" (StatusMailService). tools/ytan_jobs.py runs it on every tick
// (every 5 minutes); it decides itself whether the mail is due (time of day
// from /admin/settings) and ends at once when it is not.
//
//   php bin/status-mail.php         the cron call
//   php bin/status-mail.php --now   sends at once to everybody entitled, for
//                                   testing; today's regular mail still comes
//
// Log: storage/logs/status-mail.log, only when something was sent or failed.

require dirname(__DIR__) . '/vendor/autoload.php';

use Dotenv\Dotenv;
use Ytan\Database\Connection;
use Ytan\Domain\Settings\SettingsRepository;
use Ytan\Domain\User\UserRepository;
use Ytan\Service\AdminHealthService;
use Ytan\Service\JobRunHistory;
use Ytan\Service\Log\LogWriter;
use Ytan\Service\MailService;
use Ytan\Service\StatusMailService;

$root = dirname(__DIR__);
if (is_file($root . '/.env')) {
    Dotenv::createImmutable($root)->load();
}

$log = LogWriter::cli($root, 'status-mail');
$pdo = Connection::fromEnv();
$settings = new SettingsRepository($pdo);
$service = new StatusMailService(
    $settings,
    new UserRepository($pdo),
    AdminHealthService::fromEnv($root, $settings, $pdo),
    new JobRunHistory($root . '/storage/logs'),
    MailService::fromEnv($root, 'de', array_map('trim', explode(',', $_ENV['SUPPORTED_LOCALES'] ?? 'en,de'))),
    rtrim($_ENV['APP_URL'] ?? '', '/'),
    $log->line(...),
);

if (in_array('--now', $argv, true)) {
    $log->line('started by hand (--now)');
    exit($service->sendNow(time()) > 0 ? 0 : 1);
}
$service->run(time());
