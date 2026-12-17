<?php
$pageTitle = $t('admin.settings.title');
$adminActiveNav = 'settings';
$pageScripts = ['/js/admin-settings.js'];
require $rootDir . '/templates/partials/admin-shell-header.php';
?>
<div class="card">
    <div class="card-body">
        <div class="form-check form-switch">
            <input class="form-check-input" type="checkbox" role="switch" id="settingGoogleSearchRequiresLogin" <?= $googleSearchRequiresLogin ? 'checked' : '' ?>>
            <label class="form-check-label" for="settingGoogleSearchRequiresLogin"><?= $t('admin.settings.google_search_requires_login') ?></label>
        </div>
        <div class="form-check form-switch mt-2">
            <input class="form-check-input" type="checkbox" role="switch" id="settingGpxExportPublic" <?= $gpxExportPublic ? 'checked' : '' ?>>
            <label class="form-check-label" for="settingGpxExportPublic"><?= $t('admin.settings.gpx_export_public') ?></label>
        </div>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.track_distance_filter_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.track_distance_filter_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-4">
                <label for="settingTrackFilterPrecise" class="form-label"><?= $t('admin.settings.track_distance_filter_precise') ?></label>
                <div class="input-group">
                    <input type="number" min="1" max="65535" step="1" class="form-control" id="settingTrackFilterPrecise" value="<?= (int) $trackDistanceFilterPresets['precise'] ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
            <div class="col-sm-4">
                <label for="settingTrackFilterBalanced" class="form-label"><?= $t('admin.settings.track_distance_filter_balanced') ?></label>
                <div class="input-group">
                    <input type="number" min="1" max="65535" step="1" class="form-control" id="settingTrackFilterBalanced" value="<?= (int) $trackDistanceFilterPresets['balanced'] ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
            <div class="col-sm-4">
                <label for="settingTrackFilterBattery" class="form-label"><?= $t('admin.settings.track_distance_filter_battery') ?></label>
                <div class="input-group">
                    <input type="number" min="1" max="65535" step="1" class="form-control" id="settingTrackFilterBattery" value="<?= (int) $trackDistanceFilterPresets['battery'] ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingTrackFilterSaveBtn" data-on-click="saveTrackDistanceFilterPresets();"><?= $t('common.save') ?></button>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.route_label_font_size_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.route_label_font_size_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-4">
                <label for="settingRouteLabelFontSizeMin" class="form-label"><?= $t('admin.settings.route_label_font_size_min') ?></label>
                <div class="input-group">
                    <input type="number" min="1" max="255" step="1" class="form-control" id="settingRouteLabelFontSizeMin" value="<?= (int) $routeLabelFontSizeRange['min'] ?>">
                    <span class="input-group-text">px</span>
                </div>
            </div>
            <div class="col-sm-4">
                <label for="settingRouteLabelFontSizeMax" class="form-label"><?= $t('admin.settings.route_label_font_size_max') ?></label>
                <div class="input-group">
                    <input type="number" min="1" max="255" step="1" class="form-control" id="settingRouteLabelFontSizeMax" value="<?= (int) $routeLabelFontSizeRange['max'] ?>">
                    <span class="input-group-text">px</span>
                </div>
            </div>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingRouteLabelFontSizeSaveBtn" data-on-click="saveRouteLabelFontSizeRange();"><?= $t('common.save') ?></button>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.route_animation_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.route_animation_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-6 col-lg">
                <label for="settingRouteAnimationColor" class="form-label"><?= $t('admin.settings.route_animation_color') ?></label>
                <input type="color" class="form-control form-control-color w-100" id="settingRouteAnimationColor" value="<?= htmlspecialchars($routeAnimation['color'], ENT_QUOTES) ?>">
            </div>
            <div class="col-sm-6 col-lg">
                <label for="settingRouteAnimationLineWidth" class="form-label"><?= $t('admin.settings.route_animation_line_width') ?></label>
                <div class="input-group">
                    <input type="number" min="1" max="30" step="1" class="form-control" id="settingRouteAnimationLineWidth" value="<?= (int) $routeAnimation['line_width'] ?>">
                    <span class="input-group-text">px</span>
                </div>
            </div>
            <div class="col-sm-6 col-lg">
                <label for="settingRouteAnimationZoom" class="form-label"><?= $t('admin.settings.route_animation_zoom') ?></label>
                <input type="number" min="3" max="21" step="0.1" class="form-control" id="settingRouteAnimationZoom" value="<?= htmlspecialchars((string) $routeAnimation['zoom'], ENT_QUOTES) ?>">
            </div>
            <div class="col-sm-6 col-lg">
                <label for="settingRouteAnimationEndDelay" class="form-label"><?= $t('admin.settings.route_animation_end_delay') ?></label>
                <div class="input-group">
                    <input type="number" min="0" max="600" step="0.1" class="form-control" id="settingRouteAnimationEndDelay" value="<?= htmlspecialchars((string) $routeAnimation['end_delay_s'], ENT_QUOTES) ?>">
                    <span class="input-group-text">s</span>
                </div>
            </div>
            <div class="col-sm-6 col-lg">
                <label for="settingRouteAnimationSpeed" class="form-label"><?= $t('admin.settings.route_animation_speed') ?></label>
                <div class="input-group">
                    <input type="number" min="10" max="2000" step="10" class="form-control" id="settingRouteAnimationSpeed" value="<?= (int) $routeAnimation['speed'] ?>">
                    <span class="input-group-text">px/s</span>
                </div>
            </div>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingRouteAnimationSaveBtn" data-on-click="saveRouteAnimationSettings();"><?= $t('common.save') ?></button>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.route_merge_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.route_merge_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-4">
                <label for="settingRouteMergeMidpoint" class="form-label"><?= $t('admin.settings.route_merge_midpoint') ?></label>
                <div class="input-group">
                    <input type="number" min="0" max="<?= \Ytan\Http\Controllers\SettingsController::MAX_ROUTE_MERGE_MIDPOINT_M ?>" step="1" class="form-control" id="settingRouteMergeMidpoint" value="<?= (int) $routeMergeMidpointMeters ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingRouteMergeSaveBtn" data-on-click="saveRouteMergeSettings();"><?= $t('common.save') ?></button>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.etmal_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.etmal_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-4">
                <label for="settingEtmal" class="form-label"><?= $t('admin.settings.etmal_label') ?></label>
                <div class="input-group">
                    <input type="number" required min="<?= \Ytan\Domain\Settings\SettingsRepository::ETMAL_MIN_KM ?>" max="<?= \Ytan\Domain\Settings\SettingsRepository::ETMAL_MAX_KM ?>" step="1" class="form-control" id="settingEtmal" value="<?= (int) $etmalKm ?>">
                    <span class="input-group-text">km</span>
                </div>
            </div>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingEtmalSaveBtn" data-on-click="saveEtmalSettings();"><?= $t('common.save') ?></button>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.status_mail_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.status_mail_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-4">
                <label for="settingStatusMailTime" class="form-label"><?= $t('admin.settings.status_mail_time') ?></label>
                <input type="time" required step="60" class="form-control" id="settingStatusMailTime" value="<?= htmlspecialchars($statusMailTime, ENT_QUOTES) ?>">
            </div>
        </div>
        <p class="small mt-3 mb-0" id="settingStatusMailRecipients"></p>
        <button type="button" class="btn btn-primary mt-3" id="settingStatusMailSaveBtn" data-on-click="saveStatusMailSettings();"><?= $t('common.save') ?></button>
    </div>
