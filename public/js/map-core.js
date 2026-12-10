/**
 * Map bootstrap, global state, geolocation and top-level map settings.
 *
 * @author Christoph Steindorff
 */

const ICONSET = 'mapicons'; // [google, mapicons]
const METRIC = 'metric';
const NAUTICAL = 'nautical';
// THEME_LIGHT/THEME_DARK live in settings.js, not here - applyStoredTheme()/
// loadSettings() need them and settings.js loads on map-less pages
// (templates/admin-users.php) too, unlike this file.
const WIND_UNIT_BFT = 'bft';
const WIND_UNIT_MS = 'ms';
const WIND_UNIT_KMH = 'kmh';
const WIND_UNIT_KN = 'kn';
const WIND_DIRECTION_TEXT = 'text'; // Wetter-Zeitleiste: Kürzel (WNW) ...
const WIND_DIRECTION_ARROW = 'arrow'; // ... oder Pfeil in Strömungsrichtung
const COORDINATE_FORMAT_DD = 'dd'; // Dezimalgrad, z.B. 54.32330° N
const COORDINATE_FORMAT_MM = 'mm'; // Grad + Dezimalminuten, z.B. 54° 19.398' N
const COORDINATE_FORMAT_DMS = 'dms'; // Grad, Minuten, Sekunden, z.B. 54° 19' 24" N
const SEARCH_GOOGLE_MIN_LENGTH = 3; // avoid firing a billed Autocomplete call for very short, unspecific input

class RouteTool extends MeasureTool {
    setIndex(index) {
        this.index = index;
    }
}

/**
 * MeasureTool locks the map's gestures while a waypoint is being touched/
 * dragged (gestureHandling 'none', scrollwheel off) and unlocks them only
 * when that drag ends - end() does not. If editing ends while such a drag
 * is still open (e.g. a route split from a waypoint long-press, route.js),
 * the map stayed frozen: no panning, zooming or tapping. Called wherever
 * this app ends or restarts MeasureTool. The app's map never sets these
 * options itself, so the defaults are what to go back to.
 */
function unlockMapGestures() {
    if (map) {
        map.setOptions({ gestureHandling: 'auto', scrollwheel: true });
    }
}

/**
 * Shows/hides MeasureTool's own per-segment and cumulative distance labels
 * depending on the current zoom (MEASURETOOL_LABEL_MIN_ZOOM, config.js) -
 * todo.md's "Darstellung der Track-Aufzeichnung". Unlike route.js's
 * showRouteLabels()/ROUTELABEL_ZOOM_VISIBILITY (per-segment, for already-
 * saved routes rendered by our own code), MeasureTool is a vendored
 * third-party tool with no per-segment filtering hook of its own - and its
 * public setOption('showSegmentLength'/'showAccumulativeLength', ...) API
 * turned out unsafe to call once the overlay has already attached: its
 * _redrawOverlay() forces a synchronous draw() before the new overlay's
 * label groups exist yet, throwing "Cannot read properties of undefined
 * (reading 'selectAll')" (reproduced by zooming in during a review after
 * having zoomed out first). Toggling the rendered <text> elements' own CSS
 * display instead sidesteps that vendor bug entirely: RouteTool's own
 * construction (below) never overrides showSegmentLength/
 * showAccumulativeLength away from their default `true`, so the label
 * groups are always created normally through the library's own working
 * lifecycle, and this function only ever hides/shows DOM that already
 * exists rather than asking the library to redraw anything.
 */
function updateMeasureToolLabelVisibility() {
    const shouldShow = map.getZoom() >= MEASURETOOL_LABEL_MIN_ZOOM;
    document.querySelectorAll(
        'svg.measure-tool-svg-overlay .segment-text, svg.measure-tool-svg-overlay .node-text'
    ).forEach((el) => {
        el.style.display = shouldShow ? '' : 'none';
    });
}

// Lights
let light = new LightCharacteristic();

// URL
let ytanUrl = new URL(window.location.href);

// app.php's early inline script has already moved ALL query parameters (tour,
// route, z, lat, lng, and any future one) out of the address bar into
// sessionStorage['ytan_pending_link'] (JSON object) - so a shared link doesn't
// stay in the URL. Read URL parameters ONLY through linkParam(), which looks
// there first and falls back to the URL itself (storage unavailable, script
// didn't run). The stored copy is consumed at the start of initMap() so a
// later reload doesn't replay it (re-entering Tour Mode, re-centering).
let pendingLink = {};
try {
    pendingLink = JSON.parse(sessionStorage.getItem('ytan_pending_link')) || {};
} catch (e) { /* storage unavailable or unparsable - URL values only */ }

function linkParam(name) {
    return (name in pendingLink) ? pendingLink[name] : ytanUrl.searchParams.get(name);
}

// Zoom einstellen
let initialZoom = 8;
let zoomParam = linkParam("z");
if (zoomParam !== null) {
    if (!isNaN(parseInt(zoomParam))) {
        initialZoom = parseInt(zoomParam);
    }
}

// Haben wir ein Center?
let initialLat = parseFloat(linkParam("lat"));
let initialLng = parseFloat(linkParam("lng"));
let initialLatLng = null;
if (!(isNaN(initialLat) || isNaN(initialLng))) {
    initialLatLng = {
        lat: initialLat,
        lng: initialLng
    };
}

// Shared-tour link (tour-admin.js's shareTour()) - handled at the end of
// initMap(), once the map itself is ready to show Tour Mode's badge/route
// filter.
let initialTourId = null;
let tourParam = linkParam("tour");
if (tourParam !== null && !isNaN(parseInt(tourParam))) {
    initialTourId = parseInt(tourParam);
}

// Shared-route link (route.js's shareRoute()) - handled at the end of
// initMap() alongside the tour case above, once the map itself is ready.
let initialRouteId = null;
let routeParam = linkParam("route");
if (routeParam !== null && !isNaN(parseInt(routeParam))) {
    initialRouteId = parseInt(routeParam);
}

let map;
let mapInitialized = false; // set true at the end of initMap() - app.php's /auth/me callback checks this to tell whether it lost the race against Google Maps loading (see initMap()'s user.id !== null branch)
let googleMapsScriptIsInjected = false;
let measureTool;
let infoWindow;
let poiEditWindow;
let routeInfoWindow;
let routeEditWindow;
let contextMenu;
let areaEditWindow;
let areaInfoWindow;
let poiMarker;
let myPositionMarker;
// Whose POIs/routes/areas/tours initMap() loaded (null = the public ones) -
// templates/app.php's /auth/me handler reloads only if that turns out to be
// someone else, instead of fetching ~1.7 MB a second time.
let dataLoadedForUserId = null;
let searchMarker;
let searchInfoWindow;
let googlePredictions = [];
let ownPoiMatches = [];
let searchMode = 'google';
let searchDebounceTimer = null;
let searchSessionToken = null;
let lastQueriedGoogleText = null;
let googleSearchAllowed = true; // kept in sync with login state by updateGoogleSearchAllowed()

let pois = [];
let portagePaths = [];
let markers = [];
let poiClusterMarkers = [];
let wsiMarkers = [];
let routes = [];
let routePaths = [];
let tours = [];
let areas = [];
let areaPolygons = [];
let poiInfoWindows = [];
let sectorLights = []; // Array mit den derzeit sichtbaren Sector Lights
let selectedTour = null; // aktuell ausgwewählte Tour oder null

// route.js's "Add to tour" popup (routeInfoWindow's #addToTourMenu, toggled
// by toggleAddToTourMenu()/routeContextMenuAddToTour()): which routes[]
// index it's for, plus its own search/length-filter state, mirroring
// tour-admin.js's list view (tourAdminAllTours's search/tourAdminLengthFilter).
let addToTourMenuRouteIndex = null;
let addToTourMenuSearchQuery = '';
let addToTourMenuLengthFilter = { min: '', max: '' };
let contextMenuLastLatLng = null; // captured by showRouteContextMenu() so routeContextMenuAddToTour() can reposition routeInfoWindow

let mapClickListener;
let maxZoomService;
/**
 * Manual long-press-to-contextmenu fallback for POI markers/route
 * polylines/area polygons, alongside (not instead of) their existing
 * 'contextmenu' listener. Google Maps' own 'contextmenu' overlay event is
 * documented to also fire from a long-press on touch devices, piggybacking
 * on the browser's native touch-and-hold-generates-a-contextmenu-DOM-event
 * behavior - but that didn't actually happen on a real phone (confirmed).
 *
 * A first attempt drove this off Maps' own translated 'mousedown'/'mouseup'
 * overlay events instead - also confirmed broken on a real phone ("a long
 * click behaves the same as a short one"): Maps apparently doesn't fire its
 * synthetic 'mousedown' for a touch until it has finished classifying the
 * whole gesture (so it doesn't mistake the start of a pan/pinch for a
 * click) - in practice that means 'mousedown' and 'mouseup' both arrive
 * together right as the finger lifts, however long it was actually held,
 * so a timer started on 'mousedown' never gets the time it needs.
 *
 * A second attempt tried binding raw DOM 'touchstart'/'touchend' straight to
 * the overlay via google.maps.event.addDomListener() - that only works for
 * Marker (POIs), which really does wrap a DOM node; Polyline/Polygon
 * (routes/areas) are painted onto a shared canvas/SVG surface with no
 * corresponding per-instance DOM element to listen on.
 *
 * A third attempt measured real elapsed time at the map-container level
 * (map.getDiv()'s own 'touchstart'/'touchend', which DO reflect true
 * physical hold duration) but still relied on the overlay's 'mousedown'
 * MapMouseEvent - whenever it fires - to learn *which* overlay/handler was
 * pressed. Real-device testing then proved 'mousedown' doesn't fire AT ALL
 * for a touch-originated press on at least one real phone/Maps build - a
 * genuine 3+ second hold still left it unset. So none of the three timing
 * strategies above ever had a chance: all of them depend on identifying the
 * target via Maps' 'mousedown', which this device's Maps build simply never
 * sends for touch (confirmed: 'click' still fires normally on release, just
 * not the separate 'mousedown'/'mouseup' pair around it).
 *
 * This version drops that dependency entirely and does its own hit test
 * from the raw touch coordinates (findLongPressTarget()) against every
 * marker/polyline/polygon registered via attachLongPressContextMenu()
 * (longPressCandidates), using an OverlayView purely to get pixel<->LatLng
 * conversion (overlayProjection, set in initMap()). Identification now
 * happens synchronously at 'touchstart', independent of whatever Maps' own
 * gesture recognizer does afterward.
 */
