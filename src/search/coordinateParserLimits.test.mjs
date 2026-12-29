import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCoordinateQuery } from './coordinateParser.js';

test('a query too long to be a coordinate is declined without being scanned', () => {
  const started = performance.now();
  assert.equal(parseCoordinateQuery(`1${' '.repeat(100_000)}2`), null);
  assert.equal(parseCoordinateQuery(`0${' '.repeat(100_000)}!`), null);
  // These took seconds while the parser's regexes backtracked through the run.
  assert.ok(performance.now() - started < 1000);
});

test('a run of whitespace between the two numbers still splits them once', () => {
  assert.deepEqual(parseCoordinateQuery(`40${' '.repeat(60)}-74`), {
    lat: 40,
    lon: -74,
    label: '40.0000° N, 74.0000° W',
  });
  assert.equal(parseCoordinateQuery(`40\t\t-74`)?.lon, -74);
  assert.equal(parseCoordinateQuery(`0${' '.repeat(60)}!`), null);
});
