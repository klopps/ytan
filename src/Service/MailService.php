<?php

declare(strict_types=1);

namespace Ytan\Service;

use PHPMailer\PHPMailer\PHPMailer;
use Ytan\Service\Log\LogWriter;

/**
 * Every mail YTAN sends (todo.md "E-Mails verbessern", built after the
 * dailyTask project's MailService): written in the recipient's language,
 * HTML layout from templates/mail.php with the embedded YTAN logo, plus a
 * plain-text alternative for clients without HTML.
 *
 * Language: each send method takes an optional locale. Null = the current
 * request's locale ($requestLocale, resolved in App::create()) - right for
 * mails the recipient triggers themselves (forgot password, email change,
 * account deletion). Mails triggered by somebody else (admin reset, tour
 * notifications) pass the recipient's stored `user.locale`
 * (recipientLocale(); remembered by AuthController::me()/login on every
 * page load), which falls back to the request locale while still unknown.
 * Texts are the `mail.*` keys of resources/i18n/{de,en}.json.
 */
final class MailService
{
    private const LOGO_FILE = '/public/images/ytan-logo.png';

    private readonly string $rootDir;

    /** @var array<string, Translator> */
    private array $translators = [];

    /**
     * @param string[] $locales supported locales (SUPPORTED_LOCALES)
     */
    public function __construct(
        private readonly string $host,
        private readonly int $port,
        private readonly string $username,
        private readonly string $password,
        private readonly string $from,
        private readonly string $encryption,
        private readonly string $appName,
        private readonly string $appUrl = '',
        ?string $rootDir = null,
        private readonly string $requestLocale = 'de',
        private readonly array $locales = ['de', 'en'],
        /** @var (\Closure(string): void)|null gets one line per mail that could not be sent (fromEnv(): storage/logs/mail.log) */
        private readonly ?\Closure $failureLog = null,
    ) {
        $this->rootDir = $rootDir ?? dirname(__DIR__, 2);
    }

    /**
     * The service as configured in .env (App::create() and the CLI scripts).
     *
     * @param string[] $locales
     */
    public static function fromEnv(string $rootDir, string $requestLocale, array $locales): self
    {
        return new self(
            $_ENV['MAIL_HOST'] ?? '',
            (int) ($_ENV['MAIL_PORT'] ?? 587),
            $_ENV['MAIL_USERNAME'] ?? '',
            $_ENV['MAIL_PASSWORD'] ?? '',
            $_ENV['MAIL_FROM'] ?? '',
            $_ENV['MAIL_ENCRYPTION'] ?? 'tls',
            $_ENV['APP_NAME'] ?? 'YTAN',
            rtrim($_ENV['APP_URL'] ?? '', '/'),
            $rootDir,
            $requestLocale,
            $locales,
            // LogWriter only on a failure: creating it counts the file's lines, and this service is built on every request
            static fn (string $line) => (new LogWriter($rootDir . '/storage/logs/mail.log'))->line($line)
        );
    }

    /** How a mail greets a user row: first name if set, else username. */
    public static function greetingName(array $user): string
    {
        $firstname = trim((string) ($user['firstname'] ?? ''));

        return $firstname !== '' ? $firstname : (string) ($user['username'] ?? '');
    }

    /** The language a user last used YTAN in (`user.locale`), null = unknown. */
    public static function recipientLocale(array $user): ?string
    {
        $locale = (string) ($user['locale'] ?? '');

        return $locale !== '' ? $locale : null;
    }

    /** Locale of the current request, the default for mails without one. */
    public function requestLocale(): string
    {
        return $this->resolveLocale(null);
    }

    public function sendInvite(string $toEmail, string $toName, string $link, ?string $locale = null): void
    {
        $this->sendComposed($toEmail, $this->compose('invite', $locale, $toName, [], $link));
    }

    public function sendPasswordReset(string $toEmail, string $toName, string $link, ?string $locale = null): void
    {
        $this->sendComposed($toEmail, $this->compose('reset', $locale, $toName, [], $link));
    }