const LONG_PRESS_DURATION_MS = 1000;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;
const LONG_PRESS_HIT_TEST_TOLERANCE_PX = 20; // line width/area edge tolerance for findLongPressTarget()'s polyline/polygon checks
const LONG_PRESS_TOUCH_MARGIN_PX = 14; // extra slack around a marker's actual on-screen icon box, for finger imprecision
const POI_ICON_WIDTH = 32; // public/markers/poi_*_mapicons.png are all this size
const POI_ICON_HEIGHT = 37;
let longPressTouchStartTime = 0;
let longPressTouchStartPos = null;
let longPressCancelled = false; // module-level (not just a closure in initLongPressTouchTracking()) so shouldSuppressClick() can read it too
let longPressPendingOverlay = null; // {handler, event} - set by findLongPressTarget() at 'touchstart'
let longPressCandidates = []; // every {overlay, handler} registered via attachLongPressContextMenu(), for findLongPressTarget()
let longPressFireTimer = null; // setTimeout id armed at 'touchstart', see initLongPressTouchTracking()
let mapTouchCount = 0; // fingers currently on the map, see initLongPressTouchTracking()
let poiClusteringPending = false; // zoom changed mid-touch, re-cluster on the next 'idle' (initMap())
let overlayProjection; // OverlayView set in initMap(), exposes getProjection() for pixel<->LatLng conversion

/**
 * Generic "right-click / long-press on an empty point on the map" context
 * menu - as opposed to poi.js/route.js/area.js's own per-overlay context
 * menus (a click on one of THEIR markers/polylines/polygons is handled
 * entirely separately, before this one ever gets a chance - see
 * findLongPressTarget()'s "nothing hit" fallback below and the map-level
 * 'rightclick' listener in initMap()). Feature files register their own
 * item via registerMapContextMenuItem() (e.g. weather.js's "Weather data
 * for this location") instead of this file needing to know about them -
 * meant to grow over time, per the same "just push into a shared array"
 * extensibility already used for longPressCandidates above.
 */
let mapContextMenuItems = []; // { icon, labelKey, handler(latLng), order, visible(latLng) or null }
let mapContextMenuLatLng = null; // the location the currently-open menu was opened for, read by invokeMapContextMenuItem()

/**
 * The menu's order is fixed by these numbers, not by which file happens to register first (the
 * init calls in initMap() used to decide it): weather data, wind, rain radar, Windy, Windy's radar,
 * eniro.se (only where Eniro has maps), create POI, the etmal reach lines, then the AR view. A new
 * item picks its place here.
 */
const MAP_CONTEXT_MENU_ORDER = { weather: 10, wind: 20, radar: 30, windy: 40, windyRadar: 50, eniro: 55, createPoi: 60, etmal: 65, ar: 70 };

/**
 * visible(latLng) (optional): the item is only shown when it returns true for the clicked point
 * (e.g. eniro.se only inside its coverage) - registered either way, so the order stays fixed.
 */
function registerMapContextMenuItem(iconName, labelKey, handler, order, visible) {
    mapContextMenuItems.push({ icon: iconName, labelKey: labelKey, handler: handler, order: order === undefined ? 1000 : order,
        visible: typeof visible === 'function' ? visible : null });
    // a stable sort (ES2019): items with the same number keep the order they were registered in
    mapContextMenuItems.sort(function (a, b) { return a.order - b.order; });
}

function invokeMapContextMenuItem(index) {
    closeContextMenu();
    if (mapContextMenuItems[index] && mapContextMenuLatLng) {
        mapContextMenuItems[index].handler(mapContextMenuLatLng);
    }
}

function showMapContextMenu(latLng) {
    mapContextMenuLatLng = latLng;

    var content = '';
    for (let i = 0; i < mapContextMenuItems.length; i++) {
        // i stays the index in the whole array: invokeMapContextMenuItem(i) looks it up there
        if (mapContextMenuItems[i].visible && !mapContextMenuItems[i].visible(latLng)) {
            continue;
        }
        content +='<div class="contextMenuItem" data-on-click="invokeMapContextMenuItem(' + i + ');"><i class="material-icons-round">' + mapContextMenuItems[i].icon + '</i>' + t(mapContextMenuItems[i].labelKey) + '</div>';
    }
    // No extra "Cancel" row here - the InfoWindow's own native close button
    // (top-right "x", not something this app draws itself) already closes it.
    if (content === '') {
        return;
    }

    contextMenu.setPosition(latLng);
    contextMenu.setContent(content);
    contextMenu.open(map);
}

/**
 * Registers overlay/handler with findLongPressTarget()'s hit-test registry
 * - that plus the touch handling in initLongPressTouchTracking() is the
 * whole mechanism now. An earlier version also armed a plain
 * mousedown->550ms-timer->mouseup-cancels-it pair here as a "desktop"
 * fallback, on the assumption that a real mouse's mousedown/mouseup aren't
 * synthesized the way touch's are - but Maps can fire a synthetic
 * 'mousedown' for a touch WITHOUT a reliably-following 'mouseup' to cancel
 * it (confirmed: this fired the context menu for plain short taps too, the
 * timer having nothing else to stop it). Real desktop users already have
 * native right-click, handled by the separate, pre-existing 'contextmenu'
 * listener each of poi.js/route.js/area.js keeps on these same overlays -
 * this function's whole purpose is the touch fallback.
 */
function attachLongPressContextMenu(overlay, handler) {
    longPressCandidates.push({ overlay: overlay, handler: handler });
}

/**
 * Removes an overlay attached via attachLongPressContextMenu() above, once
 * it's torn down (route/area redraw or delete) - without this,
 * longPressCandidates only ever grows: findLongPressTarget()'s own
 * overlay.getMap() check silently skips a detached overlay's entry forever
 * instead of erroring, so a leak here doesn't crash anything, it just makes
 * every future touchstart's hit-test loop (findLongPressTarget()) scan more
 * and more dead entries the longer a session runs and the more often routes
 * get redrawn (e.g. route.js's redrawRoutes(), called every time the "Routen
 * glätten" preference is toggled).
 */
function detachLongPressCandidate(overlay) {
    longPressCandidates = longPressCandidates.filter(function (candidate) {
        return candidate.overlay !== overlay;
    });
}

/**
 * Runs a long-press's resolution - either a specific overlay's handler
 * (POI/route/area), or, when findLongPressTarget() hit nothing, the
 * generic map-level context menu (showMapContextMenu() above) at the
 * long-pressed location. Every call site that can trigger a long-press
 * (the touch paths in initLongPressTouchTracking()) calls this instead of
 * invoking a handler directly, purely so there's one place documenting the
 * click-suppression problem below (fireLongPress() itself does nothing
 * beyond that dispatch - shouldSuppressClick() is what actually solves it).
 *
 * @param {{handler: ?function, event: {latLng: google.maps.LatLng}}} pending
 */
function fireLongPress(pending) {
    if (landingExampleRightClick()) { // landing examples tool on (landing-example.js)
        return;
    }
    if (shapeEditorActive) {
        return;
    }
    if (pending.handler) {
        pending.handler(pending.event);
    } else {
        showMapContextMenu(pending.event.latLng);
    }
}

/**
 * poi.js/route.js/area.js's own 'click' listeners (which open the normal
 * info window) call this first and skip opening anything if it returns
 * true. Maps still fires a plain 'click' MapMouseEvent when the finger
 * actually lifts, regardless of how long it was held - confirmed on a real
 * device: a genuinely successful ~2.6s long-press DID open the context
 * menu, but the release's ordinary click then opened the marker's normal
 * info window right on top of it, making the whole thing look like it
 * never worked.
 *
 * A first fix tried a "just fired" flag set inside fireLongPress() - broken
 * by a race: that flag gets set only after our own (deliberately delayed,
 * see resolveLongPress()) resolution runs, but Maps' 'click' for the same
 * release can fire synchronously before that, so the flag wasn't armed yet
 * when the click handler actually checked it. This version sidesteps the
 * race entirely by not depending on our own resolution's timing at all -
 * it recomputes "was the touch that's ending right now held long enough to
 * be a long press" directly from longPressTouchStartTime at the moment the
 * click itself fires, which needs no prior step to have already run.
 */
function shouldSuppressClick() {
    if (shapeEditorActive) { // route/area editor active: other elements stay inert
        return true;
    }
    if (longPressCancelled || !longPressTouchStartTime) {
        return false;
    }
    return (Date.now() - longPressTouchStartTime) >= LONG_PRESS_DURATION_MS;
}

/**
 * True when a 'click' is really the end of a touch gesture (pinch with a
 * second finger, or a finger that moved past LONG_PRESS_MOVE_TOLERANCE_PX)
 * rather than a tap. The Android app's WebView reports a pinch whose finger
 * started on a POI cluster bubble as a gmp-click on that bubble, and its
 * fitBounds() mid-gesture threw the map out to the whole world (only in
 * the app, only where clusters cover the screen). longPressCancelled is
 * reset by the next touchstart, so a later real tap is unaffected; the
 * time bound keeps a stale flag from swallowing a mouse click much later.
 */
function isTouchGestureClick() {
    return longPressCancelled && longPressTouchStartTime > 0
        && (Date.now() - longPressTouchStartTime) < 30000;
}

/**
 * Finds which registered marker/polyline/polygon (if any) is under the
 * given screen coordinates - see the big comment above for why this exists
 * instead of trusting Maps' 'mousedown' MapMouseEvent to say so. Markers
 * are checked first (closest within tolerance wins), then polylines, then
 * polygons - matching visual stacking (a point drawn over a line/area
 * should win). Returns null if nothing is close enough.
 *
 * Markers use a bounding-box test around the icon's actual on-screen
 * rectangle, not a small radius around marker.getPosition()'s pixel -
 * confirmed on a real device that a straightforward tap on a visible POI
 * icon still reported hit=false. Root cause: these icons (32x37, see
 * POI_ICON_WIDTH/HEIGHT) get no explicit `icon.anchor` for most POI types,
 * so Maps defaults to bottom-center - meaning getPosition()'s pixel is at
 * the icon's bottom edge, ~18px below where a user naturally taps its
 * visual center. A 20px radius from that bottom point left barely any
 * margin for real finger imprecision on top of that offset.
 */
