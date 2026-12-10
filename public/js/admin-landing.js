/**
 * /admin/landing (templates/admin-landing.php): the landing-site candidates of
 * tools/landing/scan_tile.py and the user's test sites (++ / +- / --) over a
 * satellite map, for judging the rules by eye (LandingAdminController).
 *
 * Candidates are dots in the colour of their overnight class (tent = room for a
 * tent and no house near, poi = an overnight POI within 50 m, none), bigger
 * with a higher score; test sites are rings drawn above them. Loaded per view
 * on idle; beyond LandingAdminController::MAX_BOX_DEGREES only the scanned
 * tiles are outlined. A click shows the measured values. google.maps.Data is
 * used for the dots (thousands of them; no Map ID needed).
 * Login gate: admin-auth.js, lnInit() = onReady.
 */

var LN_COLORS = { tent: '#2e7d32', poi: '#1565c0', none: '#f9a825' };
var LN_SITE_COLORS = { '++': '#00e676', '+-': '#ffea00', '--': '#ff1744' };
var LN_VIEW_KEY = 'ytan_admin_landing_view';
var LN_MIN_SCORE_KEY = 'ytan_admin_landing_min_score';
var LN_MIN_ISLAND_KEY = 'ytan_admin_landing_min_island';
/** Steps of the "island from" slider (hectares); 0 = every island. */
var LN_ISLAND_STEPS = [0, 0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50];

var ln = {
    map: null,
    dots: null,       // google.maps.Data with the candidates
    sites: null,      // google.maps.Data with the test sites (drawn above)
    tiles: [],        // google.maps.Rectangle of the scanned tiles (overview)
    info: null,
    loadTimer: null,
    loadSeq: 0,
    data: { candidates: [], sites: [], tiles: [] },
};

function lnClassLabel(cls) {
    if (cls === 'tent') {
        return t('admin.landing.class.tent');
    }
    if (cls === 'poi') {
        return t('admin.landing.class.poi');
    }
    return t('admin.landing.class.none');
}

function lnShown(cls) {
    var box = document.getElementById('lnShow-' + cls);
    return !box || box.checked;
}

function lnMinScore() {
    return parseInt(document.getElementById('lnMinScore').value, 10) || 0;
}

function lnMinScoreChanged() {
    var value = lnMinScore();
    document.getElementById('lnMinScoreValue').textContent = String(value);
    try {
        localStorage.setItem(LN_MIN_SCORE_KEY, String(value));
    } catch (err) {
        // not essential
    }
    lnScheduleLoad();
}

function lnMinIsland() {
    return LN_ISLAND_STEPS[parseInt(document.getElementById('lnMinIsland').value, 10) || 0] || 0;
}

function lnShowMinIsland() {
    var ha = lnMinIsland();
    document.getElementById('lnMinIslandValue').textContent = ha > 0
        ? ha.toLocaleString(document.documentElement.lang || undefined) + ' ha'
        : t('admin.landing.island_all');
}

function lnMinIslandChanged() {
    lnShowMinIsland();
    try {
        localStorage.setItem(LN_MIN_ISLAND_KEY, document.getElementById('lnMinIsland').value);
    } catch (err) {
        // not essential
    }
    lnScheduleLoad();
}

// ---------------------------------------------------------------- loading

function lnScheduleLoad() {
    clearTimeout(ln.loadTimer);
    ln.loadTimer = setTimeout(lnLoad, 250);
}

async function lnLoad() {
    var bounds = ln.map.getBounds();
    if (!bounds) {
        return;
    }
    var sw = bounds.getSouthWest();
    var ne = bounds.getNorthEast();
    var seq = ++ln.loadSeq;
    var query = '?south=' + sw.lat().toFixed(5) + '&west=' + sw.lng().toFixed(5)
        + '&north=' + ne.lat().toFixed(5) + '&east=' + ne.lng().toFixed(5)
        + '&min_score=' + lnMinScore() + '&min_island_ha=' + lnMinIsland();
    var status = document.getElementById('lnStatus');
    status.textContent = t('admin.landing.loading');
    try {
        var answer = await Ytan.get('/admin/landing/candidates' + query);
        if (seq !== ln.loadSeq) {
            return;
        }
        var data = answer.data;
        ln.data = { candidates: data.candidates || [], sites: data.sites || [], tiles: data.tiles || [] };
        lnRedraw();
        if (!data.available) {
            status.textContent = t('admin.landing.no_data');
        } else if (data.too_large) {
            status.textContent = t('admin.landing.zoom_in', { tiles: ln.data.tiles.length });
        } else {
            var text = t('admin.landing.status', { count: ln.data.candidates.length, sites: ln.data.sites.length });
            if (data.truncated) {
                text += ' · ' + t('admin.landing.truncated');
            }
            status.textContent = text;
        }
    } catch (err) {
        if (seq === ln.loadSeq) {
            status.textContent = (err && err.message) || t('admin.landing.load_failed');
        }
    }
}

