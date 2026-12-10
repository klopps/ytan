/**
 * POI markers, WSI markers, portages, POI CRUD and info/edit windows.
 */


function showWsiMarkerByPoiId(id) {
    for (let i = 0; i < wsiMarkers.length; i++) {
        if (typeof wsiMarkers[i] !== "undefined") {
            if (wsiMarkers[i].id == id) {
                wsiMarkers[i].setMap(map);
            }
        }
    }
}

function addWsiMarker(id, location, direction) {
    // Lazy (marker.js): built only when the wind shelter indicators are
    // switched on - they are off by default.
    const marker = new LazyYtanMarker({
        position: location,
        iconUrl: wsiSvgDataUrl(direction),
        id: id
    });
    wsiMarkers.push(marker);
}

const wsiSvgCache = {};

/**
 * The wind shelter indicator (16 sectors, 0 = none, 1 = partial, 2 = full
 * shelter, clockwise from north) as an SVG data: URL - drawn here instead of
 * requested from GET /api/v1/wsi/{code} (performance review 2026-10-16: that
 * was ~210 requests through the whole PHP app on every page load, one per
 * distinct code, for 1-KB images). Same drawing as WsiRenderer::draw() (PHP),
 * which still serves the API endpoint.
 *
 * @param {string} code 16 characters of 0/1/2
 * @returns {string}
 */
function wsiSvgDataUrl(code) {
    if (!/^[012]{16}$/.test(code)) {
        code = '0'.repeat(16);
    }
    if (wsiSvgCache[code]) {
        return wsiSvgCache[code];
    }

    const cx = 50, cy = 75, r = 40, crossH = 90, crossW = 90;
    const polar = (angleDeg) => {
        const rad = (angleDeg - 90) * Math.PI / 180;
        return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
    };
    const arc = (startAngle, endAngle) => {
        const s = polar(endAngle);
        const e = polar(startAngle);
        const sweep = (endAngle - startAngle) <= 180 ? 0 : 1;
        return ['M', s[0], s[1], 'A', r, r, 0, sweep, 0, e[0], e[1], 'L', cx, cy, 'L', s[0], s[1]].join(' ');
    };

    let shapes = '';
    let first = 0;
    let last = code[0];
    for (let x = 1; x <= 16; x++) {
        const marker = x > 15 ? '' : code[x];
        if (marker === last) {
            continue;
        }
        const color = last === '2' ? '#777' : (last === '1' ? '#ccc' : null);
        if (color) {
            shapes += '<path d="' + arc(22.5 * first, 22.5 * x - 0.01) + '" style="fill:' + color + '"/>';
        }
        last = marker;
        first = x;
    }
    shapes += '<line x1="' + cx + '" y1="' + (cy - crossH / 2) + '" x2="' + cx + '" y2="' + (cy + crossH / 2) + '" style="stroke:#000;stroke-width:2px"/>';
    shapes += '<line x1="' + (cx - crossW / 2) + '" y1="' + cy + '" x2="' + (cx + crossW / 2) + '" y2="' + cy + '" style="stroke:#000;stroke-width:2px"/>';
    shapes += '<polyline points="' + [[cx - 5, cy - r - 12], [cx - 5, cy - r - 32], [cx + 5, cy - r - 12], [cx + 5, cy - r - 32]].map(p => p.join(',')).join(' ') +
        '" style="stroke:#000;fill:none;stroke-width:3px;stroke-linejoin:bevel"/>';

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="120" viewBox="0 0 100 120">' + shapes + '</svg>';
    wsiSvgCache[code] = 'data:image/svg+xml,' + encodeURIComponent(svg);
    return wsiSvgCache[code];
}

function removeWsiMarkerById(id) {
    for (let i = 0; i < wsiMarkers.length; i++) {
        if (typeof wsiMarkers[i] !== "undefined") {
            if (id === wsiMarkers[i].id) {
                wsiMarkers[i].setMap(null);
                delete wsiMarkers[i];
                break;
            }
        }
    }
}

function removeMarkerById(id) {
    markers[id].setMap(null);
    if (markers[id].real) {
        detachLongPressCandidate(markers[id].real);
    }
    poiInfoWindows.splice(id, 1);
    delete markers[id];
}

function deleteMarkers() {
    clearMarkers();
    // Built markers registered a long-press candidate (setPoi()'s onCreate) -
    // drop those too, or the list grows with every reload.
    markers.forEach(marker => {
        if (marker && marker.real) {
            detachLongPressCandidate(marker.real);
        }
    });
    markers = [];
}

function deleteWsiMarkerById(id) {
    for (let i = 0; i < wsiMarkers.length; i++) {
        if (wsiMarkers[i].id === id) {
            wsiMarkers[i].setMap(null);
            wsiMarkers.splice(i, 1);
        }
    }
}



/**
 * The POI list (GET /pois) sends the data_source columns once per source
 * (`data_sources`, PoiController::extractDataSources()) instead of on every
 * imported lighthouse - put them back on the rows, so the InfoWindow and the
 * offline cache see the same fields as from a single-POI response. The
 * strings are shared, not copied.
 */
function withPoiDataSources(answer) {
    var list = answer.data;
    var sources = answer.data_sources || {};
    for (let i = 0; i < list.length; i++) {
        var source = list[i].data_source ? sources[list[i].data_source] : null;
        if (source) {
            list[i].source_name = source.name;
            list[i].source_url = source.url;
            list[i].source_license = source.license;
            list[i].source_license_url = source.license_url;
            list[i].source_attribution = source.attribution;
        }
    }
    return list;
}

/**
 * The translated texts of a data source (data_source.{code}.{field} in the
 * i18n files), keyed by field - same list as DataSourceText::localize() on
 * the server. Literal keys so that TranslationUsageScanner finds them.
 */
function dataSourceTranslations(code) {
    var texts = {
        dk: { license: t('data_source.dk.license'), attribution: t('data_source.dk.attribution') },
        nga: { license: t('data_source.nga.license') },
        ngaapi: { license: t('data_source.ngaapi.license') },
        osm: { attribution: t('data_source.osm.attribution') },
        fi: { license: t('data_source.fi.license'), attribution: t('data_source.fi.attribution') },
        no: { license: t('data_source.no.license'), attribution: t('data_source.no.attribution') },
    };
    return texts[code] || {};
}

/** A POI's source text `field` (license/attribution): translated, else the data_source table's. */
function poiDataSourceText(poi, field) {
    var text = dataSourceTranslations(poi.data_source)[field];
    return (text && text.indexOf('data_source.') !== 0) ? text : poi['source_' + field];
}


/**
 * Lade die öffentliches POIs aus der Datenbank
 */
function getPublicPois() {
    loadCollection('pois', 'public', withPoiDataSources, applyPois, 'getPublicPois()');
}

/**
 * Lade die eigenen und öffentlichen POIs aus der Datenbank
 */
function getPoisByUserId(userId) {
    loadCollection('pois', 'mine_public', withPoiDataSources, applyPois, 'getPoisByUserId()');
}

function applyPois(data) {
    pois = data;
    setAllPois(pois);
}

/**
 * Zoome die Karte, so dass alle POIs sichtbar sind
 */
function fitToPoiBounds() {
    Ytan.get('/pois/bounds').then(answer => {
        var arrBounds = answer.data;
        var bounds = new google.maps.LatLngBounds(
            new google.maps.LatLng(arrBounds['min_lat'], arrBounds['min_lng']), // Südwest
            new google.maps.LatLng(arrBounds['max_lat'], arrBounds['max_lng']) // Nordost
        );
        map.fitBounds(bounds);
    }).catch(err => log('fitToPoiBounds() failed', LOG_ERROR, err));
}


/**
 * Switches between individual POI markers and grouped count indicators
 * depending on the current zoom level (POI_CLUSTER_ZOOM_THRESHOLD in
 * config.js). Re-run whenever the zoom level changes, whenever the POI set
 * is (re)loaded, and whenever a "Show POIs" type checkbox is toggled.
 */
function updatePoiClustering() {
    var projection = map.getProjection();
    if (!projection) {
        // Not ready yet (can happen very briefly during initial map load) - retry shortly.
        setTimeout(updatePoiClustering, 200);
        return;
    }

    if (map.getZoom() < POI_CLUSTER_ZOOM_THRESHOLD) {
        showPoiClusters(projection);
    } else {
        clearPoiClusterMarkers();
        applyPoiTypeVisibility();
    }
}

/**
 * Restores each POI marker's visibility from the "Show POIs" checkboxes
 * (settings.detail<poitype_id>), independently of what clustering last did -
 * but only inside the visible map area plus half a screen around it: markers
 * are built on first display (LazyYtanMarker) and each one costs, so the
 * ones far off screen stay unbuilt / are taken off the map. Re-run on every
 * 'idle' (map-core.js), i.e. after each pan/zoom. Until the map knows its
 * bounds nothing is shown - the first 'idle' follows right after.
 */
function applyPoiTypeVisibility() {
    var bounds = paddedMapBounds(0.5);
    if (bounds === null) {
        return;
    }

    for (let i = 0; i < pois.length; i++) {
        if (typeof pois[i] === "undefined") {
            continue;
        }

        var marker = markers[pois[i].id];
        if (!marker || pois[i].id === poiHiddenForEditId) {
            continue;
        }
        var visible = settings["detail" + pois[i].poitype_id] && bounds.contains(marker.getPosition());
        marker.setMap(visible ? map : null);
    }
}

// Id of the POI whose marker editPoi() replaced by a draggable copy - kept
// hidden by applyPoiTypeVisibility() until the edit window closes.
let poiHiddenForEditId = null;

/**
 * The map's current bounds enlarged by `margin` (fraction of the visible
 * span) on every side, or null before the map has bounds.
 *
 * @param {number} margin
 * @returns {?google.maps.LatLngBounds}
 */
