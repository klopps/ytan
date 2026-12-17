# YTAN REST API (`/api/v1`)

JSON in, JSON out. Successful responses are `{"data": ...}`; errors are
`{"error": {"message": "..."}}` with a non-2xx HTTP status.

## Auth

Stateless JWT bearer tokens (no server-side session). Include
`Authorization: Bearer <token>` on every request that needs a logged-in user.

| Method | Path | Auth | Body | Notes |
|---|---|---|---|---|
| POST | `/auth/login` | - | `{username, password}` | Returns `{token, expires_at, user}`. 429 (`auth.too_many_attempts`) after 10 failed attempts for the username or 50 from the IP within 15 minutes |
| POST | `/auth/forgot-password` | - | `{identifier}` | Always the same generic answer; 429 after 3 requests for the identifier or 10 from the IP per hour (counted whether or not the account exists) |
| PUT | `/auth/password` | required | `{current_password, new_password}` | Signs out every session and returns `{message, token, expires_at, user}` - the caller continues with the new token |
| POST | `/auth/logout-all` | required | - | "Sign out on all devices": every token issued so far becomes invalid; returns `{token, expires_at, user}` for the calling device |
| GET | `/auth/me` | required | - | Returns the user's current data from the database (same fields as the token claims, plus `pending_email*`), not the stale token payload |
| GET | `/auth/default-speed` | required | - | `{data: {default_speed_kmh: number\|null}}` |
| PUT | `/auth/default-speed` | required | `{default_speed_kmh}` | Usual paddling speed in km/h (0.5-30, one decimal) for the watch's initial ETA and the route check; empty/0/null clears it |
| GET | `/auth/account-deletion` | required | - | `{data: {preview: {private: {tour, route, area, poi}, public: {...}, successor}, blocked: null\|"account.last_admin"\|"account.no_successor", pending_expires_at: string\|null}}` |
| POST | `/auth/account-deletion` | required | `{password}` | Asks for the account's deletion: mails a link valid 60 minutes (`/confirm-account-deletion?token=...`); returns `{data: {pending_expires_at}}`. 401 wrong password (counts as a failed login), 422 `account.*`, 502 `account.mail_failed` (nothing stays pending) |
| DELETE | `/auth/account-deletion` | required | - | Withdraws a pending request; the mailed link stops working |
| POST | `/auth/confirm-account-deletion` | - | `{token}` | Deletes the account (the token is the proof): private POIs/routes/areas/tours with their photos are deleted, public ones move to the successor admin (`ytan` in any casing, else the smallest admin id; recorded routes lose `recorded_at`/duration). Returns `{data: {deleted, transferred, successor}}`; 422 `auth.link_expired` |

`/auth/me` also carries `pending_account_deletion_expires_at`.

There is no `/auth/logout` endpoint: "logging out" on one device just means
the client discards the token it's holding. Every token carries the user's
`token_version` as claim `tv`; a password change/reset, an admin setting the
password and `/auth/logout-all` raise it, which makes every older token
answer 401 (tokens from before this claim existed count as `tv` 0).

## Pagination

`GET /pois`, `GET /routes` (scope-based, not `?tour_id=`), `GET /areas`,
`GET /tours` and `GET /users` all accept optional `limit`/`offset` query
params. Omit both to get the full unpaginated result set for the given scope
(the historical, still-default behavior every existing caller relies on).
When `limit` is given (clamped to 1-500), the response gains a `meta` object
alongside `data`: `{"total": <matching rows across all pages>, "limit": ...,
"offset": ...}` - `total` reflects the same scope/search/filters as `data`,
just without the limit applied, so a client can compute page count from it.

