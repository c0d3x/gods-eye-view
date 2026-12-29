// The fork's `redirectOrigins`: the exact extra https origins a registered
// feed may be redirected to. Everything else off-origin stays refused.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchRailFeed } from '../sources/railService.js';
import { fetchTransitFeed } from '../sources/transitService.js';
import { getRailFeed, RAIL_FEED_REGISTRY } from './railFeeds.js';
import { getTransitFeed, TRANSIT_FEED_REGISTRY } from './transitFeeds.js';
import { transitRedirectDecision } from './transitProxy.js';

const FEED_URL = 'https://data.example.gov/download/feed.pb';
const BLOBS = 'https://blobs.example.net';
const decide = (location, redirectOrigins, currentUrl = FEED_URL) =>
  transitRedirectDecision(FEED_URL, currentUrl, location, redirectOrigins);

test('a hop to an origin the feed names is followed, query and all', () => {
  const signed = `${BLOBS}/files/a?X-Amz-Signature=abc`;
  assert.deepEqual(decide(signed, [BLOBS]), { ok: true, url: signed });
  // From there, back to the feed's own origin or on within the named one.
  assert.equal(decide('/files/b', [BLOBS], signed).url, `${BLOBS}/files/b`);
  assert.equal(decide(FEED_URL, [BLOBS], signed).ok, true);
});

test('naming one origin allows no other', () => {
  for (const location of [
    'https://elsewhere.example.net/files/a',
    'https://blobs.example.net.evil.test/files/a',
    'https://evil.blobs.example.net/files/a',
    'https://blobs.example.net@evil.test/files/a',
    'https://blobs.example.net:8443/files/a',
    'https://169.254.169.254/latest/meta-data/',
    'https://localhost/files/a',
  ])
    assert.deepEqual(
      decide(location, [BLOBS]),
      { ok: false, reason: 'redirect left https://data.example.gov' },
      location,
    );
  assert.deepEqual(decide('http://blobs.example.net/files/a', [BLOBS]), {
    ok: false,
    reason: 'redirect left https',
  });
  // A feed that names none keeps the original rule.
  assert.equal(decide(`${BLOBS}/files/a`).ok, false);
  assert.equal(decide(`${BLOBS}/files/a`, []).ok, false);
});

test('every registered redirect origin is a bare https origin', () => {
  for (const feed of [...TRANSIT_FEED_REGISTRY, ...RAIL_FEED_REGISTRY])
    for (const origin of feed.redirectOrigins ?? []) {
      assert.equal(new URL(origin).protocol, 'https:', feed.id);
      assert.equal(new URL(origin).origin, origin, feed.id);
      assert.notEqual(new URL(feed.url).origin, origin, feed.id);
    }
});

/** A fetch that answers from `replies` by URL and records what it was asked. */
function scriptedFetch(replies) {
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push(url);
    assert.equal(init.redirect, 'manual');
    const [status, location] = replies[url];
    return new Response(status === 200 ? 'feed' : null, {
      status,
      headers: location ? { location } : {},
    });
  };
  return { asked, fetchImpl };
}

for (const [name, feed, fetchFeed] of [
  ['Transit', getTransitFeed('capmetro-austin'), fetchTransitFeed],
  ['Rail', getRailFeed('capmetro-rail'), fetchRailFeed],
]) {
  const file = 'https://data.texas.gov/api/views/eiei-9rpf/files/1?filename=v';
  const { signal } = new AbortController();

  test(`${name}: CapMetro's download is followed to the portal's bucket`, async () => {
    const blob = `${feed.redirectOrigins[0]}/files/_1/blob?X-Amz-Expires=60`;
    const { asked, fetchImpl } = scriptedFetch({
      [feed.url]: [302, file],
      [file]: [303, blob],
      [blob]: [200],
    });
    const { response, finalUrl } = await fetchFeed(feed, signal, fetchImpl);
    assert.equal(response.status, 200);
    assert.equal(finalUrl, blob);
    assert.deepEqual(asked, [feed.url, file, blob]);
  });

  test(`${name}: another bucket is refused without being contacted`, async () => {
    const other = 'https://other-bucket.s3.us-east-1.amazonaws.com/blob';
    const { asked, fetchImpl } = scriptedFetch({
      [feed.url]: [302, file],
      [file]: [303, other],
    });
    await assert.rejects(
      fetchFeed(feed, signal, fetchImpl),
      /redirect left https:\/\/data\.texas\.gov/,
    );
    assert.deepEqual(asked, [feed.url, file]);
  });
}