function paddedMapBounds(margin) {
    var bounds = map.getBounds();
    if (!bounds) {
        return null;
    }
    var ne = bounds.getNorthEast();
    var sw = bounds.getSouthWest();
    var latPad = (ne.lat() - sw.lat()) * margin;
    var lngSpan = ne.lng() - sw.lng();
    if (lngSpan < 0) {
        lngSpan += 360; // bounds across the antimeridian
    }
    var lngPad = lngSpan * margin;
    return new google.maps.LatLngBounds(
        new google.maps.LatLng(Math.max(-85, sw.lat() - latPad), sw.lng() - lngPad),
        new google.maps.LatLng(Math.min(85, ne.lat() + latPad), ne.lng() + lngPad)
    );
}

/**
 * Groups POIs (whose type checkbox is currently enabled) by on-screen
 * proximity at the current zoom level, and shows one count indicator per
 * group instead of individual markers.
 *
 * This is a two-step grid clustering: POIs are first bucketed into a fixed
 * pixel grid, then adjacent buckets whose centroids still end up close
 * enough on screen to visually overlap (a point near a cell edge can land
 * only a few pixels from a point in the next cell) are merged. Without
 * that second step, one bubble can end up fully covering another, hiding
 * its count entirely - which is why, before this fix, clusters appeared to
 * only ever show counts for whichever type's bubble happened to be drawn
 * last (in practice mostly "Lights", since those POIs are spread evenly
 * along the whole coastline and so very often land in a cell adjacent to a
 * bigger, different-type cluster).
 *
 * @param {google.maps.Projection} projection
 */
/**
 * A POI's world coordinate (zoom 0), kept on the POI object: the Mercator
 * projection never changes, so it was wasted work to build a LatLng and
 * project every POI again on each zoom step. The cache is keyed by the
 * position, so a moved POI is projected anew.
 */
function poiWorldPoint(poi, projection, lat, lng) {
    var key = lat + ',' + lng;
    if (poi._worldKey !== key) {
        var point = projection.fromLatLngToPoint(new google.maps.LatLng(lat, lng));
        poi._worldX = point.x;
        poi._worldY = point.y;
        poi._worldKey = key;
    }
    return { x: poi._worldX, y: poi._worldY };
}

function showPoiClusters(projection) {
    var scale = Math.pow(2, map.getZoom());
    var cellPx = 60; // cluster grid cell size in CSS pixels, roughly constant on screen
    var buckets = {};

    for (let i = 0; i < pois.length; i++) {
        if (typeof pois[i] === "undefined") {
            continue;
        }
        if (!settings["detail" + pois[i].poitype_id]) {
            continue;
        }

        var lat = parseFloat(pois[i].latitude);
        var lng = parseFloat(pois[i].longitude);
        var point = poiWorldPoint(pois[i], projection, lat, lng);
        var px = point.x * scale;
        var py = point.y * scale;
        var cx = Math.floor(px / cellPx);
        var cy = Math.floor(py / cellPx);
        var key = cx + '_' + cy;

        if (!buckets[key]) {
            buckets[key] = {
                cx: cx, cy: cy, count: 0,
                sumLat: 0, sumLng: 0, sumPx: 0, sumPy: 0,
                minLat: lat, maxLat: lat, minLng: lng, maxLng: lng,
                soloPoiId: null
            };
        }
        var bucket = buckets[key];
        bucket.count++;
        bucket.soloPoiId = (bucket.count === 1) ? pois[i].id : null;
        bucket.sumLat += lat;
        bucket.sumLng += lng;
        bucket.sumPx += px;
        bucket.sumPy += py;
        bucket.minLat = Math.min(bucket.minLat, lat);
        bucket.maxLat = Math.max(bucket.maxLat, lat);
        bucket.minLng = Math.min(bucket.minLng, lng);
        bucket.maxLng = Math.max(bucket.maxLng, lng);
    }

    Object.keys(buckets).forEach(function (key) {
        mergeCloseNeighborBuckets(buckets, key, cellPx);
    });

    var groups = {};
    Object.keys(buckets).forEach(function (key) {
        var root = findClusterRoot(buckets, key);
        var bucket = buckets[key];
        if (!groups[root]) {
            groups[root] = {
                count: 0, sumLat: 0, sumLng: 0,
                minLat: bucket.minLat, maxLat: bucket.maxLat,
                minLng: bucket.minLng, maxLng: bucket.maxLng,
                soloPoiId: null
            };
        }
        var group = groups[root];
        // Only the first bucket merged into this group can still leave it
        // representing a single POI - as soon as a second bucket (or a
        // bucket that already holds more than one POI) joins in, fall back
        // to the count-bubble.
        group.soloPoiId = (group.count === 0) ? bucket.soloPoiId : null;
        group.count += bucket.count;
        group.sumLat += bucket.sumLat;
        group.sumLng += bucket.sumLng;
        group.minLat = Math.min(group.minLat, bucket.minLat);
        group.maxLat = Math.max(group.maxLat, bucket.maxLat);
        group.minLng = Math.min(group.minLng, bucket.minLng);
        group.maxLng = Math.max(group.maxLng, bucket.maxLng);
    });

    // Only the groups around the visible area get a marker (2026-11-19,
    // todo.md "Long Tasks beim Laden"): the grouping above is cheap, but
    // every bubble/POI marker costs - at zoom 7 on the dev data 116 bubbles
    // and 51 POI markers were built (~230 ms of 250 ms, 4x throttled) while
    // 14 bubbles were on screen. The grid is fixed in world pixels, so a
    // group doesn't change when the map pans - the 'idle' handler
    // (map-core.js) re-runs this below the threshold, and bubbles that stay
    // are kept (same zoom, position and count), not rebuilt.
    var area = paddedMapBounds(0.5);
    var zoom = map.getZoom();
    var keepBubbles = {};
    var showPoiIds = {};
    Object.keys(groups).forEach(function (key) {
        var group = groups[key];
        var lat = group.sumLat / group.count;
        var lng = group.sumLng / group.count;
        if (area === null || !area.contains({ lat: lat, lng: lng })) {
            return;
        }

        // A group representing just one POI is shown as that POI's own
        // marker (with its actual icon and click behavior) instead of a
        // count bubble - a "cluster of one" isn't a cluster.
        if (group.count === 1 && group.soloPoiId !== null && markers[group.soloPoiId]) {
            showPoiIds[group.soloPoiId] = true;
            return;
        }

        var bubbleKey = zoom + '|' + lat.toFixed(6) + '|' + lng.toFixed(6) + '|' + group.count;
        keepBubbles[bubbleKey] = group;
    });

    // POI markers: only touch the ones whose state changes
    markers.forEach(function (marker, id) {
        if (!marker) {
            return;
        }
        var target = (showPoiIds[id] && id !== poiHiddenForEditId) ? map : null;
        if ((marker.getMap() || null) !== target) {
            marker.setMap(target);
        }
    });

    // Bubbles: drop the ones no longer wanted, add the missing ones
    poiClusterMarkers = poiClusterMarkers.filter(function (marker) {
        if (keepBubbles[marker.clusterKey]) {
            delete keepBubbles[marker.clusterKey];
            return true;
        }
        marker.setMap(null);
        return false;
    });
    Object.keys(keepBubbles).forEach(function (bubbleKey) {
        var group = keepBubbles[bubbleKey];
        var bounds = new google.maps.LatLngBounds(
            new google.maps.LatLng(group.minLat, group.minLng),
            new google.maps.LatLng(group.maxLat, group.maxLng)
        );
        addPoiClusterMarker(
            new google.maps.LatLng(group.sumLat / group.count, group.sumLng / group.count),
            group.count,
            bounds
        ).clusterKey = bubbleKey;
    });
}

/**
 * Union-find over grid bucket keys, used to merge buckets whose combined
 * centroid ends up close enough on screen to overlap another bucket's.
 * Buckets carry their own `parent` pointer (initialized lazily below).
 */
function findClusterRoot(buckets, key) {
    var bucket = buckets[key];
    if (!bucket.parent) {
        bucket.parent = key;
    }
    if (bucket.parent !== key) {
        bucket.parent = findClusterRoot(buckets, bucket.parent);
    }
    return bucket.parent;
}

function unionClusterBuckets(buckets, keyA, keyB) {
    var rootA = findClusterRoot(buckets, keyA);
    var rootB = findClusterRoot(buckets, keyB);
    if (rootA !== rootB) {
        buckets[rootA].parent = rootB;
    }
}

/**
 * Merges bucket `key` with any of its 8 grid neighbors whose centroid is
 * still within `mergeDistancePx` on screen AND within
 * POI_CLUSTER_MAX_MERGE_DISTANCE_METERS in the real world - the latter
 * keeps e.g. two separate touring regions on opposite sides of the map
 * from silently being combined into one indicator just because they
 * happen to render close together on screen at a very low zoom level.
 */
function mergeCloseNeighborBuckets(buckets, key, mergeDistancePx) {
    var bucket = buckets[key];
    var bcx = bucket.sumPx / bucket.count;
    var bcy = bucket.sumPy / bucket.count;
    var bLatLng = { lat: bucket.sumLat / bucket.count, lng: bucket.sumLng / bucket.count };

    for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) {
                continue;
            }

            var neighborKey = (bucket.cx + dx) + '_' + (bucket.cy + dy);
            var neighbor = buckets[neighborKey];
            if (!neighbor) {
                continue;
            }

            var ncx = neighbor.sumPx / neighbor.count;
            var ncy = neighbor.sumPy / neighbor.count;
            var pixelDistance = Math.sqrt(Math.pow(bcx - ncx, 2) + Math.pow(bcy - ncy, 2));
            if (pixelDistance >= mergeDistancePx) {
                continue;
            }

            var nLatLng = { lat: neighbor.sumLat / neighbor.count, lng: neighbor.sumLng / neighbor.count };
            if (getDistance(bLatLng, nLatLng) > POI_CLUSTER_MAX_MERGE_DISTANCE_METERS) {
                continue;
            }

            unionClusterBuckets(buckets, key, neighborKey);
        }
    }
}