    /** Sent to the NEW address - that's the one that needs proving. */
    public function sendEmailChangeConfirmation(string $toNewEmail, string $toName, string $link, ?string $locale = null): void
    {
        $this->sendComposed($toNewEmail, $this->compose('email_change', $locale, $toName, [], $link));
    }

    public function sendAccountDeletionConfirmation(string $toEmail, string $toName, string $username, string $link, ?string $locale = null): void
    {
        $this->sendComposed($toEmail, $this->compose('account_delete', $locale, $toName, ['username' => $username], $link));
    }

    public function sendAccountDeleted(string $toEmail, string $toName, string $username, ?string $locale = null): void
    {
        $this->sendComposed($toEmail, $this->compose('account_deleted', $locale, $toName, ['username' => $username]));
    }

    public function sendTourRouteChanged(string $toEmail, string $toName, string $tourName, string $routeName, string $link, ?string $locale = null): void
    {
        $this->sendComposed($toEmail, $this->compose('tour_route_changed', $locale, $toName, ['tour' => $tourName, 'route' => $routeName], $link));
    }

    public function sendTourRouteDeleted(string $toEmail, string $toName, string $tourName, string $routeName, ?string $locale = null): void
    {
        $this->sendComposed($toEmail, $this->compose('tour_route_deleted', $locale, $toName, ['tour' => $tourName, 'route' => $routeName]));
    }

    public function sendRouteAutoUnpublished(string $toEmail, string $toName, string $routeName, ?string $locale = null): void
    {
        $this->sendComposed($toEmail, $this->compose('route_unpublished', $locale, $toName, ['route' => $routeName]));
    }

    /**
     * The daily status mail (StatusMailService).
     *
     * @param array{host: string, errors: int, warnings: int} $vars
     * @param list<array{severity: string, text: string}> $items
     */
    public function sendStatus(string $toEmail, string $toName, array $vars, array $items, string $link, ?string $locale = null): void
    {
        $kind = $vars['errors'] + $vars['warnings'] > 0 ? 'status_problems' : 'status_ok';
        $this->sendComposed($toEmail, $this->compose($kind, $locale, $toName, $vars, $link, $items));
    }

