/**
 * On-demand weather + sea-conditions timeline for a map location.
 * Right-click (desktop) or long-press (touch) an empty point on the map ->
 * "Weather data for this location" (map-core.js's generic map context
 * menu, registerMapContextMenuItem()) -> a bottom-sheet panel with a
 * horizontally scrollable hourly strip covering the next 7 days
 * (GET /api/v1/weather, WeatherController/WeatherService). Loaded right
 * after map-core.js (needs the global `map` and the context-menu
 * registry it defines), before poi.js - same slot poi.js/route.js/area.js
 * themselves occupy.
 *
 * Also registers two further, unrelated items in the same menu - "Open on
 * Windy" and "Open rain radar on Windy" - plain deep links to windy.com
 * centered on the clicked point, no backend/API involved (Windy needs no
 * key for its own site, only for its point-forecast API, which this
 * doesn't use).
 *
 * Two earlier approaches to a rain-radar feature were tried and dropped
 * before this one:
 * 1. Rendering RainViewer's radar tiles directly as a map overlay
 *    (public/js/radar.js) - dropped because RainViewer's free tiles only
 *    carry real data up to zoom 7 (confirmed both live via curl+md5sum and
 *    in RainViewer's own API docs, "Maximum zoom level is 7"), far coarser
 *    than this app's normal close-in kayak-touring zoom.
 * 2. A deep link to RainViewer's own map viewer (rainviewer.com/map.html)
 *    - dropped because that page auto-collapses its own zoom/play controls
 *    behind a "Toggle map controls" icon whenever it's opened at a browser
 *    width below 500px (confirmed live in RainViewer's own inline script:
 *    `window.innerWidth<500`), i.e. on essentially every phone - an extra
 *    tap was needed before the radar was even usable.
 * A deep link to Windy's own radar view has neither problem: it opens with
 * the radar overlay and its play controls immediately visible/usable at
 * any width (confirmed live), and Windy has no equivalent close-zoom
 * ceiling for this app's normal usage.
 */

const WINDY_DEFAULT_ZOOM = 10;

/**
 * Windy's own default wind-speed color scale, in m/s (their internal SI
 * unit), as [speed, [r,g,b]] stops with linear interpolation between
 * them - live-extracted from windy.com's own running app
 * (`W.colors.wind.defaultColorGradient` in the browser console), not
 * guessed, since the project's own icon-font caveat ("verify, don't
 * assume") applies just as much to a color scale as to a glyph name.
 * Used so our own hour cards (never Windy's own UI) read as
 * calmer/stormier at a glance the same way a Windy user would expect.
 */
const WIND_COLOR_SCALE_MS = [
    [0, [98, 113, 183]],
    [1, [57, 97, 159]],
    [3, [74, 148, 169]],
    [5, [77, 141, 123]],
    [7, [83, 165, 83]],
    [9, [53, 159, 53]],
    [11, [167, 157, 81]],
    [13, [159, 127, 58]],
    [15, [161, 108, 92]],
    [17, [129, 58, 78]],
    [19, [175, 80, 136]],
    [21, [117, 74, 147]],
    [24, [109, 97, 163]],
    [27, [68, 105, 141]],
    [29, [92, 144, 152]],
    [36, [125, 68, 165]],
    [46, [231, 215, 215]],
    [51, [219, 212, 135]],
    [77, [205, 202, 112]],
    [104, [128, 128, 128]],
];

function windSpeedColor(speedKmh) {
    const speedMs = speedKmh / 3.6;
    const scale = WIND_COLOR_SCALE_MS;

    if (speedMs <= scale[0][0]) {
        return 'rgb(' + scale[0][1].join(',') + ')';
    }
    for (let i = 0; i < scale.length - 1; i++) {
        const [lowSpeed, lowColor] = scale[i];
        const [highSpeed, highColor] = scale[i + 1];
        if (speedMs >= lowSpeed && speedMs <= highSpeed) {
            const ratio = (speedMs - lowSpeed) / (highSpeed - lowSpeed);
            const rgb = lowColor.map((channel, idx) => Math.round(channel + (highColor[idx] - channel) * ratio));
            return 'rgb(' + rgb.join(',') + ')';
        }
    }
    return 'rgb(' + scale[scale.length - 1][1].join(',') + ')';
}

/**
 * Called once from map-core.js's initMap(). Registers this feature's items
 * in the generic map context menu instead of map-core.js needing to know
 * anything about weather - see that file's own comment on
 * registerMapContextMenuItem() for why.
 */
function initWeatherWidget() {
    registerMapContextMenuItem('cloud', 'weather.context_menu.item', openWeatherTimelineForLocation, MAP_CONTEXT_MENU_ORDER.weather);
    registerMapContextMenuItem('open_in_new', 'weather.context_menu.windy_item', openWindyForLocation, MAP_CONTEXT_MENU_ORDER.windy);
    registerMapContextMenuItem('radar', 'radar.context_menu.open_windy_radar_item', openWindyRadarForLocation, MAP_CONTEXT_MENU_ORDER.windyRadar);
    registerMapContextMenuItem('open_in_new', 'map.context_menu.eniro_item', openEniroForLocation, MAP_CONTEXT_MENU_ORDER.eniro, eniroCovers);
}

/**
 * "Weather Forecast for Current Location" nav-drawer row - same panel as
 * the map-context-menu item (openWeatherTimelineForLocation()), just for
 * navigator.geolocation's current position instead of a point the user
 * clicked. Mirrors map-core.js's own panToGeolocation() (same
 * geolocationOptions, same navigator.geolocation guard) rather than
 * introducing a second convention for "find the device's position".
 * closeMenu() first - the weather panel's z-index sits below #sidemenu's
 * (see CLAUDE.md's "every open-a-full-screen-panel-from-the-drawer trigger
 * must call closeMenu() first" rule), so left open the drawer would cover
 * the panel this then opens.
 */
function openWeatherForCurrentLocation() {
    closeMenu();

    if (!navigator.geolocation) {
        showToast(t('weather.current_location.unsupported'), 'error');
        return;
    }

    navigator.geolocation.getCurrentPosition(
        (position) => {
            const latLng = new google.maps.LatLng(position.coords.latitude, position.coords.longitude);
            map.panTo(latLng);
            openWeatherTimelineForLocation(latLng);
        },
        (err) => {
            log('openWeatherForCurrentLocation() failed', LOG_WARN, err);
            showToast(t('weather.current_location.failed'), 'error');
        },
        geolocationOptions
    );
}

function openWindyForLocation(latLng) {
    const lat = latLng.lat().toFixed(4);
    const lng = latLng.lng().toFixed(4);
    window.open('https://www.windy.com/?' + lat + ',' + lng + ',' + WINDY_DEFAULT_ZOOM, '_blank', 'noopener');
}