/**
 * Adds one count-indicator marker. Clicking it zooms/pans to fit the POIs
 * it represents, which will generally reveal them as individual markers.
 *
 * @param {google.maps.LatLng} position
 * @param {int} count
 * @param {google.maps.LatLngBounds} bounds
 */
function addPoiClusterMarker(position, count, bounds) {
    var size = count >= 50 ? 44 : (count >= 10 ? 38 : 32);

    var marker = new LabelMarker({
        position: position,
        map: map,
        zIndex: ZINDEX_POI,
        clickable: true,
        labelContent: '<div class="poiClusterBubble" style="width:' + size + 'px;height:' + size + 'px;">' + count + '</div>',
        labelClass: 'poiClusterLabel',
        // Label top-left relative to the position: negative half-size centers the bubble.
        labelAnchor: { x: -size / 2, y: -size / 2 },
    });

    google.maps.event.addListener(marker, 'click', function () {
        // A pinch starting on the bubble is not a tap on it (map-core.js).
        if (isTouchGestureClick()) {
            return;
        }
        // A chained cluster's POIs can spread wider than the screen already
        // shows (neighbor cells merge transitively), so fitBounds() alone may
        // keep the current zoom and the click seems to do nothing - then zoom
        // in on the cluster itself.
        var zoomBefore = map.getZoom();
        map.fitBounds(bounds);
        google.maps.event.addListenerOnce(map, 'idle', function () {
            if (map.getZoom() <= zoomBefore) {
                map.setCenter(position);
                map.setZoom(zoomBefore + 2);
            }
        });
    });

    poiClusterMarkers.push(marker);
    return marker;
}

function clearPoiClusterMarkers() {
    for (let i = 0; i < poiClusterMarkers.length; i++) {
        poiClusterMarkers[i].setMap(null);
    }
    poiClusterMarkers = [];
}

/**
 * Löscht alle Marker, setzt sie neu
 *
 * @param {*} arrPois
 */
function setAllPois(arrPois) {
    var i;

    if ((arrPois == null) || (typeof arrPois == "undefined")) {
        return;
    }

    deleteMarkers();

    settingAllPois = true;
    try {
        for (i = 0; i < arrPois.length; i++) {
            if (typeof arrPois[i] !== "undefined") {
                setPoi(i);
            }
        }
    } finally {
        settingAllPois = false;
    }

    updatePoiClustering();
}

// True while setAllPois() runs - setPoi() then leaves updatePoiClustering() to it.
let settingAllPois = false;

/**
 * Für Leuchttürme wird die Mitte des Markers auf die Position gesetzt
 * (34x34-Icon), alle anderen POI-Icons stehen mit der unteren Mitte darauf
 * (YtanMarker's default, null).
 */
function poiIconAnchor(poitypeId) {
    return poitypeId == 14 ? new google.maps.Point(17, 17) : null;
}

/**
* Löscht einen POI und setzt ihn neu.
* Wird z.B. für Updates eines POIs benötigt.
*
* @param {int} i Index of POI on pois[]
*/
function setPoi(i) {

    if (i === null  || typeof i === 'undefined') {
        return false;
    }

    deleteWsiMarkerById(pois[i].id);
    hideSectorLight(i);

    var LatLng = new google.maps.LatLng(pois[i].latitude, pois[i].longitude);

    // Built only when it is first shown (LazyYtanMarker, marker.js) -
    // applyPoiTypeVisibility() decides that (type switched on, zoomed in
    // past the clustering threshold, inside the visible map area).
    var marker = new LazyYtanMarker({
        position: LatLng,
        title: pois[i].name,
        iconUrl: "markers/poi_" + pois[i].poitype_id + "_" + ICONSET + ".png",
        iconAnchor: poiIconAnchor(pois[i].poitype_id),
        zIndex: ZINDEX_POI,
        id: pois[i].id
    }, function (real) {
        google.maps.event.addListener(real, 'contextmenu',
            function(event) {
                if (shapeEditorActive) {
                    return;
                }
                showPoiContextMenu.call(this, event, i);
            }
        );

        // Fallback for touch devices where the browser doesn't translate a
        // long-press into the 'contextmenu' event above (map-core.js).
        attachLongPressContextMenu(real, function(event) {
            showPoiContextMenu.call(real, event, i);
        });

        google.maps.event.addListener(real, 'click',
            function(event) {
                if (shouldSuppressClick()) {
                    return;
                }
                showPoiInfoWindow.call(this, event, i, real);
            }
        );

        google.maps.event.addListener(real, 'dblclick', function (event) {
            if (shapeEditorActive) {
                return;
            }
            zoomToMaxAndPan.call(this, event);
        });
    });

    // WSI
    if ((pois[i].poitype_id == '1') || (pois[i].poitype_id == '11')) {
        if (pois[i].direction !== null) {
            addWsiMarker(pois[i].id, LatLng, pois[i].direction);
        }
    }

    // Portage
    if (pois[i].poitype_id == '9') {
        if (pois[i].portage_path) {
            addPortage(pois[i].id, pois[i].portage_path);
        }
    }

    markers[pois[i].id] = marker;

    // Only wind shelter types have a WSI marker - skips the scan of all
    // WSI markers for the other ~80 % of the POIs.
    if (settings.detailwsi === true && pois[i].direction !== null && (pois[i].poitype_id == '1' || pois[i].poitype_id == '11')) {
        showWsiMarkerByPoiId(pois[i].id);
    }

    // A single POI (created/edited) - setAllPois() does this once for all.
    if (!settingAllPois) {
        updatePoiClustering();
    }
}

function showPoiInfoWindow(event, i, marker) {
    if (typeof(poiInfoWindows[i]) == "undefined") {

        var content = "";

        poiInfoWindows[i] = new google.maps.InfoWindow();

        if ((pois[i].poitype_id == '1') || (pois[i].poitype_id == '11')) {
            if (pois[i].direction !== null) {
                content += '<img class="wsi" src="' + wsiSvgDataUrl(pois[i].direction) + '">';
            }
        }

        // Name/description/characteristic/url are user input shown to every
        // visitor - escaped / sanitized (renderMarkdown(), safeUrl()), never raw.
        content += '<h3>' + escapeText(pois[i].name) + '</h3>';
        content +=  renderMarkdown(pois[i].description);
        content += '<div class="infoWindowCoordinates"><i class="material-icons-round">navigation</i>' + formatCoordinates(Number.parseFloat(pois[i].latitude), Number.parseFloat(pois[i].longitude)) + '</div>';
        content += poiWaterDistanceHtml(pois[i]);

        // Lighthouse
        if (pois[i].poitype_id == '14') {
            if (pois[i].characteristic !== null) {
                content += '<div class="InfoWindowElement"><p class="LighthouseCharacteristic">' + escapeText(pois[i].characteristic) + '</p></div>';

                var lighthouseId = "lighthouse" +  pois[i].id;
                content += '<div class="InfoWindowLighthouseContainer" data-on-click="switchSectorLight(' + i + ')">';
                content += '<div id="' + lighthouseId + '" class="InfoWindowLighthouseCharacteristic"></div>';
                content += '</div>';

                poiInfoWindows[i].addListener('domready', function() {
                    light.animateElement(pois[i].characteristic, lighthouseId);
                });
            }

            // Where an imported lighthouse's data comes from (data_source table).
            if (pois[i].source_name) {
                var sourceName = escapeHTML(pois[i].source_name);
                if (pois[i].source_url) {
                    sourceName = '<a href="' + escapeHTML(pois[i].source_url) + '" target="_blank" rel="noopener">' + sourceName + '</a>';
                }
                var license = poiDataSourceText(pois[i], 'license');
                var sourceLicense = license ? ' (' + escapeHTML(license) + ')' : '';
                content += '<div class="InfoWindowElement"><p class="PoiSource">' + t('poi.source', { source: sourceName }) + sourceLicense + '</p></div>';
            }
        }

        content += '<div class="infoWindowBottom poiInfoBottom">';
        if ((pois[i].user_id == user.id) || user.is_admin) {
            content += '<div class="poiMove"><i class="material-icons-round" title="' + escapeHTML(t('poi.info.move')) + '" data-on-click="movePoi(' + i + ');">open_with</i></div>';
        }
        if (safeUrl(pois[i].url)) {
            content += '<div class="lefthalf"><a href="' + safeUrl(pois[i].url) + '" target="_blank" rel="noopener"><i class="material-icons-round">info</i>&nbsp;' + t('common.info') + '</a></div>';
        }

        // Lighthouse with a sector light: closes this InfoWindow and shows
        // (or, when it is on the map already, hides) the sector light.
        if (pois[i].poitype_id == '14' && poiHasSectorLight(i)) {
            var sectorLightShown = typeof(sectorLights[i]) != "undefined";
            content += '<a href="#" class="poiSectorLightButton" data-on-click="poiInfoWindowSwitchSectorLight(' + i + '); return false;"><i class="material-icons-round">lightbulb_outline</i>&nbsp;' +
                t(sectorLightShown ? 'poi.info.hide_sector_light' : 'poi.info.show_sector_light') + '</a>';
        }

        if ((pois[i].user_id == user.id) || user.is_admin) {
            content += '<div class="poiEdit"><i class="material-icons-round" data-on-click="editPoi(' + i + ');">edit</i></div>';
        }
        content += '</div>';

        poiInfoWindows[i].addListener('closeclick', function() {
            delete poiInfoWindows[i];
        });

        poiInfoWindows[i].setContent(content);
        poiInfoWindows[i].open({ map: map, anchor: marker.advanced });
    } else {
        closePoiInfoWindow(i);
    }
}