## POIs

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/pois?scope=public\|mine\|mine_public\|all` | scope-dependent | `mine`/`mine_public`/`all` require auth; `all` requires `is_admin`; see Pagination above. The rows carry `data_source` (code) but not the joined `source_name/url/license/license_url/attribution` of single-POI responses - those come once per source in a top-level `data_sources: {code: {name, url, license, license_url, attribution}}` (`{}` when none). Every POI row (list, single, create/update answers) carries `water`: `[sea, river, lake]` distances in metres from `poi_water_distance` (each `null` = farther than 100 km), or `null` when none are stored; create/update answer with the values just computed |
| GET | `/pois/bounds` | - | `{max_lat, min_lat, max_lng, min_lng}` across all POIs |
| GET | `/pois/{id}` | - | |
| POST | `/pois` | required | body: `poitype_id, name, description, public, latitude, longitude, url`, plus `direction` (camps/campsites, 16 chars of `0`/`1`/`2`; an explicit `null` = wind shelter not known, no WSI is stored - used by the campsite import) or `characteristic`/`sector_characteristic`/`international_id` (lighthouses; `international_id` is stored without spaces and kept as is when a request leaves it out; a lighthouse in a response also carries `imported_at`, the time of the lighthouse list import that created or overwrote it - `null` for one drawn by hand - which an ordinary edit keeps) |
| PUT | `/pois/{id}` | required, owner or admin | same body as POST |
| DELETE | `/pois/{id}` | required, owner or admin | |

## Routes / Areas

Same CRUD shape as POIs, under `/routes` and `/areas`:
`GET ?scope=public|mine|mine_public`, `GET /{id}`, `POST`, `PUT /{id}`, `DELETE /{id}`.
`GET /routes?tour_id={id}` returns the routes belonging to a tour instead of
filtering by scope, and is never paginated (a tour's own route list is
inherently small).

Route body: `name, description, public, length, points (JSON-encoded array of {lat,lng}), color`.
Optionally, for a GPS-recorded route (set at creation only - `PUT` ignores
both, see `RouteRepository::update()`): `recorded_at` (datetime, UTC),
`recording_duration_seconds` (int, total elapsed time including pauses).
A response also carries the joined `recorded_by_username` alongside those
two fields when they're set. All three are only ever present in a response
for a caller who is `is_admin` or has the `route_view_recording` right -
every other caller (including the route's own owner and anonymous
requests) gets the route with these three keys removed entirely rather
than nulled, so the payload shape itself doesn't reveal whether a route
was recorded (see `RouteController::redactRecordingInfo()`).
`POST /routes/{id}/split` - owner or admin; `{points: [{lat, lng}, ...]
(the line as currently edited), index (an inner waypoint), name_suffixes:
[s1, s2], expected_updated_at?}`. The route keeps waypoints 0..index with
name + s1; a new route of the same owner gets index..end with name + s2 and
everything else copied (description, public, color, recorded_at/
recording_duration_seconds, copies of all photos) and follows the route in
every tour. Lengths are computed server-side. 201 with
`{routes: [{id, name, updated_at}, {id, name, updated_at}]}`
(`RouteSplitController`).

`POST /routes/autoroute/check` - signed in; `{points: [{lat, lng}, ...]}` (2-5000
positions, at most 300 km): are start and end usable for autorouting? 200 with
`{ok, problems[]}`, problems = `start_not_covered` / `end_not_covered` (outside
the countries of the water index, or no index), `start_on_land` /
`end_on_land` (more than 100 m from known water). The client opens its dialog
only for `ok`. `POST /routes/autoroute` - signed in; `{points, shore_m?,
max_m?, enabled?}` (`shore_m` 0-2000 m wanted minimum distance from the shore,
`max_m` 0-5000 m wanted maximum distance, 0 = none, `enabled` = whether both
apply; all become the user's preferences, a value equal to the admin default is
stored as "default"): the line with every stretch over land - and, when
enabled, nearer to the shore or farther from it - replaced by a detour over
water (`Autorouter`: land/water from the side of the nearest shore line, A* on
a local grid, then straightened; start/end zones exempt). The goal is a safe
AND short way between the given points: the minimum distance is a cost
(narrow passages are still used, warning `clearance_relaxed`), the maximum is
only a soft cost (up to twice as expensive beyond it), so open water that
cannot be avoided is crossed directly; a detour starts a little before the
bad stretch so it can leave the line on a tangent. Stateless, nothing is
stored. 200 with `{points: [{lat, lng}], changed_sections, length_before,
length_after, warnings: [{code: no_path|clearance_relaxed|truncated, lat?,
lng?}]}`; 422 `autoroute.start_on_land` etc. (start/end checked again),
`autoroute.too_long`, `autoroute.points_invalid`; 429 above 15 requests per user
and 10 minutes. `scan: true` on `/check` (only answered for `ok`) adds
`land_m`, the metres of the line over land (the client asks "put it on water?"
before saving a route when it is 150 m or more). `segment: true` on
`POST /routes/autoroute` (live mode / waypoint menu of the route editor, usually
2 points): the user's SAVED preferences are used and left alone (the body's
`shore_m`/`max_m`/`enabled` are ignored), no 422 for an unusable start/end but
the line unchanged with warning `{code: "not_usable", problems: [...]}`, own limit
of 200 requests per user and 10 minutes (`autoroute_seg`).
`GET /auth/autoroute` / `PUT /auth/autoroute` - the user's
preferences: `{shore_m, custom, max_m, max_custom, enabled, default_m,
default_max_m}` (`shore_m`/`max_m` null on PUT = use the admin default; keys
left out are kept).

**Etmal** (`WaterReachController`, signed in): `GET /auth/etmal` -> `{etmal_km,
default_km, min_km: 5, max_km: 60}`; `PUT /auth/etmal {etmal_km}` - a whole
number 5-60, never empty (422 `etmal.invalid`). A new user starts with
`app_settings.etmal_km` (admin: `PUT /settings/etmal {etmal_km}`, 5-60), existing
users keep theirs when it changes. `POST /water/reach {lat, lng}` - the reach
lines over water from there for the caller's etmal (`WaterReach`: land/water grid
from the water index, shortest way over water, no wind/current): `{mode:
"distance", etmal_km, cell_m, lines: [{km, main, paths: [[{lat, lng}, ...], ...]}]}`
- one line per 5 km (per 10 km above an etmal of 30 km) plus the etmal (`main:
true`); a closed path repeats its first point, a path ends at the shore.

With wind and current: `POST /water/reach {lat, lng, timed: {start, current_kmh?,
tidal_current_kmh?}}` - `start` = unix seconds, from an hour ago to 7 days ahead
(422 `etmal.start_invalid`; `timed` not an object = `etmal.timed_invalid`), the
currents 0-10 km/h, null = the Routencheck rules' defaults (422
`route_check.current_invalid`). Duration = etmal / the profile's default speed
(6 km/h without one), at most 24 h. `WaterReach::reachTimed()`: time-dependent
shortest way, headwind slows and tailwind helps (`headwind_slowdown`, 0.3-1.5 x
the speed), river current along river lines, tidal current in tidal rivers
(HW/NW of the Routencheck's tide sources); wind from the wind layer's data
(`storage/wind`), else the weather forecast at 3 x 3 points. Answer: `{mode:
"timed", etmal_km, speed_kmh, start, end, duration_min, cell_m, lines: [{hours,
main, paths}], wind: {direction (from, degrees, null = calm), speed_ms, gust_ms,
source: "wind"|"forecast", model} | null, current: {river, tidal,
tidal_without_times, tides: [{station, source, attribution}]}, current_kmh:
{river, tidal, river_default, tidal_default}}` - a line per full hour (none
within 30 minutes of the end) plus the duration (`main`). 422 `etmal.too_slow`
when the computation exceeds 25 s.

Both: 422 `etmal.on_land`, `etmal.not_covered` (outside the water index's
countries), `etmal.too_large`, `etmal.position_invalid`; limit 20 per user and 10
minutes (`water_reach`, 429).

`POST /routes/{id}/merge` - owner or admin of BOTH routes; `{other_id,
name (1-150 characters), expected_updated_at?, other_expected_updated_at?}`.
Route `{id}` stays: it gets the joined line, the new length and `name`, and
keeps description, public, color and recording data. Only end points are
joined (`RouteMerger`): of the four start/end pairs an identical one wins,
else the closest; route `{id}` keeps its direction, the other one is
reversed when needed. Identical points are kept once (`join: "shared"`),
points closer than `app_settings.route_merge_midpoint_m` (default 10 m)
become their midpoint (`"midpoint"`), otherwise a connecting segment is
added (`"segment"`). The other route is deleted; its photos are copied up
to the 5-photo limit, and in its tours route `{id}` takes its place (or it
is just removed when the tour already holds route `{id}`). 200 with
`{route: {id, name, updated_at}, deleted_id, join, gap_m (whole meters
between the joined points), other_first (the other route now forms the
start), images_skipped}`; 403 if either route isn't the caller's, 422 for
the same id twice or a missing/too long name (`RouteMergeController`).

`GET /routes/{id}/gpx` - the route as a GPX 1.1 file (`application/gpx+xml`,
as an attachment): one `<trk>` with the route's name/description and one
`<trkpt lat lon>` per point (no times/elevations - a route has none).
Allowed if the route is visible to the caller (public, own, or admin) and
the site setting `gpx_export_public` is on (then for anyone, even
anonymous), or the caller is admin, or has `export_routes_public` and the
route is public, or has
`export_routes_own` and owns the route; 403 otherwise
(`GpxExportController`).
Area body: `name, description, public, points (JSON-encoded array of {lat,lng}), color, opacity, zindex`.

## Live map changes

`GET /map/changes[?since=CURSOR]` (`MapChangesController`, public; signed in
= the caller's own rows too, like `scope=mine_public`). Polled by
`public/js/live-sync.js` while the page is visible (15 s while in use, 60 s / 180 s after 2 / 10 min untouched).

- Without `since`: `{"data": {"cursor": "2026-11-18 21:40:01.123"}}`.
- With `since` (a cursor from an earlier answer; anything else = 422):
  ```json
  {"data": {
    "cursor": "...",
    "pois": [ /* rows written since, same shape as GET /pois/{id} */ ],
    "routes": [ /* same as GET /routes/{id}, recording info redacted the same way */ ],
    "areas": [ /* same as GET /areas/{id} */ ],
    "removed": {"pois": [12], "routes": [], "areas": []},
    "reload": []
  }}
  ```
  `removed` = deleted, or changed into a row the caller may not see (made
  private). `reload` lists the kinds with more than 300 changes or deletions
  (an import) - fetch that list again instead; all three when `since` is
  older than 23 h (deletion tombstones live a day). Every row carries
  `changed_at` (DATETIME(3), bumped by the database on every write); the
  returned cursor is the database clock minus 30 s, so the last 30 s come
  again on the next poll (late commits) - skip rows whose `changed_at` you
  already have.

## Routencheck (route check, AI)

`POST /routes/{id}/briefing` (signed in; 403 `route_check.disabled` while
switched off on /admin/ai, 403 `route_check.forbidden` without the right
`ai_use` - admins always may; 404 for someone else's private route) -
traffic light + AI assessment of the route for one day (`routencheck.md`).
Body (all optional): `date` (`YYYY-MM-DD`, today .. +7 days, default
today), `start_hour` (0-23, default 10), `reverse` (bool), `speed_kmh`
(0.5-30, default the user's default speed, else 6), `level`
(`beginner|experienced|expert`, default the stored one), `current_kmh` (river
current 0-10, default the rules' `river_current_kmh`), `tidal_current_kmh`
(tidal current at half tide 0-10, default the rules' `tidal_current_kmh`), `text` (`false` =
traffic light only, no model request - the page asks for that first). 422
codes: `route_check.date_invalid|start_invalid|speed_invalid|level_invalid|current_invalid|too_short`.

Answer `data`: `date, start_hour, reverse, speed_kmh, level, length_m, start,
end, end_date, duration_min`, `rating` (0 green, 1 yellow, 2 red, null =
no data), `partial` (some sections without data), `reasons`
(`[{criterion, value, threshold, level}]`, worst first; criteria `wind,
gust, wave, thunder, dark, dusk, cold_water, offshore, beam_sea, current`),
`sections` (`[{index, from_m, to_m, entry, exit, hours, rating, partial,
reasons, values: {wind, gust, direction, relative, wave, fetch_m, lee,
exposed, offshore, water (river|canal|null), tidal (bool: a river the tide
turns), tide_phase (flood|ebb|slack|null - a tidal river
with tide times), current (km/h along the course on
the river part, + with / - against it, null = none)}, points: [[lat, lng], ...],
bearing}]`), `windows`
(`[{hour, rating, reason, end}]` - the rating for every start hour of the
rules' window), `pois` (`[{id, name, type, type_label, role
(landing|danger|portage), lat, lng, distance_m, at_m}]`, max 30 within
2 km), `sun {sunrise, sunset}`, `weather {source, model, generated_at, sources, marine}` (source/model/generated_at of the first sample point; `sources` = every weather source along the route in route order, each once, e.g. `["DWD", "DMI"]`; `marine` = waves from Open-Meteo Marine were used; `null` when no forecast could be fetched),
`thresholds` (wind/gust/wave/current for this level), `current {on_river,
on_canal, on_tidal, river_kmh, default_kmh, tidal_kmh, tidal_default_kmh,
tides: [{station, source (bsh|dmi|rws|imi|ukho|kartverket|ih|meteogalicia|ticon|tidesatlas|open-meteo), attribution, distance_m,
mean_range_m, model (true = Open-Meteo, times approximate), events: [{time HH:MM local, type HW|NW, height_m}]}]}` (the
river current used and the admin's default; the page offers its -/+ chips
only when `on_river` - a tidal river does not count -; `tides` = the gauges
whose high/low waters of the day drive the tidal current, `tidal_kmh` null
without them; `on_tidal` without `tides` = only a hint), `limit {per_day,
used_today}`, `text` (Markdown or null), `text_status`
(`ok|skipped|limit|error|not_configured|no_data`), `text_error` (with
`error`: `auth|credit|rate_limit|timeout|refusal|other`), `text_cached`,
`text_created_at`. The AI never fails the request: without text the
traffic light still comes.

`GET /auth/paddle-level` / `PUT /auth/paddle-level` `{paddle_level}` - the
user's experience level (422 `route_check.level_invalid`).

Admin only: `PUT /settings/ai` `{enabled, daily_limit (0-1000),
cache_hours (0-24)}`; `POST /settings/ai/test` (tiny model request, 502
`route_check.test_{kind}` on failure); `PUT /settings/briefing-rules`
`{rules}` (normalized by `BriefingRules::normalize()`) or `{reset: true}`;
`GET /admin/ai/usage?month=YYYY-MM` -> `{month, months, summary_month,
summary_all, users}` (summary: `requests` = answered by the model, `cache_hits,
errors, limited, input_tokens` (incl. prompt-cache reads/writes),
`output_tokens, total_tokens, avg_input, avg_output, avg_total`; users: one row
per eligible user (`ai_use` or admin, 0 when idle) plus anybody with usage
that month: `user_id` (null = deleted), `username, name, eligible, deleted,
requests, input_tokens, output_tokens, total_tokens, avg_total, last_used`).

## GPX import

Both take `{"gpx": "<file content>"}` (max. 5 MB) and require a logged-in
user (`GpxImportController`); nothing is stored between the two calls.

`POST /gpx/preview` - `{name, desc, time, tracks: [{index, kind ("trk"|"rte"),
name, desc, time, point_count, route_point_count, length}]}` - `route_point_count`
is what the track keeps as a separate route (lower than `point_count` once
simplified) (times UTC ISO 8601, length in
meters), plus `waypoints: [{index, name}]` (the POI names they would get).
With a single track, its missing name/desc/time come from the file.

`POST /gpx/import` - additionally `tracks` (indices), `mode` (`"merge"`: one
route from the chosen tracks in file order, `"separate"`: one route each)
and `create_tour` (separate only, needs `tour_create`/admin) and
`import_waypoints` (every `<wpt>` with a name/desc becomes a private POI of
type 0, name "IMPORT: " + 20 characters of the description if it has none;
with it, `tracks` may be empty) and `autoroute` (every line is put on water
first with the user's saved autorouting preferences, `AutorouteApplier`; lines
with an unusable start/end, over 300 km or after 60 s stay as they are). Creates
everything private (separate routes in alternating colors from
`GpxImportService::ROUTE_COLORS`), points simplified to at most 500, `recorded_at`/
`recording_duration_seconds` from point times if present. 201 with
`{routes: [{id, name}], tour: {id, name}|null, pois: <count>, autorouted: <count>,
autoroute_skipped: <count>}`.

## Tours

`GET /tours?scope=public|mine|mine_public`, `GET /tours/{id}`. `GET /tours`
also takes `search` (matches name/description/creator username) and
`min_length`/`max_length` (meters) filters, on top of the shared
`limit`/`offset` from Pagination above.

`GET /tours/{id}/gpx` - the tour as one GPX 1.1 file (`application/gpx+xml`,
as an attachment): tour name/description in `<metadata>`, then one `<trk>`
per route in tour order (`GET /routes/{id}/gpx`'s track shape), its
creator's private routes included. Same rule as the route export, applied
to the tour: visible (public tour, or owner/admin/tour_manage) and (site
setting `gpx_export_public`, or admin, or public tour + `export_routes_public`,
or own tour + `export_routes_own`); 403 otherwise (`GpxExportController`).

`GET /tours/{id}/document?poi_radius=200` - generates and returns a PDF
(`application/pdf`, as an attachment): a tour overview section (name, total
length, a table of each route's name/length, description, a map of every
route combined), then one section per route (name, length, description, a
map of just that route), each followed by a sub-entry for every POI within
`poi_radius` meters of that route and every Area that route crosses (or
starts/ends inside) - but only if the POI/Area has a description and/or at
least one image. Same visibility rule as `GET /tours/{id}/images/...`
(public tour, or owner/admin/tour_manage). `poi_radius` defaults to 200
(must be a positive number). Maps always render as Terrain (Hybrid/
Satellite are 403-rejected by the Static Maps API for EEA-region accounts).
Map images are omitted (not an error) if `MAPS_STATIC_API_KEY` isn't
configured or a Static Maps request fails.

## Users (admin only)

`GET /users` - optional exact-match filters `is_admin`/`tour_create`/
`tour_publish`/`tour_manage`/`tour_copy`/`route_view_recording`/
`export_routes_own`/`export_routes_public`/`ai_use`/`status_mail` (each `0`
or `1`), plus the shared `limit`/`offset` from Pagination above.

`PUT /settings/status-mail {time: "HH:MM"}` sets when the daily status mail goes
out (Europe/Berlin; 422 `status_mail.time_invalid`) to the admins with the right
`status_mail`. A time already over today takes effect tomorrow.

`DELETE /users/{id}` follows the account deletion rules of
`/auth/confirm-account-deletion` (private content deleted, public content
handed to the successor admin) and answers `{data: {id, deleted,
transferred, successor}}`; 422 `account.last_admin`/`account.no_successor`.

## Lighthouse import (admin only)

Staged entries of the official lighthouse lists (`lighthouse_import` table, filled by `bin/import-lighthouse-list.php`), used by the admin tool `/admin/lighthouse-import`.

| Method | Path | Auth | Body / query | Notes |
|---|---|---|---|---|
| GET | `/admin/lighthouse-import` | admin | filters `dk_no`, `international_id` (spaces ignored), `region`, `subregion`, `name`, `location` (substring), `status` (`open`/`imported`), `source`, `seen_before` (`YYYY-MM-DD`: entries last read from their source before that day or with no `last_seen_at` - lights dropped from a newer edition; 422 for another format), `polygon` (`lat,lng;lat,lng;...`, 3 to 100 vertices, only entries inside it; 422 when malformed; no polygons across the 180th meridian); `limit`, `offset` | every row has `last_seen_at` (UTC-less DB time, null = staged before the column), `also_in` (the OTHER sources that have an entry with the same `international_id`, sorted) and `poi_count` (lighthouses on the map with that number). `meta`: `total` (all matches), `open` (matches not imported yet - what "select all" selects), `limit`, `offset`, `regions`, `subregions` (for the drop-downs) |
| GET | `/admin/lighthouse-import/ids` | admin | same filters | ids of ALL matches ("select all" across pages) |
| GET | `/admin/lighthouse-import/export` | admin | - | transfer file of every staged entry: `{format: "ytan-lighthouse-list", version: 1, exported_at, entries: [{source, source_key, ...}]}` (no `id`/`poi_id`/`imported_at`; each entry has an optional `last_seen_at`, kept when the file is read on another system) |
| POST | `/admin/lighthouse-import/file` | admin | body = the transfer file | adds new entries, refreshes existing ones (same `source` + `source_key`), keeps their imported state; `data`: `inserted`, `updated`; 422 `lighthouse_import.invalid_file` for anything that is not such a file |
| GET | `/admin/water/segments` | admin | `south`, `west`, `north`, `east`; `raw=1` = the index without corrections | the water index's lines in the box (admin page `/admin/water`): `data`: `available`, `version`, `covered` (box centre inside the index's countries), `too_large` (box over 0.6 degrees per side - no lines then), `segments` (`[kind, lat1, lng1, lat2, lng2, own]`, own: 0 = index, > 0 = id of the correction whose line it is, -1 = flipped by a correction; kind `sea`/`lake`/`river`/`canal`, deduplicated, corrections applied unless `raw`), `removed` (original segments a delete correction removes), `truncated` (more than 40,000) |
| GET | `/admin/water/corrections` | admin | - | every correction in id order (= the order they apply in): `id`, `type` (`delete`/`flip`/`add`/`replace`), `kinds`, `points` (`[[lat, lng], ...]`), `original` (`replace`: the old line, else null), `note`, `user_id`, `username`, `created_at` |
| POST | `/admin/water/corrections` | admin | `type` (`delete`/`flip`/`add`/`replace`), `kinds` (`add`/`replace`: exactly one), `points` (polygon 3-200 / line 2-2000; `replace`: none = delete the line, or 2-2000), `original` (`replace` only: the old line, 2-2001 points), `note` (max 500) | 201, `data`: `correction`, `pois` (`computed`, `more`: POI water distances recomputed within 0.1 degrees of it, at most 2,000); rewrites `storage/water/water-corrections.json` |
| PUT | `/admin/water/corrections/{id}` | admin | `points`, `note` (optional, kept when missing), `kinds` (optional, `add` only: exactly one) | changes the line of an own correction in place (`add`: 2-2000 points, and its kind when `kinds` is sent; `replace`: its new course, empty = the replaced line is just deleted); type and `original` stay, a `replace` keeps its kind (it says which index segments it takes out); 422 for `delete`/`flip`; `data`: `correction`, `pois` (old and new course). Body `{note}` WITHOUT `points`: only the note changes, for every type (`""` = no note; nothing recomputed, `pois` 0) |
| DELETE | `/admin/water/corrections/{id}` | admin | - | `data`: `pois` as above; 404 unknown id |
| GET | `/admin/water/corrections/export` | admin | - | transfer file `{format: "ytan-water-corrections", version: 1, corrections: [{type, kinds, points, original, note, username, created_at}]}` |
| POST | `/admin/water/corrections/file` | admin | body = the transfer file | adds the corrections, skipping identical ones (type + kinds + points); nothing is added when one entry is invalid (422); `data`: `added`, `skipped`, `pois` |
| POST | `/admin/lighthouse-import/nga` | admin | `volume` (110-116) | loads one volume of the NGA List of Lights from NGA's Maritime Safety Information web service (`/api/publications/ngalol/lights-buoys`, JSON, positions to the second) into the staging table as source `ngaapi` (`source_key` `<volume>|<list no>|<international no>`, `source_ref` `pub<volume>/<list no>`, region/sub-region from the list's headings); racon rows and rows without position are skipped. At most one request per 10 seconds (429 `lighthouse_import.nga_too_soon`), 502 `lighthouse_import.nga_unavailable` when the service doesn't deliver. `data`: `fetched` (rows), `lights`, `skipped`, `inserted`, `updated`; loading a volume again refreshes instead of duplicating |
| POST | `/admin/lighthouse-import/national` | admin | `country` (`fi` or `no`) | loads the lights of a country from its authority's open WFS into the staging table: `fi` = Väylävirasto (CC BY 4.0, aids of type Merimajakka/Tunnusmajakka/Sektoriloisto/Apuloisto that are in operation, one entry per aid, sectors from `valosektorit_uusi`), source `fi`; `no` = Kystverket (NLOD 2.0, classes FS "Fyrstasjon" and FL "Fyrlykt", sectors from `Sektorflate`), source `no`. `international_id` stays empty (neither service has one), `dk_no` holds the authority's own number. At most one request per 30 seconds (429 `lighthouse_import.national_too_soon`), 502 `lighthouse_import.national_unavailable` when a service doesn't deliver. `data`: `fetched` (Finland: aids, Norway: lights), `lights`, `skipped`, `inserted`, `updated`; loading again refreshes instead of duplicating |
| POST | `/admin/lighthouse-import` | admin | `ids` (non-empty), `public` (bool), `decisions` (object staging id => `add`/`overwrite`/`skip`), `on_conflict` (fallback for entries without a decision: `ask` default / `add` / `overwrite` / `skip`), `default_ranges` (`{W, R, G}` nautical miles, default 3/2/2: range for sectors the list gives none for) | creates lighthouse POIs for the selected entries not imported yet. `lighthouse.international_id` is not unique, but importing a number that already exists (or occurs twice in the selection) must be decided per entry: while an entry like that has no decision and `on_conflict` is `ask`, nothing is imported and `data.conflicts` lists them (`id`, `international_id`, `name`, `existing_poi_id` (the oldest, null if only repeated within the selection), `existing_name`, `existing_count`); repeat with `decisions`: `add` creates another lighthouse, `overwrite` replaces the content of the oldest existing one (owner/visibility/photos kept), `skip` leaves the entry open. `data`: `imported`, `overwritten`, `skipped`, `conflicts`. Sectors without a range are staged as `G ?M 10-20` and get the range of their colour from `default_ranges` on import; the POI's description then ends with "Es sind keine Leuchtweiten bekannt. Es wurden 3, 2 und 2 Seemeilen für Weiß, Rot und Grün angenommen." (the values used) |

## OpenStreetMap imports in the background (admin only)

Loading from OpenStreetMap for the lighthouse, shelter, club and campsite tools runs as a background process on the server (`OsmImportJob` starts the tool's CLI script: `bin/import-lighthouses-osm.php`, `bin/import-shelters.php osm:CC`, `bin/import-clubs-osm.php CC`, `bin/import-campsites.php CC`), so it goes on when the admin leaves the page. One OSM import at a time. Countries are loaded in tiles (`Overpass\CountryTiles` over the country box of `RadarConfig::PRESETS`: campsites 3°, shelters 5°, clubs 8° - France = 20 campsite tiles), each Overpass failure is tried again 3 times 30 s apart; every step goes into the tool's log (`storage/logs/{tool}-import.log`).

| Method | Path | Auth | Body / query | Notes |
|---|---|---|---|---|
| POST | `/admin/osm-import` | admin | `tool` (`campsite`/`club`/`shelter`) + `country` (ISO 3166-1; campsites: a European country), or `tool: "lighthouse"` + `south`, `west`, `north`, `east` (decimal degrees, at most 10 x 10 degrees), `label` (1-100 characters, stored as the entries' region) | starts the import and answers **202** at once; `data` = the first status (`state: "starting"`). 409 `osm_import.running` while an OSM import (also one run by hand) is going, 503 `osm_import.cannot_start` when the server can't start processes, 422 for a bad tool/country/area |
| GET | `/admin/osm-import/status` | admin | - | the last import's status: `tool`, `country` (or the lighthouse area's label), `user`, `state` (`starting`/`running`/`retrying`/`done`/`failed`), `tile` (1-based), `tiles`, `sums` (`fetched`, `skipped`, `inserted`, `updated`), `failed_tiles`, `message`, `started`, `updated`, `finished`, plus `running` (the process holds the lock now). A run that says running but no longer holds the lock (killed, crashed) is reported as `interrupted` while it is resumable (`resume` set, `resumes` < 3: `tools/ytan_jobs.py` restarts it within 5 minutes at the tile in progress), otherwise as `failed`; a resumed run is `starting` (with `started_resume`) until the script has taken the lock. Lights: source `osm`, `source_key`/`source_ref` = `node/ID`, `international_id` from `seamark:light:reference`/`seamark:reference`/`ref`, upserted by `node/ID`. Shelters: `amenity=shelter` (not picnic, transport, bicycle or animal shelters) and `tourism=wilderness_hut`/`alpine_hut`. Campsites: unnamed sites get "Campingplatz/Zeltplatz {town}, {street}" (address, else nearest place within 10 km / named street within 200 m) or "Campsite" |

## Shelter import (admin only)

Staged shelters and huts of Denmark, Norway, Sweden and Finland (`shelter_import` table, filled by the admin tool `/admin/shelter-import` or `bin/import-shelters.php`), imported as POIs of type 10 - one POI per shelter, several at one place stay separate (each may have its own booking page). `source`: `osm` (OpenStreetMap), `geofa` (DK, GeoFA behind udinaturen.dk), `nvv` (SE, Naturvårdsverket), `kv` (NO, Kartverket Turrutebasen), `lipas` (FI, Lipas). `sea_m`, `river_m`, `lake_m`: metres to the nearest coastline, river/canal and lake of at least 0.1 km², computed while staging from the local water index (`docs/water-index.md`); `null` = farther than 100 km. `water_checked_at`: when they were computed, `null` = not computed (no index on the system at the time). `type_label` (the source's word for the facility) and `place` (smallest protected area the shelter lies in, else the nearest named place - found on dev by `php bin/import-shelters.php places`) name shelters without a name of their own; list rows carry `display_name` = the own name, else "type_label place" (the `name` filter searches it, the import uses it).

| Method | Path | Auth | Body / query | Notes |
|---|---|---|---|---|
| GET | `/admin/shelter-import` | admin | filters `name`, `description` (substring), `country`, `source`, `kind` (`shelter`/`hut`), `max_sea`, `max_river`, `max_lake` (metres, at most), `max_any` (any of the three at most), `water` (`checked`/`unchecked`), `status` (`open`/`imported`), `duplicate` (`yes`/`no`: a type-10 POI - not the entry's own - within about 33 m, i.e. already imported from another source or drawn by hand; other sources' staged entries don't count); `limit`, `offset` | every row has `neighbours`: `[{kind: "staged"|"poi", id, source, name, imported}]` (`poi` = possible duplicate, `staged` = another source's entry, a hint only). `meta`: `total`, `open`, `unchecked` (whole table), `water_index` (index version, `""` = unknown, `null` = no index), `limit`, `offset`, `countries` |
| GET | `/admin/shelter-import/ids` | admin | same filters | ids of ALL matches ("select all" across pages; the tool adds `status=open`, and `duplicate=no` unless the admin picked a duplicate filter) |
| POST | `/admin/shelter-import/source` | admin | `source` (`geofa`/`nvv`/`kv`/`lipas`) | loads the whole official list (distances of unmoved entries are kept); 422 for an unknown source, 502 `shelter_import.source_unreachable`/`shelter_import.source_bad_answer`. `data` as above |
| POST | `/admin/shelter-import` | admin | `ids` (non-empty), `public` (bool) | creates a type-10 POI for every selected open entry (which ones = the admin's filters): name (or "Unterstand"/"Hütte"), booking link or website as `url`, description with the source's facts, the distances to water and the source's attribution; the distances also go to `poi_water_distance`. Nothing is merged automatically. `data`: `imported`, `skipped` |
| GET | `/admin/shelter-import/export` | admin | - | transfer file `{format: "ytan-shelter-list", version: 2, exported_at, entries: [{source, source_ref, name, kind, country, description, website, latitude, longitude, water_checked, sea_m, river_m, lake_m}]}` |
| POST | `/admin/shelter-import/file` | admin | body = the transfer file (version 1 files are read without their water fields, the distances are computed) | adds/refreshes entries (same `source` + `source_ref`), keeps their imported state; `data`: `inserted`, `updated` |

## Campsite import (admin only)

Staged campsites from OpenStreetMap (`tourism=camp_site`, `campsite_import` table, filled by the admin tool `/admin/campsite-import` or `bin/import-campsites.php`), one European country per load. `category`: `campsite` (imported as POI type 11 "Campingplatz (kommerziell)") or `basic` (`camp_site=basic` or `backcountry=yes`, imported as type 1 "Zeltplatz"). An element without `name` is named "Campingplatz/Zeltplatz {addr:city}"; without a town either it is skipped. `place` = `addr:city` (else `addr:place`). `tents`, `caravans` (caravans OR motorhome), `cabins` (cabins, else static_caravans): `1` yes, `0` no, `null` not tagged. `sea_m`, `river_m`, `lake_m`, `water_checked_at` as in the shelter import - the water index covers the European countries of this import, elsewhere the distances are `null`.

| Method | Path | Auth | Body / query | Notes |
|---|---|---|---|---|
| GET | `/admin/campsite-import` | admin | filters `name`, `place`, `description` (substring), `country`, `category`, `tents`/`caravans`/`cabins` (`yes`/`no`), `max_sea`, `max_river`, `max_lake`, `max_any` (metres, at most), `water` (`checked`/`unchecked`), `status` (`open`/`imported`), `duplicate` (`yes`/`no`: a POI of type 1 or 11 - not the entry's own - within about 220 m); `limit`, `offset` | every row has `neighbours`: `[{id, name, poitype_id}]` (the possible duplicates). `meta`: `total`, `open`, `unchecked`, `water_index`, `limit`, `offset`, `countries` |
| GET | `/admin/campsite-import/ids` | admin | same filters | ids of ALL matches ("select all"; the tool adds `status=open`, and `duplicate=no` unless the admin picked a duplicate filter) |
| POST | `/admin/campsite-import` | admin | `ids` (non-empty), `public` (bool) | creates a POI of type 11 or 1 for every selected open entry: name, website as `url`, description with the OSM facts (category, stars, tents/caravans/motorhomes/cabins, facilities, pitches, fee, opening hours, phone, e-mail, operator, address) and the ODbL attribution, `direction` `null` (no WSI); the distances go to `poi_water_distance`. Nothing is merged automatically. `data`: `imported`, `skipped` |
| GET | `/admin/campsite-import/export` | admin | - | transfer file `{format: "ytan-campsite-list", version: 1, exported_at, entries: [{source, source_ref, name, category, country, place, description, website, tents, caravans, cabins, latitude, longitude, water_checked, sea_m, river_m, lake_m}]}` |
| POST | `/admin/campsite-import/file` | admin | body = the transfer file | adds/refreshes entries (same `source` + `source_ref`), keeps their imported state; `data`: `inserted`, `updated` |

### Distance to water per POI

`poi_water_distance` (`poi_id`, `sea_m`, `river_m`, `lake_m`, `index_version`, `computed_at`) is filled for POIs of the types in `app_settings.water_distance_poitypes` (since migration 058 all types except 2, 6, 9, 14, 16) whenever such a POI is created or moved through `POST /pois` / `PUT /pois/{id}`; a POI changed to a type that isn't enabled loses its row. Not part of any response yet (display: todo.md).

| Method | Path | Auth | Body / query | Notes |
|---|---|---|---|---|
| PUT | `/settings/water-distance-poitypes` | admin | `poitypes` (list of POI type ids 0-16) | `data`: `water_distance_poitypes` (sorted, unique) |

### Route/tour animation settings

Read by the SPA as `window.YTAN_ROUTE_ANIMATION` (`{color, line_width, zoom, end_delay_s, speed}`, `app_settings` columns of migrations 064/065; defaults `#FF6A00`, 6, 15.0, 2.00, 250).