/**
 * Deep link to Windy's own rain-radar view, centered on the clicked point
 * at the map's actual current zoom (unlike openWindyForLocation() above,
 * which always uses a fixed default zoom) - confirmed live (not guessed)
 * that windy.com/?radar,<lat>,<lon>,<zoom> opens directly on the radar
 * overlay, already centered/zoomed there, with its play controls usable
 * immediately (no extra tap needed, unlike the RainViewer deep link this
 * replaced - see the file-level comment above).
 */
function openWindyRadarForLocation(latLng) {
    const lat = latLng.lat().toFixed(4);
    const lng = latLng.lng().toFixed(4);
    const zoom = Math.round(map.getZoom());
    window.open('https://www.windy.com/?radar,' + lat + ',' + lng + ',' + zoom, '_blank', 'noopener');
}

/**
 * Where eniro.se/kartor has maps (the user's choice 2026-12-01: Sweden, Norway, Denmark incl.
 * Bornholm, Finland incl. Åland), as a rough polygon [lat, lng] with a strip of sea along the
 * coasts. It keeps Germany (Sylt, Fehmarn, Rügen), the Baltic states and Russia out and follows
 * the Finnish and Norwegian borders with Russia; Svalbard, Iceland and the Faroes are left out.
 */
const ENIRO_COVERAGE = [
    [57.9, 7.6], [56.0, 7.6], [55.06, 7.8], [55.06, 8.55], [54.88, 8.65], [54.82, 9.4], [54.85, 9.95],
    [54.6, 10.4], [54.6, 10.9], [54.52, 11.6], [54.5, 12.2], [54.8, 13.4], [54.85, 14.4], [54.9, 15.6],
    [55.6, 16.5], [57.5, 19.5], [58.3, 20.0], [59.3, 20.6], [59.68, 22.8], [59.8, 24.2], [59.85, 25.2],
    [60.1, 26.5], [60.3, 27.2], [60.5, 27.75], [61.1, 28.7], [61.7, 29.6], [62.6, 31.2], [63.8, 30.3],
    [64.9, 29.6], [65.9, 29.9], [66.8, 29.0], [67.6, 29.8], [68.6, 28.4], [69.0, 28.8], [69.4, 29.2],
    [69.7, 30.6], [69.85, 30.9], [70.6, 31.5], [71.4, 28.0], [71.4, 24.5], [70.6, 18.0], [69.0, 13.5],
    [67.3, 11.2], [64.0, 7.5], [62.4, 4.4], [61.0, 4.2], [59.5, 4.6], [58.2, 5.3], [57.8, 7.0],
];
let eniroCoveragePolygon = null; // built on first use, never put on the map

function eniroCovers(latLng) {
    if (!eniroCoveragePolygon) {
        eniroCoveragePolygon = new google.maps.Polygon({ paths: ENIRO_COVERAGE.map(function (p) { return { lat: p[0], lng: p[1] }; }) });
    }
    return google.maps.geometry.poly.containsLocation(latLng, eniroCoveragePolygon);
}

/** The clicked point on eniro.se's map in hybrid mode (aerial photo + labels), at the map's current zoom. */
function openEniroForLocation(latLng) {
    const lat = latLng.lat().toFixed(6);
    const lng = latLng.lng().toFixed(6);
    const zoom = Math.round(map.getZoom());
    window.open('https://www.eniro.se/kartor?c=' + lat + ',' + lng + '&l=hybrid&z=' + zoom, '_blank', 'noopener');
}

// Kept so the strip can be redrawn (formatWindSpeed()/windSpeedColor()
// react to hour.wind_speed the same way, only the unit changes) without a
// fresh fetch when the user switches the wind-speed unit in Preferences -
// see refreshOpenWeatherTimeline(), called from map-core.js's
// editWindUnit()/editWindDirectionDisplay().
let lastWeatherTimelineData = null;

// Marks the exact point the open timeline is for - same plain-marker
// pattern map-core.js's own showSearchResultOnMap()/clearSearchMarker()
// already use for "a temporary marker showing one location", not a
// custom icon set of its own.
let weatherLocationMarker = null;

// The Material icon "cloud" (same glyph as the context-menu item), white, as
// the weather location pin's glyph - PinElement takes an image URL there
// (the icon font can't be used inside it).
const WEATHER_MARKER_GLYPH_SRC = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#ffffff">' +
    '<path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z"/></svg>'
);

// Bumped on every open; a reverse-geocoding answer only updates the title
// if it's still the one for the CURRENT request - otherwise a slow lookup
// for a previous location could overwrite the title after the user has
// already moved on to a new one.
let weatherTimelineRequestId = 0;

// The coordinate the open panel is currently showing - kept so
// reloadWeatherTimeline() (the manual refresh button) can refetch the exact
// same spot without the caller having to pass it in again.
let weatherTimelineLatLng = null;

// Handle for the "now" line's periodic reposition (see
// startWeatherNowLineRefresh()) - the line is only ever computed at render
// time otherwise, so without this it silently falls further behind actual
// wall-clock time the longer the panel is left open (confirmed live: a
// user's own DevTools check found the line already ~5 minutes stale,
// matching how long it took them to get from opening the panel to checking
// it - see todo.md).
let weatherNowLineTimer = null;

function openWeatherTimelineForLocation(latLng) {
    const lat = latLng.lat();
    const lng = latLng.lng();
    const requestId = ++weatherTimelineRequestId;
    weatherTimelineLatLng = latLng;

    setWeatherTimelineTitle(lat, lng, null);
    document.getElementById('weatherTimelineMarineNotice').style.display = 'none';
    document.getElementById('weatherTimelineAttribution').style.display = 'none';
    document.getElementById('weatherTimelineFetchedAt').textContent = '';
    document.getElementById('weatherTimelineStrip').innerHTML =
        '<div class="weather-timeline-message">' + escapeHTML(t('weather.timeline.loading')) + '</div>';
    document.getElementById('weatherTimelinePanel').style.display = 'flex';
    panelOpened();
    lastWeatherTimelineData = null;
    stopWeatherNowLineRefresh();

    if (weatherLocationMarker) {
        weatherLocationMarker.setPosition(latLng);
    } else {
        weatherLocationMarker = new YtanMarker({
            position: latLng,
            map: map,
            title: t('weather.marker.title'),
            zIndex: ZINDEX_POI + 10, // above regular POI markers, so it's never hidden underneath one at the same spot
            // A cloud instead of the plain dot - marks this specific pin as
            // "the weather location", not just any location marker.
            glyphSrc: WEATHER_MARKER_GLYPH_SRC,
        });
    }

    Ytan.get('/weather?lat=' + lat + '&lng=' + lng)
        .then((answer) => {
            lastWeatherTimelineData = answer.data;
            renderWeatherTimeline(answer.data);
        })
        .catch((err) => {
            log('openWeatherTimelineForLocation() failed', LOG_ERROR, err);
            document.getElementById('weatherTimelineStrip').innerHTML =
                '<div class="weather-timeline-message">' + escapeHTML(t('weather.timeline.failed')) + '</div>';
        });

    // Independent of the weather fetch above - a slow/failed place-name
    // lookup must never hold up or break the actual forecast. Silent on
    // failure (no user-facing error), same philosophy as this file's other
    // best-effort lookups (e.g. a failed Windy link would just be a dead
    // link, not a shown error).
    Ytan.get('/geocode/reverse?lat=' + lat + '&lng=' + lng)
        .then((answer) => {
            if (requestId !== weatherTimelineRequestId) {
                return;
            }
            const placeName = answer.data.place_name;
            setWeatherTimelineTitle(lat, lng, placeName);
            document.getElementById('weatherTimelineAttribution').style.display = placeName ? 'block' : 'none';
        })
        .catch((err) => {
            log('openWeatherTimelineForLocation() reverse geocoding failed', LOG_WARN, err);
        });
}