</div>
<?php $landingRanges = \Ytan\Service\Landing\LandingRules::RANGES; ?>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.landing_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.landing_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-3">
                <label for="settingLandingSlope" class="form-label"><?= $t('admin.settings.landing_max_slope') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= $landingRanges['max_slope_pct'][0] ?>" max="<?= $landingRanges['max_slope_pct'][1] ?>" step="1" class="form-control" id="settingLandingSlope" value="<?= (int) $landingRules['max_slope_pct'] ?>">
                    <span class="input-group-text">%</span>
                </div>
            </div>
            <div class="col-sm-3">
                <label for="settingLandingWindow" class="form-label"><?= $t('admin.settings.landing_window') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= $landingRanges['window_m'][0] ?>" max="<?= $landingRanges['window_m'][1] ?>" step="0.5" class="form-control" id="settingLandingWindow" value="<?= htmlspecialchars((string) $landingRules['window_m']) ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
            <div class="col-sm-3">
                <label for="settingLandingMinRun" class="form-label"><?= $t('admin.settings.landing_min_run') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= $landingRanges['min_run_m'][0] ?>" max="<?= $landingRanges['min_run_m'][1] ?>" step="1" class="form-control" id="settingLandingMinRun" value="<?= (int) $landingRules['min_run_m'] ?>">
                    <span class="input-group-text"><?= $t('admin.settings.landing_cells') ?></span>
                </div>
            </div>
            <div class="col-sm-3">
                <label for="settingLandingReedLaser" class="form-label"><?= $t('admin.settings.landing_reed_laser') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= $landingRanges['reed_laser_m'][0] ?>" max="<?= $landingRanges['reed_laser_m'][1] ?>" step="1" class="form-control" id="settingLandingReedLaser" value="<?= htmlspecialchars((string) $landingRules['reed_laser_m']) ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
            <div class="col-sm-3">
                <label for="settingLandingTentSlope" class="form-label"><?= $t('admin.settings.landing_tent_slope') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= $landingRanges['tent_slope_deg'][0] ?>" max="<?= $landingRanges['tent_slope_deg'][1] ?>" step="1" class="form-control" id="settingLandingTentSlope" value="<?= (int) $landingRules['tent_slope_deg'] ?>">
                    <span class="input-group-text">°</span>
                </div>
            </div>
            <div class="col-sm-3">
                <label for="settingLandingTentWalk" class="form-label"><?= $t('admin.settings.landing_tent_walk') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= $landingRanges['tent_walk_m'][0] ?>" max="<?= $landingRanges['tent_walk_m'][1] ?>" step="5" class="form-control" id="settingLandingTentWalk" value="<?= (int) $landingRules['tent_walk_m'] ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
            <div class="col-sm-3">
                <label for="settingLandingHouseMin" class="form-label"><?= $t('admin.settings.landing_house_min') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= $landingRanges['house_min_m'][0] ?>" max="<?= $landingRanges['house_min_m'][1] ?>" step="10" class="form-control" id="settingLandingHouseMin" value="<?= (int) $landingRules['house_min_m'] ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingLandingSaveBtn" data-on-click="saveLandingRules(false);"><?= $t('common.save') ?></button>
        <button type="button" class="btn btn-outline-secondary mt-3 ms-2" data-on-click="saveLandingRules(true);"><?= $t('admin.settings.landing_reset') ?></button>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.autoroute_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.autoroute_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-4">
                <label for="settingAutorouteShore" class="form-label"><?= $t('admin.settings.autoroute_shore') ?></label>
                <div class="input-group">
                    <input type="number" min="0" max="<?= \Ytan\Domain\Settings\SettingsRepository::AUTOROUTE_SHORE_MAX_M ?>" step="10" class="form-control" id="settingAutorouteShore" value="<?= (int) $autorouteShoreMeters ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
            <div class="col-sm-4">
                <label for="settingAutorouteShoreMax" class="form-label"><?= $t('admin.settings.autoroute_shore_max') ?></label>
                <div class="input-group">
                    <input type="number" min="0" max="<?= \Ytan\Domain\Settings\SettingsRepository::AUTOROUTE_SHORE_FAR_MAX_M ?>" step="50" class="form-control" id="settingAutorouteShoreMax" value="<?= (int) $autorouteShoreMaxMeters ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingAutorouteSaveBtn" data-on-click="saveAutorouteSettings();"><?= $t('common.save') ?></button>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.route_smoothing_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.route_smoothing_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-4">
                <label for="settingRouteSmoothingShare" class="form-label"><?= $t('admin.settings.route_smoothing_share') ?></label>
                <div class="input-group">
                    <input type="number" min="0" max="<?= \Ytan\Http\Controllers\SettingsController::MAX_ROUTE_SMOOTHING_SHARE_PCT ?>" step="1" class="form-control" id="settingRouteSmoothingShare" value="<?= (int) $routeSmoothingSharePercent ?>">
                    <span class="input-group-text">%</span>
                </div>
            </div>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingRouteSmoothingSaveBtn" data-on-click="saveRouteSmoothingSettings();"><?= $t('common.save') ?></button>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.ar_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.ar_hint') ?></p>
        <div class="row g-3">
            <div class="col-sm-6 col-lg-3">
                <label for="settingArRadius" class="form-label"><?= $t('admin.settings.ar_radius') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= \Ytan\Domain\Settings\SettingsRepository::AR_RADIUS_MIN_M ?>" max="<?= \Ytan\Domain\Settings\SettingsRepository::AR_RADIUS_MAX_M ?>" step="100" class="form-control" id="settingArRadius" value="<?= (int) $arSettings['radius_m'] ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
            <div class="col-sm-6 col-lg-3">
                <label for="settingArRadiusMax" class="form-label"><?= $t('admin.settings.ar_radius_max') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= \Ytan\Domain\Settings\SettingsRepository::AR_RADIUS_MIN_M ?>" max="<?= \Ytan\Domain\Settings\SettingsRepository::AR_RADIUS_MAX_M ?>" step="100" class="form-control" id="settingArRadiusMax" value="<?= (int) $arSettings['radius_max_m'] ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
            <div class="col-sm-6 col-lg-3">
                <label for="settingArMaxPois" class="form-label"><?= $t('admin.settings.ar_max_pois') ?></label>
                <input type="number" min="<?= \Ytan\Domain\Settings\SettingsRepository::AR_POIS_MIN ?>" max="<?= \Ytan\Domain\Settings\SettingsRepository::AR_POIS_MAX ?>" step="1" class="form-control" id="settingArMaxPois" value="<?= (int) $arSettings['max_pois'] ?>">
            </div>
            <div class="col-sm-6 col-lg-3">
                <label for="settingArMaxPoisLimit" class="form-label"><?= $t('admin.settings.ar_max_pois_limit') ?></label>
                <input type="number" min="<?= \Ytan\Domain\Settings\SettingsRepository::AR_POIS_MIN ?>" max="<?= \Ytan\Domain\Settings\SettingsRepository::AR_POIS_MAX ?>" step="1" class="form-control" id="settingArMaxPoisLimit" value="<?= (int) $arSettings['max_pois_limit'] ?>">
            </div>
            <div class="col-sm-6 col-lg-3">
                <label for="settingArRouteRange" class="form-label"><?= $t('admin.settings.ar_route_range') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= \Ytan\Domain\Settings\SettingsRepository::AR_ROUTE_RANGE_MIN_M ?>" max="<?= \Ytan\Domain\Settings\SettingsRepository::AR_ROUTE_RANGE_MAX_M ?>" step="100" class="form-control" id="settingArRouteRange" value="<?= (int) $arSettings['route_range_m'] ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
            <div class="col-sm-6 col-lg-3">
                <label for="settingArRouteRangeMax" class="form-label"><?= $t('admin.settings.ar_route_range_max') ?></label>
                <div class="input-group">
                    <input type="number" min="<?= \Ytan\Domain\Settings\SettingsRepository::AR_ROUTE_RANGE_MIN_M ?>" max="<?= \Ytan\Domain\Settings\SettingsRepository::AR_ROUTE_RANGE_MAX_M ?>" step="100" class="form-control" id="settingArRouteRangeMax" value="<?= (int) $arSettings['route_range_max_m'] ?>">
                    <span class="input-group-text">m</span>
                </div>
            </div>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingArSaveBtn" data-on-click="saveArSettings();"><?= $t('common.save') ?></button>
    </div>