| Method | Path | Auth | Body / query | Notes |
|---|---|---|---|---|
| PUT | `/settings/autoroute` | admin | `shore_m` (whole meters 0-2000): the default minimum distance to the shore for the autorouting, 0 = only keep off the land; `max_m` (0-5000, optional, kept when left out): the default maximum distance, 0 = none | `data`: `{shore_m, max_m}`; 422 for anything else |
| PUT | `/settings/route-merge` | admin | `midpoint_m` (whole meters 0-1000): merging two routes, joined end points closer than this become their midpoint; 0 = only identical points | `data`: `{midpoint_m}`; 422 for anything else |
| PUT | `/settings/ar` | admin | `radius_m`, `radius_max_m` (AR view: default radius and its upper limit, meters), `max_pois`, `max_pois_limit` (default number of POIs in the camera picture and its upper limit), `route_range_m`, `route_range_max_m` (AR route mode: how far ahead along the route it is drawn, default and limit, meters) - all whole numbers; clamped to 100-50000 m / 1-50 / 200-30000 m, a default above its limit is lowered to it | `data`: the stored values; 422 for a missing or fractional value. Injected into the SPA as `window.YTAN_AR` |
| PUT | `/settings/route-animation` | admin | `color` (`#RRGGBB`), `line_width` (whole px 1-30), `zoom` (3-21, rounded to 0.1), `end_delay_s` (seconds 0-600, rounded to 0.01), `speed` (default playback speed, whole screen px per second at that zoom, 10-2000) | `data`: the stored values (colour upper-case); 422 for anything else |