/**
 * Whether latLng lies within tolerancePx screen pixels of the polyline, at
 * the current zoom - the distance to each SEGMENT, clamped to its ends.
 *
 * Replaces google.maps.geometry.poly.isLocationOnEdge(), which measured
 * against the segment's line extended past its ends: measured 2026-10-18,
 * a 24 m long, almost exactly north-south segment of a route on the Schlei
 * (54.67 N) "caught" a long tap between Hannover and Kassel (51.75 N, 3
 * degrees further south) at zoom 6, so the context menu of a far-away route
 * opened. The lower the zoom, the larger the tolerance in degrees and the
 * more often it happened.
 *
 * Runs on every touchstart for every route on the map, so a bounding box
 * (cached per path, WeakMap) rules out the far-away ones first.
 */
const polylineBoundsCache = new WeakMap(); // path MVCArray -> {length, south, north, west, east}

function isNearPolyline(latLng, polyline, tolerancePx) {
    const path = polyline.getPath();
    const n = path.getLength();
    if (n === 0) {
        return false;
    }
    const scale = Math.pow(2, map.getZoom()); // world coordinates (256 per world) -> pixels
    let box = polylineBoundsCache.get(path);
    if (!box || box.length !== n) {
        box = { length: n, south: 90, north: -90, west: 180, east: -180 };
        path.forEach((p) => {
            box.south = Math.min(box.south, p.lat());
            box.north = Math.max(box.north, p.lat());
            box.west = Math.min(box.west, p.lng());
            box.east = Math.max(box.east, p.lng());
        });
        polylineBoundsCache.set(path, box);
    }
    const projection = map.getProjection();
    const t = projection.fromLatLngToPoint(latLng);
    const tx = t.x * scale;
    const ty = t.y * scale;
    const sw = projection.fromLatLngToPoint(new google.maps.LatLng(box.south, box.west));
    const ne = projection.fromLatLngToPoint(new google.maps.LatLng(box.north, box.east));
    if (tx < sw.x * scale - tolerancePx || tx > ne.x * scale + tolerancePx ||
        ty < ne.y * scale - tolerancePx || ty > sw.y * scale + tolerancePx) {
        return false;
    }
    const limit = tolerancePx * tolerancePx;
    let prev = projection.fromLatLngToPoint(path.getAt(0));
    let ax = prev.x * scale;
    let ay = prev.y * scale;
    if (n === 1) {
        return (tx - ax) * (tx - ax) + (ty - ay) * (ty - ay) <= limit;
    }
    for (let k = 1; k < n; k++) {
        const b = projection.fromLatLngToPoint(path.getAt(k));
        const bx = b.x * scale;
        const by = b.y * scale;
        const dx = bx - ax;
        const dy = by - ay;
        const len2 = dx * dx + dy * dy;
        const u = len2 > 0 ? Math.max(0, Math.min(1, ((tx - ax) * dx + (ty - ay) * dy) / len2)) : 0;
        const ex = ax + u * dx - tx;
        const ey = ay + u * dy - ty;
        if (ex * ex + ey * ey <= limit) {
            return true;
        }
        ax = bx;
        ay = by;
    }
    return false;
}

function findLongPressTarget(clientX, clientY) {
    if (!overlayProjection || !overlayProjection.getProjection()) {
        return null;
    }
    const projection = overlayProjection.getProjection();
    const rect = map.getDiv().getBoundingClientRect();
    const touchPoint = new google.maps.Point(clientX - rect.left, clientY - rect.top);
    const touchLatLng = projection.fromContainerPixelToLatLng(touchPoint);
    const eventForHandler = { latLng: touchLatLng };

    // An inner waypoint of the route being edited comes first - a long-press
    // there offers to split the route (route.js).
    const splitIndex = routeSplitWaypointAt(clientX, clientY);
    if (splitIndex >= 0) {
        return { handler: function () { showRouteSplitMenu(splitIndex); }, event: eventForHandler };
    }
    // A section of that line: autorouting for it (also opened by route.js's own touch timer).
    const segmentIndex = user.id !== null ? routeSegmentAt(clientX, clientY) : -1;
    if (segmentIndex >= 0) {
        return { handler: function () { showRouteSegmentMenu(segmentIndex, clientX, clientY); }, event: eventForHandler };
    }

    let closestMarker = null;
    let closestMarkerDist = Infinity;

    for (const candidate of longPressCandidates) {
        const overlay = candidate.overlay;
        if (!(overlay instanceof YtanMarker) || !overlay.getMap() || !overlay.getPosition()) {
            continue;
        }
        const anchorPixel = projection.fromLatLngToContainerPixel(overlay.getPosition());
        const icon = overlay.getIcon();
        // Maps' own default anchor when none is set: bottom-center of the icon.
        let anchorX = POI_ICON_WIDTH / 2;
        let anchorY = POI_ICON_HEIGHT;
        if (icon && typeof icon === 'object' && icon.anchor) {
            anchorX = icon.anchor.x;
            anchorY = icon.anchor.y;
        }
        const left = anchorPixel.x - anchorX - LONG_PRESS_TOUCH_MARGIN_PX;
        const right = anchorPixel.x + (POI_ICON_WIDTH - anchorX) + LONG_PRESS_TOUCH_MARGIN_PX;
        const top = anchorPixel.y - anchorY - LONG_PRESS_TOUCH_MARGIN_PX;
        const bottom = anchorPixel.y + (POI_ICON_HEIGHT - anchorY) + LONG_PRESS_TOUCH_MARGIN_PX;
        if (touchPoint.x < left || touchPoint.x > right || touchPoint.y < top || touchPoint.y > bottom) {
            continue;
        }
        const centerX = (left + right) / 2;
        const centerY = (top + bottom) / 2;
        const dist = Math.hypot(centerX - touchPoint.x, centerY - touchPoint.y);
        if (dist < closestMarkerDist) {
            closestMarkerDist = dist;
            closestMarker = candidate;
        }
    }
    if (closestMarker) {
        return { handler: closestMarker.handler, event: eventForHandler };
    }

    for (const candidate of longPressCandidates) {
        const overlay = candidate.overlay;
        if (overlay instanceof google.maps.Polyline && overlay.getMap() &&
            isNearPolyline(touchLatLng, overlay, LONG_PRESS_HIT_TEST_TOLERANCE_PX)) {
            return { handler: candidate.handler, event: eventForHandler };
        }
    }

    for (const candidate of longPressCandidates) {
        const overlay = candidate.overlay;
        if (overlay instanceof google.maps.Polygon && overlay.getMap() &&
            google.maps.geometry.poly.containsLocation(touchLatLng, overlay)) {
            return { handler: candidate.handler, event: eventForHandler };
        }
    }

    // Nothing registered (POI/route/area) is under this point - still
    // return the computed location, with a null handler, so callers can
    // fall back to the generic map-level context menu (showMapContextMenu())
    // instead of just discarding the long-press. Only the "no projection
    // available yet" case above returns a bare null - that one genuinely
    // has no location to offer.
    return { handler: null, event: eventForHandler };
}

/**
 * One-time setup (called from initMap()) for the touch-timing half of
 * attachLongPressContextMenu() above - see that function's comment.
 *
 * A real device apparently doesn't get this far via 'touchend' at all
 * (confirmed: still didn't work there even though this exact mechanism
 * tested correctly under CDP touch emulation) - Chrome's own built-in
 * long-press gesture detector likely intercepts a genuinely-held touch at
 * around the same ~500ms mark and hands it off to native context-menu
 * handling, which cancels the in-progress touch sequence (a 'touchcancel'
 * instead of a 'touchend' reaching the page) and/or dispatches a native DOM
 * 'contextmenu' event - something CDP's synthetic touch injection doesn't
 * reproduce, which is why the emulated test didn't catch this. Two more
 * paths are added below, independent of one another and of 'touchend', so
 * whichever one the real device actually takes still ends up resolving the
 * long-press.
 *
 * The primary path is now a plain setTimeout armed at 'touchstart'
 * (longPressFireTimer) that fires the long-press itself, LONG_PRESS_DURATION_MS
 * after the finger goes down, while it's still held - not on release. The
 * user-visible requirement is that the context menu opens automatically once
 * held long enough, without first having to lift the finger (previously it
 * only ever resolved on 'touchend'/'touchcancel'/the native 'contextmenu'
 * event, all of which need the touch to actually end first). The
 * 'touchend'/'touchcancel'/'contextmenu' paths below stay as fallbacks for
 * whichever fires the long-press before the timer gets there (e.g. the
 * native gesture above) - each nulls longPressPendingOverlay once resolved,
 * so a later path finding it already null is a no-op, never a double-fire.
 */
