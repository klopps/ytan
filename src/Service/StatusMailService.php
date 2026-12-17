<?php

declare(strict_types=1);

namespace Ytan\Service;

use DateTimeImmutable;
use DateTimeZone;
use Throwable;
use Ytan\Domain\Settings\SettingsRepository;
use Ytan\Domain\User\UserRepository;

/**
 * The daily status mail (todo.md "Status-E-Mail"): what the admin dashboard
 * lists as problems (AdminHealthService) plus the failed job runs of the last
 * 24 hours (JobRunHistory), to every admin with the right `status_mail`, at
 * the time set on /admin/settings. Sent with or without problems - the
 * subject tells which; a mail that does not come means cron or the mail
 * server is down, the two things it cannot report itself.
 *
 * bin/status-mail.php calls run() on every cron tick (5 minutes). What
 * happened today is kept in app_settings.status_mail_state:
 *   date      the day (TIMEZONE) the fields below belong to
 *   sent      user ids that got today's mail
 *   attempts  ticks that tried to send today
 *   done      nothing more to do today
 *   last_sent unix time of the last mail that went out (any day)
 *   changed   unix time the sending time was changed (overdueSince())
 */
final class StatusMailService
{
    public const TIMEZONE = 'Europe/Berlin';
    /** Recipients whose mail failed are tried again on the next ticks, this many in all. */
    public const MAX_ATTEMPTS = 3;
    /** A last mail older than this = the daily one is missing. */
    public const OVERDUE_SECONDS = 26 * 3600;

    /** @param \Closure(string): void $log */
    public function __construct(
        private readonly SettingsRepository $settings,
        private readonly UserRepository $users,
        private readonly AdminHealthService $health,
        private readonly JobRunHistory $history,
        private readonly MailService $mail,
        private readonly string $appUrl,
        private readonly \Closure $log,
    ) {
    }

    /** One cron tick: sends today's mail when it is due. */
    public function run(int $now): void
    {
        $state = $this->settings->statusMailState();
        if (!self::isDue($this->settings->statusMailTime(), $state, $now)) {
            return;
        }
        $today = self::local($now)->format('Y-m-d');
        if (($state['date'] ?? null) !== $today) {
            $state = ['date' => $today, 'sent' => [], 'attempts' => 0, 'done' => false] + $state;
        }

        $recipients = $this->users->statusMailRecipients();
        if ($recipients === []) {
            // nobody wants it: the day is over, and the mail is not "overdue" when somebody does later
            $this->settings->setStatusMailState(['done' => true, 'last_sent' => null] + $state);

            return;
        }
        $open = array_values(array_filter($recipients, static fn (array $user): bool => !in_array((int) $user['id'], $state['sent'], true)));
        $sent = $this->send($open, $now);
        $state['sent'] = [...$state['sent'], ...$sent];
        $state['attempts']++;
        $state['done'] = count($sent) === count($open) || $state['attempts'] >= self::MAX_ATTEMPTS;
        if ($sent !== []) {
            $state['last_sent'] = $now;
        }
        $this->settings->setStatusMailState($state);
    }

    /** Sends at once to everybody, whatever the time; today's regular mail still comes (bin/status-mail.php --now). */
    public function sendNow(int $now): int
    {
        return count($this->send($this->users->statusMailRecipients(), $now));
    }

    /**
     * @param list<array<string, mixed>> $recipients
     * @return list<int> the ids of those whose mail went out
     */
    private function send(array $recipients, int $now): array
    {
        if ($recipients === []) {
            ($this->log)('nobody has the right to receive the status mail');

            return [];
        }
        $issues = $this->health->issues($now);
        $failures = $this->history->failures($now);
        $severities = array_count_values(array_column($issues, 'severity'));
        $vars = [
            'host' => (string) (parse_url($this->appUrl, PHP_URL_HOST) ?: $this->appUrl),
            'errors' => $severities['error'] ?? 0,
            'warnings' => $severities['warning'] ?? 0,
        ];

        $sent = [];
        foreach ($recipients as $user) {
            $locale = MailService::recipientLocale($user);
            try {
                $this->mail->sendStatus(
                    (string) $user['email'],
                    MailService::greetingName($user),
                    $vars,
                    self::items($issues, $failures, $this->mail->translatorFor($locale), $now),
                    $this->appUrl . '/admin',
                    $locale
                );
                $sent[] = (int) $user['id'];
            } catch (Throwable $e) {
                // the reason is in mail.log (MailService); the others still get theirs
                ($this->log)('ERROR user ' . $user['id'] . ': not sent, see mail.log');
            }
        }
        ($this->log)(sprintf('sent to %d of %d: %d error(s), %d warning(s), %d job(s) with failed runs in 24 h',
            count($sent), count($recipients), $vars['errors'], $vars['warnings'], count($failures)));

        return $sent;
    }

