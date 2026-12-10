/**
 * Side menu, toolbars, cookie menu and generic edit-button state.
 */

function showToolbar() {
    document.getElementById("editToolbar").style.display = "inline-block";
}



/**
 * Full-screen panels (cookie/legal/user-admin menus) sit visually behind
 * editToolbar's z-index, so it must be hidden for as long as any one of
 * them is open. Tracked with a counter (rather than a plain boolean) so two
 * panels opened back-to-back can't have the second one's close prematurely
 * reveal the toolbar while the first is still open. Uses `visibility`
 * rather than `display` so it doesn't fight the unrelated street-view
 * show/hide logic in map-core.js, which toggles `display` on the same
 * element.
 */
var openPanelCount = 0;

function panelOpened() {
    openPanelCount++;
    document.getElementById("editToolbar").style.visibility = "hidden";
    document.getElementById("mapSearchWrapper").style.visibility = "hidden";
}

function panelClosed() {
    openPanelCount = Math.max(0, openPanelCount - 1);
    if (openPanelCount === 0) {
        document.getElementById("editToolbar").style.visibility = "";
        document.getElementById("mapSearchWrapper").style.visibility = "";
    }
}


/**
 * Map search box (magnifying-glass toggle -> input backed by
 * AutocompleteSuggestion/own-POI search, see map-core.js). Collapsing clears
 * the typed text and the results dropdown, but leaves a dropped search
 * marker in place, since the marker represents the last found result
 * independent of whether the box is expanded.
 */
function toggleMapSearch() {
    var container = document.getElementById("mapSearchContainer");
    var input = document.getElementById("mapSearchInput");
    var expanding = !container.classList.contains("expanded");

    container.classList.toggle("expanded", expanding);

    // Below 640px the expanded search pill's dropdown zone overlaps
    // #editToolbar's fixed top-right position - fade it out (opacity, see
    // style.css) for as long as the search box is open. Uses a CSS class
    // rather than panelOpened()/panelClosed()'s inline style.visibility, so
    // the two hide-reasons compose correctly instead of one clobbering the
    // other: panelClosed() only ever *clears* its own inline override,
    // which then falls back to this class if it's still applied.
    if (window.matchMedia("(max-width: 640px)").matches) {
        document.getElementById("editToolbar").classList.toggle("hidden-for-search", expanding);
    }

    if (expanding) {
        input.focus();
    } else {
        input.value = "";
        resetSearchState();
    }
}


/**
 * Cookie-Menu
 *
 * Opens the same way as Tours/Users/Legal (slides in over the still-open
 * drawer via slideInPanel()/pushMenuLeft() rather than closeMenu() first,
 * with a back-arrow instead of a close-X) - see the
 * #touradminmenu/#useradminmenu/#legalmenu/#cookiemenu comment in style.css.
 */

function openCookieMenu() {
    slideInPanel('cookiemenu');
    pushMenuLeft();
    panelOpened();
}

function closeCookieMenu() {
    slideOutPanel('cookiemenu');
    unpushMenuLeft();
    panelClosed();
}


/**
 * Legal-Menu (About / Imprint / Privacy Notice)
 *
 * Content stays in its own template file (templates/about.php,
 * templates/imprint.php, templates/privacy.php); we just fetch the
 * rendered page and show its body inline instead of navigating to it.
 *
 * Opens the same way as Tours/Users (slides in over the still-open drawer
 * via slideInPanel()/pushMenuLeft() rather than closeMenu() first, with a
 * back-arrow instead of a close-X) - see the #touradminmenu/#useradminmenu/
 * #legalmenu comment in style.css.
 */

function openLegalMenu(url, title) {
    var container = document.getElementById("legalmenu-content");
    container.innerHTML = "";
    document.getElementById("legalmenu-title").textContent = title;
    slideInPanel('legalmenu');
    pushMenuLeft();
    panelOpened();

    // no-store: this fetch's response depends on the current UI locale
    // (the server renders /about per the settings cookie), but the URL
    // itself never changes - without this, the browser's HTTP cache can
    // keep serving a stale response from before a language switch (a
    // plain reload doesn't necessarily revalidate a fetch()-initiated
    // request, only a hard reload reliably does), showing the old
    // language until the user happens to hard-refresh.
    fetch(url, { cache: 'no-store' })
        .then(function (response) { return response.text(); })
        .then(function (html) {
            var doc = new DOMParser().parseFromString(html, "text/html");
            container.innerHTML = doc.body.innerHTML;
        })
        .catch(function (err) {
            container.innerHTML = "<p>" + t('common.failed_to_load_content') + "</p>";
            log('openLegalMenu() failed', LOG_ERROR, err);
        });
}

