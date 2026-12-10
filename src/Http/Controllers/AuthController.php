<?php

declare(strict_types=1);

namespace Ytan\Http\Controllers;

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Ytan\Domain\User\UserRepository;
use Ytan\Exception\UnauthorizedException;
use Ytan\Exception\ValidationException;
use Ytan\Service\AuthService;
use Ytan\Service\RequestThrottle;
use Ytan\Service\MailService;

final class AuthController extends BaseController
{
    private const MIN_SPEED_KMH = 0.5;
    private const MAX_SPEED_KMH = 30;

    public function __construct(
        private readonly AuthService $authService,
        private readonly UserRepository $users,
        private readonly MailService $mail,
        private readonly string $appUrl,
        private readonly RequestThrottle $throttle,
    ) {
    }

    /**
     * Throttled (RequestThrottle): too many failed attempts for the username or
     * from the IP answer 429 before the password is even checked.
     */
    public function login(Request $request, Response $response): Response
    {
        $body = $this->jsonBody($request);
        $username = (string) ($body['username'] ?? '');
        $password = (string) ($body['password'] ?? '');

        if ($username === '' || $password === '') {
            throw new ValidationException('Username and password are required.', 'auth.username_password_required');
        }

        $ip = $this->clientIp($request);
        $this->throttle->assertAllowed(RequestThrottle::LOGIN, $username, $ip);
        try {
            $issued = $this->authService->login($username, $password);
        } catch (UnauthorizedException $e) {
            $this->throttle->record(RequestThrottle::LOGIN, $username, $ip);
            throw $e;
        }
        $this->throttle->clear(RequestThrottle::LOGIN, $username);
        if (isset($issued['user']['id'])) {
            $this->users->setLocale((int) $issued['user']['id'], $this->mail->requestLocale());
        }

        return $this->json($response, $issued);
    }

    private function clientIp(Request $request): string
    {
        return (string) ($request->getServerParams()['REMOTE_ADDR'] ?? '');
    }

    public function me(Request $request, Response $response): Response
    {
        $auth = $this->requireAuthUser($request);

        // Read the user's current data from the database rather than echoing
        // the JWT's claims back: the token is minted at login and keeps its
        // old name/email/rights until it expires, so a change made since
        // (by an admin, or on another device) would never reach the page.
        $user = $this->users->findById((int) $auth['sub']);
        if ($user === null) {
            throw new UnauthorizedException();
        }
        // Every page load of a signed-in user comes through here: remember
        // the language they use, for mails somebody else triggers.
        $this->users->setLocale((int) $user['id'], $this->mail->requestLocale());

        $data = $this->authService->claimsFor($user);

        $pending = $this->users->findActivePendingEmailChange((int) $user['id']);
        $data['pending_email'] = $pending['payload'] ?? null;
        $data['pending_email_expires_at'] = $pending['expires_at'] ?? null;
        $data['pending_account_deletion_expires_at'] = $this->users->findActivePendingToken(
            (int) $user['id'],
            AccountDeletionController::TOKEN_PURPOSE
        )['expires_at'] ?? null;

        return $this->json($response, ['data' => $data]);
    }

    public function defaultSpeed(Request $request, Response $response): Response
    {
        $auth = $this->requireAuthUser($request);

        return $this->json($response, ['data' => ['default_speed_kmh' => $this->users->getDefaultSpeed((int) $auth['sub'])]]);
    }

    /**
     * The user's usual paddling speed (km/h, 0.5-30, one decimal), used for
     * the watch's initial ETA. Empty/0/null clears it. Not password-gated
     * like updateProfile(): it is a preference, not an account credential.
     */
    public function setDefaultSpeed(Request $request, Response $response): Response
    {
        $auth = $this->requireAuthUser($request);
        $raw = $this->jsonBody($request)['default_speed_kmh'] ?? null;

        $speed = null;
        if ($raw !== null && $raw !== '' && $raw != 0) {
            if (!is_numeric($raw) || $raw < self::MIN_SPEED_KMH || $raw > self::MAX_SPEED_KMH) {
                throw new ValidationException('The default speed must be between 0.5 and 30 km/h.', 'auth.default_speed_invalid');
            }
            $speed = round((float) $raw, 1);
        }
        $this->users->setDefaultSpeed((int) $auth['sub'], $speed);

        return $this->json($response, ['data' => ['default_speed_kmh' => $speed]]);
    }

