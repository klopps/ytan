<?php

declare(strict_types=1);

namespace Ytan\Tests\Integration;

use Ytan\Domain\User\UserRepository;
use Ytan\Http\Controllers\AuthController;
use Ytan\Service\AuthService;
use Ytan\Service\MailService;
use Ytan\Service\RequestThrottle;

/**
 * user.locale (migration 092): GET /auth/me remembers the language of the
 * request, so mails somebody else triggers reach the user in that language.
 */
final class UserLocaleTest extends ControllerTestCase
{
    private function controller(string $requestLocale): AuthController
    {
        $users = new UserRepository($this->pdo);
        $mail = new MailService('unreachable.invalid', 587, '', '', 'from@example.test', '', 'YTAN Test', '', null, $requestLocale, ['en', 'de']);

        return new AuthController(
            new AuthService($users, 'unit-test-secret-at-least-32-bytes-long', 3600, $mail, 'http://localhost'),
            $users,
            $mail,
            'http://localhost',
            new RequestThrottle($this->pdo)
        );
    }

    private function storedLocale(int $userId): ?string
    {
        return MailService::recipientLocale((new UserRepository($this->pdo))->findById($userId) ?? []);
    }

    public function testMeRemembersTheRequestLocale(): void
    {
        $userId = $this->createUser();
        $this->assertNull($this->storedLocale($userId));

        $this->controller('en')->me($this->request('GET', '/api/v1/auth/me', $this->authPayload($userId)), $this->response());
        $this->assertSame('en', $this->storedLocale($userId));

        $this->controller('de')->me($this->request('GET', '/api/v1/auth/me', $this->authPayload($userId)), $this->response());
        $this->assertSame('de', $this->storedLocale($userId));
    }

    public function testSetLocaleOnlyTouchesThatUser(): void
    {
        $a = $this->createUser();
        $b = $this->createUser();

        (new UserRepository($this->pdo))->setLocale($a, 'en');

        $this->assertSame('en', $this->storedLocale($a));
        $this->assertNull($this->storedLocale($b));
    }
}