/**
 * Manual refresh button next to the "Wetterdaten von ..." timestamp -
 * refetches the same spot the panel is already open for. Simply re-runs
 * openWeatherTimelineForLocation() rather than a slimmer fetch-only path:
 * the marker repositioning/title-reset/reverse-geocode it also does are all
 * no-ops or harmless repeats for the same coordinate, and reusing it means
 * there's only ever one code path that knows how to (re)populate this
 * panel. WeatherService's own 30-minute cache (by rounded coordinate) means
 * this can legitimately come back with the exact same data/timestamp if
 * nothing has changed server-side yet - that's correct, not a bug, and is
 * exactly what the timestamp line is there to make visible.
 */
function reloadWeatherTimeline() {
    if (!weatherTimelineLatLng) {
        return;
    }
    openWeatherTimelineForLocation(weatherTimelineLatLng);
}

function setWeatherTimelineTitle(lat, lng, placeName) {
    // Literal keys at each t() call site (not a key held in a variable) -
    // TranslationUsageScanner.php finds usages via a regex over t('...'
    // literals, so a computed/variable key here would make the /translate
    // admin tool wrongly report the key as unused.
    document.getElementById('weatherTimelineTitle').textContent = placeName
        ? t('weather.timeline.title_with_place', { place: placeName })
        : t('weather.timeline.title');
    document.getElementById('weatherTimelineCoords').textContent = formatCoordinates(lat, lng);
}

function closeWeatherTimeline() {
    document.getElementById('weatherTimelinePanel').style.display = 'none';
    panelClosed();
    stopWeatherNowLineRefresh();
    if (weatherLocationMarker) {
        weatherLocationMarker.setMap(null);
        weatherLocationMarker = null;
    }
}

/**
 * Called from map-core.js's editWindUnit()/editWindDirectionDisplay()
 * whenever a weather-related preference changes. Only redraws (no re-fetch,
 * no "no marine data" flicker) and only if the panel is actually open and
 * already holds real data.
 */
function refreshOpenWeatherTimeline() {
    if (!lastWeatherTimelineData) {
        return;
    }
    if (document.getElementById('weatherTimelinePanel').style.display === 'none') {
        return;
    }
    renderWeatherTimeline(lastWeatherTimelineData, /* preserveScroll */ true);
}

// Open-Meteo's weather_code follows WMO code table 4677. Mapped down to the
// handful of pictograms this compact view actually draws (inline SVG, see
// the <symbol> sprite in app.php - not the vendored icon font, which per
// CLAUDE.md's own caveat can't be assumed to have sun/rain/snow glyphs).
// isNight only swaps the two "no cloud at all" codes to a moon - every other
// code already reads fine day or night without a dedicated night variant.
function weatherConditionIcon(code, isNight) {
    if (code === 0 || code === 1) {
        return isNight ? 'ic-moon' : 'ic-sun';
    }
    if (code === 2) {
        return 'ic-partly';
    }
    if (code === 3) {
        return 'ic-cloud';
    }
    if (code === 45 || code === 48) {
        return 'ic-fog';
    }
    if ([51, 53, 55, 56, 57].includes(code)) {
        return 'ic-drizzle';
    }
    if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) {
        return 'ic-rain';
    }
    if ([71, 73, 75, 77, 85, 86].includes(code)) {
        return 'ic-snow';
    }
    if ([95, 96, 99].includes(code)) {
        return 'ic-storm';
    }
    return 'ic-cloud';
}

/**
 * @param {Date} date A "location-local wall-clock time, encoded as if it
 *   were UTC" Date - see renderWeatherTimeline()'s comment on `now` for why
 *   every Date derived from data.hourly[].time/data.daily[].date follows
 *   this convention. timeZone: 'UTC' here is what makes Intl actually read
 *   that encoded value back out, instead of reinterpreting it through the
 *   device's own timezone (which would silently reintroduce the same bug
 *   this convention exists to avoid).
 */
function weatherDayLabel(date) {
    const dow = new Intl.DateTimeFormat(window.YTAN_LOCALE, { weekday: 'short', timeZone: 'UTC' }).format(date);
    return { dow: dow, dom: date.getUTCDate() };
}

/**
 * Splits the flat hourly[] list into per-calendar-day groups, in order -
 * feeds the day-glance row, the inline day-divider tiles, and (indirectly,
 * since it's just data.hourly split up) the week chart below them, so a
 * day's boundary always lands in the same place across all three.
 */
function groupWeatherHourlyByDay(hourly) {
    const days = [];
    let current = null;
    hourly.forEach((hour) => {
        const dateKey = hour.time.slice(0, 10);
        if (!current || current.dateKey !== dateKey) {
            current = { dateKey: dateKey, date: new Date(hour.time.slice(0, 10) + 'T00:00Z'), hours: [] };
            days.push(current);
        }
        current.hours.push(hour);
    });
    return days;
}

