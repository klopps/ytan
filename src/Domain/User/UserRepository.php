<?php

declare(strict_types=1);

namespace Ytan\Domain\User;

use PDO;
use PDOException;
use Ytan\Exception\ValidationException;

final class UserRepository
{
    public function __construct(private readonly PDO $db)
    {
    }

    public function findByUsername(string $username): ?array
    {
        $stmt = $this->db->prepare('SELECT * FROM user WHERE username = ?');
        $stmt->execute([$username]);
        $user = $stmt->fetch();

        return $user === false ? null : $user;
    }

    public function findByEmail(string $email): ?array
    {
        $stmt = $this->db->prepare('SELECT * FROM user WHERE email = ?');
        $stmt->execute([$email]);
        $user = $stmt->fetch();

        return $user === false ? null : $user;
    }

    /**
     * Only what AuthService::authenticate() needs on every request: the
     * claim columns (AuthService::claimsFor()) and token_version - not the
     * password hash and the rest of the row.
     */
    public function findClaimsById(int $id): ?array
    {
        $stmt = $this->db->prepare(
            'SELECT id, username, email, firstname, lastname, is_admin, tour_create, tour_publish, tour_manage, tour_copy,'
            . ' route_view_recording, export_routes_own, export_routes_public, ai_use, token_version FROM user WHERE id = ?'
        );
        $stmt->execute([$id]);
        $user = $stmt->fetch();

        return $user === false ? null : $user;
    }

    public function findById(int $id): ?array
    {
        $stmt = $this->db->prepare('SELECT * FROM user WHERE id = ?');
        $stmt->execute([$id]);
        $user = $stmt->fetch();

        return $user === false ? null : $user;
    }

    private const RIGHT_COLUMNS = ['is_admin', 'tour_create', 'tour_publish', 'tour_manage', 'tour_copy', 'route_view_recording', 'export_routes_own', 'export_routes_public', 'ai_use', 'status_mail'];

    /**
     * @param array<string,mixed> $filters optional exact-match filters, one
     *        key per column in RIGHT_COLUMNS (e.g. ['tour_manage' => 1])
     *        - the admin user list's "filter by right" controls.
     * @return array<int, array<string, mixed>> all users, password hashes excluded
     */
    public function findAll(array $filters = [], ?int $limit = null, int $offset = 0): array
    {
        [$where, $params] = $this->buildRightFilterWhere($filters);

        $sql = 'SELECT id, username, email, firstname, lastname, is_admin, tour_create, tour_publish, tour_manage, tour_copy, route_view_recording, export_routes_own, export_routes_public, ai_use, status_mail FROM user';
        if ($where !== []) {
            $sql .= ' WHERE ' . implode(' AND ', $where);
        }
        $sql .= ' ORDER BY username' . $this->limitSuffix($limit, $offset);

        $stmt = $this->db->prepare($sql);
        $stmt->execute($params);

        return $stmt->fetchAll();
    }

    /**
     * @param array<string,mixed> $filters same shape as findAll()'s
     */
    public function countAll(array $filters = []): int
    {
        [$where, $params] = $this->buildRightFilterWhere($filters);

        $sql = 'SELECT COUNT(*) FROM user';
        if ($where !== []) {
            $sql .= ' WHERE ' . implode(' AND ', $where);
        }

        $stmt = $this->db->prepare($sql);
        $stmt->execute($params);

        return (int) $stmt->fetchColumn();
    }

    /**
     * @return array{0: string[], 1: array<int,mixed>}
     */
    private function buildRightFilterWhere(array $filters): array
    {
        $where = [];
        $params = [];
        foreach (self::RIGHT_COLUMNS as $column) {
            if (isset($filters[$column])) {
                $where[] = "$column = ?";
                $params[] = (int) $filters[$column];
            }
        }

        return [$where, $params];
    }