    /**
     * The lines of the mail. The texts are the dashboard's (admin.health.{code},
     * listed literally in admin-dashboard.js's healthText()).
     *
     * @param list<array{severity: string, code: string, vars: array<string, mixed>, page: ?string}> $issues
     * @param list<array{job: string, worker: ?string, count: int, last: int}> $failures
     * @return list<array{severity: string, text: string}>
     */
    public static function items(array $issues, array $failures, Translator $translator, int $now): array
    {
        $items = [];
        foreach ($issues as $issue) {
            $vars = [];
            foreach ($issue['vars'] as $name => $value) {
                $vars[$name] = is_string($value) && preg_match('/^\d{4}-\d\d-\d\dT\d\d:\d\d/', $value) === 1
                    ? self::timeText($value, $translator, $now)
                    : (is_scalar($value) ? $value : '');
            }
            $code = $issue['code'] === 'wind.stale' && ($vars['until'] ?? '') !== '' ? 'wind.stale_until' : $issue['code'];
            $items[] = ['severity' => $issue['severity'], 'text' => $translator->t('admin.health.' . $code, $vars)];
        }
        foreach ($failures as $failure) {
            $items[] = ['severity' => 'info', 'text' => $translator->t('mail.status.failed_runs', [
                'job' => $failure['job'],
                'where' => $failure['worker'] ?? $translator->t('mail.status.server'),
                'count' => $failure['count'],
                'time' => self::timeText(gmdate('Y-m-d\TH:i:s\Z', $failure['last']), $translator, $now),
            ])];
        }

        return $items;
    }

    /** Like healthTime() in admin-dashboard.js: local time plus how long ago. */
    private static function timeText(string $iso, Translator $translator, int $now): string
    {
        $time = strtotime($iso);
        if ($time === false) {
            return $iso;
        }
        $text = self::local($time)->format($translator->locale() === 'de' ? 'd.m.Y H:i' : 'Y-m-d H:i');
        if ($time > $now) {
            return $text;
        }
        $minutes = (int) round(($now - $time) / 60);
        $ago = match (true) {
            $minutes < 120 => $translator->t('admin.health.ago_minutes', ['n' => $minutes]),
            $minutes < 2880 => $translator->t('admin.health.ago_hours', ['n' => (int) round($minutes / 60)]),
            default => $translator->t('admin.health.ago_days', ['n' => (int) round($minutes / 1440)]),
        };

        return $text . ' (' . $ago . ')';
    }

    /**
     * The time of day has come and today is not done yet. After a cron outage
     * the mail is sent late on the same day.
     *
     * @param array<string, mixed> $state
     */
    public static function isDue(string $time, array $state, int $now): bool
    {
        $local = self::local($now);
        if (($state['date'] ?? null) === $local->format('Y-m-d') && !empty($state['done'])) {
            return false;
        }

        return $local->format('H:i') >= $time;
    }

    /**
     * The admin changed the time: a new time that is already over today must
     * not send a mail the moment it is saved, one still to come today does
     * (unless today's mail went out already).
     *
     * @param array<string, mixed> $state
     * @return array<string, mixed>
     */
    public static function stateAfterTimeChange(array $state, string $time, int $now): array
    {
        $local = self::local($now);
        $today = $local->format('Y-m-d');
        $state['changed'] = $now;
        if (($state['date'] ?? null) === $today && ($state['sent'] ?? []) !== []) {
            return $state;
        }

        return ['date' => $today, 'sent' => [], 'attempts' => 0, 'done' => $local->format('H:i') >= $time] + $state;
    }

    /**
     * When the last status mail went out, if that is too long ago; null = all well or never sent.
     *
     * @param array<string, mixed> $state
     */
    public static function overdueSince(array $state, int $now): ?int
    {
        $last = (int) ($state['last_sent'] ?? 0);

        return $last > 0 && $now - max($last, (int) ($state['changed'] ?? 0)) > self::OVERDUE_SECONDS ? $last : null;
    }

    private static function local(int $time): DateTimeImmutable
    {
        return (new DateTimeImmutable('@' . $time))->setTimezone(new DateTimeZone(self::TIMEZONE));
    }
}