    /**
     * Builds one mail without sending it (also used by the tests).
     *
     * @param array<string, scalar> $vars placeholders of the texts besides {app}/{name}
     * @param list<array{severity: string, text: string}> $items a list below the intro, severity = error|warning|info
     * @return array{kind: string, locale: string, subject: string, html: string, text: string}
     */
    public function compose(string $kind, ?string $locale, string $toName, array $vars = [], string $link = '', array $items = []): array
    {
        $locale = $this->resolveLocale($locale);
        $tr = $this->translator($locale);
        $vars = ['app' => $this->appName, 'name' => $toName] + $vars;
        $t = static fn (string $key): string => $tr->t($key, $vars);

        // Keys listed literally (not built from $kind) so the translation
        // tool's usage scan finds them.
        $texts = match ($kind) {
            'invite' => [
                'subject' => $t('mail.invite.subject'),
                'intro' => [$t('mail.invite.intro')],
                'action' => $t('mail.invite.action'),
                'notes' => [$t('mail.invite.validity')],
            ],
            'reset' => [
                'subject' => $t('mail.reset.subject'),
                'intro' => [$t('mail.reset.intro')],
                'action' => $t('mail.reset.action'),
                'notes' => [$t('mail.reset.validity'), $t('mail.reset.ignore')],
            ],
            'email_change' => [
                'subject' => $t('mail.email_change.subject'),
                'intro' => [$t('mail.email_change.intro')],
                'action' => $t('mail.email_change.action'),
                'notes' => [$t('mail.email_change.validity'), $t('mail.email_change.ignore')],
            ],
            'account_delete' => [
                'subject' => $t('mail.account_delete.subject'),
                'intro' => [$t('mail.account_delete.intro'), $t('mail.account_delete.consequences')],
                'action' => $t('mail.account_delete.action'),
                'notes' => [$t('mail.account_delete.validity'), $t('mail.account_delete.ignore')],
            ],
            'account_deleted' => [
                'subject' => $t('mail.account_deleted.subject'),
                'intro' => [$t('mail.account_deleted.intro'), $t('mail.account_deleted.consequences')],
                'action' => '',
                'notes' => [],
            ],
            'tour_route_changed' => [
                'subject' => $t('mail.tour_route_changed.subject'),
                'intro' => [$t('mail.tour_route_changed.intro')],
                'action' => $t('mail.tour_route_changed.action'),
                'notes' => [],
            ],
            'tour_route_deleted' => [
                'subject' => $t('mail.tour_route_deleted.subject'),
                'intro' => [$t('mail.tour_route_deleted.intro')],
                'action' => '',
                'notes' => [],
            ],
            'route_unpublished' => [
                'subject' => $t('mail.route_unpublished.subject'),
                'intro' => [$t('mail.route_unpublished.intro')],
                'action' => '',
                'notes' => [],
            ],
            'status_ok' => [
                'subject' => $t('mail.status_ok.subject'),
                'intro' => [$t('mail.status_ok.intro')],
                'action' => $t('mail.status.action'),
                'notes' => [$t('mail.status.note')],
            ],
            'status_problems' => [
                'subject' => $t('mail.status_problems.subject'),
                'intro' => [$t('mail.status_problems.intro')],
                'action' => $t('mail.status.action'),
                'notes' => [$t('mail.status.note')],
            ],
            default => throw new \InvalidArgumentException("Unknown mail kind: $kind"),
        };
        $subject = $texts['subject'];
        $action = $link !== '' ? $texts['action'] : '';
        $severityLabels = [
            'error' => $t('mail.status.severity_error'),
            'warning' => $t('mail.status.severity_warning'),
            'info' => $t('mail.status.severity_info'),
        ];
        $items = array_map(static fn (array $item): array => $item + ['label' => $severityLabels[$item['severity']] ?? $item['severity']], $items);

        $data = [
            'lang' => $locale,
            'subject' => $subject,
            'appName' => $this->appName,
            'hasLogo' => is_file($this->logoPath()),
            'greeting' => $toName !== '' ? $t('mail.greeting') : $t('mail.greeting_anonymous'),
            'paragraphs' => $texts['intro'],
            'items' => $items,
            'actionLabel' => $action,
            'actionUrl' => $action !== '' ? $link : '',
            'notes' => $texts['notes'],
            'linkFallback' => $t('mail.link_fallback'),
            'footer' => $t('mail.footer'),
            'imprintLabel' => $tr->t('app.nav.imprint'),
            'privacyLabel' => $tr->t('app.nav.privacy_note'),
            'appUrl' => $this->appUrl,
        ];

        $text = $data['greeting'] . "\n\n" . implode("\n\n", $data['paragraphs']) . "\n\n";
        foreach ($items as $item) {
            $text .= '- ' . $item['label'] . ': ' . $item['text'] . "\n\n";
        }
        if ($data['actionUrl'] !== '') {
            $text .= $data['actionLabel'] . ":\n" . $data['actionUrl'] . "\n\n";
        }
        if ($data['notes'] !== []) {
            $text .= implode("\n", $data['notes']) . "\n\n";
        }
        $text .= "-- \n" . $data['footer'] . ($this->appUrl !== '' ? "\n" . rtrim($this->appUrl, '/') : '');

        return [
            'kind' => $kind,
            'locale' => $locale,
            'subject' => $subject,
            'html' => $this->render($data),
            'text' => $text,
        ];
    }

    private function resolveLocale(?string $locale): string
    {
        foreach ([$locale, $this->requestLocale] as $candidate) {
            if ($candidate !== null && in_array($candidate, $this->locales, true)) {
                return $candidate;
            }
        }

        return $this->locales[0] ?? 'de';
    }