/**
 * Distances to the nearest sea, river and large lake (poi.water = [sea,
 * river, lake] in metres from poi_water_distance, each null = farther than
 * 100 km; null/missing = not computed for this POI) - empty when none known.
 */
function poiWaterDistanceHtml(poi) {
    if (!Array.isArray(poi.water)) {
        return '';
    }
    var parts = [];
    if (poi.water[0] !== null) {
        parts.push(t('poi.info.water_sea', { distance: formatDistance(poi.water[0], settings.unit) }));
    }
    if (poi.water[1] !== null) {
        parts.push(t('poi.info.water_river', { distance: formatDistance(poi.water[1], settings.unit) }));
    }
    if (poi.water[2] !== null) {
        parts.push(t('poi.info.water_lake', { distance: formatDistance(poi.water[2], settings.unit) }));
    }
    if (parts.length === 0) {
        return '';
    }
    return '<div class="infoWindowWater" title="' + escapeHTML(t('poi.info.water')) + '"><i class="material-icons-round">waves</i>' + parts.join(' · ') + '</div>';
}

/** True when the POI has a sector light definition (lighthouse.sector_characteristic is not empty). */
function poiHasSectorLight(i) {
    return pois[i].sector_characteristic != null && pois[i].sector_characteristic.trim() != "";
}

function poiInfoWindowSwitchSectorLight(i) {
    closePoiInfoWindow(i);
    switchSectorLight(i);
}

function closePoiInfoWindow(i) {
    // editPoi() calls this unconditionally, but it's also reachable via the
    // right-click context menu's "Edit" item, which never opens the POI's
    // InfoWindow first - poiInfoWindows[i] is only ever set once that
    // InfoWindow has actually been opened (see setPoi() above).
    if (typeof poiInfoWindows[i] === 'undefined') {
        return;
    }
    poiInfoWindows[i].close();
    delete poiInfoWindows[i];
}


function showPoiContextMenu(event, i) {
    log('showPoiContextMenu(event, ' + i +')', LOG_DEBUG);

    // Same handler the generic empty-map-point context menu uses
    // (weather.js's openWeatherTimelineForLocation()) - available for
    // every POI regardless of type/ownership, since weather data is
    // public and isn't tied to editing rights. contextMenuLastLatLng
    // (map-core.js) is the established way to hand a coordinate from
    // here to an onclick string, which runs later in global scope and
    // can't see this function's own `event` closure - same pattern
    // route.js's showRouteContextMenu() already uses.
    contextMenuLastLatLng = event.latLng;
    var content = '<div class="contextMenuItem" data-on-click="poiContextMenuShowWeather();"><i class="material-icons-round">cloud</i>' + t('weather.context_menu.item') + '</div>';

    if (pois[i].poitype_id == 14) {
        log('show contextMenu(Sector Light Switch)', LOG_DEBUG);
        if (pois[i].sector_characteristic != null) {
            if (pois[i].sector_characteristic.trim() != "") {
                var sectorLightVisible;
                var sectorLightCommand;
                if (typeof(sectorLights[i]) != "undefined") {
                    sectorLightVisible = false;
                    sectorLightCommand = t('poi.context.hide_sector_light');
                } else {
                    sectorLightVisible = true;
                    sectorLightCommand = t('poi.context.show_sector_light');
                }
                content += '<div class="contextMenuItem" data-on-click="poiContextMenuSwitchSectorLight(' + i + ', ' + sectorLightVisible + ');"><i class="material-icons-round">lightbulb_outline</i>' + sectorLightCommand + '</div>';
            }
        }
    }

    if (user.id !== null) {
        if ((pois[i].user_id == user.id) || (user.is_admin === true)) {
            log('show contextMenu (Edit)', LOG_DEBUG);

            content +=
                '<div class="contextMenuItem" data-on-click="poiContextMenuEditPoi(' + i + ', null, null);"><i class="material-icons-round">edit</i>' + t('common.edit') + '</div>' +
                '<div class="contextMenuItem" data-on-click="poiContextMenuMovePoi(' + i + ');"><i class="material-icons-round">open_with</i>' + t('poi.info.move') + '</div>' +
                '<div class="contextMenuItem" data-on-click="poiContextMenuRemovePoi(' + i + ');"><i class="material-icons-round">delete</i>' + t('common.delete') + '</div>';
        }
    }

    if (content != '') {
        content = contextMenuHeading(pois[i].name) + content;

        contextMenu.setPosition(event.latLng);
        contextMenu.setContent(content);
        contextMenu.open(map);
    }
}

function poiContextMenuShowWeather() {
    closeContextMenu();
    openWeatherTimelineForLocation(contextMenuLastLatLng);
}

function poiContextMenuSwitchSectorLight(i, sectorLightVisible) {
    closeContextMenu();
    if (sectorLightVisible == true) {
        showSectorLight(i);
    } else {
        hideSectorLight(i);
    }
}

function poiContextMenuMovePoi(i) {
    closeContextMenu();
    movePoi(i);
}

function poiContextMenuEditPoi(i) {
    closeContextMenu();
    editPoi(i);
}

function poiContextMenuRemovePoi(i) {
    closeContextMenu();
    removePoi(i);
}

/**
 * Erzeugt die Polylines zur Darstellung der Portagen
 *
 * @param {int} poi_id
 * @param {string} coordinates
 */
function addPortage(poi_id, coordinates) {
    var portageCoordinates = [];
    var arrCoordinates = coordinates.split(";");

    if (arrCoordinates.length > 0) {
        for (let i = 0; i < arrCoordinates.length; i++) {
            var point = new google.maps.LatLng(arrCoordinates[i].split(',')[1], arrCoordinates[i].split(',')[0]);
            portageCoordinates.push(point);
        }

        var portagePathBackground = new google.maps.Polyline({
            id: poi_id,
            path: portageCoordinates,
            geodesic: true,
            strokeColor: '#FFFFFF',
            strokeOpacity: 0.7,
            strokeWeight: 10,
            clickable: false
        });

        var portagePathLine = new google.maps.Polyline({
            id: poi_id,
            path: portageCoordinates,
            geodesic: true,
            strokeColor: '#FF0000',
            strokeOpacity: 1.0,
            strokeWeight: 4
        });

        if (settings["detail9"]) {
            portagePathBackground.setMap(map);
            portagePathLine.setMap(map);
        }
        portagePaths.push(portagePathBackground);
        portagePaths.push(portagePathLine);
    }
}


function editPoiBtnClick(elementId) {
    var element = document.getElementById(elementId);

    if (element.classList.contains('disabled')) {
        log('editPoiBtnClick is disabled', LOG_DEBUG);
        return;
    }

    if (user.id === null) {
        log('editPoiBtnClick: user not logged on', LOG_DEBUG);
        disablePoiButton();
        return;
    }

    if (element.classList.contains('active')) {
        google.maps.event.removeListener(mapClickListener);
        map.setOptions({draggableCursor:''});
        enableAreaButton();
        enablePoiButton();
        enableRouteButton();
        editMode(false);
        hideSecondToolbar();
    } else {
        element.classList.add('active');
        mapClickListener = google.maps.event.addListener(map, "click", (event) => {
            addPoi(event.latLng, null);
        });
        map.setOptions({draggableCursor:'crosshair'});
        disableAreaButton();
        disableRouteButton();
        editMode(true);
        showSecondToolbar(elementId);
    }
}

/**
 * Erzeugt das Fenster zum Bearbeiten eines POI.
 * @param {int} i Index des POI im Array pois[]
 */
