/**
 * Landing examples tool (todo.md "Tool für Anlandebeispiele", admins only):
 * records test sites for the landing search (tools/landing) with one or two
 * map clicks. Switched on per device in the profile (settings.landingExampleTool,
 * settings cookie), it adds a button to #editToolbar; while that button is
 * active every map click sets a point and opens a small menu there:
 *   "++" landing with a place to stay overnight, "+-" landing without one,
 *   "--" no landing, "x" drop the point.
 * After "--" a second click marks where the reed in front of the landing ends
 * (description "-- Schilf N m"); a right-click / long press (or the toolbar's
 * "without reed") asks for a description instead.
 *
 * Every example is a private landing site POI (type 2) named
 * LANDING_EXAMPLE_NAME whose description STARTS with the code -
 * tools/landing/export_sites.php reads the test set by exactly that
 * (REGEXP '^(\+\+|\+-|--)', the rest of the first line is the reason), so the
 * name and the "Schilf" text are fixed, never translated.
 *
 * The tool stays on until its button is clicked again, so many examples can
 * be recorded in a row. It sets shapeEditorActive (ui.js) like the route/area
 * editors: other map elements and the map context menu stay inert meanwhile;
 * map-core.js asks landingExampleRightClick() first on a right-click / long
 * press, ui.js's editorKeydown() asks landingExampleEscape() on ESC.
 */

const LANDING_EXAMPLE_NAME = 'TRAINING POI TYPE 2';
const LANDING_EXAMPLE_CODES = ['++', '+-', '--'];

// Material Symbols "flag" (classic 24 px set, path of the vendored icon font's glyph)
const LANDING_EXAMPLE_ICON_SVG = '<svg viewBox="0 0 24 24"><path d="M14.4 6 14 4H5v17h2v-7h5.6l.4 2h7V6z"/></svg>';

let landingEx = {
    active: false,
    stage: 'idle',     // 'idle' | 'menu' (point 1 set, menu open) | 'second' (waiting for the reed end) | 'dialog'
    p1: null,          // google.maps.LatLng
    marker1: null,     // YtanMarker at point 1
    line: null,        // dashed google.maps.Polyline point 1 -> mouse / point 2
    clickListener: null,
    moveListener: null,
    menu: null,        // own InfoWindow (the shared contextMenu has no closeclick handling of ours)
    distance: null,    // metres point 1 -> mouse while waiting for point 2
    dialogOpenedAt: 0, // Date.now() when the description dialog opened (landingExampleContextMenu())
};

/** Admin + switched on in the profile: the toolbar button shows. */
function landingExampleAvailable() {
    return typeof user !== 'undefined' && user.id !== null && user.is_admin === true
        && typeof settings !== 'undefined' && settings.landingExampleTool === true;
}

/**
 * Shows/hides #landingExampleButton - after login, /auth/me (applyUserData()),
 * logout, loading the settings cookie and the profile switch. Ends a running
 * tool when it is no longer available.
 */
function updateLandingExampleButton() {
    var button = document.getElementById('landingExampleButton');
    if (!button) {
        return;
    }
    var available = landingExampleAvailable();
    button.style.display = available ? '' : 'none';
    if (!available && landingEx.active) {
        landingExampleStop();
    }
}

/** Profile switch (user.js). */
function toggleLandingExampleTool(checked) {
    settings.landingExampleTool = !!checked;
    try {
        saveSettings();
    } catch (err) {
        log('toggleLandingExampleTool: saveSettings() failed', LOG_WARN, err);
    }
    updateLandingExampleButton();
}

/** The toolbar button: switches the tool on or off. */
function landingExampleBtnClick() {
    var button = document.getElementById('landingExampleButton');
    if (!button || button.classList.contains('disabled')) {
        return;
    }
    if (landingEx.active) {
        landingExampleStop();
    } else {
        landingExampleStart();
    }
}

