// The fork's own checks that text from outside the app (feeds, datasets, wiki
// pages, tile servers) cannot stall it through a slow regular expression. Each
// input here took the pattern it names from several seconds to minutes before
// its fix, and takes milliseconds now, so the limit leaves room for a busy
// machine.

import assert from 'node:assert/strict';
import test from 'node:test';
import { plainText } from '../data/commonsVesselPhoto.js';
import { resolveAirlinePrefixes } from '../data/spotlight.js';
import { formatHudLockLine } from '../hudTelemetry.js';
import { lookupModelSpec } from '../layers/cctv/modelSpecs.js';
import { normalizeDroneAirspaceSnapshot } from '../layers/droneAirspace/records.js';
import { buildTfrSnapshot } from '../layers/usTfr/records.js';
import { cssColor } from '../render/color.js';
import { creditFromMarkup } from '../render/creditMarkup.js';

const LIMIT_MS = 1500;
const LONG = 200_000;

/** What `read` returns, once it has answered within the limit. */
function promptly(read) {
  const started = performance.now();
  const result = read();
  const ms = performance.now() - started;
  assert.ok(ms < LIMIT_MS, `took ${Math.round(ms)} ms`);
  return result;
}

const square = [
  [-77, 38],
  [-76, 38],
  [-76, 39],
  [-77, 39],
  [-77, 38],
];

test('a colour from a dataset is refused at once however it is spaced', () => {
  const gap = ' '.repeat(40);
  for (const css of [
    `rgb(1${gap}1${gap}1${gap}x`,
    `hsl(1${gap}1%${gap}1%${gap}x`,
  ])
    assert.equal(
      promptly(() => cssColor(css)),
      null,
    );
  // Every separator the pattern took before still reads.
  const expected = [1, 0, 0, 0.5];
  for (const css of [
    'rgba(255,0,0,0.5)',
    'rgba( 255 , 0 , 0 , 0.5 )',
    'rgb(255 0 0 / 0.5)',
    'hsla(0, 100%, 50%, 0.5)',
    'hsl(0 100% 50% / 0.5)',
  ])
    assert.deepEqual(cssColor(css), expected, css);
});

test('an airline query of repeated carrier words answers at once', () => {
  const words = ' airline'.repeat(40);
  assert.deepEqual(
    [...promptly(() => resolveAirlinePrefixes(`x${words} y`))],
    [],
  );
  const delta = resolveAirlinePrefixes('delta');
  assert.ok(delta.length);
  for (const query of ['delta airline', 'delta airlines', 'delta air lines'])
    assert.deepEqual(resolveAirlinePrefixes(query), delta, query);
});

test('times of use padded with spaces read at once', () => {
  const timesOfUse = (TIMESOFUSE) =>
    normalizeDroneAirspaceSnapshot({
      features: [
        {
          id: 1,
          geometry: { type: 'Polygon', coordinates: [square] },
          properties: {
            NAME: 'R-1',
            TYPE_CODE: 'R',
            OBJECTID: 1,
            TIMESOFUSE,
          },
        },
      ],
    })[0].timesOfUse;
  const padded = `A${' '.repeat(LONG)}B`;
  assert.equal(
    promptly(() => timesOfUse(padded)),
    padded,
  );
  assert.equal(timesOfUse(' ;A ; % B% %C ; '), 'A; B; ; C');
});

test('a flight restriction title padded with spaces reads at once', () => {
  const place = (TITLE) =>
    buildTfrSnapshot([{ notam_id: '6/6654' }], {
      features: [
        {
          properties: {
            NOTAM_KEY: '6/6654-1-FDC-F',
            TITLE,
            LEGAL: 'HAZARDS',
            GID: 7,
          },
          geometry: { type: 'Polygon', coordinates: [square] },
        },
      ],
    }).rows[0].place;
  promptly(() => place(`A${' '.repeat(LONG)}B`));
  for (const title of [
    'Cincinnati, OH, Sunday, December 27',
    'Cincinnati, OH  Sunday, December 27',
  ])
    assert.equal(place(title), 'Cincinnati, OH');
});

test('photo credits from a wiki page read at once', () => {
  promptly(() => plainText('<'.repeat(LONG)));
  assert.equal(plainText('<a href="x">Ann</a> &amp; <b>Bo</b>'), 'Ann & Bo');
});

test('a camera model of punctuation reads at once', () => {
  const slashes = '/'.repeat(LONG);
  assert.equal(
    promptly(() => lookupModelSpec(`a${slashes}b`)),
    null,
  );
  const spec = lookupModelSpec('MIC-7522-Z30B', 'Bosch');
  assert.ok(spec);
  assert.equal(lookupModelSpec('(MIC-7522-Z30B),', 'Bosch'), spec);
});

test('a followed item with an endless name still fits the HUD line', () => {
  // Too long for the line even once cleaned, so it is cut at its parentheses.
  const tail = 'A NAME TOO LONG FOR THE LINE OF THE DISPLAY';
  for (const pad of [' ', '('])
    assert.ok(
      promptly(() =>
        formatHudLockLine({ targetName: `NAME${pad.repeat(LONG)}${tail}` }),
      ).length <= 44,
    );
  assert.match(
    formatHudLockLine({
      targetName: 'WORLDVIEW-3 (WV-3) EARTH IMAGING SATELLITE OF NOTE',
    }),
    /LOCK WORLDVIEW-3/,
  );
});

test('credit markup from a tile server reads at once', () => {
  for (const piece of ['<!--', '<script', '<a '])
    promptly(() => creditFromMarkup(piece.repeat(LONG)));
  assert.deepEqual(
    creditFromMarkup('<!-- x --><a href="https://a.example/">Tiles</a> 2026'),
    { text: 'Tiles 2026', href: 'https://a.example/', linkText: 'Tiles' },
  );
});