function renderWeatherTimeline(data, preserveScroll) {
    //document.getElementById('weatherTimelineMarineNotice').style.display = data.has_marine_data ? 'none' : 'block';

    const dayGroups = groupWeatherHourlyByDay(data.hourly);
    renderWeatherDayGlance(dayGroups);
    renderWeatherWeekChart(data.hourly, dayGroups.length);

    const strip = document.getElementById('weatherTimelineStrip');
    const rowLabels = document.getElementById('weatherTimelineRowLabels');
    const tableScroll = document.getElementById('weatherTimelineTableScroll');
    const previousScrollLeft = tableScroll.scrollLeft;
    strip.innerHTML = '';
    rowLabels.innerHTML = weatherRowLabelsHTML(data.has_marine_data);

    const dailyByDate = {};
    (data.daily || []).forEach((day) => { dailyByDate[day.date] = day; });

    // Open-Meteo's timezone=auto gives every hour.time/daily.date string as
    // a naive LOCAL time at the forecast COORDINATE, not at the device's own
    // location - new Date("...T12:00") would otherwise be parsed using the
    // device's own timezone, which only coincidentally matches the forecast
    // location's. Convention used everywhere in this file: every Date built
    // from one of these strings gets a "Z" appended, so it encodes the
    // location's own wall-clock reading as if it were UTC - and is then
    // always read back via getUTC*(), never the device-timezone get*()
    // variants. See updateWeatherNowLine() for how "now" is put into that
    // same frame.
    let previousDateKey = null;
    let cumulativeLeft = 0;
    const tidePoints = []; // {x, value} - only collected when has_marine_data, drawn as one continuous curve after the loop

    data.hourly.forEach((hour) => {
        const hourDate = new Date(hour.time + 'Z');
        const dateKey = hour.time.slice(0, 10);

        if (dateKey !== previousDateKey) {
            const tile = buildWeatherDayDividerTile(hourDate, dailyByDate[dateKey]);
            strip.appendChild(tile);
            cumulativeLeft += WEATHER_DAY_DIVIDER_WIDTH + 2 * WEATHER_DAY_DIVIDER_MARGIN;
            previousDateKey = dateKey;
        }

        strip.appendChild(buildWeatherHourColumn(hour, hourDate, data.has_marine_data));

        if (data.has_marine_data && hour.tide_height !== null) {
            // At the hour's own LEFT edge (cumulativeLeft, before it's
            // advanced below) - i.e. hour.time itself, "HH:00", same anchor
            // updateWeatherNowLine() uses via each column's own offsetLeft.
            // A previous version anchored this at the column's CENTER
            // instead (cumulativeLeft + WEATHER_HOUR_COL_WIDTH / 2) - visually
            // matching where the per-hour VALUES (temperature, wind, ...)
            // sit, since those genuinely are one value centered under one
            // column. But an interpolated extremum is a point in continuous
            // time, not a per-column value - reported live: a "19:35" high
            // tide, correctly interpolated between the 19:00 and 20:00
            // samples, still landed visually inside column 20's box, because
            // 35 minutes is already more than half an hour past the 19:00
            // sample's CENTER anchor, even though 19:35 is still well
            // within the 19:00-20:00 hour column's own left/right bounds.
            // Left-edge anchoring fixes that: a time HH:MM now always lands
            // within column HH's own box, at fraction MM/60 across it -
            // matching how a reader naturally compares the curve against
            // the "Zeit" row's hour labels/column boundaries above it.
            tidePoints.push({ x: cumulativeLeft, value: hour.tide_height, time: hour.time });
        }

        cumulativeLeft += WEATHER_HOUR_COL_WIDTH;
    });

    if (tidePoints.length > 1) {
        strip.appendChild(buildWeatherTideCurve(tidePoints, cumulativeLeft));
    }

    // Plain, unpositioned for now - updateWeatherNowLine() (below) places it
    // by reading the hour columns' own real DOM position, the same way both
    // the initial placement and every later periodic refresh do it. One
    // implementation, not two kept in sync by hand - see that function's own
    // comment for why that matters here specifically.
    const nowLine = document.createElement('div');
    nowLine.className = 'weather-timeline-now-line';
    strip.appendChild(nowLine);

    const nowLineLeft = updateWeatherNowLine();

    if (preserveScroll) {
        // A wind-unit-only redraw shouldn't jump the user back to "now" if
        // they'd already scrolled further into the strip.
        tableScroll.scrollLeft = previousScrollLeft;
    } else {
        tableScroll.scrollLeft = Math.max(0, nowLineLeft - 40);
    }

    document.getElementById('weatherTimelineFetchedAt').textContent =
        weatherFormatFetchedAt(data.fetched_at, data.utc_offset_seconds, data.source, data.model) +
        (data.tide_source ? ' ' + t('weather.timeline.tide_from', { station: data.tide_source.station, attribution: data.tide_source.attribution })
            // Open-Meteo's own curve: a coarse model, times often 15-90 min early (done.md, comparison 2026-11-16)
            : (tidePoints.length > 1 ? ' ' + t('weather.timeline.tide_model') : ''));

    startWeatherNowLineRefresh();
}

/**
 * Repositions the dashed "now" line by reading the ALREADY-RENDERED hour
 * columns' real offsetLeft - not a parallel pixel-tracking calculation kept
 * in sync by hand alongside the render loop above. That kind of duplicated,
 * hand-synced math is exactly what caused a previous bug in this same file
 * (the tide-curve extremum markers landing on the wrong side of their own
 * hour, see interpolateTideExtremum()'s comment) - reading the DOM directly
 * means there is only ever one source of truth for "where is hour X on
 * screen", used both for the very first render and for every periodic
 * refresh below (startWeatherNowLineRefresh()), so the two can never drift
 * apart from each other.
 *
 * Returns the computed left position in px (used by renderWeatherTimeline()
 * to set the initial scroll position), or does nothing if the panel isn't
 * currently showing a rendered timeline.
 */
function updateWeatherNowLine() {
    if (!lastWeatherTimelineData) {
        return 0;
    }
    const strip = document.getElementById('weatherTimelineStrip');
    const nowLine = strip.querySelector('.weather-timeline-now-line');
    const cols = strip.querySelectorAll('.weather-timeline-hour-col');
    if (!nowLine || cols.length === 0) {
        return 0;
    }

    const hourly = lastWeatherTimelineData.hourly;
    // The true current instant (Date.now(), a real UTC epoch, unaffected by
    // the device's own timezone setting), shifted by the forecast
    // location's own UTC offset (WeatherService::fetchAndCombine()'s
    // utc_offset_seconds) into the same "encoded as UTC" frame every
    // hour.time Date in this file uses - see renderWeatherTimeline()'s own
    // comment on that convention. `|| 0` covers a leftover pre-this-field
    // cache entry still on disk (30-minute TTL) - falls back to the device's
    // own timezone for just that one stale response rather than throwing.
    const now = new Date(Date.now() + (lastWeatherTimelineData.utc_offset_seconds || 0) * 1000);

    // The dashed line sits within the last hour at/before now, positioned
    // by the actual elapsed fraction of that hour - anchored at that hour's
    // own column offsetLeft, plus that fraction of ONE hour-column's width
    // (WEATHER_HOUR_COL_WIDTH), not a fraction of the raw gap to the NEXT
    // column. Those two are only the same thing when the next column is an
    // ordinary hour - crossing midnight, a day-divider tile (wider than an
    // hour column, see renderWeatherTimeline()) sits between them, and a
    // fraction of that widened gap pushed the line past the end of "23:00"'s
    // own column and into the divider tile itself (reported live 2026-09-18/
    // 19 - the line appeared to sit at the day boundary instead of ~35min
    // into the last hour before it). Confirmed with a day-boundary-crossing
    // fixture: the gap to the next column measured 56px there vs. the
    // WEATHER_HOUR_COL_WIDTH constant's 26px for an ordinary hour-to-hour
    // gap - using the raw gap could overshoot by more than an entire column.
    let nowLineLeft = null;
    for (let i = 0; i < hourly.length; i++) {
        const hourDate = new Date(hourly[i].time + 'Z');
        if (hourDate > now) {
            if (i > 0) {
                const prevDate = new Date(hourly[i - 1].time + 'Z');
                const prevLeft = cols[i - 1].offsetLeft;
                const fraction = (now - prevDate) / (hourDate - prevDate);
                nowLineLeft = prevLeft + fraction * WEATHER_HOUR_COL_WIDTH;
            } else {
                nowLineLeft = 0; // "now" is before the very first hour in the data
            }
            break;
        }
    }
    if (nowLineLeft === null) {
        // "now" is after every hour in the data (right at the end of the
        // 7-day window) - pin the line to the last column instead of
        // leaving it unset.
        nowLineLeft = cols[cols.length - 1].offsetLeft;
    }

    nowLine.style.left = nowLineLeft + 'px';
    return nowLineLeft;
}