function landingExampleStart() {
    if (!landingExampleAvailable()) {
        return;
    }
    landingEx.active = true;
    landingEx.stage = 'idle';
    document.getElementById('landingExampleButton').classList.add('active');
    landingEx.clickListener = google.maps.event.addListener(map, 'click', landingExampleMapClick);
    document.addEventListener('contextmenu', landingExampleContextMenu, true);
    map.setOptions({ draggableCursor: 'crosshair' });
    disableAreaButton();
    disableRouteButton();
    disablePoiButton();
    editMode(true);
    showSecondToolbar('landingExampleButton'); // also sets shapeEditorActive
}

function landingExampleStop() {
    landingExampleDiscard();
    landingEx.active = false;
    landingEx.stage = 'idle';
    if (landingEx.clickListener) {
        google.maps.event.removeListener(landingEx.clickListener);
        landingEx.clickListener = null;
    }
    document.removeEventListener('contextmenu', landingExampleContextMenu, true);
    var button = document.getElementById('landingExampleButton');
    if (button) {
        button.classList.remove('active');
    }
    map.setOptions({ draggableCursor: '' });
    enableAreaButton();
    enableRouteButton();
    if (user.id !== null) {
        enablePoiButton();
    }
    editMode(false);
    hideSecondToolbar();
    document.getElementById('secondToolbar').style.top = ''; // the phone layout's own row (landingExampleRenderToolbar())
}

/** Drops the point in progress (marker, line, menu) and waits for the next one. */
function landingExampleDiscard() {
    if (landingEx.menu) {
        landingEx.menu.close();
    }
    if (landingEx.marker1) {
        landingEx.marker1.setMap(null);
        landingEx.marker1 = null;
    }
    if (landingEx.line) {
        landingEx.line.setMap(null);
        landingEx.line = null;
    }
    if (landingEx.moveListener) {
        google.maps.event.removeListener(landingEx.moveListener);
        landingEx.moveListener = null;
    }
    landingEx.p1 = null;
    landingEx.distance = null;
    if (landingEx.active) {
        landingExampleSetStage('idle');
    }
}

function landingExampleSetStage(stage) {
    landingEx.stage = stage;
    if (landingEx.active) {
        landingExampleRenderToolbar();
    }
}

function landingExampleMapClick(event) {
    if (!landingEx.active) {
        return;
    }
    if (landingEx.stage === 'dialog') {
        return; // e.g. the finger lifting after the long press that opened the dialog
    }
    if (landingEx.stage === 'second') {
        landingExampleSecondPoint(event.latLng);
        return;
    }
    // 'idle', or 'menu' with a click elsewhere: (re)start at the new point
    landingExampleDiscard();
    landingExampleFirstPoint(event.latLng);
}

function landingExampleFirstPoint(latLng) {
    landingEx.p1 = latLng;
    landingEx.marker1 = new YtanMarker({
        position: latLng,
        map: map,
        iconUrl: 'markers/poi_2_' + ICONSET + '.png',
        id: null,
    });
    landingExampleShowMenu(latLng);
}

function landingExampleShowMenu(latLng) {
    if (!landingEx.menu) {
        landingEx.menu = new google.maps.InfoWindow();
        // the menu's own x = drop the point (close() from code fires no closeclick)
        landingEx.menu.addListener('closeclick', function () {
            if (landingEx.stage === 'menu') {
                landingExampleDiscard();
            }
        });
    }
    var item = function (onclick, code, label) {
        return '<div class="contextMenuItem" data-on-click="' + onclick + '"><span class="landing-ex-code">' + code + '</span>' + label + '</div>';
    };
    landingEx.menu.setContent(
        '<div class="contextMenuTitle">' + t('landing_example.menu_title') + '</div>' +
        item("landingExampleChoose('++');", '++', t('landing_example.code_good_overnight')) +
        item("landingExampleChoose('+-');", '+-', t('landing_example.code_good')) +
        item("landingExampleChoose('--');", '--', t('landing_example.code_bad')) +
        item('landingExampleDiscard();', '<i class="material-icons-round">close</i>', t('landing_example.cancel_point'))
    );
    landingEx.menu.setPosition(latLng);
    landingEx.menu.open(map);
    landingExampleSetStage('menu');
}

