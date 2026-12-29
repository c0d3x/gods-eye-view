import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_AUSTIN_ROWS_URL } from './constants.js';
import { extractAustinCoords } from './normalize.js';
import { loadAustinSourcesFromOpenData } from './sources.js';

/** One Austin record, shaped like the live `b4k4-adkb` resource payload. */
const record = (overrides = {}) => ({
  camera_id: '229',
  location_name: ' BEN WHITE BLVD SVRD / LAMAR BLVD SVRD',
  camera_status: 'TURNED_ON',
  camera_mfg: 'Wisenet',
  atd_location_id: 'LOC16-003370',
  council_district: '5',
  coa_intersection_id: '5150689',
  modified_date: '2026-03-24T15:31:00.000Z',
  screenshot_address: 'https://cctv.austinmobility.io/image/229.jpg',
  id: '582a419d5e304c982be5c424',
  location: { type: 'Point', coordinates: [-97.796661, 30.233683] },
  ':@computed_region_8spj_utxs': '5',
  ...overrides,
});

/** Load the pack from `payload`; returns the sources and the URLs fetched. */
async function load(t, payload) {
  const asked = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(String(url));
    return Response.json(payload);
  });
  return { sources: await loadAustinSourcesFromOpenData(), asked };
}

test('the catalog is read from the resource endpoint, past its 1,000-row default', async (t) => {
  const { asked } = await load(t, []);
  assert.deepEqual(asked, [DEFAULT_AUSTIN_ROWS_URL]);
  const url = new URL(DEFAULT_AUSTIN_ROWS_URL);
  assert.equal(url.pathname, '/resource/b4k4-adkb.json');
  assert.ok(Number(url.searchParams.get('$limit')) > 1000);
});

test('a keyed record with a GeoJSON location maps to a camera', async (t) => {
  const { sources } = await load(t, [record()]);
  assert.equal(sources.length, 1);
  const [camera] = sources;
  assert.equal(camera.id, '229');
  assert.equal(camera.name, 'BEN WHITE BLVD SVRD / LAMAR BLVD SVRD');
  assert.equal(camera.lat, 30.233683);
  assert.equal(camera.lon, -97.796661);
  assert.equal(camera.cityId, 'austin');
  assert.equal(camera.sourceKind, 'austin-open-data');
  assert.equal(camera.url, 'https://cctv.austinmobility.io/image/229.jpg');
  // The location object adds no direction words to the heading guess.
  assert.equal(camera.headingConfidence, 'low');
});

test('cameras not turned on, misplaced, unnumbered or repeated are left out', async (t) => {
  const { sources } = await load(t, [
    record(),
    record({ location_name: 'REPEATED' }),
    record({ camera_id: '2', camera_status: 'DESIRED' }),
    record({ camera_id: '3', camera_status: 'REMOVED' }),
    record({ camera_id: '4', camera_status: 'VOID' }),
    record({ camera_id: '5', location: undefined }),
    record({ camera_id: '6', location: { type: 'Point', coordinates: [] } }),
    record({
      camera_id: '7',
      location: { type: 'Point', coordinates: [30.233683, -97.796661] },
    }),
    record({ camera_id: undefined }),
    // A missing status column keeps the row.
    record({ camera_id: '8', camera_status: undefined }),
    null,
    'text',
  ]);
  assert.deepEqual(sources.map((camera) => camera.id).sort(), ['229', '8']);
});

test('GeoJSON and WKT points give the same coordinates', () => {
  const expected = { lat: 30.233683, lon: -97.796661 };
  assert.deepEqual(extractAustinCoords(record()), expected);
  assert.deepEqual(
    extractAustinCoords({ location: 'POINT (-97.796661 30.233683)' }),
    expected,
  );
});

test('a payload that is not a list of records gives no cameras', async (t) => {
  for (const payload of [
    { code: 'feature_deprecated', error: true },
    { meta: { view: { columns: [{ fieldName: 'camera_id' }] } }, data: [[1]] },
    null,
  ]) {
    assert.deepEqual((await load(t, payload)).sources, []);
    t.mock.restoreAll();
  }
});

test('a failed upstream gives an empty pack', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 410 }),
  );
  assert.deepEqual(await loadAustinSourcesFromOpenData(), []);
  t.mock.restoreAll();
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('network down');
  });
  assert.deepEqual(await loadAustinSourcesFromOpenData(), []);
});