function closeLegalMenu() {
    slideOutPanel('legalmenu');
    unpushMenuLeft();
    panelClosed();
}


/**
 * The user guide (/help) in a full-screen panel. An iframe rather than the
 * fetch-and-inject openLegalMenu() does: the guide's search/table-of-contents
 * script has to run, and a fetched fragment loses its scripts. The frame is
 * loaded on first open (a language switch reloads the page, so a stale frame
 * can't outlive it).
 */
var helpMenuLoadedUrl = null;

function openHelpMenu(url, title) {
    var frame = document.getElementById("helpmenu-frame");
    document.getElementById("helpmenu-title").textContent = title;
    if (helpMenuLoadedUrl !== url) {
        frame.src = url;
        helpMenuLoadedUrl = url;
    }
    slideInPanel('helpmenu');
    pushMenuLeft();
    panelOpened();
}

function closeHelpMenu() {
    slideOutPanel('helpmenu');
    unpushMenuLeft();
    panelClosed();
}


/**
 * Menü
 */

function closeMenu() {
    document.getElementById("sidemenu").style.marginLeft = "-335px";
    // Reopening should always land back on the main menu, not wherever the
    // user last drilled into - delayed until #sidemenu's own 0.5s slide-out
    // transition has finished, so the screen-stack snapping back to root is
    // never visible mid-close.
    if (typeof navMenuReset === 'function') {
        window.setTimeout(navMenuReset, 500);
    }

    // Mirrors toggleMapSearch()'s own hide-reason below 640px (same
    // .hidden-for-menu rule, style.css) - only below that width does the
    // open drawer's max-width:85vw reach far enough right to get under
    // #editToolbar's fixed top-right position.
    if (window.matchMedia("(max-width: 640px)").matches) {
        document.getElementById("editToolbar").classList.remove("hidden-for-menu");
    }
}

function openMenu() {
    document.getElementById("sidemenu").style.marginLeft = "0";

    if (window.matchMedia("(max-width: 640px)").matches) {
        document.getElementById("editToolbar").classList.add("hidden-for-menu");
    }
}

/**
 * Purely visual companion to opening the Tours/Users panels (tour-admin.js's
 * openTourAdminMenu()/admin-user.js's openUserAdminMenu()) directly over the
 * drawer - adds the same "pushed fully off to the left" look
 * (.sidemenu-pushed-left, style.css) that navMenuGoTo() already gives a
 * nav-screen like Site Settings when it slides in a sub-screen, so opening
 * either panel reads the same way instead of the drawer just sitting there
 * static while the panel wipes in over it. Independent of margin-left
 * (openMenu()/closeMenu()'s own open/closed state) so it composes safely
 * either way - if the drawer was already closed, this is invisible.
 *
 * Uses `left` (style.css), not `transform` - a `transform` on a
 * position:fixed element, even briefly mid-transition, makes some mobile
 * Chrome builds permanently miscompute the page's own layout viewport
 * width (confirmed by direct testing: window.innerWidth reports far wider
 * than the real device width from the moment a transform is applied, and
 * never recovers even after the transform is later removed - so cleaning
 * up after the fact, tried first, doesn't help). `left` is a plain layout
 * property and doesn't trigger it.
 */
function pushMenuLeft() {
    document.getElementById("sidemenu").classList.add("sidemenu-pushed-left");
}

function unpushMenuLeft() {
    document.getElementById("sidemenu").classList.remove("sidemenu-pushed-left");
}

var panelSlideTimers = {}; // one pending "display:none once closed" timeout per panel id

/**
 * Slides a Tours/Users-style panel (#touradminmenu/#useradminmenu,
 * style.css) in from the right via `left`, not `transform` - see
 * pushMenuLeft() above for why. The panel's default closed state is
 * display:none (a position:fixed box left sitting at left:100% still counts
 * toward the page's own scrollable width, confirmed by testing - no
 * ancestor overflow clips it out), so this un-hides it first and forces a
 * reflow before starting the `left` transition - otherwise the browser can
 * batch "now visible" and "now at left:0" into a single frame with no
 * visible slide, since you can't transition out of display:none.
 */
