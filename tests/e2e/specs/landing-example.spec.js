const { test, expect, settleMapAt, loginInBrowser, apiAdminToken } = require('../fixtures');

/**
 * Landing examples tool (landing-example.js, admins only): switched on in
 * the profile, a toolbar button; every map click sets a point with a menu
 * "++"/"+-"/"--"/x, after "--" a second click = reed width, a right-click =
 * description dialog. Examples are private type-2 POIs named
 * "TRAINING POI TYPE 2" whose description starts with the code
 * (tools/landing/export_sites.php reads them by that).
 */
const LAT = 57.12;   // open water in the Kattegat, used by no other spec
const LNG = 11.45;
const NAME = 'TRAINING POI TYPE 2';

/** Map pixel `dx` px right / `dy` px down of the map's centre. */
async function mapPoint(page, dx, dy = 0) {
  const box = await page.locator('#map').boundingBox();
  return { x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 + dy };
}

/** A map click like a person's: move there, wait, click (a click right after another is a dblclick for Maps). */
async function clickMap(page, dx, dy = 0, button = 'left') {
  const p = await mapPoint(page, dx, dy);
  await page.mouse.move(p.x, p.y);
  await page.waitForTimeout(600);
  await page.mouse.click(p.x, p.y, { button });
}

/** Waits until the training POIs have synced (real ids) and returns their rows from pois[]. */
async function syncedExamples(page, count) {
  await page.waitForFunction(({ name, count }) =>
    pois.filter((p) => p && p.name === name && p.id > 0).length >= count, { name: NAME, count }, { timeout: 15_000 });
  return page.evaluate((name) => pois.filter((p) => p && p.name === name && p.id > 0)
    .map((p) => ({ id: p.id, description: p.description, poitype_id: Number(p.poitype_id), public: Number(p.public) })), NAME);
}

test.describe('Landing examples tool', () => {
  test('an admin records ++, -- with reed width and -- with a description in a row', async ({ page, request, baseURL }) => {
    await loginInBrowser(page, request, baseURL, '/', { admin: true });
    const adminToken = await apiAdminToken(request);
    const before = await page.evaluate((name) => pois.filter((p) => p && p.name === name).length, NAME);
    const created = [];

    try {
      // the profile switch shows the toolbar button
      await expect(page.locator('#landingExampleButton')).toBeHidden();
      await page.evaluate(() => { toggleMenu(); showUserWindow(); });
      await page.locator('label:has(#landingExampleToggle)').click();
      await expect(page.locator('#landingExampleToggle')).toBeChecked();
      await page.evaluate(() => closeMenu());
      await expect(page.locator('#landingExampleButton')).toBeVisible();

      await settleMapAt(page, LAT, LNG, 15);
      await page.locator('#landingExampleButton').click();
      await expect(page.locator('#landingExampleButton')).toHaveClass(/active/);
      await expect(page.locator('#landingExampleFinishBtn')).toBeVisible();
      // the browser's own context menu stays shut on the map while the tool is on
      // (Playwright's right-click never shows it - checked on the native event instead)
      const prevented = await page.evaluate(() => {
        const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 });
        map.getDiv().querySelector('.gm-style').dispatchEvent(ev);
        return ev.defaultPrevented;
      });
      expect(prevented).toBe(true);

      // 1) "++": saved at once
      await clickMap(page, -200, 80);
      await page.locator(`[data-on-click="landingExampleChoose('++');"]`).click();
      let rows = await syncedExamples(page, before + 1);

      // 2) "--" + second point 100 px to the right: "-- Schilf N m"
      await clickMap(page, 0, 80);
      await page.locator(`[data-on-click="landingExampleChoose('--');"]`).click();
      await expect(page.locator('#landingExampleNoReedBtn')).toBeVisible();
      await clickMap(page, 100, 80);
      rows = await syncedExamples(page, before + 2);

      // 3) "--" + right-click: description dialog
      await clickMap(page, 200, 80);
      await page.locator(`[data-on-click="landingExampleChoose('--');"]`).click();
      // Maps opens the dialog on the right button's mouseup, the browser's 'contextmenu'
      // follows on the dialog overlay - it must be suppressed there too (seen in a real browser)
      await page.evaluate(() => {
        window.__ctxShown = [];
        window.addEventListener('contextmenu', (e) => { if (!e.defaultPrevented) window.__ctxShown.push(String(e.target.className)); });
      });
      await clickMap(page, 250, 80, 'right');
      await expect(page.locator('.confirm-dialog-textarea')).toBeVisible();
      expect(await page.evaluate(() => window.__ctxShown)).toEqual([]);
      await page.locator('.confirm-dialog-textarea').fill('Felsstufe 1 m');
      await page.locator('.confirm-dialog-confirm').click();
      rows = await syncedExamples(page, before + 3);
      created.push(...rows.map((r) => r.id));

      const descriptions = rows.map((r) => r.description);
      expect(descriptions).toContain('++');
      expect(descriptions.some((d) => /^-- Schilf \d+ m$/.test(d))).toBeTruthy();
      expect(descriptions).toContain('-- Felsstufe 1 m');
      for (const r of rows) {
        expect(r.poitype_id).toBe(2);
        expect(r.public).toBe(0);
      }
      // stored on the server as such
      const reed = rows.find((r) => /^-- Schilf/.test(r.description));
      const res = await request.get('/api/v1/pois/' + reed.id, { headers: { Authorization: `Bearer ${adminToken}` } });
      expect(res.ok()).toBeTruthy();
      const server = (await res.json()).data;
      expect(server.name).toBe(NAME);
      expect(server.description).toMatch(/^-- Schilf \d+ m$/);
      const metres = Number(server.description.match(/(\d+)/)[1]);
      expect(metres).toBeGreaterThan(5); // 100 px at zoom 15 ~ 160 m at this latitude
      expect(metres).toBeLessThan(400);

      // 4) x drops the point: nothing saved, the tool stays on
      await clickMap(page, -100, -60);
      await page.locator('[data-on-click="landingExampleDiscard();"]').click();
      await page.waitForTimeout(500);
      expect(await page.evaluate((name) => pois.filter((p) => p && p.name === name).length, NAME)).toBe(before + 3);
      await expect(page.locator('#landingExampleButton')).toHaveClass(/active/);

      // 5) the toolbar button ends it
      await page.locator('#landingExampleButton').click();
      await expect(page.locator('#landingExampleButton')).not.toHaveClass(/active/);
      await expect(page.locator('#secondToolbar')).toBeHidden();
    } finally {
      // also the ones of a run that failed half-way (the admin's rows are not reset between runs)
      const ids = await page.evaluate((name) => pois.filter((p) => p && p.name === name && p.id > 0).map((p) => p.id), NAME).catch(() => []);
      for (const id of new Set([...created, ...ids])) {
        await request.delete('/api/v1/pois/' + id, { headers: { Authorization: `Bearer ${adminToken}` } });
      }
    }
  });

  test('an ordinary user sees neither the switch nor the button', async ({ loggedInPage: page }) => {
    await page.evaluate(() => { toggleMenu(); showUserWindow(); });
    await expect(page.locator('#userEditProfileBtn')).toBeVisible();
    await expect(page.locator('#landingExampleToggle')).toHaveCount(0);
    await expect(page.locator('#landingExampleButton')).toBeHidden();
  });
});
