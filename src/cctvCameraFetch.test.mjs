import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  cameraTransport,
  createCameraTransports,
} from '../server/providers/cctv/camera-fetch.js';
import {
  fetchCctvImageFromUpstream,
  fetchCctvMediaUpstream,
} from '../server/providers/cctv/media.js';
import { fetchHlsBytes } from '../server/providers/cctv/stream.js';
import { PrivateAddressError } from '../server/providers/common/public-address.js';

/**
 * A camera host on 127.0.0.1 for one test. `routes` maps a path to
 * [status, headers, body]; `hits` records the paths requested.
 */
async function cameraHost(t, routes) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const [status, headers, body] = routes[req.url] || [404, {}, ''];
    res.writeHead(status, headers);
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, hits };
}

const FEED = { id: 'feed' };
const CONFIGURED = { id: 'configured', localConfig: true };

test('a configured camera may redirect within its own origin, and a transport never follows one itself', async (t) => {
  const camera = await cameraHost(t, {
    '/cam': [302, { Location: '/frame.jpg' }, ''],
    '/frame.jpg': [200, { 'Content-Type': 'image/jpeg' }, 'jpeg'],
  });
  const fetchImpl = cameraTransport({ localOrigin: camera.origin });
  const hop = await fetchImpl(`${camera.origin}/cam`, { redirect: 'follow' });
  assert.equal(hop.status, 302);
  await hop.body?.cancel();

  const response = await fetchCctvMediaUpstream(`${camera.origin}/cam`, {
    fetchImpl,
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'jpeg');
  assert.deepEqual(camera.hits, ['/cam', '/cam', '/frame.jpg']);
});

test('a redirect off a configured camera is refused before it is followed', async (t) => {
  const other = await cameraHost(t, {
    '/': [200, { 'Content-Type': 'image/jpeg' }, 'private'],
  });
  for (const location of [
    'http://169.254.169.254/latest/meta-data/',
    `${other.origin}/`,
    'http://[::1]/',
    'http://10.0.0.1/',
    'file:///etc/passwd',
  ]) {
    const camera = await cameraHost(t, {
      '/cam': [302, { Location: location }, ''],
    });
    await assert.rejects(
      fetchCctvMediaUpstream(`${camera.origin}/cam`, {
        fetchImpl: cameraTransport({ localOrigin: camera.origin }),
      }),
      /redirect refused/,
      location,
    );
  }
  assert.deepEqual(other.hits, []);
});

test('a camera from a live feed must resolve to public addresses', async (t) => {
  const camera = await cameraHost(t, {
    '/cam': [200, { 'Content-Type': 'image/jpeg' }, 'jpeg'],
  });
  const { forSource } = createCameraTransports();
  const url = `${camera.origin}/cam`;
  await assert.rejects(forSource(FEED, url)(url), PrivateAddressError);
  // No source at all, a source this server does not know, is a feed camera.
  await assert.rejects(forSource(null, url)(url), PrivateAddressError);
  assert.deepEqual(camera.hits, []);

  const privateName = createCameraTransports({
    lookup: async () => [{ address: '10.0.0.5', family: 4 }],
  });
  await assert.rejects(
    privateName.forSource(
      FEED,
      'https://camera.example/cam',
    )('https://camera.example/cam'),
    PrivateAddressError,
  );
});

test('every hop of a feed camera is checked, then pinned to the checked address', async () => {
  // The name answers a public address first and a private one on the redirect.
  const answers = ['93.184.216.34', '10.0.0.1'];
  const requested = [];
  const { forSource } = createCameraTransports({
    lookup: async () => [{ address: answers.shift(), family: 4 }],
    request: async (target, init, pinned) => {
      requested.push([target.href, pinned[0].address]);
      assert.equal(init.redirect, 'manual');
      return new Response(null, {
        status: 302,
        headers: { Location: '/moved.jpg' },
      });
    },
  });
  const url = 'https://camera.example/cam';
  await assert.rejects(
    fetchCctvMediaUpstream(url, { fetchImpl: forSource(FEED, url) }),
    PrivateAddressError,
  );
  assert.deepEqual(requested, [[url, '93.184.216.34']]);
});

test('frames and media of a feed camera never reach a private address', async (t) => {
  const camera = await cameraHost(t, {
    '/frame.jpg': [200, { 'Content-Type': 'image/jpeg' }, 'jpeg'],
  });
  const url = `${camera.origin}/frame.jpg`;
  const { forSource } = createCameraTransports();
  const feed = { fetchImpl: forSource(FEED, url) };
  assert.equal(await fetchCctvImageFromUpstream(url, feed), null);
  await assert.rejects(fetchCctvMediaUpstream(url, feed), PrivateAddressError);
  assert.deepEqual(camera.hits, []);

  // The same camera from the operator's own config is fetched as configured.
  const configured = { fetchImpl: forSource(CONFIGURED, url) };
  const frame = await fetchCctvImageFromUpstream(url, configured);
  assert.equal(frame?.ok, true);
  assert.equal(frame.body.toString(), 'jpeg');
  const media = await fetchCctvMediaUpstream(url, configured);
  assert.equal(await media.text(), 'jpeg');
});

test('the HLS puller reaches a private address only for a configured camera', async (t) => {
  const playlist = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n';
  const camera = await cameraHost(t, {
    '/live.m3u8': [
      200,
      { 'Content-Type': 'application/vnd.apple.mpegurl' },
      playlist,
    ],
  });
  const url = `${camera.origin}/live.m3u8`;
  const transports = createCameraTransports();
  const pull = () =>
    fetchHlsBytes(url, { fetchImpl: transports.hls, maxBytes: 1024 });
  await assert.rejects(pull, PrivateAddressError);
  transports.openHls(FEED, url);
  await assert.rejects(pull, PrivateAddressError);
  assert.deepEqual(camera.hits, []);
  transports.openHls(CONFIGURED, url);
  assert.equal(Buffer.from(await pull()).toString('utf8'), playlist);
});
