<?php

declare(strict_types=1);

namespace Ytan\Tests\Unit;

use PHPMailer\PHPMailer\PHPMailer;
use PHPUnit\Framework\TestCase;
use ReflectionMethod;
use Ytan\Service\MailService;

/**
 * Language, layout and logo of YTAN's mails (todo.md "E-Mails verbessern").
 * compose() builds a mail without sending it.
 */
final class MailServiceTest extends TestCase
{
    private function service(string $requestLocale = 'de', string $appUrl = 'https://ytan.example'): MailService
    {
        return new MailService('', 587, '', '', 'test@example.test', '', 'YTAN', $appUrl, null, $requestLocale, ['en', 'de']);
    }

    public function testExplicitLocaleWinsOverTheRequestLocale(): void
    {
        $de = $this->service('en')->compose('reset', 'de', 'Paul', [], 'https://ytan.example/set-password?token=abc');
        $en = $this->service('de')->compose('reset', 'en', 'Paul', [], 'https://ytan.example/set-password?token=abc');

        $this->assertSame('de', $de['locale']);
        $this->assertSame('YTAN – Passwort zurücksetzen', $de['subject']);
        $this->assertStringContainsString('Hallo Paul,', $de['text']);
        $this->assertStringContainsString('lang="de"', $de['html']);

        $this->assertSame('en', $en['locale']);
        $this->assertSame('YTAN – Reset your password', $en['subject']);
        $this->assertStringContainsString('Hello Paul,', $en['text']);
    }

    public function testMissingOrUnsupportedLocaleFallsBackToTheRequestLocale(): void
    {
        $this->assertSame('en', $this->service('en')->compose('invite', null, 'Paul', [], 'https://x.test/l')['locale']);
        $this->assertSame('de', $this->service('de')->compose('invite', 'fr', 'Paul', [], 'https://x.test/l')['locale']);
        $this->assertSame('de', $this->service('de')->requestLocale());
        // An unsupported request locale ends at the first supported one.
        $this->assertSame('en', $this->service('xx')->requestLocale());
    }

    public function testHtmlHasLogoButtonOutlookFallbackAndLegalLinks(): void
    {
        $mail = $this->service()->compose('invite', 'de', 'Paul', [], 'https://ytan.example/set-password?token=abc');

        $this->assertStringContainsString('src="cid:logo"', $mail['html']);
        $this->assertStringContainsString('v:roundrect', $mail['html']);
        $this->assertStringContainsString('Passwort festlegen', $mail['html']);
        $this->assertStringContainsString('href="https://ytan.example/set-password?token=abc"', $mail['html']);
        $this->assertStringContainsString('https://ytan.example/legal/imprint', $mail['html']);
        $this->assertStringContainsString('https://ytan.example/legal/privacy', $mail['html']);
        $this->assertStringContainsString("Passwort festlegen:\nhttps://ytan.example/set-password?token=abc", $mail['text']);
    }

    public function testMailWithoutLinkHasNoButton(): void
    {
        $mail = $this->service()->compose('tour_route_deleted', 'de', 'Paul', ['tour' => 'Schlei', 'route' => 'Tag 2']);

        $this->assertStringNotContainsString('v:roundrect', $mail['html']);
        $this->assertStringContainsString('„Tag 2“', $mail['text']);
        $this->assertStringContainsString('„Schlei“', $mail['subject']);
    }

    public function testUserValuesAreEscapedInHtml(): void
    {
        $mail = $this->service()->compose('tour_route_changed', 'en', '<b>Paul</b>', ['tour' => 'A & <i>B</i>', 'route' => 'R'], 'https://x.test/?tour=1');

        $this->assertStringNotContainsString('<b>Paul</b>', $mail['html']);
        $this->assertStringContainsString('&lt;b&gt;Paul&lt;/b&gt;', $mail['html']);
        $this->assertStringNotContainsString('<i>B</i>', $mail['html']);
    }