const WEATHER_NOW_LINE_REFRESH_MS = 60000;

/**
 * Keeps the "now" line actually current while the panel stays open, instead
 * of freezing it at whatever position it had at render time - confirmed
 * live that this drifts noticeably within just a few minutes (see todo.md).
 * Always clears any previous timer first, so calling this again (a fresh
 * render, a reload) never stacks up a second interval.
 */
function startWeatherNowLineRefresh() {
    stopWeatherNowLineRefresh();
    weatherNowLineTimer = window.setInterval(updateWeatherNowLine, WEATHER_NOW_LINE_REFRESH_MS);
}

function stopWeatherNowLineRefresh() {
    if (weatherNowLineTimer !== null) {
        window.clearInterval(weatherNowLineTimer);
        weatherNowLineTimer = null;
    }
}

/**
 * data.fetched_at (WeatherService's gmdate('c'), a real UTC instant - see
 * PHP's own doc comment on it) is shown converted into the forecast
 * location's own local time, consistent with every other time in this
 * panel (the hour axis, tide/sunrise labels), not the device's - same
 * utc_offset_seconds-shift trick as updateWeatherNowLine()'s `now`. Surfaces
 * WeatherService's 30-minute cache TTL to the user instead of hiding it -
 * reloadWeatherTimeline()'s button can legitimately come back with this
 * exact same timestamp if nothing has changed server-side yet.
 *
 * todo.md's "Wetterdatenhinweis" - source is always present (every
 * WeatherProviderInterface implementation sets one, see WeatherService),
 * model is nullable (OpenMeteoWeatherProvider doesn't set one - "Open-Meteo"
 * alone already names the source unambiguously; SmhiWeatherProvider does,
 * e.g. "snow1g") - a separate, shorter i18n string covers the no-model case
 * instead of leaving a dangling ", " in the sentence.
 */
function weatherFormatFetchedAt(fetchedAtIso, utcOffsetSeconds, source, model) {
    if (!fetchedAtIso) {
        return '';
    }
    const local = new Date(new Date(fetchedAtIso).getTime() + (utcOffsetSeconds || 0) * 1000);
    const date = pad2(local.getUTCDate()) + '.' + pad2(local.getUTCMonth() + 1) + '.' + local.getUTCFullYear();
    const time = pad2(local.getUTCHours()) + ':' + pad2(local.getUTCMinutes());
    return model
        ? t('weather.timeline.data_from_with_model', { source: source, model: model, date: date, time: time })
        : t('weather.timeline.data_from', { source: source, date: date, time: time });
}

const WEATHER_HOUR_COL_WIDTH = 26; // keep in sync with .weather-timeline-hour-col / .weather-timeline-day-divider-tile CSS width
const WEATHER_DAY_DIVIDER_WIDTH = 26;
const WEATHER_DAY_DIVIDER_MARGIN = 2;

function weatherRowLabelsHTML(hasMarineData) {
    const windUnit = windUnitLabel(settings.windUnit);
    let html =
        '<div class="rl r-time"><svg><use href="#ic-clock"/></svg>' + escapeHTML(t('weather.row.time')) + '</div>' +
        '<div class="rl r-icon"></div>' +
        '<div class="rl r-temp"><svg><use href="#ic-thermo"/></svg>' + escapeHTML(t('weather.row.temperature')) + ' <span class="rl-unit">&deg;C</span></div>' +
        '<div class="rl r-rain"><svg><use href="#ic-drop"/></svg>' + escapeHTML(t('weather.row.precipitation')) + ' <span class="rl-unit">mm</span></div>' +
        '<div class="rl r-wind"><svg><use href="#ic-flag"/></svg>' + escapeHTML(t('weather.row.wind')) + ' <span class="rl-unit">' + escapeHTML(windUnit) + '</span></div>' +
        '<div class="rl r-gust"><svg><use href="#ic-gust"/></svg>' + escapeHTML(t('weather.row.gusts')) + ' <span class="rl-unit">' + escapeHTML(windUnit) + '</span></div>' +
        '<div class="rl r-dir"><svg><use href="#ic-direction"/></svg>' + escapeHTML(t('weather.row.direction')) + '</div>';
    if (hasMarineData) {
        html += '<div class="rl r-wave"><svg><use href="#ic-wave"/></svg>' + escapeHTML(t('weather.row.wave')) + ' <span class="rl-unit">m</span></div>';
        html += '<div class="rl r-tide"><svg><use href="#ic-tide"/></svg>' + escapeHTML(t('weather.row.tide')) + '</div>';
    }
    return html;
}

function weatherFormatTime(iso) {
    if (!iso) {
        return null;
    }
    // See renderWeatherTimeline()'s comment on the "Z"-encoding convention -
    // sunrise/sunset are naive location-local strings too.
    const d = new Date(iso + 'Z');
    return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
}

/**
 * @param {Date} date
 * @param {{sunrise: ?string, sunset: ?string}} [daily] this date's entry
 *   from data.daily (WeatherService), if any - sunrise sits above the
 *   weekday, sunset below the day-of-month (explicit request: shown here
 *   instead of on the temperature curve, where they were hard to notice).
 */