/** A menu entry: "++"/"+-" are saved at once, "--" waits for the reed end. */
function landingExampleChoose(code) {
    if (landingEx.stage !== 'menu' || !landingEx.p1 || LANDING_EXAMPLE_CODES.indexOf(code) < 0) {
        return;
    }
    landingEx.menu.close();
    if (code !== '--') {
        landingExampleSave(code);
        return;
    }
    landingEx.line = new google.maps.Polyline({
        map: map,
        path: [landingEx.p1, landingEx.p1],
        clickable: false,
        strokeOpacity: 0,
        icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#ffffff', scale: 2 }, offset: '0', repeat: '8px' }],
    });
    landingEx.moveListener = google.maps.event.addListener(map, 'mousemove', function (event) {
        if (landingEx.stage !== 'second' || !landingEx.line) {
            return;
        }
        landingEx.line.setPath([landingEx.p1, event.latLng]);
        landingEx.distance = google.maps.geometry.spherical.computeDistanceBetween(landingEx.p1, event.latLng);
        var status = document.getElementById('landingExampleStatus');
        if (status) {
            status.textContent = t('landing_example.status_second_distance', { distance: Math.round(landingEx.distance) });
        }
    });
    landingExampleSetStage('second');
}

/** Second click after "--": the reed width = distance point 1 -> point 2. */
function landingExampleSecondPoint(latLng) {
    var metres = Math.round(google.maps.geometry.spherical.computeDistanceBetween(landingEx.p1, latLng));
    landingExampleSave('--', 'Schilf ' + metres + ' m');
}

/**
 * Right-click / long press on the map (map-core.js asks this before its own
 * handling): while waiting for the reed end it means "no second point" -
 * ask for the description. True = handled, the map context menu stays shut.
 */
function landingExampleRightClick() {
    if (!landingEx.active) {
        return false;
    }
    if (landingEx.stage === 'second') {
        landingExampleWithoutReed();
    }
    return true; // the tool is on: no map context menu
}

/**
 * The browser's own context menu (document, capture phase, only while the
 * tool is on). Maps fires its 'rightclick' already on the right button's
 * mouseup - which opens the description dialog - and the browser's
 * 'contextmenu' comes AFTER it, by then targeting the dialog overlay under
 * the mouse, outside the map: so the menu is suppressed for anything inside
 * the map AND for the first second after the dialog opened. A right-click
 * inside the map is handled here too (if Maps' 'rightclick' already did,
 * the stage is 'dialog' and the call does nothing; same for a touch long
 * press resolved first by map-core.js's own document listener).
 */
function landingExampleContextMenu(domEvent) {
    if (!landingEx.active) {
        return;
    }
    var inMap = map.getDiv().contains(domEvent.target);
    var justOpened = Date.now() - landingEx.dialogOpenedAt < 1000;
    if (!inMap && !justOpened) {
        return;
    }
    domEvent.preventDefault();
    if (inMap) {
        domEvent.stopPropagation();
        landingExampleRightClick();
    }
}

/** "--" without a second point: the description is asked for. */
function landingExampleWithoutReed() {
    if (landingEx.stage !== 'second') {
        return;
    }
    if (landingEx.line) {
        landingEx.line.setMap(null);
        landingEx.line = null;
    }
    if (landingEx.moveListener) {
        google.maps.event.removeListener(landingEx.moveListener);
        landingEx.moveListener = null;
    }
    landingExampleSetStage('dialog');
    landingEx.dialogOpenedAt = Date.now();
    showTextDialog(t('landing_example.dialog_message'), {
        confirmLabel: t('landing_example.dialog_save'),
        cancelLabel: t('common.cancel'),
    }).then(function (text) {
        if (!landingEx.active || landingEx.stage !== 'dialog') {
            return;
        }
        if (text === null) {
            landingExampleDiscard();
            return;
        }
        landingExampleSave('--', text);
    });
}