// ---------------------------------------------------------------- drawing

function lnRedraw() {
    if (!ln.map) {
        return;
    }
    ln.dots.forEach(function (f) { ln.dots.remove(f); });
    ln.sites.forEach(function (f) { ln.sites.remove(f); });
    ln.data.candidates.forEach(function (c, i) {
        if (!lnShown(c.overnight)) {
            return;
        }
        ln.dots.add({ geometry: new google.maps.LatLng(c.lat, c.lng), properties: { index: i } });
    });
    if (document.getElementById('lnShowSites').checked) {
        ln.data.sites.forEach(function (s, i) {
            ln.sites.add({ geometry: new google.maps.LatLng(s.lat, s.lng), properties: { index: i } });
        });
    }
    lnDrawTiles();
}

function lnDrawTiles() {
    ln.tiles.forEach(function (r) { r.setMap(null); });
    ln.tiles = [];
    if (ln.map.getZoom() >= 12) {
        return;
    }
    ln.data.tiles.forEach(function (tile) {
        ln.tiles.push(new google.maps.Rectangle({
            map: ln.map,
            bounds: { south: tile.south, west: tile.west, north: tile.north, east: tile.east },
            strokeColor: '#ffffff',
            strokeOpacity: 0.8,
            strokeWeight: 1,
            fillColor: '#2e7d32',
            fillOpacity: 0.15,
            clickable: false,
        }));
    });
}

function lnDotStyle(feature) {
    var c = ln.data.candidates[feature.getProperty('index')];
    return {
        icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 3 + Math.max(0, (c.score || 0) - 40) / 12,
            fillColor: LN_COLORS[c.overnight] || LN_COLORS.none,
            fillOpacity: 0.9,
            strokeColor: '#ffffff',
            strokeWeight: 1,
        },
        zIndex: c.score || 0,
    };
}

function lnSiteStyle(feature) {
    var s = ln.data.sites[feature.getProperty('index')];
    return {
        icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 9,
            fillOpacity: 0,
            strokeColor: LN_SITE_COLORS[s.code] || '#ffffff',
            strokeWeight: 3,
        },
        zIndex: 1000,
    };
}

// ---------------------------------------------------------------- info window

function lnValue(value, unit) {
    if (value === null || value === undefined) {
        return '<span class="ln-muted">–</span>';
    }
    return escapeHTML(String(value)) + (unit ? '&nbsp;' + unit : '');
}

function lnLinks(lat, lng) {
    var appBase = String(window.YTAN_API_BASE || '/api/v1').replace(/\/api\/v1\/?$/, '');
    var gmaps = 'https://www.google.com/maps/@' + lat.toFixed(6) + ',' + lng.toFixed(6) + ',150m/data=!3m1!1e3';
    var ytan = appBase + '/?z=17&lat=' + lat.toFixed(6) + '&lng=' + lng.toFixed(6);
    return '<div class="mt-1 ln-muted">' + lat.toFixed(5) + ', ' + lng.toFixed(5) + '</div>'
        + '<div class="mt-1"><a href="' + escapeHTML(ytan) + '" target="_blank" rel="noopener">' + escapeHTML(t('admin.landing.open_ytan')) + '</a>'
        + ' · <a href="' + escapeHTML(gmaps) + '" target="_blank" rel="noopener">Google Maps</a></div>';
}

