import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isOutsideConsoleError,
  isOutsideFailure,
  respondToTerrainHeights,
  STUB_GROUND_M,
} from '../../scripts/qa-nightly-stubs.mjs';

const APP = 'http://localhost:4173';

test('only an outside server excuses a failed request', () => {
  const rail = `${APP}/api/rail/trains/capmetro-rail`;
  for (const status of [502, 503, 504])
    assert.equal(isOutsideFailure(rail, status, APP), true, `${status}`);
  // The proxy crashed, or answered nothing at all.
  assert.equal(isOutsideFailure(rail, 500, APP), false);
  assert.equal(isOutsideFailure(rail, null, APP), false);
  // The dev server itself.
  assert.equal(isOutsideFailure(`${APP}/src/main.js`, 504, APP), false);
  // Another origin's failure is its own, whatever it answers.
  assert.equal(isOutsideFailure('https://tiles.test/1', 500, APP), true);
  assert.equal(isOutsideFailure('https://tiles.test/1', null, APP), true);
  assert.equal(isOutsideFailure('', 504, APP), false);
  assert.equal(isOutsideFailure('blob:http://localhost/1', 504, APP), false);
});

test('a console error is excused only as the log of an outside failure', () => {
  const failed = (status) =>
    `Failed to load resource: the server responded with a status of ${status} (x)`;
  const feed = `${APP}/api/transit/vehicles/capmetro-austin`;
  assert.equal(isOutsideConsoleError(failed(504), feed, APP), true);
  assert.equal(isOutsideConsoleError(failed(500), feed, APP), false);
  const reset = 'Failed to load resource: net::ERR_CONNECTION_RESET';
  assert.equal(isOutsideConsoleError(reset, 'https://tiles.test/1', APP), true);
  assert.equal(isOutsideConsoleError(reset, feed, APP), false);
  assert.equal(
    isOutsideConsoleError('TypeError: x is not a function', feed, APP),
    false,
  );
});

test('terrain lookups get one height per point, and nothing else is answered', () => {
  const answered = [];
  const request = (url) => ({
    url: () => url,
    respond: (response) => answered.push(response),
  });
  const points = encodeURIComponent('-97.75000,30.27000;-97.74000,30.26000');
  assert.equal(
    respondToTerrainHeights(
      request(`${APP}/api/terrain/heights?points=${points}`),
      APP,
    ),
    true,
  );
  assert.deepEqual(JSON.parse(answered[0].body), {
    results: [{ ellipsoid: STUB_GROUND_M }, { ellipsoid: STUB_GROUND_M }],
  });
  for (const url of [
    `${APP}/api/flights`,
    `https://terrain.test/api/terrain/heights?points=${points}`,
  ])
    assert.equal(respondToTerrainHeights(request(url), APP), false);
  assert.equal(answered.length, 1);
});