function initLongPressTouchTracking() {
    const mapDiv = map.getDiv();

    // A second finger touching down mid-gesture (pinch-zoom) also fires its
    // own 'touchstart' on the same element, and lifting fingers one at a
    // time also fires 'touchend'/'touchcancel' per finger, each time with
    // however many touches remain - naively resetting/resolving on every
    // such event let an earlier pinch/pan (while finding a POI to test on)
    // leave a stale longPressTouchStartTime that a later, unrelated touchend
    // then measured against, producing wildly-too-long durations (confirmed:
    // a real test reported duration=4711 for what was actually a ~1s press).
    // longPressCancelled (module-level, see top of file - also read by
    // shouldSuppressClick()) tracks "this is no longer a plain single-finger
    // touch, ignore it" for the whole gesture.

    // Fires the long-press right now, while the finger may still be down -
    // called both by the touchstart-armed timer (the normal case) and by the
    // touchend/touchcancel/contextmenu fallback paths below.
    function resolvePendingLongPress() {
        if (longPressCancelled || !longPressPendingOverlay) {
            return;
        }
        clearLongPressTimer();
        const pending = longPressPendingOverlay;
        longPressPendingOverlay = null;
        fireLongPress(pending);
    }

    function clearLongPressTimer() {
        if (longPressFireTimer !== null) {
            clearTimeout(longPressFireTimer);
            longPressFireTimer = null;
        }
    }

    // Capture phase on the document: these still arrive when the touched
    // element has been removed meanwhile (they would not bubble from it).
    document.addEventListener('touchstart', function (domEvent) {
        mapTouchCount = mapDiv.contains(domEvent.target) ? domEvent.touches.length : 0;
    }, { capture: true, passive: true });
    ['touchend', 'touchcancel'].forEach(function (type) {
        document.addEventListener(type, function (domEvent) {
            mapTouchCount = domEvent.touches.length;
        }, { capture: true, passive: true });
    });

    mapDiv.addEventListener('touchstart', function (domEvent) {
        clearLongPressTimer();
        if (domEvent.touches.length !== 1) {
            // a 2nd+ finger joined an already-tracked touch - no longer a
            // candidate long press
            longPressCancelled = true;
            return;
        }
        const touch = domEvent.touches[0];
        longPressTouchStartTime = Date.now();
        longPressTouchStartPos = { x: touch.clientX, y: touch.clientY };
        longPressCancelled = false;
        // Don't wait for Maps' 'mousedown' MapMouseEvent - confirmed it may
        // never fire for a touch at all (see the big comment above). Hit-test
        // right now, synchronously, from the real touch coordinates instead.
        longPressPendingOverlay = findLongPressTarget(touch.clientX, touch.clientY);
        // Fire the long-press itself once held long enough - don't wait for
        // the finger to lift (see the function-level comment above).
        longPressFireTimer = setTimeout(resolvePendingLongPress, LONG_PRESS_DURATION_MS);
    }, { passive: true });

    mapDiv.addEventListener('touchmove', function (domEvent) {
        if (longPressCancelled || !longPressTouchStartPos) {
            return;
        }
        if (domEvent.touches.length !== 1) {
            longPressCancelled = true;
            clearLongPressTimer();
            return;
        }
        const touch = domEvent.touches[0];
        if (Math.abs(touch.clientX - longPressTouchStartPos.x) > LONG_PRESS_MOVE_TOLERANCE_PX ||
            Math.abs(touch.clientY - longPressTouchStartPos.y) > LONG_PRESS_MOVE_TOLERANCE_PX) {
            longPressCancelled = true;
            clearLongPressTimer();
        }
    }, { passive: true });

    function resolveLongPress(source, domEvent) {
        if (domEvent.touches.length !== 0) {
            // another finger is still down - not the real end of this touch yet
            return;
        }
        // The finger lifted before the touchstart-armed timer got there (a
        // press held just under LONG_PRESS_DURATION_MS, or a plain tap) -
        // cancel the pending timer so it can't fire late after release, and
        // fall back to the release-time duration check for whatever
        // shouldn't have fired but the timer hadn't caught yet.
        clearLongPressTimer();
        const duration = Date.now() - longPressTouchStartTime;

        // Small grace delay before the check, mostly harmless now that
        // identification happens synchronously at 'touchstart' rather than
        // waiting on Maps.
        setTimeout(function () {
            if (longPressCancelled || duration < LONG_PRESS_DURATION_MS || !longPressPendingOverlay) {
                return;
            }
            resolvePendingLongPress();
        }, 50);
    }

    mapDiv.addEventListener('touchend', function (domEvent) { resolveLongPress('touchend', domEvent); }, { passive: true });
    mapDiv.addEventListener('touchcancel', function (domEvent) { resolveLongPress('touchcancel', domEvent); }, { passive: true });

    // Second, independent path: the real native long-press-to-contextmenu
    // gesture (see comment above) - if it does fire, use it directly rather
    // than the (confirmed unreliable on a real device) per-overlay
    // 'contextmenu' MapMouseEvent translation. Capture phase so this runs
    // before Maps' own handling might stop the event.
    document.addEventListener('contextmenu', function (domEvent) {
        const heldFor = Date.now() - longPressTouchStartTime;
        // Don't just trust that the browser only fires this after its own
        // ~500ms long-press threshold - confirmed unreliable under test
        // tooling (CDP fired it for a plain 150ms tap); require our own
        // duration check too, same as the touchend/touchcancel path.
        if (!mapDiv.contains(domEvent.target) || !longPressPendingOverlay ||
            longPressCancelled || heldFor < LONG_PRESS_DURATION_MS) {
            return;
        }
        domEvent.preventDefault();
        resolvePendingLongPress();
    }, true);
}

var settings = { // muss wegen JSON.stringify() ein Objekt sein
    detail0: true, // POI
    detail1: true, // Camps
    detail2: true, // Landing sites
    detail3: true, // Drinking water
    detail4: true, // Toilets
    detail5: true, // Historic Sites
    detail6: true, // Danger Zones
    detail7: true, // Natural Sights
    detail8: true, // Shopping
    detail9: true, // Portages
    detail10: true, // Shelter
    detail11: true, // Campsite (commercial)
    detail12: true, // Medical Care
    detail13: true, // Clubs / Institutions
    detail14: true, // Lights (Lighthouses, Sea Marks)
    detail15: true, // Parking
    detail16: true, // Fishing
    detailroutes: true, // Routes
    detailareas: true,  // Areas
    detailwsi: false,  // Wind Shelter Indicators
    detailradar: false, // Rain radar overlay (radar.js)
    detailwind: false, // Wind layer: particles + colour fill (wind.js)
    windGusts: false, // wind.js: colour the fill by gusts instead of the mean wind (when the data has gusts)
    windFillOpacity: 40, // percent, wind.js: opacity of the wind layer's colour fill (Preferences)
    arRadius: null, // m, ar-view.js: own AR radius (Preferences / AR view), null = the admin's default (window.YTAN_AR)
    arMaxPois: null, // ar-view.js: own number of POIs in the AR picture, null = the admin's default
    arRouteRange: null, // m, ar-view.js: how far ahead the AR route mode draws the route, null = the admin's default
    arRouteId: null, // ar-view.js: the route of the AR route mode (route context menu), null = none
    trackDistanceFilter: 'battery', // GPS track recording (native shell only, track-recorder.js)
    maptype: "hybrid",
    center: null,
    zoom: null,
    unit: METRIC,
    theme: THEME_LIGHT,
    windUnit: WIND_UNIT_KMH,
    windDirectionDisplay: WIND_DIRECTION_ARROW,
    coordinateFormat: COORDINATE_FORMAT_DD,
    smoothRoutes: true, // Routen mit abgerundeten statt eckigen Segmenten darstellen (Bearbeitungsmodus bleibt immer exakt)
    routeLabelFontSize: 12 // px, todo.md "Font size for distance information" - route.js's showRouteLabels() reads this instead of a hardcoded constant; admin-configurable min/max via window.YTAN_ROUTE_LABEL_FONT_SIZE_RANGE
};

let language = window.navigator.userLanguage || window.navigator.language;

const geolocationOptions = {
    enableHighAccuracy: true,
    timeout: 5000,
    maximumAge: 0
};


/**
 * Load Google Maps dynamically
 * @param {string} APIKey Your Google Maps API keys
 */
function loadGoogleMaps(APIKey) {
    injectGoogleMapsApiScript({
        key: APIKey,
        callback: 'initMap',
        libraries: 'geometry,places,marker',
        v: 'weekly',
        loading: 'async'
    });

    document.getElementById("gdpr").style.display = "none";
    document.getElementById("map").style.display = "block";
    showToolbar();
    document.getElementById("sidemenu-toggle").style.display = "flex";
    document.getElementById("mapSearchWrapper").style.display = "block";
    document.getElementById("gotomylocation").style.display = "block";

    setCookie("gdpr_accepted", "yes", 365);
}

const injectGoogleMapsApiScript = (options = {}) => {
    if (googleMapsScriptIsInjected) {
        throw new Error('Google Maps Api is already loaded.');
    }

    const optionsQuery = Object.keys(options)
        .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(options[k])}`)
        .join('&');

    const url = `https://maps.googleapis.com/maps/api/js?${optionsQuery}`;

    const script = document.createElement('script');
    script.setAttribute('src', url);
    script.async = true;
    document.head.appendChild(script);

    googleMapsScriptIsInjected = true;
};

function injectAdditionalScripts() {
    if (!googleMapsScriptIsInjected) {
        throw new Error('Google Maps Api is not already loaded.');
    }

    for (const scriptPath of injectScripts) {
        var script = document.createElement("script");
        // Versioned like every other script (immutable browser cache, matches
        // the service worker's precache URL): an unversioned URL only got the
        // 1-day cache, so phones kept an outdated sectorlight-overlay.js
        // (still using the removed MarkerWithLabel) and "Show sector light"
        // silently did nothing.
        const injectVersion = (window.YTAN_INJECT_VERSIONS || {})[scriptPath.replace(/^\./, '')];
        script.setAttribute('src', injectVersion ? scriptPath + '?v=' + injectVersion : scriptPath);
        document.head.appendChild(script);
        log(scriptPath + ' injected', LOG_DEBUG);
    }
}