function lnShowCandidate(c) {
    var rows = [
        [t('admin.landing.info.score'), lnValue(c.score)],
        [t('admin.landing.info.class'), escapeHTML(lnClassLabel(c.overnight)) + (c.poi_id ? ' (POI ' + escapeHTML(String(c.poi_id)) + ')' : '')],
        [t('admin.landing.info.length'), lnValue(c.length_m, 'm')],
        [t('admin.landing.info.h10'), lnValue(c.h10, 'm')],
        [t('admin.landing.info.wet30'), lnValue(c.wet30, 'm')],
        [t('admin.landing.info.reed'), lnValue(c.reed_m, 'm')],
        [t('admin.landing.info.tent'), lnValue(c.tent_dist_m, 'm') + ' · ' + lnValue(c.tent_area_m2, 'm²')],
        [t('admin.landing.info.building'), lnValue(c.building_m, 'm')],
        [t('admin.landing.info.island'), c.island_ha === null || c.island_ha === undefined
            ? escapeHTML(c.island_ha === null ? t('admin.landing.info.mainland') : '–')
            : lnValue(c.island_ha, 'ha')],
        [t('admin.landing.info.tile'), lnValue(c.tile)],
    ];
    var html = '<div class="ln-info"><table>'
        + rows.map(function (r) { return '<tr><td>' + escapeHTML(r[0]) + '</td><td>' + r[1] + '</td></tr>'; }).join('')
        + '</table>' + lnLinks(c.lat, c.lng) + '</div>';
    lnOpenInfo(html, c.lat, c.lng);
}

function lnShowSite(s) {
    var html = '<div class="ln-info"><strong>' + escapeHTML(s.code) + ' ' + escapeHTML(s.name || '') + '</strong>'
        + (s.reason ? '<br>' + escapeHTML(s.reason) : '')
        + '<div class="ln-muted">' + escapeHTML(t('admin.landing.info.site', { id: s.id })) + '</div>'
        + lnLinks(s.lat, s.lng) + '</div>';
    lnOpenInfo(html, s.lat, s.lng);
}

function lnOpenInfo(html, lat, lng) {
    ln.info.setContent(html);
    ln.info.setPosition({ lat: lat, lng: lng });
    ln.info.open({ map: ln.map });
}

// ---------------------------------------------------------------- setup

function lnStoredView() {
    try {
        var view = JSON.parse(localStorage.getItem(LN_VIEW_KEY) || 'null');
        if (view && isFinite(view.lat) && isFinite(view.lng) && isFinite(view.zoom)) {
            return view;
        }
    } catch (err) {
        // fall through
    }
    return { lat: 59.3, lng: 15.0, zoom: 7 };
}

function lnRememberView() {
    try {
        var centre = ln.map.getCenter();
        localStorage.setItem(LN_VIEW_KEY, JSON.stringify({ lat: centre.lat(), lng: centre.lng(), zoom: ln.map.getZoom() }));
    } catch (err) {
        // not essential
    }
}

async function lnInit() {
    try {
        var stored = parseInt(localStorage.getItem(LN_MIN_SCORE_KEY) || '0', 10);
        if (stored > 0 && stored <= 100) {
            document.getElementById('lnMinScore').value = String(stored);
            document.getElementById('lnMinScoreValue').textContent = String(stored);
        }
    } catch (err) {
        // not essential
    }
    try {
        var step = parseInt(localStorage.getItem(LN_MIN_ISLAND_KEY) || '0', 10);
        if (step > 0 && step < LN_ISLAND_STEPS.length) {
            document.getElementById('lnMinIsland').value = String(step);
        }
    } catch (err) {
        // not essential
    }
    lnShowMinIsland();
    try {
        await loadAdminGoogleMaps();
    } catch (err) {
        document.getElementById('lnNoKey').hidden = false;
        document.getElementById('lnMap').hidden = true;
        return;
    }
    var view = lnStoredView();
    ln.map = new google.maps.Map(document.getElementById('lnMap'), {
        center: { lat: view.lat, lng: view.lng },
        zoom: view.zoom,
        mapTypeId: 'hybrid',
        gestureHandling: 'greedy',
        streetViewControl: false,
        fullscreenControl: true,
        clickableIcons: false,
    });
    ln.info = new google.maps.InfoWindow();
    ln.dots = new google.maps.Data({ map: ln.map, style: lnDotStyle });
    ln.sites = new google.maps.Data({ map: ln.map, style: lnSiteStyle });
    ln.dots.addListener('click', function (e) {
        lnShowCandidate(ln.data.candidates[e.feature.getProperty('index')]);
    });
    ln.sites.addListener('click', function (e) {
        lnShowSite(ln.data.sites[e.feature.getProperty('index')]);
    });
    ln.map.addListener('idle', function () {
        lnRememberView();
        lnScheduleLoad();
    });
}

initAdminAuth({ contentId: 'adminAppWrapper', onReady: lnInit });