function buildWeatherDayDividerTile(date, daily) {
    const label = weatherDayLabel(date);
    const sunrise = daily ? weatherFormatTime(daily.sunrise) : null;
    const sunset = daily ? weatherFormatTime(daily.sunset) : null;

    const tile = document.createElement('div');
    tile.className = 'weather-timeline-day-divider-tile';
    // Icon sits closest to the tile's own top/bottom edge on both ends
    // (sunrise: icon then time; sunset: time then icon) so the two sun
    // groups mirror each other around the date in the middle.
    tile.innerHTML =
        (sunrise ? '<div class="sun"><svg><use href="#ic-sunrise"/></svg>' + sunrise + '</div>' : '') +
        '<div class="date"><span class="dow">' + escapeHTML(label.dow) + '</span><span class="dom">' + label.dom + '.</span></div>' +
        (sunset ? '<div class="sun">' + sunset + '<svg><use href="#ic-sunset"/></svg></div>' : '');
    return tile;
}

// todo.md's "Fehlende Daten" - hour.temperature === null is the signal a
// gap couldn't be filled at all (WeatherService::fillHourlyGaps() - see its
// own doc comment), the general-forecast equivalent of the marine block's
// pre-existing `hour.wave_height !== null` idiom just below. Every other
// general field (wind/precipitation/weather_code) is null in exactly the
// same hours, so checking temperature alone is enough to gate all of them.
function isWeatherHourEmpty(hour) {
    return hour.temperature === null;
}

function buildWeatherHourColumn(hour, hourDate, hasMarineData) {
    const col = document.createElement('div');
    col.className = 'weather-timeline-hour-col';

    const noData = isWeatherHourEmpty(hour);
    if (noData) {
        col.classList.add('weather-timeline-hour-col-nodata');
    }

    const isNight = hourDate.getUTCHours() >= 21 || hourDate.getUTCHours() < 6;
    const icon = noData ? null : weatherConditionIcon(hour.weather_code, isNight);

    col.innerHTML =
        '<div class="r-time">' + hour.time.slice(11, 13) + '</div>' +
        '<div class="r-icon" aria-hidden="true">' + (icon ? '<svg><use href="#' + icon + '"/></svg>' : '') + '</div>' +
        (noData
            ? '<div class="r-temp"><span class="t-main">&ndash;</span></div><div class="r-rain"></div>'
            : '<div class="r-temp"><span class="t-main">' + Math.round(hour.temperature) + '&deg;</span><span class="t-feel">' + Math.round(hour.feels_like) + '&deg;</span></div>' +
              '<div class="r-rain' + (hour.precipitation > 0 ? ' has-rain' : '') + '">' + hour.precipitation.toFixed(1) + '</div>');

    const windRow = document.createElement('div');
    windRow.className = 'r-wind';
    if (!noData) {
        windRow.style.backgroundColor = windSpeedColor(hour.wind_speed);
        windRow.textContent = formatWindSpeedValue(hour.wind_speed, settings.windUnit);
    }
    col.appendChild(windRow);

    const gustRow = document.createElement('div');
    gustRow.className = 'r-gust';
    if (!noData) {
        gustRow.style.backgroundColor = windSpeedColor(hour.wind_gusts);
        gustRow.textContent = formatWindSpeedValue(hour.wind_gusts, settings.windUnit);
    }
    col.appendChild(gustRow);

    const dirRow = document.createElement('div');
    dirRow.className = 'r-dir';
    if (!noData && hour.wind_direction !== null && hour.wind_direction !== undefined) {
        // Open-Meteo's wind_direction is the meteorological "from" bearing:
        // the abbreviation names where the wind comes FROM, while the
        // up-pointing arrow is rotated +180deg to show where it blows TO
        // (Windy's convention, verified live).
        if (settings.windDirectionDisplay === WIND_DIRECTION_ARROW) {
            dirRow.innerHTML = '<svg style="transform:rotate(' + (hour.wind_direction + 180) + 'deg)"><use href="#ic-wind-arrow"/></svg>';
            dirRow.title = compassAbbreviation(hour.wind_direction);
        } else {
            dirRow.textContent = compassAbbreviation(hour.wind_direction);
        }
    }
    col.appendChild(dirRow);

    if (hasMarineData) {
        // Always present (empty without a value): the tide curve's row is
        // placed by the sum of the row heights above it, and a tide curve
        // from a national gauge (data.tide_source) can come without any
        // Open-Meteo wave data, e.g. in Hamburg.
        const waveRow = document.createElement('div');
        waveRow.className = 'r-wave';
        waveRow.textContent = hour.wave_height !== null && hour.wave_height !== undefined ? hour.wave_height.toFixed(2) : '';
        col.appendChild(waveRow);
    }

    if (hasMarineData) {
        // Empty on purpose - just reserves the row's height so every column
        // stays the same total height and the tide curve (one continuous
        // path drawn separately, see buildWeatherTideCurve()) lines up
        // under the correct row.
        const tideRow = document.createElement('div');
        tideRow.className = 'r-tide';
        col.appendChild(tideRow);
    }

    return col;
}

// Row heights in DOM order, mirroring the CSS heights in style.css - used
// to compute where the tide curve's row starts (sum of every row above it).
const WEATHER_ROW_HEIGHTS = { time: 20, icon: 22, temp: 30, rain: 18, wind: 22, gust: 22, dir: 18, wave: 18, tide: 34 };

/**
 * 16-point compass abbreviation (22.5deg sectors centered on each point) -
 * localized via weather.compass.0..15 (DE uses O for Ost, EN uses E).
 * @param {number} degrees
 */
