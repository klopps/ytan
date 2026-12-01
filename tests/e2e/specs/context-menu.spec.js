const { test, expect, settleMapAt } = require('../fixtures');

/**
 * POI/Route/Area creation is already covered by poi.spec.js/route.spec.js/
 * area.spec.js, so here the three overlays are seeded directly via the
 * API (fast, deterministic) and the test focuses purely on the
 * right-click -> contextMenu behavior itself (map-core.js/poi.js/route.js/
 * area.js's 'contextmenu' listeners - see CLAUDE.md's long-press notes:
 * desktop right-click uses the native browser contextmenu event, the
 * custom long-press hit-testing is a touch-only fallback not exercised
 * here).
 */
const LAT = 54.1;
const LNG = 12.1;

test.describe('Context menus', () => {
  test('right-clicking a POI marker opens its context menu with Edit/Delete', async ({ loggedInPage: page, request, baseURL }) => {
    const token = await page.evaluate(() => localStorage.getItem('ytan_token'));
    const created = await request.post('/api/v1/pois', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        poitype_id: 2,
        name: 'E2E Context Menu POI',
        description: '',
        public: 0,
        latitude: LAT,
        longitude: LNG,
        url: '',
      },
    });
    expect(created.ok()).toBeTruthy();

    await page.reload();
    await page.waitForFunction(() => typeof mapInitialized !== 'undefined' && mapInitialized === true, null, { timeout: 20_000 });
    // The POIs load asynchronously after the map - right-clicking before
    // this POI's marker is on the map hits the empty map (map context menu)
    // instead; that race made this test fail intermittently.
    await page.waitForFunction((name) => pois.some((p) => p && p.name === name), 'E2E Context Menu POI', { timeout: 20_000 });
    await settleMapAt(page, LAT, LNG, 15);
    // POI markers are only built/shown around the visible area once zoomed
    // in (applyPoiTypeVisibility(), after the map's 'idle') - wait until this
    // one is on the map and its icon has actually loaded: the marker's <img>
    // has no fixed size, so before that it is 0x0 px and the click lands on
    // the map (seen with the single-threaded php -S test server).
    await page.waitForFunction((name) => {
      const i = pois.findIndex((p) => p && p.name === name);
      const marker = markers[pois[i].id];
      const img = marker && marker.getMap() && marker.real.advanced.querySelector('img');
      return img && img.complete && img.getBoundingClientRect().height > 0;
    }, 'E2E Context Menu POI', { timeout: 20_000 });

    // A POI marker's `position` LatLng maps to the BOTTOM-CENTER of its
    // icon (setPoi()'s YtanMarker gets no iconAnchor for this type -
    // marker.js, AdvancedMarkerElement's bottom-center default, the same
    // as the old google.maps.Marker's), not its visual center - clicking exactly at the map's
    // center pixel (== the marker's LatLng pixel, since settleMapAt()
    // centered on it) lands just below the icon, on the empty map
    // underneath, and hits the generic map context menu instead. The
    // vendored icon is 32x37px (markers/poi_2_mapicons.png) - offsetting
    // up by half its height lands inside the drawn icon.
    const mapBox = await page.locator('#map').boundingBox();
    await page.mouse.click(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2 - 18, { button: 'right' });

    const items = page.locator('.contextMenuItem');
    await expect(items.first()).toBeVisible({ timeout: 10_000 });
    // weather + edit + move + delete, since this POI is owned by the
    // logged-in e2e user - see poi.js's showPoiContextMenu().
    expect(await items.count()).toBeGreaterThanOrEqual(4);
    const icons = await page.locator('.contextMenuItem .material-icons-round').allTextContents();
    expect(icons).toContain('edit');
    expect(icons).toContain('delete');
    expect(icons).toContain('open_with');

    // "Move" starts the move mode: draggable marker + second toolbar.
    await page.locator('.contextMenuItem', { hasText: 'open_with' }).click();
    await expect(page.locator('#secondToolbar')).toBeVisible();
    await expect(page.locator('#secondToolbar [data-on-click="saveMovedPoi()"]')).toBeVisible();
    await page.locator('#secondToolbar [data-on-click="cancelMovePoi()"]').click();
    await expect(page.locator('#secondToolbar')).toBeHidden();
  });

  test('right-clicking a route polyline opens its context menu', async ({ loggedInPage: page, request }) => {
    const token = await page.evaluate(() => localStorage.getItem('ytan_token'));
    const points = [{ lat: LAT, lng: LNG }, { lat: LAT + 0.01, lng: LNG + 0.01 }];
    const created = await request.post('/api/v1/routes', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: 'E2E Context Menu Route',
        description: '',
        public: 0,
        length: 1000,
        points: JSON.stringify(points),
        color: '#BF409F',
      },
    });
    expect(created.ok()).toBeTruthy();

    await page.reload();
    await page.waitForFunction(() => typeof mapInitialized !== 'undefined' && mapInitialized === true, null, { timeout: 20_000 });
    // Center exactly on the route's first vertex - guaranteed to sit ON
    // the polyline itself, unlike an arbitrary point along the segment.
    await settleMapAt(page, points[0].lat, points[0].lng, 15);

    const mapBox = await page.locator('#map').boundingBox();
    await page.mouse.click(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2, { button: 'right' });

    const items = page.locator('.contextMenuItem');
    await expect(items.first()).toBeVisible({ timeout: 10_000 });
  });

  test('right-clicking an area polygon opens its context menu', async ({ loggedInPage: page, request }) => {
    const token = await page.evaluate(() => localStorage.getItem('ytan_token'));
    const points = [
      { lat: LAT, lng: LNG },
      { lat: LAT + 0.01, lng: LNG },
      { lat: LAT, lng: LNG + 0.01 },
    ];
    const created = await request.post('/api/v1/areas', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: 'E2E Context Menu Area',
        description: '',
        public: 0,
        points: JSON.stringify(points),
        color: '#3388FF',
        opacity: 0.35,
        zindex: 1,
      },
    });
    expect(created.ok()).toBeTruthy();

    await page.reload();
    await page.waitForFunction(() => typeof mapInitialized !== 'undefined' && mapInitialized === true, null, { timeout: 20_000 });
    await settleMapAt(page, points[0].lat, points[0].lng, 15);

    const mapBox = await page.locator('#map').boundingBox();
    await page.mouse.click(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2, { button: 'right' });

    const items = page.locator('.contextMenuItem');
    await expect(items.first()).toBeVisible({ timeout: 10_000 });
  });

  test('the menu of an empty map point lists its items in the fixed order', async ({ loggedInPage: page }) => {
    await page.waitForFunction(() => typeof mapInitialized !== 'undefined' && mapInitialized === true, null, { timeout: 20_000 });
    // an empty patch of the Atlantic: no POI, route or area of another spec can be under the click
    await settleMapAt(page, 40.0, -30.0, 5);

    const mapBox = await page.locator('#map').boundingBox();
    await page.mouse.click(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2, { button: 'right' });
    await expect(page.locator('.contextMenuItem').first()).toBeVisible({ timeout: 10_000 });

    // weather data, wind, rain radar, Windy, Windy's radar, eniro.se, create POI, etmal reach (the AR view comes last, on touch devices only)
    const registered = await page.evaluate(() => mapContextMenuItems.map((i) => i.labelKey).filter((k) => k !== 'ar.context_menu'));
    expect(registered).toEqual([
      'weather.context_menu.item',
      'wind.context_menu.toggle_item',
      'radar.context_menu.toggle_item',
      'weather.context_menu.windy_item',
      'radar.context_menu.open_windy_radar_item',
      'map.context_menu.eniro_item',
      'poi.context_menu.create_item',
      'etmal.context_menu',
    ]);
    // and the menu shows them in that order - without eniro.se, the Atlantic is outside its maps
    const expected = registered.filter((k) => k !== 'map.context_menu.eniro_item');
    const shown = await page.locator('.contextMenuItem').allInnerTexts();
    const labels = await page.evaluate((keys) => keys.map((k) => t(k)), expected);
    expect(shown.slice(0, expected.length).map((s) => s.replace(/^\S+\s*/, '').trim())).toEqual(labels.map((s) => s.trim()));
  });

  test('inside eniro.se\'s maps the menu offers the point on eniro.se, in hybrid mode', async ({ loggedInPage: page }) => {
    await page.waitForFunction(() => typeof mapInitialized !== 'undefined' && mapInitialized === true, null, { timeout: 20_000 });
    // open water in the Stockholm archipelago, used by no other spec
    await settleMapAt(page, 59.30, 18.70, 12);

    const mapBox = await page.locator('#map').boundingBox();
    await page.mouse.click(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2, { button: 'right' });
    await expect(page.locator('.contextMenuItem').first()).toBeVisible({ timeout: 10_000 });

    const [windyRadar, eniro] = await page.evaluate(() => [t('radar.context_menu.open_windy_radar_item'), t('map.context_menu.eniro_item')]);
    const shown = (await page.locator('.contextMenuItem').allInnerTexts()).map((s) => s.replace(/^\S+\s*/, '').trim());
    expect(shown.indexOf(eniro)).toBe(shown.indexOf(windyRadar.trim()) + 1);

    // window.open() is answered with a popup; the URL is checked, eniro.se itself is never loaded
    await page.context().route('https://www.eniro.se/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }));
    const [popup] = await Promise.all([
      page.context().waitForEvent('page'),
      page.locator('.contextMenuItem', { hasText: eniro }).click(),
    ]);
    await popup.waitForURL(/eniro\.se/);
    const url = new URL(popup.url());
    expect(url.origin + url.pathname).toBe('https://www.eniro.se/kartor');
    expect(url.searchParams.get('l')).toBe('hybrid');
    expect(url.searchParams.get('z')).toBe('12');
    const [lat, lng] = url.searchParams.get('c').split(',').map(Number);
    expect(lat).toBeCloseTo(59.30, 2);
    expect(lng).toBeCloseTo(18.70, 2);
    await popup.close();
  });
});