    public function testGreetingUsesFirstNameElseUsernameElseAnonymous(): void
    {
        $this->assertSame('Paula', MailService::greetingName(['firstname' => ' Paula ', 'username' => 'pp']));
        $this->assertSame('pp', MailService::greetingName(['firstname' => '', 'username' => 'pp']));

        $mail = $this->service()->compose('account_deleted', 'de', '', ['username' => 'pp']);
        $this->assertStringStartsWith("Hallo,\n", $mail['text']);
    }

    public function testRecipientLocaleIsNullWhenUnknown(): void
    {
        $this->assertSame('en', MailService::recipientLocale(['locale' => 'en']));
        $this->assertNull(MailService::recipientLocale(['locale' => null]));
        $this->assertNull(MailService::recipientLocale([]));
    }

    public function testEveryKindHasTextsInBothLanguages(): void
    {
        $kinds = [
            'invite' => [], 'reset' => [], 'email_change' => [],
            'account_delete' => ['username' => 'u'], 'account_deleted' => ['username' => 'u'],
            'tour_route_changed' => ['tour' => 't', 'route' => 'r'], 'tour_route_deleted' => ['tour' => 't', 'route' => 'r'],
            'route_unpublished' => ['route' => 'r'],
            'status_ok' => ['host' => 'h', 'errors' => 0, 'warnings' => 0], 'status_problems' => ['host' => 'h', 'errors' => 1, 'warnings' => 2],
        ];
        foreach (['de', 'en'] as $locale) {
            foreach ($kinds as $kind => $vars) {
                $mail = $this->service()->compose($kind, $locale, 'Paul', $vars, 'https://x.test/l');
                // A missing key comes back as the key itself.
                $this->assertDoesNotMatchRegularExpression('/\bmail\.[a-z_]+/', $mail['subject'] . $mail['text'], "$locale/$kind");
                $this->assertStringNotContainsString('{', $mail['subject'] . $mail['text'], "$locale/$kind");
            }
        }
    }

    public function testTheStatusMailTellsTheStateInItsSubjectAndListsTheProblems(): void
    {
        $items = [['severity' => 'error', 'text' => 'Wind: <b>boom</b>'], ['severity' => 'info', 'text' => 'Radar pausiert']];
        $mail = $this->service()->compose('status_problems', 'de', 'Paul', ['host' => 'ytan.example', 'errors' => 1, 'warnings' => 0], 'https://ytan.example/admin', $items);

        $this->assertSame('YTAN-Status ytan.example: PROBLEME – Fehler: 1, Warnungen: 0', $mail['subject']);
        $this->assertStringContainsString("- Fehler: Wind: <b>boom</b>\n", $mail['text']);
        $this->assertStringContainsString('- Hinweis: Radar pausiert', $mail['text']);
        $this->assertStringContainsString('Wind: &lt;b&gt;boom&lt;/b&gt;', $mail['html']);
        $this->assertStringContainsString('href="https://ytan.example/admin"', $mail['html']);

        $ok = $this->service()->compose('status_ok', 'en', 'Paul', ['host' => 'ytan.example', 'errors' => 0, 'warnings' => 0], 'https://ytan.example/admin');
        $this->assertSame('YTAN status ytan.example: everything is fine', $ok['subject']);
    }

    public function testLogoIsEmbeddedAndHtmlHasPlainTextAlternative(): void
    {
        $service = $this->service();
        $mail = $service->compose('reset', 'de', 'Paul', [], 'https://x.test/l');
        $mailer = (new ReflectionMethod(MailService::class, 'buildMailer'))->invoke($service, 'to@example.test', $mail);
        $this->assertInstanceOf(PHPMailer::class, $mailer);

        $mailer->preSend();
        $raw = $mailer->getSentMIMEMessage();

        $this->assertStringContainsString('multipart/related', $raw);
        $this->assertStringContainsString('multipart/alternative', $raw);
        $this->assertStringContainsString('Content-ID: <logo>', $raw);
        $this->assertStringContainsString('text/plain', $raw);
    }
}
