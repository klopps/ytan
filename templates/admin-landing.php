<?php
/*
 * /admin/landing - the landing-site candidates of tools/landing/scan_tile.py
 * (LANDING_DATA_DIR/candidates) and the user's test sites over a satellite map,
 * for judging the rules by eye (LandingAdminController). Read only.
 * public/js/admin-landing.js.
 */
$pageTitle = $t('admin.landing.title');
$adminActiveNav = 'landing';
$pageScripts = ['/js/admin-landing.js'];
require $rootDir . '/templates/partials/admin-shell-header.php';
// overnight class => label (keys literal for TranslationUsageScanner)
$classes = [
    'tent' => $t('admin.landing.class.tent'),
    'poi' => $t('admin.landing.class.poi'),
    'none' => $t('admin.landing.class.none'),
];
?>
<p class="text-secondary"><?= $t('admin.landing.hint') ?></p>

<div class="card mb-3">
    <div class="card-body py-2">
        <div class="d-flex flex-wrap gap-3 align-items-center small">
            <?php foreach ($classes as $class => $label): ?>
            <div class="form-check form-check-inline m-0">
                <input class="form-check-input" type="checkbox" id="lnShow-<?= $class ?>" checked data-on-change="lnRedraw()">
                <label class="form-check-label" for="lnShow-<?= $class ?>"><span class="ln-dot ln-<?= $class ?>"></span> <?= $label ?></label>
            </div>
            <?php endforeach; ?>
            <div class="form-check form-switch m-0">
                <input class="form-check-input" type="checkbox" role="switch" id="lnShowSites" checked data-on-change="lnRedraw()">
                <label class="form-check-label" for="lnShowSites">
                    <?= $t('admin.landing.show_sites') ?>
                    <span class="ln-ring ln-site-good"></span>++ <span class="ln-ring ln-site-mid"></span>+- <span class="ln-ring ln-site-bad"></span>--
                </label>
            </div>
            <label class="d-flex align-items-center gap-2 m-0">
                <?= $t('admin.landing.min_score') ?>
                <input type="range" class="form-range" id="lnMinScore" min="0" max="100" step="5" value="0" style="width: 120px" data-on-input="lnMinScoreChanged()">
                <span id="lnMinScoreValue" class="ln-value">0</span>
            </label>
            <label class="d-flex align-items-center gap-2 m-0" title="<?= $t('admin.landing.min_island_title') ?>">
                <?= $t('admin.landing.min_island') ?>
                <input type="range" class="form-range" id="lnMinIsland" min="0" max="9" step="1" value="0" style="width: 120px" data-on-input="lnMinIslandChanged()">
                <span id="lnMinIslandValue" class="ln-value"></span>
            </label>
        </div>
        <div class="small text-secondary mt-1" id="lnStatus"></div>
    </div>
</div>

<div class="alert alert-warning" id="lnNoKey" hidden><?= $t('admin.water.no_key') ?></div>
<div id="lnMap" class="mb-3 rounded border"></div>

<style>
    #lnMap { height: 70vh; min-height: 320px; }
    .ln-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; vertical-align: middle; border: 1px solid #fff; }
    .ln-tent { background: #2e7d32; }
    .ln-poi { background: #1565c0; }
    .ln-none { background: #f9a825; }
    .ln-ring { display: inline-block; width: 11px; height: 11px; border-radius: 50%; vertical-align: middle; border: 3px solid; margin-left: 6px; }
    .ln-site-good { border-color: #00e676; }
    .ln-site-mid { border-color: #ffea00; }
    .ln-site-bad { border-color: #ff1744; }
    .ln-value { font-family: var(--bs-font-monospace); min-width: 2ch; }
    /* InfoWindow colours come from admin.css (follow the admin theme) */
    .ln-info { font-size: 0.875rem; line-height: 1.4; }
    .ln-info table td { padding: 0 8px 0 0; }
    .ln-info .ln-muted { color: var(--bs-secondary-color); }
</style>
<script<?= \Ytan\Http\ContentSecurityPolicy::nonceAttr() ?>>window.YTAN_MAPS_API_KEY = <?= json_encode($mapsApiKey ?? '') ?>;</script>
<?php require $rootDir . '/templates/partials/admin-shell-footer.php'; ?>