    /** The texts in the language a mail with this (recipient's) locale is written in. */
    public function translatorFor(?string $locale): Translator
    {
        return $this->translator($this->resolveLocale($locale));
    }

    private function translator(string $locale): Translator
    {
        return $this->translators[$locale] ??= new Translator($this->rootDir . '/resources/i18n', $locale);
    }

    private function logoPath(): string
    {
        return $this->rootDir . self::LOGO_FILE;
    }

    /** @param array<string, mixed> $data */
    private function render(array $data): string
    {
        extract($data, EXTR_SKIP);
        ob_start();
        require $this->rootDir . '/templates/mail.php';

        return (string) ob_get_clean();
    }

    /**
     * A failure is logged here, at the one place every mail goes through:
     * the callers partly swallow it on purpose (forgot password), and the
     * dashboard and the status mail are to report it (AdminHealthService::checkMail()).
     *
     * @param array{kind: string, subject: string, html: string, text: string} $mail
     */
    private function sendComposed(string $toEmail, array $mail): void
    {
        try {
            $this->buildMailer($toEmail, $mail)->send();
        } catch (\Throwable $e) {
            if ($this->failureLog !== null) {
                ($this->failureLog)(self::failureLine($mail['kind'], $e->getMessage()));
            }
            throw $e;
        }
    }

    /** One log line without e-mail addresses (PHPMailer's messages name the recipient). */
    public static function failureLine(string $kind, string $error): string
    {
        $error = preg_replace('/[^\s<>()\[\]"\',;:]+@[^\s<>()\[\]"\',;:]+/u', '***', mb_scrub($error, 'UTF-8'));

        return 'ERROR ' . $kind . ': ' . trim((string) preg_replace('/\s+/', ' ', (string) $error));
    }

    /**
     * Builds and configures the PHPMailer instance but never calls send()
     * itself - split out from sendComposed() purely so a test can inspect
     * the composed message (via PHPMailer's own preSend()/getSentMIMEMessage(),
     * which never touch the network) without needing a real SMTP server.
     *
     * PHPMailer defaults CharSet to iso-8859-1 and Encoding to 8bit -
     * everything this app sends (translated text and user-supplied values
     * like tour/route/user names) is UTF-8, so left at the default, any
     * non-ASCII character (German umlauts/ß in particular) was declared as
     * the wrong charset and rendered incorrectly in the recipient's mail
     * client. CharSet is set explicitly to UTF-8; Encoding to
     * quoted-printable, which PHPMailer's own docs recommend pairing with
     * UTF-8 for content that's mostly plain ASCII with occasional multi-byte
     * characters - it stays readable even opened as raw source, unlike base64.
     *
     * @param array{subject: string, html: string, text: string} $mail
     */
    private function buildMailer(string $toEmail, array $mail): PHPMailer
    {
        $mailer = new PHPMailer(true);
        $mailer->CharSet = PHPMailer::CHARSET_UTF8;
        $mailer->Encoding = PHPMailer::ENCODING_QUOTED_PRINTABLE;
        $mailer->isSMTP();
        $mailer->Host = $this->host;
        $mailer->Port = $this->port;
        $mailer->SMTPAuth = $this->username !== '';
        $mailer->Username = $this->username;
        $mailer->Password = $this->password;
        if ($this->encryption !== '') {
            $mailer->SMTPSecure = $this->encryption;
        }

        $mailer->setFrom($this->from, $this->appName);
        $mailer->addAddress($toEmail);
        $mailer->Subject = $mail['subject'];
        $mailer->isHTML(true);
        $mailer->Body = $mail['html'];
        $mailer->AltBody = $mail['text'];
        if (is_file($this->logoPath())) {
            // Embedded (cid:logo): SVG is not shown by most clients, a remote image is blocked by many.
            $mailer->addEmbeddedImage($this->logoPath(), 'logo', 'ytan.png', PHPMailer::ENCODING_BASE64, 'image/png');
        }

        return $mailer;
    }
}