function initPoiEditWindow(i) {

    var poi = {};
    var styleWsi = ' style="display:none"';
    var styleLighthouse = ' style="display:none"';

    var selected = [];
    for (let x=0; x<=16; x++) {
        selected[x] = '';
    }

    if ((i !== null) && (typeof i !== 'undefined')) {
        poi = pois[i];
        selected[poi.poitype_id] = ' selected';
        if ((poi.poitype_id == 1) || (poi.poitype_id == 11)) {
            styleWsi = '';
        }
        if (poi.poitype_id == 14) {
            styleLighthouse = '';
            if (poi.sector_characteristic == null) {
                poi.sector_characteristic = '';
            }
        }
        poiMarker = markers[i];
    } else {
        poi.name = '';
        poi.poitype_id = 0;
        poi.description = '';
        poi.characteristic = '';
        poi.sector_characteristic = '';
        poi.url = '';
        poi.direction = '';
        poi.public = 0;
        selected[poi.poitype_id] = ' selected';
    }

    var content =
        '<div class="infoWindowElement">' +
            '<div class="leftCol">' +
                '<label for="editPoiName">' + t('poi.edit.name_label') + '</label>' +
            '</div>' +
            '<div class="rightCol">' +
                '<input id="editPoiName" type="text" data-on-input="validatePoiEditForm();" placeholder="' + t('poi.edit.name_placeholder') + '" title="' + t('poi.edit.name_title') + '" value="' + escapeText(poi.name) + '">' +
            '</div>' +
        '</div>' +
        '<div class="infoWindowElement">' +
            '<div class="leftCol">' +
                '<label for="editPoiType">' + t('poi.edit.type_label') + '</label>&nbsp;' +
            '</div>' +
            '<div class="rightCol">' +
                '<select id="editPoiType" class="select-css" data-on-change="changePoiType(event); validatePoiEditForm();" placeholder="' + t('poi.edit.type_placeholder') + '">' +
                    '<option value="0"'  + selected[0]  + '>' + t('poi.edit.type_choose') + '</option>' +
                    '<option value="1"'  + selected[1]  + '>' + t('poi.type.1') + '</option>' +
                    '<option value="10"' + selected[10] + '>' + t('poi.type.10') + '</option>' +
                    '<option value="11"' + selected[11] + '>' + t('poi.type.11') + '</option>' +
                    '<option value="2"'  + selected[2]  + '>' + t('poi.type.2') + '</option>' +
                    '<option value="3"'  + selected[3]  + '>' + t('poi.type.3') + '</option>' +
                    '<option value="4"'  + selected[4]  + '>' + t('poi.type.4') + '</option>' +
                    '<option value="5"'  + selected[5]  + '>' + t('poi.type.5') + '</option>' +
                    '<option value="6"'  + selected[6]  + '>' + t('poi.type.6') + '</option>' +
                    '<option value="7"'  + selected[7]  + '>' + t('poi.type.7') + '</option>' +
                    '<option value="8"'  + selected[8]  + '>' + t('poi.type.8') + '</option>' +
                    '<option value="12"'  + selected[12]  + '>' + t('poi.type.12') + '</option>' +
                    '<option value="13"'  + selected[13]  + '>' + t('poi.type.13') + '</option>' +
                    '<option value="14"'  + selected[14]  + '>' + t('poi.type.14') + '</option>' +
                    '<option value="15"'  + selected[15]  + '>' + t('poi.type.15') + '</option>' +
                    '<option value="16"'  + selected[16]  + '>' + t('poi.type.16') + '</option>' +
                '</select>' +
            '</div>' +
        '</div>' +
        '<div class="infoWindowElement">' +
            '<label for="editPoiDescription">' + t('poi.edit.description_label') + '</label><br>' +
            '<textarea id="editPoiDescription" rows="5"  data-on-input="validatePoiEditForm();"placeholder="' + t('poi.edit.description_placeholder') + '">' + escapeText(poi.description) + '</textarea>' +
        '</div>' +
        '<div id="infoWindowElement" class="infoWindowElement">' +
            '<div class="leftCol">' +
                '<label for="editPoiUrl">' + t('poi.edit.url_label') + '</label>' +
            '</div>' +
            '<div class="rightCol">' +
                '<input id="editPoiURL" type="text" maxlength="300" data-on-input="validatePoiEditForm();" placeholder="https://www.mypoi.tld" title="' + t('poi.edit.url_title') + '" value="' + escapeText(poi.url) + '">' +
            '</div>' +
        '</div>' +
        '<div id="editPoiWSIContainer" class="infoWindowElement"' + styleWsi +'>' +
            '<div class="infoWindowElement">' +
                '<label for="editPoiWSI">' + t('poi.edit.wsi_label') + '</label>' +
                '<p class="wsi-instructions">' + t('poi.edit.wsi_text_instructions') + '</p>' +
            '</div>' +
            '<input id="editPoiWSI" type="text" maxlength="16" data-on-input="validatePoiEditForm();" placeholder="0011222222221100" title="' + t('poi.edit.wsi_title') + '" value="' + escapeText(poi.direction) + '">' +
            '<button type="button" class="button wsi-editor-btn" data-on-click="openWsiEditorModal();"><i class="material-icons-round">explore</i>' + t('poi.edit.wsi_editor_button') + '</button>' +
        '</div>' +
        '<div id="editPoiLighthouseContainer" class="infoWindowElement"' + styleLighthouse +'>' +
            '<div class="leftCol">' +
                '<label for="editPoiLighthouseCharacteristic">' + t('poi.edit.characteristic_label') + ' </label>' +
            '</div>' +
            '<div class="rightCol">' +
                '<input id="editPoiLighthouseCharacteristic" type="text" maxlength="50" data-on-input="validatePoiEditForm();" placeholder="Iso WRG 6s" title="' + t('poi.edit.characteristic_title') + '" value="' + escapeText(poi.characteristic) + '">' +
            '</div>' +
            '<div class="infoWindowElement">' +
                '<label for="editPoiLighthouseSectorCharacteristic">' + t('poi.edit.sector_characteristic_label') + ' </label>' +
            '</div>' +
            '<div class="infoWindowElement">' +
                '<textarea id="editPoiLighthouseSectorCharacteristic" rows="6" maxlength="250" data-on-input="validatePoiEditForm();" placeholder="G 8M 30-110&#10;W 10M 110-195&#10;R 8M 195-275" title="' + t('poi.edit.sector_characteristic_title') + '">' + escapeText(poi.sector_characteristic) + '</textarea>' +
            '</div>' +
        '</div>'+
    '</div>';

    // Photos: only for an already-existing POI (needs an id first, same
    // rule tour-admin.js's photo grid follows for tours) - initPhotoUpload()
    // kicks off a background fetch of the POI's existing photos, so the
    // grid below starts empty and repaints once that resolves (see
    // photo-upload.js's doc comment for why POI edit windows can't just
    // wait on that fetch before opening, the way tour-admin.js's edit form
    // does).
    // poi.id can be a negative local placeholder for a POI created offline
    // and not yet synced (offline-sync.js) - it has no server-side photos to
    // fetch yet, so skip the endpoint call rather than 404ing.
    if ((i !== null) && (typeof i !== 'undefined') && poi.id > 0) {
        initPhotoUpload('pois', poi.id, POI_PHOTO_MAX_COUNT);
        content +=
            '<div class="infoWindowElement">' +
                '<label>' + t('poi.edit.photos_label') + '</label>' +
                '<div id="' + PHOTO_UPLOAD_CONTAINER_ID + '">' + photoUploadGridHtml() + '</div>' +
            '</div>';
    } else {
        // No photo section shown for a brand-new POI (needs an id first) -
        // reset rather than leave a previous POI's still-running
        // compression able to block this unrelated create form's Save.
        resetPhotoUpload();
    }

    if (user.is_admin === true) {
        content +=
        '<div class="infoWindowElement">' +
            '<input type="checkbox" id="editPoiStatus" name="editPoiStatus"';
        if (poi.public == 1) content += ' checked';
        content += '>' +
            '<label for="editPoiStatus"><span></span>' + t('poi.edit.public_label') + '</label>' +
        '</div>';
    }
    content +=
        '<div class="infoWindowElement">' +
            '<button id="editPoiSaveBtn" class="button" data-on-click="savePoi(' + i + ')" disabled>' + t('common.save') + '</button>&nbsp;';

    if ((i !== null) && (typeof i !== 'undefined')) {
        content += '<button id="editPoiRemoveBtn" class="button" data-on-click="removePoi(' + i + ')">' + t('common.remove') + '</button>&nbsp;';
    }
    content += '<button class="button" data-on-click="cancelEditPoi(' + i +')">' + t('common.cancel') + '</button>' +
        '</div>';

    content += '<div id="poiCoordinates" class="poiEditWindowCoordinates"><i class="material-icons-round">navigation</i>' + formatCoordinates(Number.parseFloat(poi.latitude), Number.parseFloat(poi.longitude)) + '</div>';

    poiEditWindow.setContent(content);

    // The window is shared: drop the previous opening's listeners, or they pile up and a
    // close calls cancelEditPoi() once per earlier opening, with old indexes.
    google.maps.event.clearListeners(poiEditWindow, 'closeclick');
    google.maps.event.clearListeners(poiEditWindow, 'position_changed');
    google.maps.event.addListener(poiEditWindow, 'closeclick', function(i, event) {
        cancelEditPoi(i);
    }.bind(poiEditWindow, i));

    poiEditWindow.addListener('position_changed', function () {
        var pos = poiEditWindow.getPosition();
        var coordinates = document.getElementById('poiCoordinates');
        // Anchored to an AdvancedMarkerElement (YtanMarker), this already
        // fires inside open(), before the content is in the DOM - the
        // initial coordinates are part of that content anyway.
        if (coordinates && pos) {
            coordinates.innerHTML = '<i class="material-icons-round">navigation</i>' + formatCoordinates(pos.lat(), pos.lng());
        }
    });
}

// --- WSI (Wind Shelter Indicator) graphical dial editor ---------------------
//
// Replaces hand-typing a 16-char 0/1/2 string with a clickable 16-sector
// compass dial (index 0 = North, clockwise, 22.5°/sector - matches
// WsiRenderer.php's server-side rendering exactly, see that file for the
// same -90°-offset angle convention and the 0=exposed/1=partial/2=sheltered
// semantics). #editPoiWSI itself stays a real, always-present
// <input type="text"> (just hidden by default) - it remains the single
// source of truth validatePoiEditForm()/savePoi() already read/write
// unchanged; this dial only ever reads/writes that same element's .value,
// never introduces a parallel state.

const WSI_SECTOR_COUNT = 16;
const WSI_DIAL_CENTER = 110;
const WSI_DIAL_INNER_RADIUS = 46;
const WSI_DIAL_OUTER_RADIUS = 96;
// Deliberately larger than WSI_DIAL_OUTER_RADIUS - the invisible hit-test
// sectors (wsiDescribeHitSector()) reach all the way in to the center point
// instead of just covering the visible ring, since a thin 16-way ring alone
// gives too small a touch target (see wsiDescribeHitSector()'s own comment).
const WSI_DIAL_HIT_RADIUS = 100;

/**
 * Same -90°-offset convention as WsiRenderer::polarToCartesian() (PHP) -
 * angle 0 points north/up, increasing angle goes clockwise on screen.
 */
function wsiPolarToCartesian(cx, cy, r, angleDeg) {
    var angleRad = (angleDeg - 90) * Math.PI / 180;
    return { x: cx + r * Math.cos(angleRad), y: cy + r * Math.sin(angleRad) };
}