## Log files (admin only)

The admin tool `/admin/logs` (`LogController`, `LogFileService`). Reachable files: every regular file in `storage/logs` (id `s:{name}`), the YTAN worker's uploaded logs in `storage/logs/worker` (id `w:{name}`), PHP's `error_log` if it is a file (id `php`) and the existing files of `.env`'s `ADMIN_LOG_FILES` (comma separated, id `x:{index}`). Files are only ever addressed by these ids, never by a path.

| Method | Path | Auth | Body / query | Notes |
|---|---|---|---|---|
| GET | `/admin/logs` | admin | - | `data`: `[{id, name, path, source (storage/worker/php/extra), size, modified (ISO 8601)}]` |
| GET | `/admin/logs/read` | admin | `id`; `from` (byte offset, optional); `bytes` (default 262144, at most 1 MB) | without `from`: the file's last `bytes`, cut to a line start (`truncated` true if older text was left out); with `from`: what follows that offset (auto-follow). A file now shorter than `from` was rotated/emptied: its tail with `reset` true. `data`: `content` (invalid UTF-8 replaced), `from`, `to` (next offset), `size`, `modified`, `truncated`, `reset`, `more` (more data after `to`); 404 for an unknown id |
| GET | `/admin/logs/download` | admin | `ids` (comma separated) | one file: as it is; several: a ZIP `ytan-logs-YYYYMMDD-HHMMSS.zip` (needs PHP's zip extension). `application/octet-stream` with `Content-Disposition: attachment`; unknown ids are ignored, none left = 422 |

## Admin dashboard problems (admin only)

`AdminHealthController`/`AdminHealthService`, shown as the "Probleme" card on `/admin`. Reads only what the jobs write (status/manifest files, `workers/*/worker-status.json`, the OSM import status, log modification times) plus one count on `weather_forecast`.

| Method | Path | Auth | Body / query | Notes |
|---|---|---|---|---|
| GET | `/admin/health` | admin | - | `data`: `{issues: [{severity (error/warning/info), code, vars, page}], checked_at}` - errors first; `code` e.g. `cron.silent`, `radar.failed`, `radar.stale`, `wind.stale`, `worker.silent`, `osm.failed`, `weather.old_rows`, `cleanup.never`/`cleanup.silent`/`cleanup.failed` (daily PHP jobs, `storage/jobs-status.json`), `mail.failed` (mails that could not be sent in the last 24 h, `storage/logs/mail.log`), `statusmail.overdue`, `errorlog.errors` (errors/warnings of the last 24 h in PHP's `error_log` or an `ADMIN_LOG_FILES` entry named `*error*`), `errorlog.none` (texts `admin.health.{code}`), `vars` its placeholders (times as ISO 8601 UTC), `page` the admin page it concerns (`/admin/{page}`) or null |

## Lighthouse duplicates (admin only)

Finds lighthouse POIs that lie close together and merges the ones the admin says describe the same lighthouse (admin tool `/admin/lighthouse-duplicates`).

| Method | Path | Auth | Body / query | Notes |
|---|---|---|---|---|
| GET | `/admin/lighthouse-duplicates` | admin | `distance` (metres, > 0 and <= 5000, default 50), `hide_different_ids` (1/true: leave out groups with an imported lighthouse in which every lighthouse has an international ID and not all the same - a group with at least one NULL/empty ID is always listed), `only_with_manual` (1/true: only groups in which at least one lighthouse was NOT imported; combines with the other filter), `limit`/`offset` (by group) | `data`: groups `{key, max_distance, pois: [...]}`, sorted by `max_distance` ascending (then by the first POI's id), applied before `limit`/`offset` - a chain of close lighthouses is one group; `pois` hand-drawn ones first (then by id), each with `distance_m` from the first, `manual` (false if a list-import entry points at it), `username`, `image_count`. `meta`: `total`, `limit`, `offset`, `distance`, `hide_different_ids`, `only_with_manual` |
| POST | `/admin/lighthouse-duplicates/merge` | admin | `merges`: list of `{keep_id, ids, fields}` (`ids` = all records of the merge, `keep_id` among them, at least two, all lighthouses; `fields`: field => id of the record to take it from, fields `name`, `description`, `position` (latitude+longitude), `characteristic`, `sector_characteristic`, `international_id`, `public`; a field left out stays with the kept record) | per merge: the kept POI is updated, the photos of the others are copied to it (up to 5 in all), `lighthouse_import` entries that pointed at them now point at it, then the others are deleted. `data`: `merged`, `deleted`, `images_moved`, `images_dropped`. 422 for an invalid merge (nothing of it is changed) |

## Garmin watch

For the sideloaded Connect IQ data field in `watch/`. All but the last
endpoint require a logged-in user (JWT).

- `GET /watch` → `{"data": {"has_token", "has_settings_file", "route": {"id", "name"} | null, "unit", "colors", "default_colors"}}`
- `POST /watch/token` → `201 {"data": {"token"}}` - a new 32-hex-char watch
  key, shown only in this response (stored as SHA-256 hash). Replaces and
  invalidates any previous key.
- `GET /watch/settings-file` - the Connect IQ settings file (`.SET`, binary,
  `Content-Disposition: attachment; filename="ytan-ReplaceByWatchName.SET"`)
  holding the user's CURRENT watch key, for the watch's `GARMIN\Apps\SETTINGS`
  folder (the user renames it to the name the watch gave its own file).
  Available until a new key is created or the watch is unpaired; 404 if there is
  no key or it predates the encrypted copy (`has_settings_file` false). The key is
  kept encrypted (`watch_link.token_enc`, AES-256-GCM, `WatchKeyVault`, key
  derived from `JWT_SECRET`) next to its hash.
- `DELETE /watch/token` - unpair; the device endpoint then answers 401.
- `PUT /watch/route` `{"route_id", "unit": "metric"|"nautical"}` - the route
  the watch shows. Must be visible to the caller: own, public, the caller is admin, or part of a tour the caller may see (public, own, `tour_manage`).
- `DELETE /watch/route`
- `PUT /watch/colors` `{"colors": {"bearing"|"distance"|"text"|"north": {"dark": "#rrggbb", "light": "#rrggbb"}}}` -
  the data field's text colors on a dark and on a light watch background
  (bearing = direction value and waypoint marker, text = all other text).
  Anything left out keeps its default; returns the status like `GET /watch`.
  Unlike changing the route this does not change `"v"`.
- `DELETE /watch/colors` - back to the default colors.
- `GET /watch/device/route` with header `X-Watch-Token: <key>` (no JWT) →
  compact payload **without** the `data` wrapper:
  `{"v": "<version>", "n": "<name>", "u": "m"|"n", "p": [lat0, lng0, lat1, lng1, ...], "c": [...]}`
  with coordinates as integers in 1e-5 degrees, simplified to at most 250
  points. `"v"` changes when the route or the selection changes; an empty
  `"p"` (and `"v": "none"`) means no route is selected or the selected route
  is no longer visible to the user. `"c"` is the color set as eight 0xRRGGBB
  integers: bearing, distance, text, north, each dark then light background.
  `"s"` (only if the user set one) is the default paddling speed in m/s for
  the initial ETA.
  Unknown key → 401.
- `GET /watch/payload` (JWT, no key) → the very same payload for the signed-in
  user, also without the `data` wrapper - same `"v"`, `"c"`, `"s"` as the
  device endpoint serves that user's key (a user who never sent or configured
  anything gets `"v": "none"` and the default colors). The YTAN Android app
  fetches it and hands it to the watch over the Connect IQ Mobile SDK
  (`GarminWatchPlugin.send()`), so a data field build needs no key for that
  path.

## WSI (wind shelter indicator)

`GET /wsi/{code}` where `code` is a 16-character string of `0`/`1`/`2` (one
per 22.5° compass sector). Returns `image/svg+xml`, rendered server-side and
cached to disk. No auth required (same as POIs).

## Weather and reverse geocoding

`GET /api/v1/weather?lat=..&lng=..` (forecast for the weather timeline) and
`GET /api/v1/geocode/reverse?lat=..&lng=..` (`{data: {place_name}}`), no
auth required. `lat` must be -90..90, `lng` -180..180 (else 422). Both call
external services (Open-Meteo/SMHI/FMI, Nominatim), so together they are limited
to 120 requests per IP in 10 minutes (429, `auth.too_many_attempts`).

## Rain radar

Produced by the Python job in `tools/radar/` (see its README.md), served
read-only from `storage/radar/`, no auth required.

`GET /api/v1/radar/manifest` → `{data: {...}}`, `Cache-Control: max-age=60`;
404 `radar.not_available` until the job has run once.

```json
{
  "version": 1,
  "generated": "2026-10-17T04:49:40Z",
  "latest_observation": "2026-10-17T04:40:00Z",
  "step_minutes": 5,
  "source": {"name": "EUMETNET OPERA", "url": "...", "license": "CC BY 4.0", "license_url": "...", "modified": true},
  "zoom": {"min": 5, "max": 8},
  "bounds": {"south": 47.2, "west": 5.8, "north": 69.1, "east": 24.2},
  "regions": [{"name": "de", "south": 47.2, "west": 5.8, "north": 55.1, "east": 15.1}, "..."],
  "regions_hash": "3f1c0a9b2d7e",
  "forecast_minutes": 120,
  "legend": [{"mm_h": 0.1, "color": "#9fd4ff"}, "..."],
  "motion": "optical-flow",
  "frames": [
    {"id": "o202610170440", "time": "2026-10-17T04:40:00Z", "type": "observation"},
    {"id": "f202610170440-030", "time": "2026-10-17T05:10:00Z", "type": "forecast",
     "base_time": "2026-10-17T04:40:00Z", "lead_minutes": 30}
  ]
}
```

`motion` is `null` when there was too little rain to estimate a movement (the
forecast frames then repeat the latest observation), or with
`forecast_minutes` 0. `regions` are the rectangles the job computes (admin
settings, below); outside them there is no data, `bounds` encloses them.

**Settings** (admin only, page /admin/radar): `GET /api/v1/settings/radar` and
`PUT /api/v1/settings/radar` with
`{history_minutes, forecast_minutes, fetch_interval_minutes, workers, max_mosaic_pixels, presets: ["de", ...], custom: [{name, south, west, north, east}]}`
→ the same plus `status` (the job's `storage/radar/status.json`, null before
its first run: `last_run {start, end, outcome: processed|no_new_data|skipped_interval|no_composite|failed, error?}`,
`last_processing {start, end, regions, download {start, end, bytes, files}, processing {start, end, workers, bytes, frames}}`,
`storage_bytes`, `storage_measured_at`), `preset_regions` (code → box),
`mosaic_pixels`, `max_mosaic_pixels_min` and `max_mosaic_pixels_limit`. All fields are required:
`history_minutes` 5-60 and `forecast_minutes` 0-120 in steps of 5,
`fetch_interval_minutes` 5, 10 or 15 (the cron job still runs every 5
minutes, the job skips runs in between), `workers` 1-12; presets are the
codes of `RadarConfig::PRESETS` - every European country by its lower-case
ISO 3166 code (de, dk, se, ..., Kosovo xk; Russia only up to 45 E); at
most 10 own rectangles inside the OPERA coverage (32-72 N, 30 W-45 E); the
rectangle enclosing all regions may have at most `max_mosaic_pixels` pixels at
zoom 8 (the job's memory, ~8 bytes per pixel; the setting itself 50-500 M,
default 120 M, 422 `radar.settings_invalid_max_mosaic` outside). `POST /api/v1/settings/radar/pause` (admin only) pauses the job: `{minutes: 15|30|60}`
(from now, ends on its own) or `{forever: true}`; `DELETE /api/v1/settings/radar/pause`
resumes it. Both answer like the GET (`paused`, `paused_until` UTC ISO or null,
`paused_forever`) and update `config.json`; while paused the job fetches
nothing (outcome `paused` in `status.json`). 422 `radar.pause_invalid` for
other durations.

`POST /api/v1/settings/radar/run` (admin only) starts the job right away in
the background (`radar_job.py --force`, the fetch interval doesn't apply):
202 `{started: true}`; 409 `radar.job_paused` while paused, `radar.job_running` while a run holds the job's
lock (`storage/radar/.lock`, the same check gives `running` in the GET
above); 503 `radar.job_not_installed` (no `tools/.venv`) or
`radar.job_cannot_start` (`exec` disabled). The job writes
`storage/logs/radar.log` itself (`tools/ytanlog.py`); its console output
(only what fails before that) goes to `storage/logs/console.log`.

Errors (422): `radar.settings_invalid_history`, `radar.settings_invalid_forecast`,
`radar.settings_invalid_interval`, `radar.settings_invalid_workers`,
`radar.settings_unknown_region`, `radar.settings_too_many_regions`,
`radar.settings_invalid_region`, `radar.settings_no_region`,
`radar.settings_too_large`. Saving also writes `storage/radar/config.json`,
which the job reads on its next run; changed regions make it recompute every
frame.

`GET /api/v1/radar/tiles/{frame}/{z}/{x}/{y}.png` - Google/OSM tile scheme,
256 px, palette PNG, `Cache-Control: max-age=86400, immutable` (a frame never
changes). Below `zoom.min` and where there is no rain: a transparent tile
(200). Above `zoom.max` the matching part of the `zoom.max` tile is enlarged
(nearest neighbour) and cached inside the frame's directory. Errors: 422
`radar.invalid_frame` (id not `o` + 12 digits or `f` + 12 digits + `-NNN`),
422 `radar.invalid_tile` (z > 20 or x/y outside 0..2^z-1), 404
`radar.frame_not_found` (expired: the job deletes a frame ~10 minutes after it
left the manifest).

## Wind

Produced by the Python job in `tools/wind/` (see its README.md) from the DWD's
ICON-D2/ICON-EU 10 m wind, served read-only from `storage/wind/`, no auth
required. The regions are the rain radar's.

`GET /api/v1/wind/manifest` → `{data: {...}}`, `Cache-Control: max-age=60`;
`data` is `null` before the job's first run and while the layer is switched
off (the client then says "no wind data").

```json
{
  "run": "202610182145",
  "generated": "2026-10-18T21:45Z",
  "sources": {"eu": "2026101818", "d2": "2026101818", "gl": null, "meps": null, "arome": null},
  "hours": ["2026-10-18T20:00Z", "2026-10-18T21:00Z", "..."],
  "scale": {"uv": [-40, 40], "gust": [0, 60], "nodata": 255},
  "channels": 2,
  "levels": {
    "L0": {"res": 0.25, "south": 35.25, "west": -9.5, "rows": 137, "cols": 136},
    "L1": {"res": 0.0625, "size": 129, "blocks": ["23_18", "..."]},
    "L2": {"res": 0.02, "size": 129, "blocks": ["73_56", "..."]}
  }
}
```

`sources` are the model runs (YYYYMMDDHH, UTC; `d2` null without the fine
grid, `gl` = ICON global, `meps` = MET Norway MEPS, `arome` = Météo-France AROME, null
when that model is not part of the run - the client credits MEPS and AROME only when they are), `hours` the valid times (the index is the `{hour}` below; ICON-EU
beyond +78 h is every 3 hours, the hours in between are left out), `channels`
2 (u, v) or 3 (+ gust). All levels share one global grid with origin
-90 / -180: block `bx_by` of a level covers longitude `-180 + bx*128*res`
(+128*res) and latitude `-90 + by*128*res`. `blocks` lists the blocks that
exist (the others carry no data).

`GET /api/v1/wind/{run}/L0/{hour}` - the overview of an hour: `rows` x `cols`
points from (`south`, `west`) at 0.25 degrees.
`GET /api/v1/wind/{run}/{L1|L2}/{hour}/{bx}_{by}` - one block, 129 x 129
points (the last row/column is the neighbour's first one, so bilinear
interpolation never needs two blocks). Both return the job's gzipped bytes
unchanged (`Content-Type: application/octet-stream`, `Content-Encoding: gzip`,
`Cache-Control: max-age=86400, immutable`); after decompression, per point
(rows south to north, columns west to east) `channels` bytes: u (east), v
(north) and optionally the gust, each 0..254 on the `scale` range (u/v
-40..40 m/s, gust 0..60), 255 = no data. Errors: 422 `wind.invalid_block`
(malformed run/level/hour/block), 404 `wind.block_not_found` (the run was
replaced and expired - the job keeps a replaced run ~30 minutes -, or the
block has no data).

**Settings** (admin only, page /admin/wind): `GET /api/v1/settings/wind`
and `PUT /api/v1/settings/wind` with
`{enabled, horizon_hours: 24|48|72|120, run_interval_hours: 3|6, gusts, fine, world, regions: null | [{name, south, west, north, east}] (1-10 rectangles anywhere on the globe; null = the rain radar's regions)}`
(all required except `regions`, booleans for the flags) → the same plus `status` (the job's
`storage/wind/status.json`, null before its first run: `last_run {start, end,
outcome: processed|unchanged|no_data|disabled|failed, trigger, error?}`,
`last_processing {eu_run, d2_run, hours, seconds, bytes_downloaded,
files_downloaded, bytes_written, regions, start, end}`, `storage_bytes`),
`running`, `horizons`, `intervals`. Saving writes the `wind` object of
`storage/radar/config.json`; `enabled: false` also deletes the manifest at
once. Errors (422): `wind.settings_invalid_horizon`,
`wind.settings_invalid_interval`, `wind.settings_invalid_flag`, `wind.settings_invalid_opacity`.
`POST /api/v1/settings/wind/run` (admin only) starts the job in the background
(`wind_job.py --force`): 202 `{started: true}`; 409 `wind.job_disabled` while
switched off, `wind.job_running` while a run holds `storage/wind/.lock`; 503
`wind.job_not_installed` / `wind.job_cannot_start`. The job writes
`storage/logs/wind.log` itself; console output to `storage/logs/console.log`.

### Where a job runs (YTAN workers)

Jobs (`radar`, `wind`) run on this server's cron or on registered **workers**
(`tools/ytan_worker.py`: the Home Assistant add-on `ha-addon/ytan-worker/`, the Docker
worker `docker/ytan-worker/`). Each worker has ONE unique name (1-32 characters of
`a-z`, `0-9`, `-`; `server` is reserved). Per job there is a priority list of
registered workers and `server`; the first enabled entry that is alive and able
works on the job (rules: `JobPlacement::activeWorker()`, `tests/testdata/worker-election.json`).

`GET /api/v1/settings/workers` (admin only): `workers` (the registry: `id`, `label`,
`note`), `job_workers` (`{job: [{id, enabled}]}` in priority order), `jobs`,
`active` (`{job: id|null}`: who works on the job now, null = nobody alive and able),
`reports` (`{id: {registered, status, conflict}}` for every system that has reported:
`status` = its `worker-status.json` plus `stale`, `conflict` = `conflict.json` while
fresh), `server` (`{tick, alive}`: this server's cron), `limits`.
`PUT /api/v1/settings/workers` saves registry and lists together, body
`{workers: [{id, label, note}], job_workers: {job: [{id, enabled}]}}`; the lists are
checked against the new registry. 422 `worker.invalid_name`, `worker.name_taken`,
`worker.registry_invalid`, `worker.too_many`, `worker.list_invalid` (twice in a list,
more than 8 entries), `worker.unknown` (an entry that is not registered). Answers
like the GET. `POST /api/v1/settings/workers/{id}/reset` frees a name by deleting
what the system behind it reported (404 for an unknown name).

`PUT /api/v1/settings/radar/placement` and `PUT /api/v1/settings/wind/placement`
(admin only), body `{external: true|false}`, remain as the simple switch on top of the
lists: `true` puts the first listed (else the first registered) worker first and switches
the server entry off (422 `worker.none_registered` without one), `false` puts the server
first. Answers the page's settings object like the GET. 422 `job.placement_invalid`
without a boolean. Stored in `app_settings.workers`/`job_workers` and written as
`job_workers` - plus the old `external_jobs`, derived: the jobs whose first enabled
entry is not the server - into `storage/radar/config.json`.

The GETs of both pages (and the page payloads) carry `active`, `list`, `external`
(a worker is the active one), `run_requested` (an "update now" is waiting for a
worker) and `worker` (the report of the active worker, else of the first listed one:
`tick` UTC, `id`, `instance`, `host`, `address`, `capabilities`, `jobs` {name: ran,
code, seconds, published, requested, last_run}, `running`, plus `stale` = no report for
15 minutes, 2 hours while it reports a running job; null if it never reported).
`POST .../run` starts the job here only when the server is the active one (or nobody
is alive and the server is listed); otherwise it writes `storage/{job}/run-request` and
answers 202 `{started: true, external: true}`; the active worker fetches the request at
its next tick (within 5 minutes), runs the job with `--force` and deletes the request.

A worker connects to the server only, by rsync over SSH with a key that
`authorized_keys` restricts to rsync below `storage/`
(`command="/usr/bin/rrsync .../storage",restrict`): it reads `radar/config.json`,
`workers/*/worker-status.json` + `conflict.json`, `jobs-heartbeat.json`, `{job}/status.json`
and `{job}/run-request`, and writes the job's directory (files first, then `status.json`,
`manifest.json` last via `--delay-updates`, then a `--delete` pass; per-job excludes in
`ytan_jobs.JOBS`), `workers/{id}/worker-status.json` (and `conflict.json` when another
system already uses its name) and its logs to `logs/worker/{id}/`. `storage/workers/` and
`storage/logs/worker/` must exist (the admin pages create them). **Trust:** rrsync cannot
tell the keys apart, so a worker may read and write everything below `storage/` and its name
is its own claim; the name conflict check (a second live system with another `instance`
does not work) and one key per worker are the protection, not an access barrier.

## CSP reports

`POST /api/v1/csp-report` - target of the HTML pages' Content-Security-Policy
`report-uri`; browsers send violation reports here. The body is written,
shortened to 2,000 characters, to the PHP error log; at most 30 reports per IP
in 10 minutes, always `204`.

## Health

`GET /api/v1/health` → `{"status": "ok"}`, no DB access - useful for
uptime/readiness checks.
