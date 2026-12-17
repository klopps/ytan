-- Daily status mail (todo.md "Status-E-Mail", bin/status-mail.php, StatusMailService).
-- user.status_mail               = gets the mail; only effective together with is_admin
-- app_settings.status_mail_time  = when it is sent, HH:MM in Europe/Berlin
-- app_settings.status_mail_state = JSON of the last sending: {date, sent: [user ids], attempts, done, last_sent}
ALTER TABLE user
    ADD COLUMN status_mail TINYINT(1) UNSIGNED NOT NULL DEFAULT 0;

ALTER TABLE app_settings
    ADD COLUMN status_mail_time CHAR(5) NOT NULL DEFAULT '07:00',
    ADD COLUMN status_mail_state TEXT NULL DEFAULT NULL;
