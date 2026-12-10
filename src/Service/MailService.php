<?php

declare(strict_types=1);

namespace Ytan\Service;

use PHPMailer\PHPMailer\PHPMailer;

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
    ) {
        $this->rootDir = $rootDir ?? dirname(__DIR__, 2);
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
     * Builds one mail without sending it (also used by the tests).
     *
     * @param array<string, string> $vars placeholders of the texts besides {app}/{name}
     * @return array{locale: string, subject: string, html: string, text: string}
     */
    public function compose(string $kind, ?string $locale, string $toName, array $vars = [], string $link = ''): array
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
            default => throw new \InvalidArgumentException("Unknown mail kind: $kind"),
        };
        $subject = $texts['subject'];
        $action = $link !== '' ? $texts['action'] : '';

        $data = [
            'lang' => $locale,
            'subject' => $subject,
            'appName' => $this->appName,
            'hasLogo' => is_file($this->logoPath()),
            'greeting' => $toName !== '' ? $t('mail.greeting') : $t('mail.greeting_anonymous'),
            'paragraphs' => $texts['intro'],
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
        if ($data['actionUrl'] !== '') {
            $text .= $data['actionLabel'] . ":\n" . $data['actionUrl'] . "\n\n";
        }
        if ($data['notes'] !== []) {
            $text .= implode("\n", $data['notes']) . "\n\n";
        }
        $text .= "-- \n" . $data['footer'] . ($this->appUrl !== '' ? "\n" . rtrim($this->appUrl, '/') : '');

        return [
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

    /** @param array{subject: string, html: string, text: string} $mail */
    private function sendComposed(string $toEmail, array $mail): void
    {
        $this->buildMailer($toEmail, $mail)->send();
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