    /**
     * Always responds with the same generic message regardless of whether
     * the account exists, to avoid leaking which usernames/emails are
     * registered.
     */
    public function forgotPassword(Request $request, Response $response): Response
    {
        $body = $this->jsonBody($request);
        $identifier = trim((string) ($body['identifier'] ?? ''));
        if ($identifier === '') {
            throw new ValidationException('Identifier is required.', 'auth.identifier_required');
        }

        // Every request counts (each may send a mail), whether or not the
        // account exists - so the 429 itself reveals nothing about it.
        $ip = $this->clientIp($request);
        $this->throttle->assertAllowed(RequestThrottle::FORGOT, $identifier, $ip);
        $this->throttle->record(RequestThrottle::FORGOT, $identifier, $ip);

        $user = $this->users->findByUsername($identifier) ?? $this->users->findByEmail($identifier);
        if ($user !== null && !empty($user['email'])) {
            $token = $this->users->createToken((int) $user['id'], 'reset', 3600);
            $link = $this->appUrl . '/set-password?token=' . $token;
            try {
                // Request locale: whoever asks sees YTAN in that language right now.
                $this->mail->sendPasswordReset($user['email'], MailService::greetingName($user), $link);
            } catch (\Throwable $e) {
                // Swallowed deliberately: surfacing a mail-delivery failure
                // here (e.g. a 500) would let an attacker distinguish
                // "account exists but mail failed" from "account does not
                // exist", defeating the anti-enumeration point of always
                // returning the same response below.
            }
        }

        return $this->json($response, ['message' => 'If an account exists, a password reset email has been sent.']);
    }

    public function setPassword(Request $request, Response $response): Response
    {
        $body = $this->jsonBody($request);
        $token = (string) ($body['token'] ?? '');
        $password = (string) ($body['password'] ?? '');

        if ($token === '' || $password === '') {
            throw new ValidationException('Token and password are required.', 'auth.token_password_required');
        }

        return $this->json($response, $this->authService->setNewPassword($token, $password));
    }

    /**
     * Self-service password change for the currently logged-in user -
     * requires the current password. See UserController::setPassword() for
     * the admin-override variant that doesn't.
     */
    public function changePassword(Request $request, Response $response): Response
    {
        $auth = $this->requireAuthUser($request);
        $body = $this->jsonBody($request);
        $currentPassword = (string) ($body['current_password'] ?? '');
        $newPassword = (string) ($body['new_password'] ?? '');

        if ($currentPassword === '' || $newPassword === '') {
            throw new ValidationException('Current password and new password are required.', 'auth.current_new_password_required');
        }

        // Every other session is signed out; this one gets a fresh token
        // (same shape as login: token, expires_at, user).
        $issued = $this->authService->changePassword((int) $auth['sub'], $currentPassword, $newPassword);

        return $this->json($response, ['message' => 'Password changed.'] + $issued);
    }

    /**
     * "Sign out everywhere": invalidates every token of the current user
     * (JWTs are valid for years and can't be revoked one by one) and returns
     * a fresh one for the calling device.
     */
    public function logoutEverywhere(Request $request, Response $response): Response
    {
        $auth = $this->requireAuthUser($request);

        return $this->json($response, $this->authService->logoutEverywhere((int) $auth['sub']));
    }

    /**
     * Self-service update of the logged-in user's own firstname/lastname/
     * email - requires the current password (email is also the account's
     * recovery address, so changing it deserves the same proof-of-password
     * as changePassword()). firstname/lastname apply immediately; a changed
     * email only takes effect once confirmEmailChange() redeems the mailed
     * link - see AuthService::updateProfile().
     */
    public function updateProfile(Request $request, Response $response): Response
    {
        $auth = $this->requireAuthUser($request);
        $body = $this->jsonBody($request);
        $firstname = trim((string) ($body['firstname'] ?? ''));
        $lastname = trim((string) ($body['lastname'] ?? ''));
        $email = trim((string) ($body['email'] ?? ''));
        $currentPassword = (string) ($body['current_password'] ?? '');

        if ($firstname === '' || $lastname === '' || $email === '' || $currentPassword === '') {
            throw new ValidationException('First name, last name, email and current password are required.', 'auth.profile_fields_required');
        }

        return $this->json(
            $response,
            $this->authService->updateProfile((int) $auth['sub'], $firstname, $lastname, $email, $currentPassword)
        );
    }

    /**
     * Cancels a pending email-change request without touching the current
     * (unconfirmed) address.
     */
    public function cancelEmailChange(Request $request, Response $response): Response
    {
        $auth = $this->requireAuthUser($request);
        $this->authService->cancelEmailChange((int) $auth['sub']);

        return $this->json($response, ['message' => 'Pending email change canceled.']);
    }

    /**
     * Redeems the token from an emailed "confirm your new email" link.
     * Public/unauthenticated - the token itself is the proof, same as
     * setPassword() above.
     */
    public function confirmEmailChange(Request $request, Response $response): Response
    {
        $body = $this->jsonBody($request);
        $token = (string) ($body['token'] ?? '');

        if ($token === '') {
            throw new ValidationException('Token is required.', 'auth.token_required');
        }

        return $this->json($response, $this->authService->confirmEmailChange($token));
    }
}