function initMap() {
    infoWindow = new google.maps.InfoWindow();
    // maxWidth: every field in this form sizes itself with a CSS percentage
    // (width: calc(100% - 6px) etc.), never an absolute pixel value - none
    // of them alone can anchor the bubble to a sane width, they only ever
    // constrain themselves relative to whatever width Maps already decided
    // on. Normally that's harmless (Maps' own natural-width measurement
    // settles on something reasonable), but any single unconstrained text
    // node that doesn't wrap (e.g. poi.js's WSI instructions paragraph -
    // "0 = exposed, 1 = partially sheltered, ..." - a whole sentence with no
    // width of its own) can report its full, un-wrapped line width as its
    // preferred size, and once anything reports itself that wide, Maps
    // sizes the ENTIRE bubble - every other field included - to match. This
    // caps the bubble itself, which is what actually forces that kind of
    // content to wrap instead of stretching the whole form.
    poiEditWindow = new google.maps.InfoWindow({ maxWidth: 280 });
    // same cap for the route and area forms (they were much wider than the POI form without it)
    routeEditWindow = new google.maps.InfoWindow({ maxWidth: 280 });
    areaEditWindow = new google.maps.InfoWindow({ maxWidth: 280 });
    routeInfoWindow = new google.maps.InfoWindow();
    contextMenu = new google.maps.InfoWindow();
    areaInfoWindow = new google.maps.InfoWindow();

    maxZoomService = new google.maps.MaxZoomService();

    loadSettings();

    updateGoogleSearchAllowed();

    // user.id is only ever set once an async GET /auth/me round trip
    // resolves (templates/app.php's inline bootstrap) - on a cold start
    // it's always still null at this point, online or offline. Normally
    // that's fine (app.php's own recovery path re-loads everything once
    // /auth/me actually wins the race), but offline that request can never
    // resolve at all - without this fallback, a genuinely logged-in user
    // would always fall into the anonymous branch below on an offline cold
    // start and only ever see cached PUBLIC data, never their own. This
    // reads the same JWT the request would have used, without waiting for
    // (or needing) the server's own confirmation of it - only to pick the
    // right offline-cache entry (offline-cache.js), not to authorize
    // anything. enablePoiButton() stays gated on the real, server-confirmed
    // user.id (see app.php's recovery path) - Phase 1 is read-only, offline
    // create/edit/delete doesn't exist yet, so the create-POI button
    // shouldn't imply it does just because a stored token looks valid.
    // Landing on a "?tour=" link: mark Tour Mode active BEFORE the route
    // load below, so the loaders fetch just the tour's routes straight away
    // instead of all routes first and the tour's only after the tour fetch
    // further down (see activateTourMode()).
    try { sessionStorage.removeItem('ytan_pending_link'); } catch (e) { /* ignore */ }
    if (initialTourId !== null) {
        activeTourModeId = initialTourId;
    }
    var effectiveUserId = (user.id !== null) ? user.id : Ytan.getStoredUserId();
    dataLoadedForUserId = effectiveUserId;
    if (effectiveUserId !== null) {
        getPoisByUserId(effectiveUserId);
        getRoutesByUserId(effectiveUserId);
        getAreasByUserId(effectiveUserId);
        getToursByUserId(effectiveUserId);
        if (user.id !== null) {
            enablePoiButton();
        }
    } else {
        getPublicPois();
        getPublicRoutes();
        getPublicAreas();
        getPublicTours();
    }

    // Silently refreshes all four collections once connectivity returns -
    // same 'online'-event trigger track-recorder.js already uses for its
    // own pending-upload queue. Simpler than tracking exactly which
    // collection(s) fell back to cache: a redundant re-fetch of an
    // already-fresh collection is harmless, and this reuses the exact same
    // branch this function just ran instead of a second, parallel version
    // of it.
    window.addEventListener('online', function () {
        var onlineEffectiveUserId = (user.id !== null) ? user.id : Ytan.getStoredUserId();
        if (onlineEffectiveUserId !== null) {
            getPoisByUserId(onlineEffectiveUserId);
            getRoutesByUserId(onlineEffectiveUserId);
            getAreasByUserId(onlineEffectiveUserId);
            getToursByUserId(onlineEffectiveUserId);
        } else {
            getPublicPois();
            getPublicRoutes();
            getPublicAreas();
            getPublicTours();
        }
    });

    mapInitialized = true;

    map = new google.maps.Map(document.getElementById("map"), {
        zoom: initialZoom,
        mapTypeId: settings.maptype,
        zoomControl: false,
        cameraControl: false,
        mapTypeControl: false,
        scaleControl: false,
        streetViewControl: true,
        rotateControl: false,
        fullscreenControl: false,
        clickableIcons: true,
        mapTypeControlOptions: {
            style: google.maps.MapTypeControlStyle.DROPDOWN_MENU,
            position: google.maps.ControlPosition.TOP_LEFT,
            mapTypeIds: ["hybrid", "terrain", "satellite"],
        },
        // Required by AdvancedMarkerElement (marker.js's YtanMarker). From
        // .env's MAPS_ID (templates/app.php); without one, Google's test ID
        // DEMO_MAP_ID (https://developers.google.com/maps/documentation/get-map-id?hl=de).
        mapId: window.YTAN_MAPS_ID || "DEMO_MAP_ID",
    });

    // A pending long-press (attachLongPressContextMenu() above) should not
    // fire if the user is actually panning the map, not holding still on
    // the marker/route/area it started on.
    google.maps.event.addListener(map, 'dragstart', function () {
        longPressPendingOverlay = null;
        longPressCancelled = true;
    });

    // A plain, invisible OverlayView whose only purpose is to expose
    // getProjection() once Maps has attached it - findLongPressTarget()
    // uses it to convert between screen pixels and LatLng.
    overlayProjection = new google.maps.OverlayView();
    overlayProjection.draw = function () {};
    overlayProjection.setMap(map);

    initLongPressTouchTracking();

    searchInfoWindow = new google.maps.InfoWindow({
        pixelOffset: new google.maps.Size(16, 16) // nudge the remove-X to the marker's upper right instead of straight above it
    });
    searchInfoWindow.addListener('closeclick', clearSearchMarker);

    const searchInput = document.getElementById('mapSearchInput');
    searchInput.addEventListener('input', handleSearchInput);
    searchInput.addEventListener('focus', handleSearchInput);
    searchInput.addEventListener('blur', () => setTimeout(hideSearchDropdown, 150));

    // Clicking a mode tab moves focus away from the input, which would
    // otherwise queue the blur handler's hideSearchDropdown() and wipe out
    // the tab switch a moment later. preventDefault on mousedown stops the
    // input from ever blurring for this click, same as the list items.
    document.querySelectorAll('#mapSearchModeToggle .map-search-mode-btn').forEach((btn) => {
        btn.addEventListener('mousedown', (event) => event.preventDefault());
    });

    injectAdditionalScripts();

    measureTool = new RouteTool(map, {
        contextMenu: false,
        unit: MeasureTool.UnitTypeId.METRIC,
        index: null
    });
    // MeasureTool's label <g> groups (.segment-text/.node-text) aren't in
    // the DOM synchronously after start() - they're created when its
    // overlay's draw() lifecycle callback first runs, which Maps schedules
    // asynchronously. 'measure_change' is dispatched unconditionally on
    // that very first draw (gmaps-measuretool.umd.js only skips it once
    // _lastMeasure is already set to an unchanged result), and again on
    // every later geometry edit - a reliable hook for (re)applying our
    // zoom-based visibility right as soon as there's something to apply it
    // to, without needing a call at every measureTool.start() call site.
    // MeasureTool keeps only ONE listener per event (gmaps-measuretool's
    // addListener() is a Map.set()) - a second addListener() call silently
    // replaced the first, so all reactions go through this one function.
    measureTool.addListener('measure_change', function () {
        updateMeasureToolLabelVisibility();
        updateSecondToolbarLength();
        restoreLineAfterSplitLongPress(); // route.js
        autorouteLiveOnChange(); // route.js
        routeSelOnMeasureChange(); // route-selection.js
    });
    initRouteSplitting(); // route.js - needs measureTool
    routeSelInit(); // route-selection.js - needs measureTool
    initEditorKeys(); // ui.js - ESC cancels the route/area editor and placing a POI

    if (zoomParam == null) {
        if (Number.isInteger(settings['zoom'])) {
            map.setZoom(settings['zoom']);
        }
    } else {
        map.setZoom(initialZoom);
    }

    if (initialLatLng == null) {
        if (settings['center'] !== null) {
            map.setCenter(settings['center']);
        } else {
            fitToPoiBounds();
        }
    } else {
        map.setCenter(initialLatLng);
    }

    google.maps.event.addListener(map.getStreetView(), 'visible_changed', function(){
        if(this.getVisible() == true) {
            hideMenu();
            hideEditToolbar();
        } else {
            unhideMenu();
            unhideEditToolbar();
        }
    });

    // Saved once the map comes to rest, not on 'center_changed': that fires on
    // every frame of a pan, and saveSettings() reads ~45 form fields and
    // rewrites the settings cookie each time.
    map.addListener('idle', () => {
        saveSettings();
    });

    // POI markers and cluster bubbles are only shown (and built) around the
    // visible area (applyPoiTypeVisibility()/showPoiClusters(), poi.js) -
    // refresh after every pan/zoom.
    map.addListener('idle', () => {
        if (typeof pois === 'undefined' || !pois.length) {
            poiClusteringPending = false;
            return;
        }
        if (poiClusteringPending || map.getZoom() < POI_CLUSTER_ZOOM_THRESHOLD) {
            poiClusteringPending = false;
            updatePoiClustering();
        } else {
            applyPoiTypeVisibility();
        }
    });

    map.addListener('zoom_changed', () => {
        log('zoom changed: ' + map.getZoom(), LOG_DEBUG);
        saveSettings();
        renewVisibleRouteLabels();
        // Not while fingers are on the map: rebuilding replaces every cluster
        // bubble (and hides/shows POI markers), and a touch that started on
        // one of them keeps that now detached element as its target - its
        // touchend never bubbles to the map, so Maps keeps the finger "down"
        // and the next pinch measured against the stale position zoomed out
        // to the whole world (phone, areas full of clusters). Done on the
        // next 'idle' instead, which Maps fires after the gesture.
        if (mapTouchCount > 0) {
            poiClusteringPending = true;
        } else {
            updatePoiClustering();
        }
        updateMeasureToolLabelVisibility();
    });

    // Desktop equivalent of findLongPressTarget()'s touch fallback below -
    // Maps only fires 'rightclick' on the map itself when the click isn't
    // on a marker/polyline/polygon (those have their own 'rightclick'/
    // 'contextmenu' listeners, wired up separately by poi.js/route.js/
    // area.js), so this needs no hit-testing of its own.
    map.addListener('rightclick', (event) => {
        if (landingExampleRightClick()) { // landing examples tool on (landing-example.js)
            return;
        }
        if (shapeEditorActive) {
            return;
        }
        showMapContextMenu(event.latLng);
    });

    // Closes the whole drawer on any click/tap inside the map area, whichever
    // nav-screen it's currently drilled into (todo.md "Schließen des Menüs
    // durch Klick auf Karte"). A native listener on the container div rather
    // than map.addListener('click', ...) - Maps' own 'click' event doesn't
    // fire for clicks on markers/polylines/polygons (those have their own
    // separate 'click' listeners in poi.js/route.js/area.js), while a plain
    // DOM click on #map bubbles up from all of them, so this catches every
    // click inside the map area the same way regardless of what was hit.
    document.getElementById("map").addEventListener('click', () => {
        const sidemenu = document.getElementById("sidemenu");
        if (sidemenu && sidemenu.style.marginLeft.charAt(0) === "0") {
            closeMenu();
        }
    });

    map.setClickableIcons(true);

    // Declared here (inside initMap(), not at map-core.js's top level) since
    // its "extends google.maps.OverlayView" clause evaluates google.maps
    // immediately, at class-definition time, not lazily on first use - a
    // top-level class declaration would throw "google is not defined" the
    // moment map-core.js itself loads in <head>, long before the Maps API
    // script has been injected (loadGoogleMaps(), only after GDPR consent).
    // The existing SectorLightOverlay/DashedLineOverlay classes sidestep the
    // same issue by living in their own lib files added to config.js's
    // injectScripts, only injected post-Maps-load; inlining this tiny class
    // here instead avoids a whole extra file for ~50 lines used in one spot.
    //
    // Replaces the old static-icon google.maps.Marker for the "my location"
    // pin (todo.md "Pan to geo location") - a plain Marker can only show a
    // bitmap icon, but the requested pulse effect needs a real DOM element
    // to run a CSS animation on. Mirrors just enough of Marker's own API
    // (setPosition()/setVisible()) that panToGeolocation() didn't need to
    // change. The div is drawn into Maps' own overlayMouseTarget pane - the
    // pane the official custom-overlay example uses - so it still receives
    // click events like a normal marker.
    class PulsingPositionMarker extends google.maps.OverlayView {
        constructor() {
            super();
            this.position = null;
            this.visible = false;
            this.div = null;
        }

        onAdd() {
            const div = document.createElement('div');
            div.className = 'pulse-container';
            div.innerHTML = '<div class="pulse-wave"></div><div class="pulse-core"></div>';
            div.style.display = 'none';
            div.addEventListener('click', () => this.showInfo());
            this.div = div;
            this.getPanes().overlayMouseTarget.appendChild(div);
        }

        draw() {
            if (!this.div || !this.position) {
                return;
            }
            const point = this.getProjection().fromLatLngToDivPixel(this.position);
            if (!point) {
                return;
            }
            // Centers the 20x20 .pulse-container on the point.
            this.div.style.left = (point.x - 10) + 'px';
            this.div.style.top = (point.y - 10) + 'px';
            this.div.style.display = this.visible ? 'block' : 'none';
        }

        onRemove() {
            if (this.div) {
                this.div.remove();
                this.div = null;
            }
        }

        setPosition(pos) {
            this.position = new google.maps.LatLng(pos.lat, pos.lng);
            this.draw();
        }

        setVisible(visible) {
            this.visible = visible;
            this.draw();
        }

        /**
         * Click handler for the pulsing marker (todo.md: "a pop-up should
         * appear showing the coordinates ... and the option to remove the
         * pulsating marker"). Reuses the shared global infoWindow and the
         * same .infoWindowElement/.infoWindowBottom/.button markup
         * POI/Route/Area edit popups already use, rather than introducing a
         * fourth popup style. The "Weather forecast" button calls the same
         * openWeatherTimelineForLocation() (weather.js) the map's own
         * right-click context menu item ("Weather data for this location")
         * already uses - it takes a plain google.maps.LatLng, which
         * this.position already is, so no conversion is needed. The "Copy
         * coordinates" button (todo.md "Copy coordinates") reuses the same
         * copyTextToClipboard() + showToast() pattern shareMap()/
         * route.js's shareRoute()/tour-admin.js's shareTour() already use
         * for their own clipboard-copy fallback, rather than a fifth way of
         * doing the same thing - copies the exact string already shown
         * above it, in whatever coordinate format (DD/MM/DMS) the user has
         * chosen.
         */
        showInfo() {
            if (!this.position) {
                return;
            }
            const coords = formatCoordinates(this.position.lat(), this.position.lng());
            const content = '<div class="infoWindowElement">' +
                '<div>' + t('map.my_location.coordinates') + '</div>' +
                '<div class="my-location-coords-row">' +
                '<h3>' + coords + '</h3>' +
                // Icon-only, not a labeled .button like Weather/Remove
                // below - placed directly after the coordinates themselves
                // (todo.md "Der Button sollte HINTER den Koordinaten
                // positioniert sein"), not in the action row. content_copy
                // is Material Icons Round's own "copy" glyph (already used
                // for the same action in tour-admin.js's tour-copy row) -
                // kept on that vendored icon font rather than pulling in
                // Bootstrap Icons (only loaded for the AdminLTE /admin/*
                // pages, never the map SPA) for a glyph the app already has.
                '<button type="button" class="my-location-copy-btn" data-on-click="myPositionCopyCoordinates();" aria-label="' + t('map.my_location.copy_coordinates') + '" title="' + t('map.my_location.copy_coordinates') + '"><i class="material-icons-round">content_copy</i></button>' +
                '</div>' +
                '<div class="infoWindowBottom">' +
                '<button class="button" data-on-click="myPositionShowWeather();">' + t('map.my_location.weather_forecast') + '</button>&nbsp;' +
                '<button class="button" data-on-click="myPositionRemove();">' + t('common.remove') + '</button>' +
                '</div>' +
                '</div>';
            infoWindow.setPosition(this.position);
            infoWindow.setContent(content);
            infoWindow.open(map);
        }

        /**
         * "Copy coordinates" button's click handler (todo.md). A method
         * here (called via myPositionCopyCoordinates() from the button's
         * data-on-click above) rather than inlining the already-formatted
         * coords string straight into that attribute - formatCoordinates()
         * can return a "°" character, and the attribute itself is
         * double-quoted, so a second, differently-quoted string built into
         * it (e.g. via JSON.stringify()) risks colliding with that
         * delimiter; recomputing from this.position here instead sidesteps
         * the whole quoting problem.
         */
        copyCoordinates() {
            if (!this.position) {
                return;
            }
            copyTextToClipboard(formatCoordinates(this.position.lat(), this.position.lng()));
            showToast(t('map.my_location.coordinates_copied'), 'success');
        }
    }

    myPositionMarker = new PulsingPositionMarker();
    myPositionMarker.setMap(map);
    myPositionMarker.setVisible(false);

    // positionGotoMyLocationButton() needs Maps' own Street View pegman
    // control (".gm-svpc") to actually exist in the DOM first - 'idle' (not
    // 'tilesloaded') is the first event that's reliably true for controls
    // too. Also re-run on resize (control margins are viewport-dependent on
    // mobile) and whenever editMode() re-enables streetViewControl (that
    // removes+recreates the pegman element, so an earlier measurement is
    // stale by then).
    google.maps.event.addListenerOnce(map, 'idle', positionGotoMyLocationButton);
    window.addEventListener('resize', positionGotoMyLocationButton);

    initWeatherWidget(); // weather.js - registers its "Weather data for this location" map context menu item
    initPoiMapContextMenu(); // poi.js - registers its "Create POI" map context menu item
    initEtmal(); // etmal.js - registers its "Etmal reach" map context menu item
    initRadar(); // radar.js - context menu item, offline handling, re-enables the layer if it was on
    initWind(); // wind.js - the same for the wind layer
    if (typeof initTrackRecorder === 'function') {
        initTrackRecorder(); // track-recorder.js - no-op outside the native Capacitor shell
    }
    initOfflineSync(); // offline-sync.js - unlike track-recorder.js, not native-only
    initLiveSync(); // live-sync.js - changes made elsewhere appear without a reload

    // Landing here from a shareTour() link (tour-admin.js) - fetch the tour
    // directly by id rather than waiting on tours[] (still loading async
    // above, and wouldn't contain another user's private... well, public
    // tour anyway unless it's already in scope=public). A 404 means the
    // tour was deleted (or made private) since the link was shared.
    if (initialTourId !== null) {
        Ytan.get('/tours/' + initialTourId).then(answer => {
            activateTourMode(answer.data.id, answer.data.name, true);
        }).catch(err => {
            log('shared tour link - tour ' + initialTourId + ' could not be loaded', LOG_WARN, err);
            // The initial route load above was already redirected to the tour
            // - give up on Tour Mode and show the normal routes instead.
            exitTourMode();
            showToast(t('tour_admin.share_link_tour_not_found'), 'error');
        });
    }

    // Landing here from a shareRoute() link (route.js) - fetch the route
    // directly by id (same reasoning as the tour case above: routes[] is
    // still loading async via getPublicRoutes()/getRoutesByUserId() at this
    // point) and zoom/pan the map to fit it. A 404 means the route was
    // deleted (or made private) since the link was shared.
    if (initialRouteId !== null) {
        Ytan.get('/routes/' + initialRouteId).then(answer => {
            fitMapToRoutePoints(JSON.parse(answer.data.points));
        }).catch(err => {
            log('shared route link - route ' + initialRouteId + ' could not be loaded', LOG_WARN, err);
            showToast(t('route.context.share_link_route_not_found'), 'error');
        });
    }
}