function slideInPanel(id) {
    var el = document.getElementById(id);
    clearTimeout(panelSlideTimers[id]);
    el.style.display = 'block'; // not '' - that would just fall back to the stylesheet's display:none
    void el.offsetWidth; // force a reflow so the off-screen state paints before the transition starts
    el.style.left = '0';
}

/**
 * Slides the panel back out, then sets display:none once the 0.35s
 * transition (matching that rule's own duration) finishes - see
 * slideInPanel() above for why display:none matters here.
 */
function slideOutPanel(id) {
    var el = document.getElementById(id);
    el.style.left = '100%';
    clearTimeout(panelSlideTimers[id]);
    panelSlideTimers[id] = window.setTimeout(function () {
        el.style.display = 'none';
    }, 350);
}

function hideMenu() {
    document.getElementById("sidemenu").style.display = "none";
    document.getElementById("sidemenu-toggle").style.display = "none";
}

function unhideMenu() {
    document.getElementById("sidemenu").style.display = "block";
    document.getElementById("sidemenu-toggle").style.display = "flex";
}

function toggleMenu() {
    var sidemenu = document.getElementById("sidemenu");

    if (sidemenu.style.marginLeft.charAt(0) == "0") {
        closeMenu();
    } else {
        openMenu();
    }
}

function hideEditToolbar() {
    document.getElementById("editToolbar").style.display = "none";
}

function unhideEditToolbar() {
    document.getElementById("editToolbar").style.display = "block";
}


function toggleDisabled(elementId) {
    var element = document.getElementById(elementId);
    element.disabled = !element.disabled;
}

function revokeConsent() {
    deleteCookie(SETTINGS_COOKIE);
    // The pre-2026-10-16 name too - an explicit "forget everything" may also
    // remove a leftover old cookie.
    deleteCookie(LEGACY_SETTINGS_COOKIE);
    deleteCookie("gdpr_accepted");
    // The JWT lives in localStorage, not a cookie (see api-client.js), so
    // it survives the deleteCookie() calls above on its own - revoking
    // consent must still log the user out, not just forget map/UI settings.
    Ytan.setToken(null);
    sessionStorage.removeItem('user');
    window.location.assign(window.location.href);
}


/**
 * Same glyphs as the #editToolbar create-buttons in app.php (exact
 * Material Symbols Rounded path data - "route"/"add_location"/"pentagon" -
 * the vendored icon font doesn't have route/pentagon, see CLAUDE.md).
 * Kept here too since this toolbar's content is generated dynamically.
 */
const TOOLBAR_ICON_SVG = {
    routeButton: '<svg viewBox="0 -960 960 960"><path d="M247-167q-47-47-47-113v-327q-35-13-57.5-43.5T120-720q0-50 35-85t85-35q50 0 85 35t35 85q0 39-22.5 69.5T280-607v327q0 33 23.5 56.5T360-200q33 0 56.5-23.5T440-280v-400q0-66 47-113t113-47q66 0 113 47t47 113v327q35 13 57.5 43.5T840-240q0 50-35 85t-85 35q-50 0-85-35t-35-85q0-39 22.5-70t57.5-43v-327q0-33-23.5-56.5T600-760q-33 0-56.5 23.5T520-680v400q0 66-47 113t-113 47q-66 0-113-47Zm-7-513q17 0 28.5-11.5T280-720q0-17-11.5-28.5T240-760q-17 0-28.5 11.5T200-720q0 17 11.5 28.5T240-680Zm480 480q17 0 28.5-11.5T760-240q0-17-11.5-28.5T720-280q-17 0-28.5 11.5T680-240q0 17 11.5 28.5T720-200ZM240-720Zm480 480Z"/></svg>',
    poiButton: '<svg viewBox="0 -960 960 960"><path d="M440-520v80q0 17 11.5 28.5T480-400q17 0 28.5-11.5T520-440v-80h80q17 0 28.5-11.5T640-560q0-17-11.5-28.5T600-600h-80v-80q0-17-11.5-28.5T480-720q-17 0-28.5 11.5T440-680v80h-80q-17 0-28.5 11.5T320-560q0 17 11.5 28.5T360-520h80Zm40 334q122-112 181-203.5T720-552q0-109-69.5-178.5T480-800q-101 0-170.5 69.5T240-552q0 71 59 162.5T480-186Zm-28 74q-14-5-25-15-65-60-115-117t-83.5-110.5q-33.5-53.5-51-103T160-552q0-150 96.5-239T480-880q127 0 223.5 89T800-552q0 45-17.5 94.5t-51 103Q698-301 648-244T533-127q-11 10-25 15t-28 5q-14 0-28-5Zm28-448Z"/></svg>',
    areaButton: '<svg viewBox="0 -960 960 960"><path d="M298-200h364l123-369-305-213-305 213 123 369Zm0 80q-26 0-47-15t-29-40L99-543q-8-26 0-51t30-40l305-214q21-14 46-14t46 14l305 214q22 15 30 40t0 51L738-175q-8 25-29 40t-47 15H298Zm182-371Z"/></svg>',
};