</div>
<div class="card mt-3">
    <div class="card-body">
        <h2 class="h6"><?= $t('admin.settings.water_distance_title') ?></h2>
        <p class="text-muted small"><?= $t('admin.settings.water_distance_hint') ?></p>
        <div class="row g-1" id="settingWaterDistanceTypes">
            <?php for ($poiType = 0; $poiType <= \Ytan\Http\Controllers\SettingsController::MAX_POI_TYPE; $poiType++): ?>
                <div class="col-12 col-sm-6 col-lg-4">
                    <div class="form-check">
                        <input class="form-check-input settingWaterDistanceType" type="checkbox" id="settingWaterDistanceType<?= $poiType ?>" value="<?= $poiType ?>" <?= in_array($poiType, $waterDistancePoiTypes, true) ? 'checked' : '' ?>>
                        <label class="form-check-label" for="settingWaterDistanceType<?= $poiType ?>"><?= $t('app.poitype.' . $poiType) ?></label>
                    </div>
                </div>
            <?php endfor; ?>
        </div>
        <button type="button" class="btn btn-primary mt-3" id="settingWaterDistanceSaveBtn" data-on-click="saveWaterDistancePoiTypes();"><?= $t('common.save') ?></button>
    </div>
</div>
<?php require $rootDir . '/templates/partials/admin-shell-footer.php'; ?>