function compassAbbreviation(degrees) {
    const index = Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16;
    return t('weather.compass.' + index);
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

/**
 * A local high/low is only ever exactly on an hourly sample by
 * coincidence - Open-Meteo gives hourly points, but the real tide peaks
 * and dips between them. Fits a parabola through the extremum sample and
 * its two immediate neighbors (standard 3-point vertex interpolation)
 * and returns that vertex's estimated true time/value/x-position, rather
 * than just reporting the hourly sample's own (always-:00) timestamp.
 * xAt/timeAt bracket the vertex between whichever two ADJACENT points it
 * falls between, using their real pixel/time gap - not an assumed
 * uniform hour width, since a day-divider tile widens that gap by more
 * than one hour's worth of pixels wherever a date boundary falls.
 */
function interpolateTideExtremum(points, i) {
    const y0 = points[i - 1].value, y1 = points[i].value, y2 = points[i + 1].value;
    const denom = y0 - 2 * y1 + y2;
    let t = denom === 0 ? 0 : 0.5 * (y0 - y2) / denom; // fraction of one hour, offset from point i
    t = Math.max(-0.999, Math.min(0.999, t));
    const value = denom === 0 ? y1 : y1 - (y2 - y0) * (y2 - y0) / (8 * denom);

    // points[i].x is always hour i's own true left edge ("HH:00" exactly,
    // see tidePoints.push()'s own comment), reliable regardless of any
    // day-divider tile sitting to either side of it - so the extremum
    // always belongs to whichever hour's box its clock time actually falls
    // into: hour i itself for t>=0 (time is between i:00 and (i+1):00), or
    // hour i-1 for t<0 (time is between (i-1):00 and i:00 - (1+t) is then
    // the fraction across hour i-1's OWN box, e.g. t=-0.4 means 24 minutes
    // before hour i, i.e. 36 minutes into hour i-1, (1+t)=0.6). Anchoring
    // t<0 on points[i].x instead (an earlier version) and just subtracting
    // |t|*WEATHER_HOUR_COL_WIDTH looks equivalent when hour i-1 is a normal
    // adjacent hour, but breaks the moment hour i is the FIRST hour of a
    // new day: hour i-1 (23:00 the day before) then sits a further ~30px
    // (the divider's own dead space) to the left of "points[i].x - one
    // hour", so subtracting only one hour's width landed inside the
    // divider itself instead of inside hour i-1's own box - confirmed live,
    // the mirror image of the forward-direction bug this replaced.
    const x = t >= 0
        ? points[i].x + t * WEATHER_HOUR_COL_WIDTH
        : points[i - 1].x + (1 + t) * WEATHER_HOUR_COL_WIDTH;
    // points[i].time is the raw hour.time string (see the tidePoints.push()
    // call in renderWeatherTimeline()) - "Z"-encoded per that function's
    // comment, so the returned Date follows the same convention and must be
    // read back with getUTC*(), not getHours()/getMinutes().
    const timeMs = new Date(points[i].time + 'Z').getTime() + t * 3600000;

    return { x: x, value: value, time: new Date(timeMs) };
}

/**
 * The tide row isn't per-cell numbers like the others - it's one
 * continuous curve (an SVG line, optionally filled) spanning every hour
 * column, since a rise/fall shape only reads as a shape when drawn
 * continuously. Points are pixel positions already computed by the
 * caller's main render loop (same x-coordinates the hour columns/day
 * dividers actually ended up at), so the curve always lines up exactly
 * under the (empty) .r-tide placeholder each hour column reserves.
 *
 * Each local high (Flut) and low (Ebbe) gets a dot at its interpolated
 * true position (see interpolateTideExtremum()) plus that exact time as
 * a label - on purpose placed on the INSIDE of the curve (a high's label
 * sits just below its dot, a low's just above), not stacked in a
 * dedicated margin outside the curve's own range, so the row doesn't
 * need extra height reserved purely for labels.
 */
function buildWeatherTideCurve(points, totalWidth) {
    const rowTop = WEATHER_ROW_HEIGHTS.time + WEATHER_ROW_HEIGHTS.icon + WEATHER_ROW_HEIGHTS.temp +
        WEATHER_ROW_HEIGHTS.rain + WEATHER_ROW_HEIGHTS.wind + WEATHER_ROW_HEIGHTS.gust + WEATHER_ROW_HEIGHTS.dir +
        WEATHER_ROW_HEIGHTS.wave;
    const rowHeight = WEATHER_ROW_HEIGHTS.tide;
    const padding = 3; // keeps the curve's own peaks/troughs off the row's top/bottom edge
    // Label baseline distance from its dot, toward the row's center - a
    // high's label sits a bit further from its dot than a low's (more
    // breathing room from the curve line, per explicit request).
    const labelOffsetHigh = 13;
    const labelOffsetLow = 9;

    const values = points.map((p) => p.value);
    const vMin = Math.min.apply(null, values), vMax = Math.max.apply(null, values);
    const vRange = Math.max(0.01, vMax - vMin); // guard against a perfectly flat curve dividing by zero

    const toY = (value) => rowTop + rowHeight - padding - (value - vMin) / vRange * (rowHeight - 2 * padding);
    const lineD = points.map((p, i) => (i === 0 ? 'M' : 'L') + p.x.toFixed(1) + ',' + toY(p.value).toFixed(1)).join(' ');
    const fillD = lineD + ' L' + points[points.length - 1].x.toFixed(1) + ',' + (rowTop + rowHeight) +
        ' L' + points[0].x.toFixed(1) + ',' + (rowTop + rowHeight) + ' Z';

    let markersHTML = '';
    for (let i = 1; i < points.length - 1; i++) {
        const prev = points[i - 1].value, cur = points[i].value, next = points[i + 1].value;
        const isHigh = cur > prev && cur > next;
        const isLow = cur < prev && cur < next;
        if (!isHigh && !isLow) {
            continue;
        }
        const extremum = interpolateTideExtremum(points, i);
        const x = extremum.x.toFixed(1);
        const y = toY(extremum.value);
        const timeLabel = pad2(extremum.time.getUTCHours()) + ':' + pad2(extremum.time.getUTCMinutes());
        const labelY = isHigh ? (y + labelOffsetHigh) : (y - labelOffsetLow);
        markersHTML +=
            '<circle class="weather-timeline-tide-dot' + (isHigh ? ' is-high' : ' is-low') + '" cx="' + x + '" cy="' + y.toFixed(1) + '" r="2.2"/>' +
            '<text class="weather-timeline-tide-label" x="' + x + '" y="' + labelY.toFixed(1) + '">' + timeLabel + '</text>';
    }

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'weather-timeline-tide-curve');
    svg.setAttribute('width', totalWidth);
    svg.setAttribute('height', rowTop + rowHeight);
    svg.setAttribute('viewBox', '0 0 ' + totalWidth + ' ' + (rowTop + rowHeight));
    svg.innerHTML =
        '<path class="weather-timeline-tide-curve-fill" d="' + fillD + '"/>' +
        '<path class="weather-timeline-tide-curve-line" d="' + lineD + '"/>' +
        markersHTML;
    return svg;
}

/**
 * The 7-tile day-glance row right under the panel header - one icon and
 * one daily high per calendar day covered by the forecast, so the whole
 * week is visible before scrolling into the hourly detail below. The icon
 * is the condition at the hour closest to local noon (a day's own hourly
 * icons can vary hour to hour; midday is the usual single-icon convention
 * other weather apps use for a whole-day summary).
 */