/**
 * The small toolbar shown while creating/editing a Route, POI or Area.
 * Styled to match #editToolbar (same pill shape/background/shadow) and
 * positioned a fixed gap to its left, recomputed on every show since it
 * depends on #editToolbar's rendered width.
 */
function showSecondToolbar(elementId) {
    var secondToolbar = document.getElementById('secondToolbar');

    log('showSecondToolbar(' + elementId + ')', LOG_INFO);

    if (!['areaButton', 'poiButton', 'routeButton', 'poiMove', 'landingExampleButton'].includes(elementId)) {
       return;
    }

    // Landing examples tool: its toolbar follows the tool's state (landing-example.js).
    if (elementId === 'landingExampleButton') {
        landingExampleRenderToolbar();
        return;
    }

    // Moving an existing POI: no form, so save and cancel both live here.
    if (elementId === 'poiMove') {
        // Text buttons when they fit between the search button and #editToolbar,
        // otherwise (narrow phones) icon-only buttons.
        var buildMoveToolbar = function (iconsOnly) {
            secondToolbar.innerHTML =
                '<div class="second-toolbar-icon" title="' + t('toolbar.moving_poi') + '">' + TOOLBAR_ICON_SVG.poiButton + '</div>' +
                '<button type="button" class="second-toolbar-end-btn' + (iconsOnly ? ' second-toolbar-icon-only' : '') + '" title="' + t('toolbar.save') + '" data-on-click="saveMovedPoi()">' +
                    (iconsOnly ? '<i class="material-icons-round">check</i>' : t('toolbar.save')) + '</button>' +
                '<button type="button" class="second-toolbar-end-btn' + (iconsOnly ? ' second-toolbar-icon-only' : '') + '" title="' + t('toolbar.cancel') + '" data-on-click="cancelMovePoi()">' +
                    (iconsOnly ? '<i class="material-icons-round">close</i>' : t('toolbar.cancel')) + '</button>';
        };
        var moveEditToolbarRect = document.getElementById('editToolbar').getBoundingClientRect();
        secondToolbar.style.right = (moveEditToolbarRect.width + 10 + 8) + 'px';
        secondToolbar.style.display = "flex";

        buildMoveToolbar(false);
        var searchRight = document.getElementById('mapSearchWrapper').getBoundingClientRect().right;
        if (secondToolbar.getBoundingClientRect().left < searchRight + 8) {
            buildMoveToolbar(true);
        }
        return;
    }

    // Route: length, the two "on water" buttons (signed in only) and END. On
    // narrow phones the text button turns into an icon, and if even that does
    // not fit beside the search button the two water buttons move into a
    // second row below.
    if (elementId === 'routeButton') {
        var routeEditToolbarRect = document.getElementById('editToolbar').getBoundingClientRect();
        secondToolbar.style.right = (routeEditToolbarRect.width + 10 + 8) + 'px';
        secondToolbar.style.display = "flex";
        var searchEdge = document.getElementById('mapSearchWrapper').getBoundingClientRect().right;
        var buildRouteToolbar = function (variant) { // 0 = one row, 1 = the checkbox in a second row
            secondToolbar.innerHTML = routeSecondToolbarHtml(variant);
            secondToolbar.classList.toggle('second-toolbar-stacked', variant >= 1);
            updateSecondToolbarLength();
        };
        secondToolbar.style.top = '';
        for (var variant = 0; variant <= 1; variant++) {
            buildRouteToolbar(variant);
            if (secondToolbar.getBoundingClientRect().left >= searchEdge + 8) {
                break;
            }
        }
        setShapeEditorActive(true);
        return;
    }
    secondToolbar.classList.remove('second-toolbar-stacked');
    secondToolbar.style.top = '';

    var labels = {
        routeButton: { title: t('toolbar.editing_route'), action: t('toolbar.finish_editing'), onclick: 'showRouteEditWindow(' + measureTool.index + ', null)' },
        poiButton: { title: t('toolbar.editing_poi'), action: t('toolbar.cancel'), onclick: 'cancelEditPoi()' },
        areaButton: { title: t('toolbar.editing_area'), action: t('toolbar.finish_editing'), onclick: 'showAreaEditWindow(' + measureTool.index + ', null)' },
    };
    var label = labels[elementId];

    // A route shows its running total length instead of the type icon (the
    // length is what you want to see while drawing; the toolbar's context is
    // obvious from the route being drawn).
    var lead = elementId === 'routeButton'
        ? '<div id="secondToolbarLength" class="second-toolbar-length" title="' + label.title + '"></div>'
        : '<div class="second-toolbar-icon" title="' + label.title + '">' + TOOLBAR_ICON_SVG[elementId] + '</div>';
    secondToolbar.innerHTML =
        lead +
        '<button type="button" class="second-toolbar-end-btn" data-on-click="' + label.onclick + '">' + label.action + '</button>';
    updateSecondToolbarLength();

    var editToolbarRect = document.getElementById('editToolbar').getBoundingClientRect();
    secondToolbar.style.right = (editToolbarRect.width + 10 + 8) + 'px';
    secondToolbar.style.display = "flex";
    setShapeEditorActive(elementId === 'routeButton' || elementId === 'areaButton');
}