/*
 * Buttons of the "my location" InfoWindow (PulsingPositionMarker.showInfo()).
 * Top-level functions because csp-events.js only calls global functions -
 * myPositionMarker/infoWindow are `let`s, not window properties.
 */
function myPositionCopyCoordinates() {
    myPositionMarker.copyCoordinates();
}

function myPositionShowWeather() {
    infoWindow.close();
    openWeatherTimelineForLocation(myPositionMarker.position);
}

function myPositionRemove() {
    myPositionMarker.setVisible(false);
    infoWindow.close();
}

function panToGeolocation() {
    if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
            (position) => {
                const pos = {
                    lat: position.coords.latitude,
                    lng: position.coords.longitude,
                };

                myPositionMarker.setPosition(pos);
                myPositionMarker.setVisible(true);

                map.setCenter(pos);
            },
            () => {
                handleLocationError(true, infoWindow, map.getCenter());
            },
            geolocationOptions
        );
    } else {
        handleLocationError(false, infoWindow, map.getCenter());
    }
}

function handleLocationError(browserHasGeolocation, infoWindow, pos) {
    infoWindow.setPosition(pos);
    infoWindow.setContent(
      browserHasGeolocation
        ? "Error: The Geolocation service failed."
        : "Error: Your browser doesn't support geolocation."
    );
    infoWindow.open(map);
}

/**
 * Aligns #gotomylocation directly above Maps' own Street View pegman
 * control (todo.md "Pan to geo location") by reading the pegman's actual
 * rendered position (".gm-svpc", Maps' internal class name for it) instead
 * of a hardcoded pixel guess that would drift if Maps ever changes that
 * control's size/margins - the same live-getBoundingClientRect() approach
 * showSecondToolbar() (ui.js) already uses for #secondToolbar. A no-op if
 * either element isn't there yet (pegman not rendered, or button not yet
 * shown pre-GDPR-consent).
 */