    private function limitSuffix(?int $limit, int $offset): string
    {
        return $limit !== null ? ' LIMIT ' . $limit . ' OFFSET ' . max(0, $offset) : '';
    }

    public function create(array $data): array
    {
        $stmt = $this->db->prepare(
            // etmal_km: a new user starts with the admin's current default (etmal, /admin/settings)
            'INSERT INTO user (username, email, firstname, lastname, is_admin, tour_create, tour_publish, tour_manage, tour_copy, route_view_recording, export_routes_own, export_routes_public, ai_use, status_mail, etmal_km, password)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT s.etmal_km FROM app_settings s WHERE s.id = 1), 25), NULL)'
        );

        try {
            $stmt->execute([
                $data['username'],
                $data['email'],
                $data['firstname'] ?? null,
                $data['lastname'] ?? null,
                (int) ($data['is_admin'] ?? 0),
                (int) ($data['tour_create'] ?? 0),
                (int) ($data['tour_publish'] ?? 0),
                (int) ($data['tour_manage'] ?? 0),
                (int) ($data['tour_copy'] ?? 0),
                (int) ($data['route_view_recording'] ?? 0),
                (int) ($data['export_routes_own'] ?? 0),
                (int) ($data['export_routes_public'] ?? 0),
                (int) ($data['ai_use'] ?? 0),
                (int) ($data['status_mail'] ?? 0),
            ]);
        } catch (PDOException $e) {
            if ($e->getCode() === '23000') {
                throw new ValidationException('Username or email already in use.');
            }
            throw $e;
        }

        return $this->findById((int) $this->db->lastInsertId());
    }

    /**
     * Merges $data onto the existing row before writing, so a caller that
     * only sends e.g. {tour_manage: 1} (any partial payload - not just the
     * admin panel's full form, which always sends every field anyway)
     * doesn't blank out firstname/lastname/etc. it didn't mean to touch.
     */
    public function update(int $id, array $data): array
    {
        $existing = $this->findById($id) ?? [];
        $merged = array_merge($existing, $data);

        $stmt = $this->db->prepare(
            'UPDATE user SET username=?, email=?, firstname=?, lastname=?, is_admin=?, tour_create=?, tour_publish=?, tour_manage=?, tour_copy=?, route_view_recording=?, export_routes_own=?, export_routes_public=?, ai_use=?, status_mail=? WHERE id=?'
        );

        try {
            $stmt->execute([
                $merged['username'],
                $merged['email'],
                $merged['firstname'] ?? null,
                $merged['lastname'] ?? null,
                (int) ($merged['is_admin'] ?? 0),
                (int) ($merged['tour_create'] ?? 0),
                (int) ($merged['tour_publish'] ?? 0),
                (int) ($merged['tour_manage'] ?? 0),
                (int) ($merged['tour_copy'] ?? 0),
                (int) ($merged['route_view_recording'] ?? 0),
                (int) ($merged['export_routes_own'] ?? 0),
                (int) ($merged['export_routes_public'] ?? 0),
                (int) ($merged['ai_use'] ?? 0),
                (int) ($merged['status_mail'] ?? 0),
                $id,
            ]);
        } catch (PDOException $e) {
            if ($e->getCode() === '23000') {
                throw new ValidationException('Username or email already in use.');
            }
            throw $e;
        }

        return $this->findById($id);
    }

    /**
     * Who gets the daily status mail (StatusMailService): admins with the
     * right status_mail - the right alone does nothing for a non-admin.
     *
     * @return list<array<string, mixed>> id, username, email, firstname, lastname, locale
     */
    public function statusMailRecipients(): array
    {
        return $this->db->query(
            "SELECT id, username, email, firstname, lastname, locale FROM user
             WHERE is_admin = 1 AND status_mail = 1 AND email IS NOT NULL AND email <> '' ORDER BY username"
        )->fetchAll(PDO::FETCH_ASSOC);
    }