/**
 * The route toolbar's markup. variant 0: text "END"; 1: check icon instead
 * (narrow phones); 2: icon and the two water buttons in a second row
 * (CSS .second-toolbar-stacked).
 */
function routeSecondToolbarHtml(variant) {
    var finish = '<button type="button" class="second-toolbar-end-btn" title="' + t('toolbar.finish_editing') + '" data-on-click="showRouteEditWindow(' + measureTool.index + ', null)">' + t('toolbar.finish_editing') + '</button>';
    var head = '<div id="secondToolbarLength" class="second-toolbar-length" title="' + t('toolbar.editing_route') + '"></div>';
    var live = '';
    if (typeof user !== 'undefined' && user.id !== null) {
        live ='<span class="second-toolbar-check" title="' + t('toolbar.autoroute_live') + '"><input type="checkbox" id="secondToolbarLiveBtn"' + (autorouteLive ? ' checked' : '') + ' data-on-change="toggleAutorouteLive()"><label for="secondToolbarLiveBtn">' + t('toolbar.autoroute_live_label') + '</label></span>';
    }
    if (variant === 1) { // the checkbox in a second row
        return '<div class="second-toolbar-row">' + head + finish + '</div>' + (live ? '<div class="second-toolbar-row">' + live + '</div>' : '');
    }
    return head + live + finish;
}

/**
 * Refreshes the route length shown in the second toolbar from measureTool -
 * called when the toolbar is built and on every measureTool 'measure_change'
 * (map-core.js), i.e. each added/moved/removed vertex. A no-op while the
 * toolbar isn't showing a route.
 */
function updateSecondToolbarLength() {
    var element = document.getElementById('secondToolbarLength');
    if (element && measureTool) {
        // measureTool.length keeps the last line's value until the first change
        var hasLine = measureTool.points && measureTool.points.length >= 2;
        element.textContent = formatDistance(hasLine ? (measureTool.length || 0) : 0, settings.unit);
    }
}

/**
 * ESC on the desktop cancels drawing/changing a route, drawing/changing an
 * area and placing a new POI, without a question (user requests 2026-11-26):
 * only in the editor itself (the second toolbar shown), never with an edit
 * window open - each feature's xEditorEscape() (route.js, area.js, poi.js)
 * checks its own state and cancels. Never when ESC belongs to something
 * else: a dialog, an open context menu (the waypoint menu), a text field
 * (the map search). Called from initMap().
 */
function initEditorKeys() {
    // Capture phase: runs BEFORE route-selection.js's ESC listener (bubble phase), which clears
    // the selection - afterwards routeEditorEscape() would see none and cancel the editor too.
    document.addEventListener('keydown', editorKeydown, true);
}