function positionGotoMyLocationButton() {
    const btn = document.getElementById('gotomylocation');
    const pegman = document.querySelector('.gm-svpc');
    if (!btn || !pegman) {
        return;
    }

    const parent = btn.offsetParent || document.body;
    const parentRect = parent.getBoundingClientRect();
    const pegmanRect = pegman.getBoundingClientRect();
    const gap = 8;

    btn.style.bottom = Math.round(parentRect.bottom - pegmanRect.top + gap) + 'px';
    btn.style.right = Math.round(parentRect.right - pegmanRect.right) + 'px';
}


/**
 * Re-evaluates whether Google search is allowed for the current session.
 * Called from initMap() and again from loginUser()/logoutUser() (user.js),
 * since a "Google search requires login" admin restriction (site-settings)
 * must take effect immediately on logout, not just on next page load.
 */
function updateGoogleSearchAllowed() {
    googleSearchAllowed = !window.YTAN_GOOGLE_SEARCH_REQUIRES_LOGIN || user.id !== null;
}

/**
 * Search dropdown combining own-POI matches (filtered client-side from the
 * already-loaded `pois` array) and Google Places predictions, fetched via
 * the data-only AutocompleteSuggestion (Places API (New) - it replaced the
 * legacy AutocompleteService/PlacesService, which Google no longer offers
 * to new customers and only bug-fixes for major regressions) rather than
 * the PlaceAutocompleteElement widget, so we can render both lists ourselves
 * behind a single mode toggle instead of fighting a Google-positioned
 * dropdown for screen space. Needs "Places API (New)" enabled for the Maps
 * API key in the Google Cloud console - a separate API from the legacy
 * "Places API".
 */
function foldedPoiName(poi) {
    if (poi._foldedFor !== poi.name) {
        poi._folded = foldSearchText(poi.name);
        poi._foldedFor = poi.name;
    }
    return poi._folded;
}

function handleSearchInput() {
    const query = document.getElementById('mapSearchInput').value.trim();

    // The query is folded once, each POI name once per name (cached on the
    // POI, keyed by the name so a renamed POI is folded anew) - not both
    // again for every POI on every key stroke.
    const foldedQuery = foldSearchText(query);
    ownPoiMatches = query.length >= 2
        ? pois.filter(poi => poi.name && foldedPoiName(poi).includes(foldedQuery)).slice(0, 8)
        : [];

    clearTimeout(searchDebounceTimer);

    if (!googleSearchAllowed || query.length < SEARCH_GOOGLE_MIN_LENGTH) {
        googlePredictions = [];
        lastQueriedGoogleText = null;
        renderSearchDropdown();
        return;
    }

    if (query === lastQueriedGoogleText) {
        // Same text as the last successful Google query - e.g. refocusing
        // the input without having typed anything new. Reuse the cached
        // predictions instead of spending another billed Autocomplete call.
        renderSearchDropdown();
        return;
    }

    searchDebounceTimer = setTimeout(() => {
        // A session token bundles every Autocomplete call for this query
        // plus the eventual Place Details call into a single billed
        // session (Google's recommended way to cut Places costs), instead
        // of billing each keystroke and the details call separately. It's
        // created lazily here (once per search session) and cleared again
        // once the session ends - see resetSearchState().
        if (!searchSessionToken) {
            searchSessionToken = new google.maps.places.AutocompleteSessionToken();
        }

        fetchGooglePredictions(query);
    }, 200);
}

/**
 * One AutocompleteSuggestion request; the result list is a list of
 * PlacePrediction objects (text, placeId, toPlace()). Biased - not
 * restricted - to the visible map area, like the old AutocompleteService
 * call's `bounds`.
 */
async function fetchGooglePredictions(query) {
    const request = { input: query, sessionToken: searchSessionToken };
    const bounds = map.getBounds();
    if (bounds) {
        request.locationBias = bounds;
    }

    let predictions = [];
    try {
        const { suggestions } = await google.maps.places.AutocompleteSuggestion.fetchAutocompleteSuggestions(request);
        predictions = suggestions.map(suggestion => suggestion.placePrediction).filter(Boolean);
    } catch (err) {
        log('fetchGooglePredictions() failed', LOG_ERROR, err);
    }

    // A slower answer for an older query must not overwrite a newer one.
    if (document.getElementById('mapSearchInput').value.trim() !== query) {
        return;
    }
    googlePredictions = predictions;
    lastQueriedGoogleText = query;
    renderSearchDropdown();
}

function setSearchMode(mode) {
    searchMode = mode;
    renderSearchDropdown();
}

function renderSearchDropdown() {
    const dropdown = document.getElementById('mapSearchDropdown');
    const tabBar = document.getElementById('mapSearchModeToggle');
    const list = document.getElementById('mapSearchResultsList');

    const hasOwn = ownPoiMatches.length > 0;
    const hasGoogle = googlePredictions.length > 0;

    if (!hasOwn && !hasGoogle) {
        dropdown.hidden = true;
        searchMode = 'google';
        return;
    }

    // The tab bar only makes sense as a choice between two non-empty lists
    // - with only one side populated (e.g. Google search disabled for this
    // session, or the query is too short for Google), just show that list
    // directly instead of a toggle with an empty option on the other side.
    const showTabBar = hasOwn && hasGoogle;

    if (!showTabBar) {
        searchMode = hasOwn ? 'own' : 'google';
    }

    tabBar.hidden = !showTabBar;

    const googleBtn = tabBar.querySelector('[data-mode="google"]');
    const ownBtn = tabBar.querySelector('[data-mode="own"]');
    googleBtn.classList.toggle('active', searchMode === 'google');
    ownBtn.classList.toggle('active', searchMode === 'own');
    ownBtn.textContent = 'POIs (' + ownPoiMatches.length + ')';

    list.innerHTML = '';

    if (searchMode === 'own') {
        ownPoiMatches.forEach(poi => {
            const item = document.createElement('li');

            const icon = document.createElement('img');
            icon.className = 'map-search-result-icon';
            icon.src = 'markers/poi_' + poi.poitype_id + '_mapicons_square16.png';
            icon.alt = '';
            item.appendChild(icon);

            const label = document.createElement('span');
            label.textContent = decodeHtmlEntities(poi.name);
            item.appendChild(label);

            item.addEventListener('mousedown', (event) => {
                event.preventDefault();
                selectSearchPoi(poi.id);
            });
            list.appendChild(item);
        });
    } else {
        googlePredictions.forEach(prediction => {
            const item = document.createElement('li');

            const label = document.createElement('span');
            label.textContent = prediction.text.toString();
            item.appendChild(label);

            item.addEventListener('mousedown', (event) => {
                event.preventDefault();
                selectGooglePrediction(prediction);
            });
            list.appendChild(item);
        });
    }

    dropdown.hidden = false;
}

/**
 * Purely visual: hides the dropdown without discarding the current
 * results/session state. Used for the input's blur handler, where the box
 * is only briefly unfocused (e.g. clicking a mode tab uses mousedown
 * preventDefault so it never even blurs) - keeping the cached predictions
 * and session token around lets a quick refocus with the same text skip
 * another billed Autocomplete call. Full session teardown is
 * resetSearchState().
 */
function hideSearchDropdown() {
    document.getElementById('mapSearchDropdown').hidden = true;
    document.getElementById('mapSearchResultsList').innerHTML = '';
}

/**
 * Ends the current search session: clears both result lists, the Google
 * query cache and the Autocomplete session token, so the next keystroke
 * starts a genuinely new (and separately billed) session rather than
 * reusing a stale one. Called when the search box is actually closed or a
 * result has been picked - not on a mere blur.
 */
function resetSearchState() {
    hideSearchDropdown();
    googlePredictions = [];
    ownPoiMatches = [];
    searchMode = 'google';
    searchSessionToken = null;
    lastQueriedGoogleText = null;
}

/**
 * toPlace() keeps the prediction's session token, so this fetchFields()
 * call closes the billed Autocomplete session (resetSearchState() then
 * starts a fresh one for the next search).
 */
async function selectGooglePrediction(prediction) {
    resetSearchState();
    document.getElementById('mapSearchInput').value = prediction.text.toString();

    try {
        const place = prediction.toPlace();
        await place.fetchFields({ fields: ['displayName', 'location', 'viewport'] });
        if (!place.location) return;
        showSearchResultOnMap(place);
    } catch (err) {
        log('selectGooglePrediction() failed', LOG_ERROR, err);
    }
}

/** @param {google.maps.places.Place} place with displayName/location/viewport fetched */
function showSearchResultOnMap(place) {
    clearSearchMarker();

    searchMarker = new YtanMarker({
        position: place.location,
        map: map,
        title: place.displayName || ''
    });

    searchInfoWindow.setContent(
        '<div class="search-remove-badge" data-on-click="clearSearchMarker()" title="' + t('common.remove') + '"><i class="material-icons-round">close</i></div>'
    );
    searchInfoWindow.open({ map: map, anchor: searchMarker.advanced });

    if (place.viewport) {
        map.fitBounds(place.viewport);
    } else {
        map.setCenter(place.location);
        map.setZoom(17);
    }
}

function clearSearchMarker() {
    if (searchMarker) {
        searchMarker.setMap(null);
        searchMarker = null;
    }
    searchInfoWindow.close();
}

function selectSearchPoi(poiId) {
    const i = pois.findIndex(poi => poi.id === poiId);
    if (i === -1) return;

    resetSearchState();
    document.getElementById('mapSearchInput').value = decodeHtmlEntities(pois[i].name);

    zoomToMaxAndPan({ latLng: new google.maps.LatLng(pois[i].latitude, pois[i].longitude) });
    showPoiInfoWindow(null, i, markers[pois[i].id]);
}

function setMapOnAllMarkers(map) {
    markers.forEach(marker => marker.setMap(map));
}

function setMapOnAllWsiMarkers(map) {
    for (let i = 0; i < wsiMarkers.length; i++) {
        if (typeof wsiMarkers[i] !== "undefined") {
            wsiMarkers[i].setMap(map);
        }
    }
}

function setMapOnAllPortages(map) {
    for (let i = 0; i < portagePaths.length; i++) {
        if (typeof portagePaths[i] !== "undefined") {
            portagePaths[i].setMap(map);
        }
    }
}

function clearMarkers() {
    setMapOnAllMarkers(null);
}

function clearWsiMarkers() {
    setMapOnAllWsiMarkers(null);
}

function clearPortages() {
    setMapOnAllPortages(null);
}

function showWsiMarkers() {
    setMapOnAllWsiMarkers(map);
}