/**
 * Saves the example as a POI through the normal local-first path
 * (poi.js's createPoiLocal(): offline queue + sync), then waits for the
 * next point - the tool stays on.
 */
function landingExampleSave(code, reason) {
    var position = landingEx.p1;
    if (!position) {
        return;
    }
    var text = (reason || '').trim();
    var description = text === '' ? code : code + ' ' + text;
    createPoiLocal({
        id: null,
        user_id: user.id,
        poitype_id: 2,
        name: LANDING_EXAMPLE_NAME,
        description: escapeHTML(description),
        url: '',
        latitude: position.lat(),
        longitude: position.lng(),
        direction: null,
        characteristic: null,
        sector_characteristic: null,
        public: 0,
        updated_at: null,
    });
    showToast(t('landing_example.saved', { description: description }), 'success');
    landingExampleDiscard();
}

/**
 * ESC (ui.js's editorKeydown()): drops the point in progress, or - with no
 * point in progress - ends the tool. False when the tool is off.
 */
function landingExampleEscape() {
    if (!landingEx.active || landingEx.stage === 'dialog') {
        return false;
    }
    if (landingEx.stage === 'menu' || landingEx.stage === 'second') {
        landingExampleDiscard();
    } else {
        landingExampleStop();
    }
    return true;
}

/**
 * The second toolbar while the tool is on (ui.js's showSecondToolbar()
 * delegates here): icon, status text, "without reed" (waiting for point 2
 * only) and "finish". Without the status text when it does not fit beside
 * the search button (narrow phones).
 */
function landingExampleRenderToolbar() {
    var secondToolbar = document.getElementById('secondToolbar');
    secondToolbar.classList.remove('second-toolbar-stacked');
    secondToolbar.style.top = '';
    var editToolbarRect = document.getElementById('editToolbar').getBoundingClientRect();
    secondToolbar.style.right = (editToolbarRect.width + 10 + 8) + 'px';
    secondToolbar.style.display = 'flex';

    var build = function (compact) {
        var status = landingEx.stage === 'second' ? t('landing_example.status_second') : t('landing_example.status_idle');
        var html = '<div class="second-toolbar-icon" title="' + t('landing_example.toolbar_title') + '">' + LANDING_EXAMPLE_ICON_SVG + '</div>';
        if (!compact) {
            html += '<div id="landingExampleStatus" class="second-toolbar-length landing-ex-status">' + status + '</div>';
        }
        if (landingEx.stage === 'second') {
            html += '<button type="button" id="landingExampleNoReedBtn" class="second-toolbar-end-btn" data-on-click="landingExampleWithoutReed()">' + t('landing_example.without_reed') + '</button>';
        }
        html += '<button type="button" id="landingExampleFinishBtn" class="second-toolbar-end-btn" title="' + t('landing_example.finish') + '" data-on-click="landingExampleStop()">' + t('landing_example.finish') + '</button>';
        secondToolbar.innerHTML = html;
    };
    build(false);
    var searchRight = document.getElementById('mapSearchWrapper').getBoundingClientRect().right;
    if (secondToolbar.getBoundingClientRect().left < searchRight + 8) {
        build(true);
    }
    if (secondToolbar.getBoundingClientRect().left < searchRight + 8) {
        // still too wide (phones, "without reed" shown): a row of its own under #editToolbar
        build(false);
        secondToolbar.style.right = '10px';
        secondToolbar.style.top = (editToolbarRect.bottom + 8) + 'px';
    }
    setShapeEditorActive(true);
}