function editorKeydown(event) {
    if (event.key !== 'Escape') {
        return;
    }
    if (document.querySelector('.confirm-dialog-overlay')) {
        return;
    }
    // an open context menu (e.g. the waypoint menu): ESC is for it (not routeSplitPending - it
    // stays set when that menu is closed with its x)
    if (infoWindowOpen(contextMenu)) {
        return;
    }
    var target = event.target;
    if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable
        || (target.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset)$/i.test(target.type)))) {
        return;
    }
    if (routeEditorEscape() || areaEditorEscape() || poiEditorEscape() || landingExampleEscape()) {
        event.preventDefault();
    }
}

/** True while `buttonId`'s editor is active and the second toolbar shows it. */
function editorToolbarActive(buttonId) {
    var button = document.getElementById(buttonId);
    var toolbar = document.getElementById('secondToolbar');
    return !!button && button.classList.contains('active') && !!toolbar && toolbar.style.display !== 'none';
}

function infoWindowOpen(infoWindow) {
    return !!infoWindow && !!(infoWindow.isOpen || infoWindow.getMap());
}

function hideSecondToolbar() {
    document.getElementById('secondToolbar').style.display = "none";
    setShapeEditorActive(false);
    if (typeof autorouteLiveReset === 'function') {
        autorouteLiveReset(); // route.js
    }
    if (typeof routeSelReset === 'function') {
        routeSelReset(); // route-selection.js
    }
}

// True while a route or area is being drawn/edited (second toolbar shown).
// Clicks/right-clicks on other map elements (POIs, routes, areas, Google's
// own POIs, the map context menu) stay without function then, or they would
// open windows/menus on top of the line being edited.
var shapeEditorActive = false;

function setShapeEditorActive(active) {
    shapeEditorActive = active;
    if (typeof map !== 'undefined' && map && map.setClickableIcons) {
        map.setClickableIcons(!active);
    }
}

function disablePoiButton() {
    document.getElementById('poiButton').classList.remove('active');
    document.getElementById('poiButton').classList.add('disabled');
    google.maps.event.removeListener(mapClickListener);
    map.setOptions({draggableCursor:''});
}

function enablePoiButton() {
    document.getElementById('poiButton').classList.remove('active');
    document.getElementById('poiButton').classList.remove('disabled');
}

function disableRouteButton() {
    document.getElementById('routeButton').classList.remove('active');
    document.getElementById('routeButton').classList.add('disabled');
}

function enableRouteButton() {
    document.getElementById('routeButton').classList.remove('disabled');
}

function disableAreaButton() {
    document.getElementById('areaButton').classList.remove('active');
    document.getElementById('areaButton').classList.add('disabled');
}

function enableAreaButton() {
    document.getElementById('areaButton').classList.remove('disabled');
}

/**
 * Shows/hides the persistent "please update the app" banner and the
 * body.app-update-required CSS hooks that grey out the create/save entry
 * points (see style.css) - fired once by api-client.js's checkAppCompat()
 * the first time any API response (success or error) comes back tagged as
 * incompatible, via the `ytan:app-update-required` CustomEvent listened for
 * below. Only ever called with `true` - api-client.js's appUpdateRequired
 * flag is sticky for the rest of the page load (only actually updating the
 * app and reloading clears it), so there's no hide path to wire up.
 */
function setAppUpdateRequired() {
    const banner = document.getElementById('appUpdateBanner');
    banner.style.display = 'flex';
    document.body.classList.add('app-update-required');

    // #map's own height depends on --top-banner-offset (style.css) rather
    // than a hardcoded value, since the banner wraps to two lines on a
    // narrow phone in landscape - measure the banner's real rendered
    // height instead of assuming one. google.maps.event.trigger(...,
    // 'resize') is required here because this height change comes from a
    // CSS variable, not an actual window resize - the Maps API only
    // re-lays-out its tiles automatically for the latter.
    document.documentElement.style.setProperty('--top-banner-offset', banner.getBoundingClientRect().height + 'px');
    // Both guarded: this can fire before GDPR consent/loadGoogleMaps() ever
    // ran (e.g. the very first GET /auth/me on a cold, pre-consent load),
    // in which case there's no map instance yet to resize at all - the
    // #map height still gets its --top-banner-offset correctly once the
    // map is eventually created, no separate catch-up needed.
    if (typeof google !== 'undefined' && typeof map !== 'undefined' && map) {
        google.maps.event.trigger(map, 'resize');
    }
}

document.addEventListener('ytan:app-update-required', setAppUpdateRequired);