function toggleWsiMarkers(element) {
    if (element.checked) {
        showWsiMarkers();
    } else {
        clearWsiMarkers();
    }
}

function toggleRoutes(element) {
    if (element.checked) {
        showRoutes();
    } else {
        hideRoutes();
    }
    saveSettings();
}

function toggleAreas(element) {
    if (element.checked) {
        showAreas();
    } else {
        hideAreas();
    }
    saveSettings();
}


function toggleMarkerByType(element, poitype_id) {
    // Switching a type off hides its markers right away; switching it on is
    // left to updatePoiClustering() below, which only shows (and builds,
    // LazyYtanMarker) the ones around the visible area.
    if (!element.checked) {
        for (let i = 0; i < pois.length; i++) {
            if (typeof pois[i] !== "undefined" && pois[i]['poitype_id'] == poitype_id) {
                markers[pois[i]['id']].setMap(null);
            }
        }
    }

    if (poitype_id == 9) {
        if (element.checked) {
            setMapOnAllPortages(map);
        } else {
            setMapOnAllPortages(null);
        }
    }

    saveSettings();
    updatePoiClustering();
}

/**
 * "Select all"/"Select none" quick actions above the POI-type list
 * (nav-menu.js "pois" screen) - only the 17 POI type toggles, not the
 * Routes/Areas/Windshelter Indicators toggles below them.
 */
function selectAllPois() {
    for (let i = 0; i <= 16; i++) {
        var element = document.getElementById('detail' + i);
        if (element && !element.checked) {
            element.checked = true;
            toggleMarkerByType(element, i);
        }
    }
}

function selectNonePois() {
    for (let i = 0; i <= 16; i++) {
        var element = document.getElementById('detail' + i);
        if (element && element.checked) {
            element.checked = false;
            toggleMarkerByType(element, i);
        }
    }
}

function editMapType(element) {
    if (['hybrid','terrain','satellite'].includes(element.value)) {
        map.setMapTypeId(element.value);
    }
    saveSettings();
}

const UNIT_EXAMPLE_DISTANCE_METERS = 12400;

function editUnit(element) {
    if ([METRIC, NAUTICAL].includes(element.value)) {
        settings.unit = element.value;
    }
    renewVisibleRouteLabels();
    updateUnitExample();
    saveSettings();
}

function editRouteSmoothing(element) {
    if (['smooth', 'straight'].includes(element.value)) {
        settings.smoothRoutes = (element.value === 'smooth');
    }
    redrawRoutes();
    saveSettings();
}

/**
 * Preferences screen's 4th wind-speed unit choice (Bft/m/s/km/h/kn) - only
 * consumed by the weather timeline (weather.js) so far, unlike unit
 * (metric/nautical) which affects route/area distance labels everywhere.
 * refreshOpenWeatherTimeline() lives in weather.js, loaded right
 * after this file - same forward-reference pattern editUnit() above
 * already uses for renewVisibleRouteLabels() (route.js, also loaded
 * later), safe because both are only ever called from a user-triggered
 * event, never during initial script evaluation.
 */
function editWindUnit(element) {
    if ([WIND_UNIT_BFT, WIND_UNIT_MS, WIND_UNIT_KMH, WIND_UNIT_KN].includes(element.value)) {
        settings.windUnit = element.value;
    }
    saveSettings();
    refreshOpenWeatherTimeline();
    // wind.js (loaded later): the legend of the wind layer shows the unit too
    if (typeof renderWindLegend === 'function') {
        renderWindLegend();
    }
}

function editWindDirectionDisplay(element) {
    if ([WIND_DIRECTION_TEXT, WIND_DIRECTION_ARROW].includes(element.value)) {
        settings.windDirectionDisplay = element.value;
    }
    saveSettings();
    refreshOpenWeatherTimeline();
}

/**
 * Keeps the live example distance in the "Preferences" screen (nav-menu.js)
 * in sync with the current unit - called on toggle and once at boot.
 */
function updateUnitExample() {
    var el = document.getElementById('unitExampleValue');
    if (el) {
        el.textContent = formatDistance(UNIT_EXAMPLE_DISTANCE_METERS, settings.unit);
    }
}

const COORDINATE_FORMAT_EXAMPLE_LAT = 54.3233; // Kiel
const COORDINATE_FORMAT_EXAMPLE_LNG = 10.1228;

function editCoordinateFormat(element) {
    if ([COORDINATE_FORMAT_DD, COORDINATE_FORMAT_MM, COORDINATE_FORMAT_DMS].includes(element.value)) {
        settings.coordinateFormat = element.value;
    }
    updateCoordinateFormatExample();
    saveSettings();
}

/**
 * Keeps the live example coordinate in the "Preferences" screen (nav-menu.js)
 * in sync with the current coordinate format - called on toggle and once at
 * boot, same pattern as updateUnitExample() above.
 */
function updateCoordinateFormatExample() {
    var el = document.getElementById('coordinateFormatExampleValue');
    if (el) {
        el.textContent = formatCoordinates(COORDINATE_FORMAT_EXAMPLE_LAT, COORDINATE_FORMAT_EXAMPLE_LNG);
    }
}

// Example "distance from start | distance to end" pair the Preferences
// screen's route-label font-size slider previews - chosen to match the
// static placeholder markup already in app.php (2.4km/9.8km at the default
// unit), same reasoning updateUnitExample()/updateCoordinateFormatExample()
// document for their own examples: the HTML default already renders
// correctly for a first-time visitor with no settings cookie, so no JS call
// is needed until the user actually changes something.
const ROUTE_LABEL_FONT_SIZE_EXAMPLE_FROM_START_METERS = 2400;
const ROUTE_LABEL_FONT_SIZE_EXAMPLE_TO_END_METERS = 9800;

/**
 * Route-label font-size slider (todo.md "Font size for distance
 * information") - the slider's oninput handler. Only updates the live
 * example's font-size and text, deliberately not settings.routeLabelFontSize
 * itself/renewVisibleRouteLabels()/saveSettings() - those are comparatively
 * expensive (redrawing every visible route's labels, writing the settings
 * cookie) and 'input' fires continuously while dragging, unlike 'change'
 * (editRouteLabelFontSize() below), which only fires once the slider is
 * released/stepped.
 */
function previewRouteLabelFontSize(fontSize) {
    var el = document.getElementById('routeLabelFontSizeExampleValue');
    if (el) {
        el.style.fontSize = fontSize + 'px';
    }
}

function editRouteLabelFontSize(element) {
    var value = parseInt(element.value, 10);
    if (!isNaN(value)) {
        settings.routeLabelFontSize = value;
    }
    updateRouteLabelFontSizeExample();
    renewVisibleRouteLabels();
    saveSettings();
}

/**
 * Keeps the live example in the "Preferences" screen (nav-menu.js) in sync
 * with the current route-label font size - called from loadSettings() (on
 * boot, if a settings cookie exists) and editRouteLabelFontSize() (on
 * commit), same pattern as updateUnitExample()/updateCoordinateFormatExample()
 * above. Rebuilds the same two-colour markup showRouteLabels() (route.js)
 * itself uses for a point label, not just the font-size, so the preview is
 * an actual rendering of that markup rather than a lookalike.
 */
function updateRouteLabelFontSizeExample() {
    var el = document.getElementById('routeLabelFontSizeExampleValue');
    if (!el) {
        return;
    }
    el.style.fontSize = settings.routeLabelFontSize + 'px';
    el.innerHTML = '<span style="color: green">' + formatDistance(ROUTE_LABEL_FONT_SIZE_EXAMPLE_FROM_START_METERS, settings.unit) + ' </span> | <span style="color: red">' + formatDistance(ROUTE_LABEL_FONT_SIZE_EXAMPLE_TO_END_METERS, settings.unit) + '</span>';
}

/**
 * Switches the app's own Light/Dark appearance (Preferences submenu) -
 * independent of the operating system's color scheme, since the app has no
 * "follow system" mode. Applied via a data-theme attribute on <html> so
 * every CSS custom property in style.css re-resolves through the matching
 * :root[data-theme="dark"] block.
 */
function setTheme(theme) {
    if (![THEME_LIGHT, THEME_DARK].includes(theme)) {
        return;
    }
    settings.theme = theme;
    if (theme === THEME_DARK) {
        document.documentElement.dataset.theme = THEME_DARK;
    } else {
        delete document.documentElement.dataset.theme;
    }
    saveSettings();
}

/**
 * Unlike setTheme() (pure CSS, applied instantly via a data-theme
 * attribute), translations are baked server-side into the initial render
 * and the one window.YTAN_TRANSLATIONS blob (see templates/app.php,
 * src/Service/Translator.php) - re-translating every already-open panel
 * in place isn't attempted, a reload is simplest and safest (same
 * reload-based approach ui.js's revokeConsent() already uses).
 */
function setLanguage(lang) {
    if (!['en', 'de'].includes(lang)) {
        return;
    }
    settings.language = lang;
    saveSettings();
    window.location.reload();
}

function zoomToMaxAndPan(event) {
    maxZoomService.getMaxZoomAtLatLng(event.latLng, (result) => {
        if (result.status !== "OK") {
          return false;
        } else {
            map.panTo(event.latLng);
            map.setZoom(result.zoom);
        }
    });
}

/**
 * Disable certain map controls an clickable icons while editing routes, areas, pois etc.
 *
 * @param {boolean} mode
 */
function editMode(mode) {
    if (mode === true) {
        log('editMode ON', LOG_INFO);
        map.setOptions({
            streetViewControl: false,
            clickableIcons: false
        });
    } else {
        log('editMode OFF', LOG_INFO);
        map.setOptions({
            streetViewControl: true,
            clickableIcons: true
        });
        // streetViewControl: true recreates the pegman control element, so
        // #gotomylocation's earlier position (measured off the old one) is
        // now stale.
        positionGotoMyLocationButton();
    }
}

/**
 * Zum Teilen der Karte (aktueller Zoomlevel und die Mitte der Karte)
 */
function shareMap() {
    var zoom = map.getZoom();
    var center = map.getCenter();

    // origin, not protocol + hostname: the latter dropped a port (dev servers)
    var mapUrl = window.location.origin + window.location.pathname + '?z=' + zoom + '&lat=' + center.lat() + '&lng=' + center.lng();

    shareUrl(mapUrl, t('map.share_text'), 'shareMap()');
}
