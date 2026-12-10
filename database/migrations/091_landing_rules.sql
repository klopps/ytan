-- Landing site search (todo.md "Suche nach Anlande- und Zeltplätzen"):
-- app_settings.landing_rules = the thresholds of the deterministic landing
-- rules as JSON (NULL = LandingRules::defaults()), edited on /admin/settings,
-- exported to the precompute tools by tools/landing/export_sites.php.
ALTER TABLE app_settings
    ADD COLUMN landing_rules TEXT NULL;
