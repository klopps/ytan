-- The language a user last used YTAN in (todo.md "E-Mails verbessern"):
-- remembered by AuthController::me()/login, used for mails somebody else
-- triggers (admin password reset, tour notifications). NULL = unknown.
ALTER TABLE user ADD COLUMN locale VARCHAR(5) NULL DEFAULT NULL;