function renderWeatherDayGlance(dayGroups) {
    const container = document.getElementById('weatherTimelineDayGlance');
    container.innerHTML = '';
    dayGroups.forEach((day, index) => {
        // "keine Daten" hours (isWeatherHourEmpty()) are excluded from both
        // the daily high and the noon-icon pick - Math.max/reduce would
        // otherwise silently treat a null temperature as 0, corrupting the
        // real high (e.g. beating a genuine negative high) for the sake of
        // an hour that has no data at all.
        const knownHours = day.hours.filter((h) => !isWeatherHourEmpty(h));
        const high = knownHours.length ? Math.round(Math.max.apply(null, knownHours.map((h) => h.temperature))) : null;
        const noonHour = knownHours.length ? knownHours.reduce((best, h) => {
            const hod = new Date(h.time + 'Z').getUTCHours();
            const bestHod = new Date(best.time + 'Z').getUTCHours();
            return Math.abs(hod - 12) < Math.abs(bestHod - 12) ? h : best;
        }) : null;
        const icon = noonHour ? weatherConditionIcon(noonHour.weather_code, false) : null;
        const label = weatherDayLabel(day.date);

        const cell = document.createElement('div');
        cell.className = 'weather-timeline-day-glance-cell' + (index === 0 ? ' is-today' : '');
        cell.innerHTML =
            '<span class="dow">' + escapeHTML(label.dow) + ' ' + label.dom + '.</span>' +
            (icon ? '<svg aria-hidden="true"><use href="#' + icon + '"/></svg>' : '<svg aria-hidden="true"></svg>') +
            '<span class="hi">' + (high !== null ? high + '&deg;' : '&ndash;') + '</span>';
        container.appendChild(cell);
    });
}

/**
 * Forward- then backward-fills null entries with the nearest known value -
 * not a real interpolation, just enough so a chart positioned by index
 * (renderWeatherWeekChart() below) never has to plot a null. Falls back to
 * 0 everywhere only in the pathological case where every value is null.
 *
 * @param {Array<number|null>} values
 * @returns {Array<number>}
 */
function nearestKnownValues(values) {
    const filled = values.slice();
    let last = null;
    for (let i = 0; i < filled.length; i++) {
        if (filled[i] === null) { filled[i] = last; } else { last = filled[i]; }
    }
    let next = null;
    for (let i = filled.length - 1; i >= 0; i--) {
        if (filled[i] === null) { filled[i] = next === null ? 0 : next; } else { next = filled[i]; }
    }
    return filled;
}

/**
 * Week-long temperature curve + wind-strength bar drawn behind the day
 * table, one continuous SVG so the week reads as a single shape rather
 * than 7 disconnected mini-charts (matches the reference the user shared).
 * Built directly from the same hourly[] the detail strip below uses - no
 * separate/approximated dataset, so the curve's peaks always agree with
 * the daily highs shown in the day-glance row above it.
 */
function renderWeatherWeekChart(hourly, dayCount) {
    const VB_W = dayCount * 100, VB_H = 60;
    const CURVE_TOP = 5, CURVE_BOTTOM = 38, BAR_Y = 44, BAR_H = 12;

    // A "keine Daten" hour (see isWeatherHourEmpty()/WeatherService::
    // fillHourlyGaps()) has no temperature/wind_speed to plot - but this
    // curve draws one continuous shape positioned by INDEX across the whole
    // week (matching the hour-strip's columns below it), so a null value
    // can't just be filtered out without shifting every later point's x
    // position out of alignment. nearestKnownValues() bridges the (rare -
    // only when even the Open-Meteo fallback failed) gap with the nearest
    // known reading instead, purely for this chart's own continuity - the
    // real null stays null in hourly[] itself, this never feeds back into it.
    const temps = nearestKnownValues(hourly.map((h) => h.temperature));
    const tMin = Math.min.apply(null, temps), tMax = Math.max.apply(null, temps);
    const tRange = Math.max(0.1, tMax - tMin); // guard against a flat week dividing by zero

    const points = hourly.map((h, i) => {
        const x = i / (hourly.length - 1) * VB_W;
        const y = CURVE_BOTTOM - (temps[i] - tMin) / tRange * (CURVE_BOTTOM - CURVE_TOP);
        return [x, y];
    });
    const lineD = points.map((p, i) => (i === 0 ? 'M' : 'L') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
    const fillD = lineD + ' L' + VB_W + ',' + CURVE_BOTTOM + ' L0,' + CURVE_BOTTOM + ' Z';

    // 0°C reference: clamped into the curve's vertical band so the gradient
    // stop below is always valid, even for an all-above/all-below-zero week
    // (the dashed line itself is only drawn when the week actually straddles it).
    const zeroY = Math.min(CURVE_BOTTOM, Math.max(CURVE_TOP, CURVE_BOTTOM - (0 - tMin) / tRange * (CURVE_BOTTOM - CURVE_TOP)));
    const showZeroLine = tMin < 0 && tMax > 0;
    const zeroFrac = ((zeroY - CURVE_TOP) / (CURVE_BOTTOM - CURVE_TOP) * 100).toFixed(1);

    const windSpeeds = nearestKnownValues(hourly.map((h) => h.wind_speed));
    const stops = hourly.map((h, i) => {
        const pct = (i / (hourly.length - 1) * 100).toFixed(1);
        return '<stop offset="' + pct + '%" stop-color="' + windSpeedColor(windSpeeds[i]) + '"/>';
    }).join('');

    let ticks = '';
    for (let day = 1; day < dayCount; day++) {
        const tx = day * 100;
        ticks += '<line class="weather-timeline-week-chart-tick" x1="' + tx + '" y1="2" x2="' + tx + '" y2="' + (BAR_Y + BAR_H) + '"/>';
    }

    const svg = document.getElementById('weatherTimelineWeekChart');
    svg.setAttribute('viewBox', '0 0 ' + VB_W + ' ' + VB_H);
    svg.innerHTML =
        '<defs>' +
            '<linearGradient id="weatherWeekWindGrad" x1="0" y1="0" x2="1" y2="0">' + stops + '</linearGradient>' +
            '<linearGradient id="weatherWeekTempGrad" x1="0" y1="0" x2="0" y2="1">' +
                '<stop offset="0%" class="weather-timeline-week-chart-temp-fill-warm"/>' +
                '<stop offset="' + zeroFrac + '%" class="weather-timeline-week-chart-temp-fill-warm"/>' +
                '<stop offset="' + zeroFrac + '%" class="weather-timeline-week-chart-temp-fill-cold"/>' +
                '<stop offset="100%" class="weather-timeline-week-chart-temp-fill-cold"/>' +
            '</linearGradient>' +
        '</defs>' +
        '<rect class="weather-timeline-week-chart-today-band" x="0" y="0" width="100" height="' + VB_H + '"/>' +
        ticks +
        '<path class="weather-timeline-week-chart-temp-fill" d="' + fillD + '" fill="url(#weatherWeekTempGrad)"/>' +
        '<path class="weather-timeline-week-chart-temp-line" d="' + lineD + '"/>' +
        (showZeroLine ? '<line class="weather-timeline-week-chart-zero-line" x1="0" y1="' + zeroY.toFixed(1) + '" x2="' + VB_W + '" y2="' + zeroY.toFixed(1) + '"/>' : '') +
        '<rect x="0" y="' + BAR_Y + '" width="' + VB_W + '" height="' + BAR_H + '" rx="4" fill="url(#weatherWeekWindGrad)"/>';
}
