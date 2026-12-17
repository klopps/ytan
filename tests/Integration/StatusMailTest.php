<?php

declare(strict_types=1);

namespace Ytan\Tests\Integration;

use Ytan\Domain\Settings\SettingsRepository;
use Ytan\Domain\User\UserRepository;
use Ytan\Exception\ForbiddenException;
use Ytan\Exception\ValidationException;
use Ytan\Http\Controllers\SettingsController;
use Ytan\Service\AdminHealthService;
use Ytan\Service\JobRunHistory;
use Ytan\Service\MailService;
use Ytan\Service\StatusMailService;
use Ytan\Service\Translator;

/**
 * The daily status mail: when it is due, who gets it, what it says. No mail
 * leaves: the mail server does not exist, so every sending fails.
 */
final class StatusMailTest extends ControllerTestCase
{
    use \Ytan\Tests\RemovesDirectories;

    private string $root;
    private SettingsRepository $settings;
    private UserRepository $users;
    /** @var list<string> */
    private array $log = [];
    /** @var list<string> */
    private array $mailFailures = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->pdo->exec('INSERT INTO app_settings (id) VALUES (1)');
        $this->root = sys_get_temp_dir() . '/ytan-statusmail-' . uniqid();
        mkdir($this->root . '/storage/logs/worker/pi', 0777, true);
        $this->settings = new SettingsRepository($this->pdo);
        $this->users = new UserRepository($this->pdo);
    }

    protected function tearDown(): void
    {
        $this->rmrf($this->root);
        parent::tearDown();
    }

    /** Local time in Berlin -> unix time. */
    private static function at(string $local): int
    {
        return (new \DateTimeImmutable($local, new \DateTimeZone('Europe/Berlin')))->getTimestamp();
    }

    private function service(): StatusMailService
    {
        $mail = new MailService('127.0.0.1', 1, '', '', 'from@example.test', '', 'YTAN', 'https://ytan.example', null, 'de', ['en', 'de'],
            function (string $line): void { $this->mailFailures[] = $line; });

        return new StatusMailService($this->settings, $this->users, new AdminHealthService($this->root, $this->settings, $this->pdo),
            new JobRunHistory($this->root . '/storage/logs'), $mail, 'https://ytan.example',
            function (string $line): void { $this->log[] = $line; });
    }

    public function testDueFromTheSetTimeOnAndOnlyOnceADay(): void
    {
        $this->assertFalse(StatusMailService::isDue('07:00', [], self::at('2026-12-18 06:59')));
        $this->assertTrue(StatusMailService::isDue('07:00', [], self::at('2026-12-18 07:00')));
        // cron was down: still today
        $this->assertTrue(StatusMailService::isDue('07:00', ['date' => '2026-12-17', 'done' => true], self::at('2026-12-18 22:10')));
        $this->assertFalse(StatusMailService::isDue('07:00', ['date' => '2026-12-18', 'done' => true], self::at('2026-12-18 07:05')));
        $this->assertTrue(StatusMailService::isDue('07:00', ['date' => '2026-12-18', 'done' => false], self::at('2026-12-18 07:05')));
        // summer time; and the hour that does not exist on the day the clocks change
        $this->assertTrue(StatusMailService::isDue('07:00', [], self::at('2026-07-01 07:00')));
        $this->assertFalse(StatusMailService::isDue('07:00', [], self::at('2026-07-01 06:59')));
        $this->assertTrue(StatusMailService::isDue('02:30', [], self::at('2027-03-28 03:00')));
    }

    public function testChangingTheTimeNeverSendsAtOnceAndNeverTwiceADay(): void
    {
        $now = self::at('2026-12-18 15:00');
        $over = StatusMailService::stateAfterTimeChange([], '07:00', $now);
        $this->assertFalse(StatusMailService::isDue('07:00', $over, $now));
        $this->assertTrue(StatusMailService::isDue('07:00', $over, self::at('2026-12-19 07:00')));

        // corrected to a time still to come today
        $later = StatusMailService::stateAfterTimeChange($over, '18:00', $now);
        $this->assertFalse(StatusMailService::isDue('18:00', $later, $now));
        $this->assertTrue(StatusMailService::isDue('18:00', $later, self::at('2026-12-18 18:00')));

        $sent = ['date' => '2026-12-18', 'sent' => [5], 'attempts' => 1, 'done' => true, 'last_sent' => self::at('2026-12-18 07:00')];
        $this->assertFalse(StatusMailService::isDue('18:00', StatusMailService::stateAfterTimeChange($sent, '18:00', $now), self::at('2026-12-18 18:00')));
    }

    public function testOverdue(): void
    {
        $last = self::at('2026-12-17 07:00');
        $this->assertNull(StatusMailService::overdueSince([], $last));
        $this->assertNull(StatusMailService::overdueSince(['last_sent' => $last], self::at('2026-12-18 07:05')));
        $this->assertSame($last, StatusMailService::overdueSince(['last_sent' => $last], self::at('2026-12-18 09:30')));
        // the time was moved from 07:00 to noon
        $this->assertNull(StatusMailService::overdueSince(['last_sent' => $last, 'changed' => self::at('2026-12-17 10:00')], self::at('2026-12-18 11:00')));
    }

    public function testOnlyAdminsWithTheRightAndAnAddressGetIt(): void
    {
        $this->createUser(['is_admin' => 1]);
        $this->createUser(['status_mail' => 1]);
        $admin = $this->createUser(['is_admin' => 1, 'status_mail' => 1]);

        $this->assertSame([$admin], array_map('intval', array_column($this->users->statusMailRecipients(), 'id')));

        // a partial update does not touch the right, an explicit one does
        $this->users->update($admin, ['firstname' => 'Neu']);
        $this->assertCount(1, $this->users->statusMailRecipients());
        $this->users->update($admin, ['status_mail' => false]);
        $this->assertSame([], $this->users->statusMailRecipients());
    }

    public function testNobodyToWriteToEndsTheDayQuietly(): void
    {
        $this->service()->run(self::at('2026-12-18 07:00'));

        $this->assertTrue($this->settings->statusMailState()['done']);
        $this->assertSame([], $this->log);
    }

    public function testAFailedMailIsTriedThreeTimesAndLoggedWithoutTheAddress(): void
    {
        $this->createUser(['is_admin' => 1, 'status_mail' => 1, 'email' => 'geheim@example.test']);
        foreach (['07:00', '07:05', '07:10', '07:15', '07:20'] as $time) {
            $this->service()->run(self::at('2026-12-18 ' . $time));
        }

        $state = $this->settings->statusMailState();
        $this->assertSame([3, true, []], [$state['attempts'], $state['done'], $state['sent']]);
        $this->assertArrayNotHasKey('last_sent', $state);
        $this->assertCount(3, $this->mailFailures);
        $this->assertStringStartsWith('ERROR status_problems: ', $this->mailFailures[0]);
        $this->assertStringNotContainsString('geheim', implode(' ', $this->mailFailures) . implode(' ', $this->log));
        $this->assertSame('ERROR reset: failed for *** and <***>: no such user',
            MailService::failureLine('reset', "failed for a.b@c.de and <x@y.org>:\n  no such user"));
    }

    public function testARecipientWhoHasItDoesNotGetItAgain(): void
    {
        $first = $this->createUser(['is_admin' => 1, 'status_mail' => 1]);
        $this->createUser(['is_admin' => 1, 'status_mail' => 1]);
        $this->settings->setStatusMailState(['date' => '2026-12-18', 'sent' => [$first], 'attempts' => 1, 'done' => false]);

        $this->service()->run(self::at('2026-12-18 07:05'));

        $this->assertCount(1, $this->mailFailures);
        $this->assertSame([$first], $this->settings->statusMailState()['sent']);
    }

    public function testSettingTheTime(): void
    {
        $controller = new SettingsController($this->settings);
        $admin = $this->authPayload($this->createUser(['is_admin' => 1]), ['is_admin' => true]);
        $put = fn (array $auth, mixed $time) => $controller->updateStatusMail($this->request('PUT', '/api/v1/settings/status-mail', $auth, ['time' => $time]), $this->response());

        $this->assertSame('07:00', $this->settings->statusMailTime());
        $this->assertSame(['time' => '23:45'], $this->decode($put($admin, '23:45'))['data']);
        $this->assertSame('23:45', (new SettingsRepository($this->pdo))->statusMailTime());

        foreach (['24:00', '7:00', '07:60', "07:00\n", '', null, 7] as $bad) {
            try {
                $put($admin, $bad);
                $this->fail('accepted ' . var_export($bad, true));
            } catch (ValidationException) {
                $this->assertSame('23:45', $this->settings->statusMailTime());
            }
        }
        $this->expectException(ForbiddenException::class);
        $put($this->authPayload($this->createUser()), '08:00');
    }

    public function testFailedRunsOfTheLastDayFromTheLogs(): void
    {
        $now = self::at('2026-12-18 07:00');
        file_put_contents($this->root . '/storage/logs/jobs.log', implode("\n", [
            '2026-12-17 03:15:09 ERROR wind ended with exit code 1 after 3.2 s', // too old
            '2026-12-17 19:15:09 ERROR wind ended with exit code 1 after 3.2 s',
            '2026-12-17 19:15:09 INFO tick: radar exit 0 in 4.1 s (processed); wind exit 1 in 3.2 s (failed)',
            '2026-12-18 03:15:09 ERROR wind ended with exit code 124 after 3600.0 s',
        ]) . "\n");
        file_put_contents($this->root . '/storage/logs/jobs.4.log', "2026-12-17 08:00:00 ERROR radar ended with exit code -1 after 0.0 s\n");
        file_put_contents($this->root . '/storage/logs/worker/pi/worker.log', implode("\n", [
            '2026-12-18 01:00:10 wind: exit 0 in 357.6 s, upload ok',
            '2026-12-18 02:00:10 wind: exit 1 in 3.0 s (requested), upload ok',
            '2026-12-18 02:15:10 wind: exit 0 in 300.0 s, upload FAILED',
            '2026-12-18 02:20:10 tick: done in 1.0 s - wind not due',
        ]) . "\n");

        $this->assertSame([
            ['job' => 'radar', 'worker' => null, 'count' => 1, 'last' => self::at('2026-12-17 08:00:00')],
            ['job' => 'wind', 'worker' => null, 'count' => 2, 'last' => self::at('2026-12-18 03:15:09')],
            ['job' => 'wind', 'worker' => 'pi', 'count' => 2, 'last' => self::at('2026-12-18 02:15:10')],
        ], (new JobRunHistory($this->root . '/storage/logs'))->failures($now));
    }

    public function testTheLinesOfTheMail(): void
    {
        $now = self::at('2026-12-18 07:00');
        $issues = [
            ['severity' => 'error', 'code' => 'wind.stale', 'vars' => ['since' => '2026-12-17T06:00:00Z', 'until' => '2026-12-18T05:00:00Z'], 'page' => 'wind'],
            ['severity' => 'warning', 'code' => 'wind.stale', 'vars' => ['since' => '2026-12-18T05:30:00Z', 'until' => null], 'page' => 'wind'],
        ];
        $failures = [['job' => 'wind', 'worker' => null, 'count' => 3, 'last' => self::at('2026-12-18 03:15')]];
        $dir = dirname(__DIR__, 2) . '/resources/i18n';

        $this->assertSame([
            ['severity' => 'error', 'text' => 'Winddaten veraltet: berechnet 17.12.2026 07:00 (vor 24 h), Vorhersage reicht nur bis 18.12.2026 06:00 (vor 60 min).'],
            ['severity' => 'warning', 'text' => 'Winddaten veraltet: berechnet 18.12.2026 06:30 (vor 30 min).'],
            ['severity' => 'info', 'text' => 'Job wind (Server): 3 fehlgeschlagen in den letzten 24 h, zuletzt 18.12.2026 03:15 (vor 4 h).'],
        ], StatusMailService::items($issues, $failures, new Translator($dir, 'de'), $now));
        $this->assertStringContainsString('2026-12-17 07:00', StatusMailService::items($issues, [], new Translator($dir, 'en'), $now)[0]['text']);
    }

    /** Every code the health check can report has a text in both languages and one on the dashboard. */
    public function testEveryHealthCodeHasTexts(): void
    {
        $root = dirname(__DIR__, 2);
        preg_match_all("/'((?:cron|radar|wind|worker|osm|weather|waterindex|cleanup|mail|statusmail|errorlog)\.[a-z_]+)'/",
            (string) file_get_contents($root . '/src/Service/AdminHealthService.php'), $m);
        $codes = array_unique($m[1]);
        $this->assertGreaterThan(25, count($codes));
        $js = (string) file_get_contents($root . '/public/js/admin-dashboard.js');
        foreach (['de', 'en'] as $locale) {
            $texts = (new Translator($root . '/resources/i18n', $locale))->all();
            foreach ($codes as $code) {
                $this->assertArrayHasKey('admin.health.' . $code, $texts, "$locale: $code");
                $this->assertStringContainsString("case '$code':", $js);
            }
        }
    }
}