/**
 * SVG path for one donut-shaped (annular) sector between two radii/angles.
 * The two arcs' sweep-flags are NOT interchangeable: the outer arc is drawn
 * forward (angle1->angle2, clockwise on screen) so it needs sweep-flag=1;
 * the inner arc is the return leg (angle2->angle1, i.e. backwards) so it
 * needs sweep-flag=0. Swapping them silently produces a self-intersecting
 * bowtie instead of a clean wedge. large-arc-flag is always 0 - a single
 * 22.5° sector is always the minor arc.
 */
function wsiDescribeAnnularSector(cx, cy, rInner, rOuter, angle1, angle2) {
    var outerStart = wsiPolarToCartesian(cx, cy, rOuter, angle1);
    var outerEnd = wsiPolarToCartesian(cx, cy, rOuter, angle2);
    var innerStart = wsiPolarToCartesian(cx, cy, rInner, angle1);
    var innerEnd = wsiPolarToCartesian(cx, cy, rInner, angle2);
    return 'M ' + innerStart.x + ' ' + innerStart.y +
        ' L ' + outerStart.x + ' ' + outerStart.y +
        ' A ' + rOuter + ' ' + rOuter + ' 0 0 1 ' + outerEnd.x + ' ' + outerEnd.y +
        ' L ' + innerEnd.x + ' ' + innerEnd.y +
        ' A ' + rInner + ' ' + rInner + ' 0 0 0 ' + innerStart.x + ' ' + innerStart.y +
        ' Z';
}

/**
 * SVG path for a sector's full pie-shaped (center-to-r) hit-test area -
 * deliberately larger/simpler than the visible donut ring so the effective
 * tap target's tightest dimension is the arc length at WSI_DIAL_HIT_RADIUS
 * (~39px) rather than the much narrower one the visible ring's own inner
 * edge alone would give (~18px at WSI_DIAL_INNER_RADIUS) - with a 16-way
 * split, that difference is the gap between "usually taps the right sector"
 * and "frequently taps the neighbor". Routing every hit path through the
 * same center point also means there's no rounding-error hairline gap
 * between neighboring sectors the way 16 independently-computed inner-ring
 * edges could in theory leave.
 */
function wsiDescribeHitSector(cx, cy, r, angle1, angle2) {
    var start = wsiPolarToCartesian(cx, cy, r, angle1);
    var end = wsiPolarToCartesian(cx, cy, r, angle2);
    return 'M ' + cx + ' ' + cy +
        ' L ' + start.x + ' ' + start.y +
        ' A ' + r + ' ' + r + ' 0 0 1 ' + end.x + ' ' + end.y +
        ' Z';
}

/**
 * Builds the 32 <path> elements (16 invisible hit-test sectors, painted
 * first so they never cover the visible ring, + 16 visible donut-ring
 * wedges) for the given 16-char WSI code. Falls back to an all-"0" dial for
 * anything that doesn't match the same ^[012]{16}$ the rest of the app
 * already validates against - a brand-new POI's poi.direction is '', a POI
 * without a windshelter row is null, and #editPoiWSI (always a real,
 * user-editable text field now - see openWsiEditorModal()) can hold a
 * temporarily-invalid value while the user is mid-edit. Purely a rendering
 * helper - never writes back into #editPoiWSI itself, so an in-progress
 * invalid text value is never silently overwritten.
 */
function renderWsiDialPaths(code) {
    if (!/^[012]{16}$/.test(code)) {
        code = '0'.repeat(WSI_SECTOR_COUNT);
    }
    var svg = '';
    for (var i = 0; i < WSI_SECTOR_COUNT; i++) {
        var angle1 = i * (360 / WSI_SECTOR_COUNT);
        var angle2 = (i + 1) * (360 / WSI_SECTOR_COUNT);
        var value = code.charAt(i);
        svg += '<path class="wsi-hit" d="' + wsiDescribeHitSector(WSI_DIAL_CENTER, WSI_DIAL_CENTER, WSI_DIAL_HIT_RADIUS, angle1, angle2) + '" data-on-click="wsiDialSectorClick(' + i + ');"></path>';
        svg += '<path id="wsiSector' + i + '" class="wsi-sector wsi-sector-' + value + '" d="' + wsiDescribeAnnularSector(WSI_DIAL_CENTER, WSI_DIAL_CENTER, WSI_DIAL_INNER_RADIUS, WSI_DIAL_OUTER_RADIUS, angle1, angle2) + '"></path>';
    }
    return svg;
}

// Set while the WSI editor modal (openWsiEditorModal() below) is open;
// null otherwise. wsiDialSectorClick() mutates this working copy instead of
// #editPoiWSI.value directly, so Cancel/Escape/backdrop-click can discard
// whatever was clicked without touching the real field - only "Apply"
// commits it. The modal's dial is rebuilt fresh from #editPoiWSI's current
// value every time it opens, so it always starts in sync with the text
// field (including any manual edit made there since the modal last closed).
let wsiModalWorkingCode = null;

/**
 * Cycles one sector 0->1->2->0 in wsiModalWorkingCode and updates just that
 * one <path>'s class in the open modal - only ever called from inside it
 * (the click handlers renderWsiDialPaths() embeds), so a no-op guard
 * against wsiModalWorkingCode being null covers the (should be impossible)
 * case of a stray call with no modal open.
 */
function wsiDialSectorClick(index) {
    if (wsiModalWorkingCode === null) {
        return;
    }
    var next = (parseInt(wsiModalWorkingCode.charAt(index), 10) + 1) % 3;
    wsiModalWorkingCode = wsiModalWorkingCode.substring(0, index) + next + wsiModalWorkingCode.substring(index + 1);

    var sector = document.getElementById('wsiSector' + index);
    if (sector) {
        sector.setAttribute('class', 'wsi-sector wsi-sector-' + next);
    }
}

/**
 * Opens the graphical WSI dial as a modal overlay (same overlay/dialog
 * shell showConfirmDialog()/showCaptchaDialog() use in confirm-dialog.js -
 * built via document.createElement rather than an HTML string, since this
 * needs live DOM node references for its own click handlers, and appended
 * to document.body so it sits above the POI edit InfoWindow, which has far
 * less width to work with than a centered full-viewport modal needs for a
 * comfortable 16-sector dial). #editPoiWSI (the always-visible text field)
 * is only written to if the user taps "Apply" - Cancel, Escape, or clicking
 * the backdrop all discard wsiModalWorkingCode instead.
 */
function openWsiEditorModal() {
    var input = document.getElementById('editPoiWSI');
    wsiModalWorkingCode = /^[012]{16}$/.test(input.value) ? input.value : '0'.repeat(WSI_SECTOR_COUNT);

    var overlay = document.createElement('div');
    overlay.className = 'confirm-dialog-overlay';

    var modal = document.createElement('div');
    modal.className = 'wsi-modal';

    var title = document.createElement('div');
    title.className = 'wsi-modal-title';
    title.textContent = t('poi.edit.wsi_editor_title');

    var dialWrapper = document.createElement('div');
    dialWrapper.innerHTML = '<svg viewBox="0 0 220 220" class="wsi-dial">' + renderWsiDialPaths(wsiModalWorkingCode) + '</svg>';
    var dial = dialWrapper.firstElementChild;

    var legend = document.createElement('div');
    legend.className = 'wsi-legend';
    legend.innerHTML =
        '<span class="wsi-legend-item"><span class="wsi-legend-swatch wsi-legend-0"></span>' + t('poi.edit.wsi_legend_0') + '</span>' +
        '<span class="wsi-legend-item"><span class="wsi-legend-swatch wsi-legend-1"></span>' + t('poi.edit.wsi_legend_1') + '</span>' +
        '<span class="wsi-legend-item"><span class="wsi-legend-swatch wsi-legend-2"></span>' + t('poi.edit.wsi_legend_2') + '</span>';

    var instructions = document.createElement('p');
    instructions.className = 'wsi-instructions';
    instructions.textContent = t('poi.edit.wsi_instructions');

    var actions = document.createElement('div');
    actions.className = 'confirm-dialog-actions';

    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'button';
    cancelBtn.textContent = t('common.cancel');

    var applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'startbtn';
    applyBtn.textContent = t('poi.edit.wsi_editor_apply');

    function close() {
        document.removeEventListener('keydown', onKeydown);
        overlay.remove();
        wsiModalWorkingCode = null;
    }

    function apply() {
        input.value = wsiModalWorkingCode;
        validatePoiEditForm();
        close();
    }

    function onKeydown(event) {
        if (event.key === 'Escape') {
            close();
        }
    }

    cancelBtn.addEventListener('click', close);
    applyBtn.addEventListener('click', apply);
    overlay.addEventListener('click', function (event) {
        if (event.target === overlay) {
            close();
        }
    });

    actions.appendChild(cancelBtn);
    actions.appendChild(applyBtn);

    modal.appendChild(title);
    modal.appendChild(dial);
    modal.appendChild(legend);
    modal.appendChild(instructions);
    modal.appendChild(actions);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    document.addEventListener('keydown', onKeydown);
}

/**
 * Called once from map-core.js's initMap(). Registers this feature's
 * "Create POI" item in the generic map context menu instead of map-core.js
 * needing to know anything about POIs - see that file's own comment on
 * registerMapContextMenuItem() for why (same pattern weather.js already
 * uses for its own items).
 */
function initPoiMapContextMenu() {
    registerMapContextMenuItem('add_location', 'poi.context_menu.create_item', mapContextMenuCreatePoi, MAP_CONTEXT_MENU_ORDER.createPoi);
}

/**
 * Handler for the "Create POI" map-context-menu item - starts POI creation
 * directly at the right-clicked/long-pressed point (addPoi() below), unlike
 * the toolbar's poiButton flow which needs a second click on the map to
 * place it. Silently no-ops when logged out, same as editPoiBtnClick()'s
 * existing guard for the toolbar button.
 */