    public function delete(int $id): void
    {
        $this->db->prepare('DELETE FROM user WHERE id = ?')->execute([$id]);
    }

    public function getDefaultSpeed(int $id): ?float
    {
        $stmt = $this->db->prepare('SELECT default_speed_kmh FROM user WHERE id = ?');
        $stmt->execute([$id]);
        $value = $stmt->fetchColumn();

        return $value === false || $value === null ? null : (float) $value;
    }

    public function setDefaultSpeed(int $id, ?float $kmh): void
    {
        $this->db->prepare('UPDATE user SET default_speed_kmh = ? WHERE id = ?')->execute([$kmh, $id]);
    }

    /**
     * Remembers the language the user uses YTAN in (mails in their language,
     * MailService::recipientLocale()). Writes only when it changed.
     */
    public function setLocale(int $id, string $locale): void
    {
        $this->db->prepare('UPDATE user SET locale = ? WHERE id = ? AND (locale IS NULL OR locale <> ?)')
            ->execute([$locale, $id, $locale]);
    }

    /**
     * Autorouting preferences: the user's own distance to the shore in metres
     * (null = the admin default) and whether the distance rule is on.
     *
     * @return array{shore_m: ?int, max_m: ?int, enabled: bool}
     */
    public function getAutoroutePrefs(int $id): array
    {
        $stmt = $this->db->prepare('SELECT autoroute_shore_m, autoroute_shore_max_m, autoroute_shore_enabled FROM user WHERE id = ?');
        $stmt->execute([$id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return [
            'shore_m' => $row === false || $row['autoroute_shore_m'] === null ? null : (int) $row['autoroute_shore_m'],
            'max_m' => $row === false || $row['autoroute_shore_max_m'] === null ? null : (int) $row['autoroute_shore_max_m'],
            'enabled' => $row === false ? true : (bool) $row['autoroute_shore_enabled'],
        ];
    }

    public function setAutoroutePrefs(int $id, ?int $shoreMeters, ?int $maxMeters, bool $enabled): void
    {
        $this->db->prepare('UPDATE user SET autoroute_shore_m = ?, autoroute_shore_max_m = ?, autoroute_shore_enabled = ? WHERE id = ?')
            ->execute([$shoreMeters, $maxMeters, (int) $enabled, $id]);
    }

    /** The user's etmal in km (always set, see migration 090); 25 when the user is unknown. */
    public function getEtmalKm(int $id): int
    {
        $stmt = $this->db->prepare('SELECT etmal_km FROM user WHERE id = ?');
        $stmt->execute([$id]);
        $value = $stmt->fetchColumn();

        return $value === false || $value === null ? 25 : (int) $value;
    }

    public function setEtmalKm(int $id, int $km): void
    {
        $this->db->prepare('UPDATE user SET etmal_km = ? WHERE id = ?')->execute([$km, $id]);
    }

    /** The Routencheck experience level (BriefingRules::LEVELS); 'experienced' when unknown. */
    public function getPaddleLevel(int $id): string
    {
        $stmt = $this->db->prepare('SELECT paddle_level FROM user WHERE id = ?');
        $stmt->execute([$id]);
        $value = $stmt->fetchColumn();

        return is_string($value) && $value !== '' ? $value : 'experienced';
    }

    public function setPaddleLevel(int $id, string $level): void
    {
        $this->db->prepare('UPDATE user SET paddle_level = ? WHERE id = ?')->execute([$level, $id]);
    }

    public function updatePassword(int $id, string $passwordHash): void
    {
        $stmt = $this->db->prepare('UPDATE user SET password = ? WHERE id = ?');
        $stmt->execute([$passwordHash, $id]);
    }

    /**
     * Invalidates every JWT issued for the user so far (their "tv" claim no
     * longer matches, see AuthService::authenticate()).
     */
    public function bumpTokenVersion(int $id): void
    {
        $this->db->prepare('UPDATE user SET token_version = token_version + 1 WHERE id = ?')->execute([$id]);
    }

    /**
     * Self-service update of a user's own display name - deliberately
     * separate from update() above, which also lets an admin change
     * username/email/is_admin for an arbitrary user.
     */
    public function updateProfile(int $id, string $firstname, string $lastname): array
    {
        $this->db->prepare('UPDATE user SET firstname=?, lastname=? WHERE id=?')
            ->execute([$firstname, $lastname, $id]);

        return $this->findById($id);
    }

    public function updateEmail(int $id, string $email): array
    {
        try {
            $this->db->prepare('UPDATE user SET email=? WHERE id=?')->execute([$email, $id]);
        } catch (PDOException $e) {
            if ($e->getCode() === '23000') {
                throw new ValidationException('This email address is already in use.');
            }
            throw $e;
        }

        return $this->findById($id);
    }

    /**
     * Creates a fresh single-use token for the given purpose, invalidating
     * any prior unused token of the same purpose for that user first.
     * $payload carries purpose-specific data alongside the token itself -
     * e.g. the pending new email address for an 'email_change' token.
     */
    public function createToken(int $userId, string $purpose, int $ttlSeconds, ?string $payload = null): string
    {
        $this->deletePendingTokens($userId, $purpose);

        $token = bin2hex(random_bytes(32));
        $expiresAt = date('Y-m-d H:i:s', time() + $ttlSeconds);

        // Only the SHA-256 of the token is stored: a database dump alone
        // doesn't give working invite/reset links (migration 041 converted
        // the older rows).
        $this->db->prepare(
            'INSERT INTO user_token (user_id, token, purpose, payload, expires_at) VALUES (?, ?, ?, ?, ?)'
        )->execute([$userId, self::hashToken($token), $purpose, $payload, $expiresAt]);

        return $token;
    }

    private static function hashToken(string $token): string
    {
        return hash('sha256', $token);
    }

    /**
     * Discards any unused token of the given purpose for that user, e.g. to
     * cancel a pending email change or before issuing a replacement token.
     */
    public function deletePendingTokens(int $userId, string $purpose): void
    {
        $this->db->prepare(
            'DELETE FROM user_token WHERE user_id = ? AND purpose = ? AND used_at IS NULL'
        )->execute([$userId, $purpose]);
    }

    public function findValidToken(string $token): ?array
    {
        $stmt = $this->db->prepare(
            'SELECT * FROM user_token WHERE token = ? AND used_at IS NULL AND expires_at > NOW()'
        );
        $stmt->execute([self::hashToken($token)]);
        $row = $stmt->fetch();

        return $row === false ? null : $row;
    }

    /**
     * The currently pending 'email_change' token for a user, if any - used
     * to show a persistent "confirmation pending" hint in the Preferences
     * screen even after a page reload.
     */
    public function findActivePendingEmailChange(int $userId): ?array
    {
        $stmt = $this->db->prepare(
            "SELECT * FROM user_token WHERE user_id = ? AND purpose = 'email_change'
             AND used_at IS NULL AND expires_at > NOW() LIMIT 1"
        );
        $stmt->execute([$userId]);
        $row = $stmt->fetch();

        return $row === false ? null : $row;
    }

    /** The user's unused, unexpired token of a purpose (e.g. a pending account deletion), if any. */
    public function findActivePendingToken(int $userId, string $purpose): ?array
    {
        $stmt = $this->db->prepare(
            'SELECT * FROM user_token WHERE user_id = ? AND purpose = ?
             AND used_at IS NULL AND expires_at > NOW() LIMIT 1'
        );
        $stmt->execute([$userId, $purpose]);
        $row = $stmt->fetch();

        return $row === false ? null : $row;
    }

    public function consumeToken(string $token): void
    {
        $this->db->prepare('UPDATE user_token SET used_at = NOW() WHERE token = ?')->execute([self::hashToken($token)]);
    }
}