function mapContextMenuCreatePoi(latLng) {
    if (user.id === null) {
        log('mapContextMenuCreatePoi: user not logged on', LOG_DEBUG);
        return;
    }
    addPoi(latLng);
}

/**
 * Hinzufügen eine POIs
 *
 * @param pos {} latLng
 */
function addPoi(pos) {
    disablePoiButton();
    closePoiEditWindow();
    initPoiEditWindow(null);

    map.panTo(pos);

    poiMarker = new YtanMarker({
        position: pos,
        map: map,
        draggable: true,
        iconUrl: "markers/poi_0_" + ICONSET + ".png",
        id: null
    });

    attachPoiMarkerDragHandling(poiMarker);
    hideSecondToolbar();
    poiEditWindow.open({ map: map, anchor: poiMarker.advanced });
}

/**
 * Ändern eines POIs
 *
 * @param i {int}
 */
function editPoi(i) {
    var poi = pois[i];
    var id = poi['id'];

    log('editPoi() called for: ' + i, LOG_INFO, pois[i]);

    cancelMovePoi();
    disablePoiButton();
    closePoiEditWindow();
    closePoiInfoWindow(i);
    markers[id].setMap(null);
    poiHiddenForEditId = id;

    initPoiEditWindow(i);

    poiMarker = new YtanMarker({
        position:  markers[id].position,
        map: map,
        draggable: true,
        iconUrl: markers[id].icon.url,
        iconAnchor: markers[id].icon.anchor,
        id: id
    });

    map.panTo(poiMarker.position);

    google.maps.event.clearListeners(poiEditWindow, 'domready'); // see initPoiEditWindow()
    poiEditWindow.addListener('domready', function() {
        validatePoiEditForm();
    });

    attachPoiMarkerDragHandling(poiMarker);
    hideSecondToolbar();
    poiEditWindow.open({ map: map, anchor: poiMarker.advanced });
}

/**
 * While the edit marker is dragged the edit InfoWindow follows it, and its
 * height (lighthouses: sector/characteristic fields) makes Google auto-pan
 * the map whenever its top edge reaches the screen edge - the map then
 * jumps up and down under the finger. So the bubble is only hidden (not
 * closed: reopening would rebuild the content and lose typed input) and
 * auto-pan is off until the drop.
 */
function attachPoiMarkerDragHandling(marker) {
    const setBubbleHidden = (hidden) => {
        const wrapper = document.querySelector('.gm-style-iw-t');
        if (wrapper) {
            wrapper.style.visibility = hidden ? 'hidden' : '';
        }
    };
    marker.advanced.addListener('dragstart', () => {
        poiEditWindow.setOptions({ disableAutoPan: true });
        setBubbleHidden(true);
    });
    marker.advanced.addListener('dragend', () => {
        setBubbleHidden(false);
        poiEditWindow.setOptions({ disableAutoPan: false });
        keepPoiEditWindowInView();
    });
}

// Index in pois[] of the POI currently being moved by movePoi(), else null.
let poiMoveIndex = null;

/**
 * Moves an existing POI without the edit window: its marker is replaced by a
 * draggable copy and the second toolbar offers save / cancel (no InfoWindow
 * at all, so nothing is in the way while dragging).
 *
 * @param i {int} index in pois[]
 */
function movePoi(i) {
    cancelMovePoi();
    closePoiEditWindow();
    closePoiInfoWindow(i);
    disablePoiButton();

    var id = pois[i].id;
    markers[id].setMap(null);
    poiHiddenForEditId = id;
    poiMoveIndex = i;

    poiMarker = new YtanMarker({
        position: markers[id].position,
        map: map,
        draggable: true,
        iconUrl: markers[id].icon.url,
        iconAnchor: markers[id].icon.anchor,
        id: id
    });

    showSecondToolbar('poiMove');
}

function endMovePoi() {
    if (poiMoveIndex === null) {
        return;
    }
    poiMarker.setMap(null);
    poiHiddenForEditId = null;
    poiMoveIndex = null;
    hideSecondToolbar();
    enableAreaButton();
    enablePoiButton();
    enableRouteButton();
}

function cancelMovePoi() {
    if (poiMoveIndex === null) {
        return;
    }
    markers[pois[poiMoveIndex].id].setMap(map);
    endMovePoi();
}

/** Stores the new position, local-first like savePoi(). */
function saveMovedPoi() {
    if (poiMoveIndex === null) {
        return;
    }
    var i = poiMoveIndex;
    var poiData = Object.assign({}, pois[i], {
        latitude: poiMarker.getPosition().lat(),
        longitude: poiMarker.getPosition().lng()
    });
    var clientId = poiData.id;
    var previousUpdatedAt = pois[i].updated_at;

    endMovePoi();

    pois[i] = poiData;
    setPoi(i);

    var networkPayload = Object.assign({}, poiData, {
        id: clientId,
        expected_updated_at: previousUpdatedAt
    });
    enqueueChange('poi', 'update', clientId, networkPayload).then(function () {
        syncPendingChanges({ manual: false });
    });
}

function cancelEditPoi(i) {
    hideSecondToolbar();
    // Also the second toolbar's "Cancel" while placing a new POI: without this the map click
    // listener and the crosshair stayed, and the next map click still created a POI.
    if (mapClickListener) {
        google.maps.event.removeListener(mapClickListener);
        mapClickListener = null;
    }
    map.setOptions({ draggableCursor: '' });

    if ((i !== null) && (typeof i !== 'undefined')) {
        markers[pois[i]['id']].setMap(map);
    }
    closePoiEditWindow();
    enableAreaButton();
    enablePoiButton();
    enableRouteButton();
    editMode(false);
}

/**
 * ESC while placing a new POI (ui.js's editorKeydown()): leaves the placing
 * mode the way a second click on the POI button does (removes the map click
 * listener and the crosshair). Once the POI is placed the button is disabled
 * and the edit window open - then nothing. Returns true when done.
 */
function poiEditorEscape() {
    if (!editorToolbarActive('poiButton') || infoWindowOpen(poiEditWindow)) {
        return false;
    }
    editPoiBtnClick('poiButton');
    return true;
}

function closePoiEditWindow() {
    poiHiddenForEditId = null;
    if (typeof poiMarker !== 'undefined') {
        poiMarker.setMap(null);
    }

    // Always clean up: also reached from 'closeclick', when the window is already closed.
    poiEditWindow.close();
    enableAreaButton();
    enablePoiButton();
    enableRouteButton();
    editMode(false);

    google.maps.event.clearListeners(poiEditWindow, 'position_changed');
}

function validatePoiEditForm() {
    var errors = 0;

    if (document.getElementById('editPoiName').value.length < 3) {
        errors = errors + 1;
    }

    if (document.getElementById('editPoiURL').value != '') {
        if (!/^https?:\/\/(www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_\+.~#?&//=]*)/gi.test(document.getElementById('editPoiURL').value)) {
            errors = errors + 2;
        }
    }

    if ((document.getElementById('editPoiType').value == '1') || (document.getElementById('editPoiType').value == 11)) {
        if (!/^[012]{16}$/.test(document.getElementById('editPoiWSI').value)) {
            errors = errors + 4;
        }
    }

    log('validation error: ' + errors, LOG_INFO);

    if (errors & 1) {
        document.getElementById('editPoiName').classList.add('inputError');
    } else {
        document.getElementById('editPoiName').classList.remove('inputError');
    }

    if (errors & 2) {
        document.getElementById('editPoiURL').classList.add('inputError');
    } else {
        document.getElementById('editPoiURL').classList.remove('inputError');
    }

    if (errors & 4) {
        document.getElementById('editPoiWSI').classList.add('inputError');
    } else {
        document.getElementById('editPoiWSI').classList.remove('inputError');
    }

    if (errors == 0) {
        document.getElementById('editPoiSaveBtn').disabled = false;
        return true;
    } else {
        document.getElementById('editPoiSaveBtn').disabled = true;
        return false;
    }
}

/**
 * Speichert einen POI
 */
function savePoi(i) {
    if (!(validatePoiEditForm() == true)) {
        return false;
    }
    // A photo still being compressed (see stagePhotoUpload()) isn't staged
    // for upload yet - saving now would close the window (see
    // closePoiEditWindow() below) without ever uploading it.
    if (photoUploadIsProcessing()) {
        showToast(t('photo_upload.still_processing'), 'warning');
        return false;
    }

    var isNew = (i === null) || (typeof i === 'undefined');
    var realId = isNew ? null : pois[i].id;
    var publicState = isNew ? 0 : pois[i].public;
    // Captured before pois[i] gets overwritten below - carried on the
    // optimistic local object until a sync reconciles it with the server's
    // fresh value, and sent as expected_updated_at so offline-sync.js's
    // queued update can detect a conflicting server-side change (todo.md's
    // "Offline-Funktionalität" Phase 3).
    var previousUpdatedAt = isNew ? null : pois[i].updated_at;

    if (document.getElementById('editPoiStatus') !== null) {
        publicState = document.getElementById('editPoiStatus').checked ? 1 : 0;
    }

    var poiData = {
        id: realId,
        user_id: user.id,
        poitype_id: parseInt(document.getElementById('editPoiType').value),
        name: escapeHTML(document.getElementById('editPoiName').value),
        description: escapeHTML(document.getElementById('editPoiDescription').value),
        url: document.getElementById('editPoiURL').value,
        latitude: poiMarker.getPosition().lat(),
        longitude: poiMarker.getPosition().lng(),
        direction: null,
        characteristic: null,
        sector_characteristic: null,
        public: publicState,
        updated_at: previousUpdatedAt
    }

    if ((poiData.poitype_id === 1) || (poiData.poitype_id === 11)) {
        poiData.direction = document.getElementById('editPoiWSI').value;
    }

    if (poiData.poitype_id === 14) {
        poiData.characteristic = document.getElementById('editPoiLighthouseCharacteristic').value;
        poiData.sector_characteristic = escapeHTML(document.getElementById('editPoiLighthouseSectorCharacteristic').value);
    }

    log("savePoi()", LOG_INFO, poiData);

    // Photo uploads/removals staged during this edit aren't offline-
    // queueable (Phase 2 of todo.md's "Offline-Funktionalität" explicitly
    // scoped photos out) - a save involving them keeps the old, online-
    // required, wait-for-the-real-response behavior below instead of the
    // local-first path further down. Only possible on an edit (isNew=true
    // never had photo staging to begin with - see photo-upload.js).
    var hasPhotoChanges = !isNew && (photoUploadPendingUploads.length > 0 || photoUploadPendingRemovals.length > 0);
    if (hasPhotoChanges) {
        savePoiOnlineWithPhotos(i, realId, poiData);
        return true;
    }

    // Local-first: always write to the offline queue and update the map
    // immediately, online or not - see offline-sync.js's own doc comment
    // for why. clientId is the array/map's own id (negative placeholder
    // for a brand-new POI until it syncs); the network payload queued
    // below still sends null for a create, exactly like the POST always did.
    if (isNew) {
        createPoiLocal(poiData);
    } else {
        poiData.id = realId;
        pois[i] = poiData;
        log('UPDATE array pois[' + i + ']', LOG_INFO);
        setPoi(i);

        var networkPayload = Object.assign({}, poiData, {
            id: realId,
            expected_updated_at: previousUpdatedAt
        });
        enqueueChange('poi', 'update', realId, networkPayload).then(function () {
            syncPendingChanges({ manual: false });
        });
    }

    closePoiEditWindow();
    enableAreaButton();
    enablePoiButton();
    enableRouteButton();
    editMode(false);

    return true;
}

/**
 * Creates a POI the local-first way (savePoi() and the landing examples
 * tool, landing-example.js): a negative placeholder id, onto the map at
 * once, the create queued for offline-sync.js (the POST sends id null; the
 * placeholder is swapped for the real id by reconcilePoiLocalId()).
 * Returns the index in pois[].
 */
function createPoiLocal(poiData) {
    var clientId = generateLocalId();
    poiData.id = clientId;
    var index = pois.push(poiData) - 1;
    log('new index: ' + index, LOG_INFO);
    setPoi(index);

    var networkPayload = Object.assign({}, poiData, { id: null, expected_updated_at: null });
    enqueueChange('poi', 'create', clientId, networkPayload).then(function () {
        syncPendingChanges({ manual: false });
    });
    return index;
}

/**
 * The old, pre-Phase-2 synchronous save path - kept for the one case that
 * still needs it: an edit with staged photo uploads/removals, which can't
 * be deferred to the offline queue (see the hasPhotoChanges branch in
 * savePoi() above).
 */
function savePoiOnlineWithPhotos(i, id, poiData) {
    var request = (id === null)
        ? Ytan.post('/pois', poiData)
        : Ytan.put('/pois/' + id, poiData);

    request.then(answer => {
        log('savePoiOnlineWithPhotos() success', LOG_INFO, answer);

        if (id !== null) {
            applyPendingPhotoUploadChanges('pois', id);
        }

        // Computed by the server on save (PoiController), not part of the form.
        poiData.water = answer.data.water !== undefined ? answer.data.water : null;

        var index;
        if (i === null) {
            poiData.id = answer.data.id;
            index = pois.push(poiData) - 1;
            log('new index: ' + index, LOG_INFO);
        } else {
            index = i;
            pois[index] = poiData;
            log('UPDATE array pois[' + i + ']', LOG_INFO);
        }

        setPoi(index);
    }).catch(err => {
        log('savePoiOnlineWithPhotos() failed', LOG_ERROR, err);
        showToast(t('poi.save_failed', { error: err.message }), 'error');
    });

    closePoiEditWindow();
    enableAreaButton();
    enablePoiButton();
    enableRouteButton();
    editMode(false);
}

/**
 * Called by offline-sync.js's uploadPendingChange() right after a
 * successful 'create' sync - swaps the local placeholder id for the real
 * server id and rebuilds the marker via the exact same setPoi() a normal
 * create already uses (markers[] is indexed by id, not array position -
 * see removeMarkerById() - so the old marker under the placeholder id has
 * to be torn down explicitly, a plain in-place `.id =` update isn't
 * enough). serverData is the full re-fetched row the API always responds
 * with, so this also picks up anything the server itself normalized.
 */
function reconcilePoiLocalId(clientId, realId, serverData) {
    var index = pois.findIndex(function (p) { return p && p.id === clientId; });
    if (index === -1) {
        return;
    }
    removeMarkerById(clientId);
    pois[index] = serverData;
    setPoi(index);
}

/**
 * Called by offline-sync.js's resolveConflictKeepServer() when a locally
 * queued delete conflicted with a change made on the server (todo.md's
 * "Offline-Funktionalität" Phase 3) - the local array entry/marker are
 * already gone (removePoi() removes them immediately, local-first), so
 * this just re-adds the server's current version, the same way a brand-new
 * POI is added.
 */
function restorePoiFromServer(serverData) {
    var index = pois.push(serverData) - 1;
    setPoi(index);
}

/**
 * Löscht einen POI
 *
 * @param {integer} i Index des POI im Array pois[]
 * @returns
 */
async function removePoi(i) {
    if (!(await showConfirmDialog(t('poi.confirm_delete'), { type: 'danger', confirmLabel: t('common.delete') }))) {
        return false;
    }

    var id = pois[i].id;
    var expectedUpdatedAt = pois[i].updated_at;

    // Local-first, same as savePoi(): remove from the map immediately,
    // queue the actual deletion (or, for a POI never synced in the first
    // place - id < 0 - just drop its still-queued 'create', see
    // enqueueChange()) and sync in the background.
    removeMarkerById(id);
    if ((pois[i].poitype_id === 1) || (pois[i].poitype_id === 11)) {
        removeWsiMarkerById(id);
    }
    delete pois[i];

    enqueueChange('poi', 'delete', id, { expected_updated_at: expectedUpdatedAt }).then(function () {
        syncPendingChanges({ manual: false });
    });

    closePoiEditWindow();
    enablePoiButton();

    return true;
}

function changePoiType(event) {
    log('type changed. target.value: ' + event.target.value, LOG_DEBUG, event);

    if ((event.target.value == "1") || (event.target.value == "11")) {
        document.getElementById("editPoiWSIContainer").style.display = "block";
    } else {
        document.getElementById("editPoiWSIContainer").style.display = "none";
    }

    if (event.target.value == "14")  {
        document.getElementById("editPoiLighthouseContainer").style.display = "block";
    } else {
        document.getElementById("editPoiLighthouseContainer").style.display = "none";
    }

    poiMarker.iconAnchor = poiIconAnchor(event.target.value);
    poiMarker.setIcon("markers/poi_" + event.target.value + "_" + ICONSET + ".png");

    // Showing/hiding the WSI or Lighthouse section just now can make the
    // InfoWindow noticeably taller - it grows upward from its fixed anchor
    // at the marker (the normal InfoWindow layout: content sits above the
    // tail pointing at the marker), which can push its own top edge off the
    // top of the screen. Google only auto-pans the map to fit an InfoWindow
    // once, at open() time, based on whatever height it had then - it never
    // re-checks after content changes later, so this has to be done by hand.
    keepPoiEditWindowInView();
}

// How far below the viewport's top edge the InfoWindow must stay - clears
// the fixed hamburger/search-bar row (#sidemenu-toggle/.map-search-wrapper,
// top:16px + 40px tall) plus a little breathing room, matching the top:64px
// several other fixed map overlays already use for the same reason (e.g.
// #tourModeBadge).
const POI_EDIT_WINDOW_TOP_MARGIN_PX = 64;

/**
 * Pans the map down (map.panBy with a NEGATIVE y - panBy shifts the map's
 * center, so a negative y moves the center up, which is what makes
 * on-screen content, the marker and its InfoWindow included, shift DOWN)
 * just far enough that the currently-open POI edit InfoWindow's top edge
 * clears POI_EDIT_WINDOW_TOP_MARGIN_PX. No-ops if it's already far enough
 * down, or if it's not open at all (.gm-style-iw-c not found).
 */
function keepPoiEditWindowInView() {
    var bubble = document.querySelector('.gm-style-iw-c');
    if (!bubble) {
        return;
    }
    var top = bubble.getBoundingClientRect().top;
    if (top < POI_EDIT_WINDOW_TOP_MARGIN_PX) {
        map.panBy(0, top - POI_EDIT_WINDOW_TOP_MARGIN_PX);
    }
}


// Zeigt das Sektorlicht an, falls es nicht schon sichtbar ist
function showSectorLight(i) {
    if (typeof(sectorLights[i]) == "undefined") {
        var center = {
            lat: parseFloat(pois[i].latitude),
            lng: parseFloat(pois[i].longitude)
        };
        sectorLights[i] = new SectorLightOverlay(center, pois[i].characteristic, pois[i].sector_characteristic);
        sectorLights[i].setMap(map);
    }
}

// Entfernt das Sektorlicht
function hideSectorLight(i) {
    if (typeof(sectorLights[i]) == "object") {
        sectorLights[i].setMap(null);
        delete sectorLights[i];
    }
}

// Schaltet das Sektor Licht an und aus
function switchSectorLight(i) {
    if (typeof(sectorLights[i]) == "undefined") {
        showSectorLight(i);
    } else {
        hideSectorLight(i);
    }
}
