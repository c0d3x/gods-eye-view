import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CCTV_STREET_VIEW_CACHE_MAX_ENTRIES,
  CCTV_STREET_VIEW_CACHE_TTL_MS,
} from '../server/providers/cctv/street-view.js';
import { cctvProxy } from '../server/providers/cctv.js';

const STREET_VIEW = 'https://maps.googleapis.com/maps/api/streetview';

function setEnv(t, values) {
  const previous = Object.fromEntries(
    Object.keys(values).map((name) => [name, process.env[name]]),
  );
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

/**
 * Stand in for Google: Street View answers with a small JPEG while `status`
 * is 200 and with that status otherwise; every other URL is not found.
 */
function mockGoogle(t) {
  const google = { status: 200, requests: [] };
  t.mock.method(globalThis, 'fetch', async (url) => {
    const target = String(url);
    if (!target.startsWith(STREET_VIEW)) {
      return new Response('not found', { status: 404 });
    }
    google.requests.push(new URL(target));
    if (google.status !== 200) {
      return new Response('no imagery', { status: google.status });
    }
    return new Response(
      new Uint8Array([0xff, 0xd8, 0xff, google.requests.length]),
      { headers: { 'content-type': 'image/jpeg' } },
    );
  });
  return google;
}

/**
 * Install the CCTV routes with a Google key and one camera, whose own feed
 * fails, so every frame falls through to Street View.
 */
function installCctv(t, env = {}) {
  setEnv(t, {
    GOOGLE_MAPS_SERVER_API_KEY: 'test-server-key',
    GEV_RATELIMIT_GOOGLE_PER_MIN: '0',
    CCTV_PREFER_AUSTIN: '0',
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_SOURCES_FILE: '/nonexistent/cctv-sources.json',
    CCTV_SOURCES_JSON: JSON.stringify([
      {
        id: 'test-camera',
        name: 'Test camera',
        lat: 30.27,
        lon: -97.74,
        url: 'https://camera.example/frame.jpg',
        feedType: 'image',
      },
    ]),
    ...env,
  });
  const sourceRoot = mkdtempSync(path.join(tmpdir(), 'gev-street-view-'));
  t.after(() => rmSync(sourceRoot, { recursive: true, force: true }));
  let handler;
  cctvProxy({ sourceRoot }).configureServer({
    middlewares: {
      use(route, fn) {
        if (route === '/api/cctv') handler = fn;
      },
    },
  });
  return (url, remoteAddress = '10.1.0.1') =>
    new Promise((resolve, reject) => {
      const headers = {};
      const res = {
        statusCode: 200,
        setHeader(name, value) {
          headers[String(name).toLowerCase()] = String(value);
        },
        writeHead(status, values = {}) {
          this.statusCode = status;
          for (const [name, value] of Object.entries(values)) {
            this.setHeader(name, value);
          }
          return this;
        },
        end(body = '') {
          resolve({
            statusCode: this.statusCode,
            headers,
            body: Buffer.from(body),
          });
        },
      };
      const req = {
        method: 'GET',
        url,
        headers: {},
        socket: { remoteAddress },
      };
      Promise.resolve(handler(req, res)).catch(reject);
    });
}

function frameUrl({ heading = 90, fov, pitch } = {}) {
  const params = new URLSearchParams({ heading: String(heading) });
  if (fov !== undefined) params.set('fov', String(fov));
  if (pitch !== undefined) params.set('pitch', String(pitch));
  return `/frame/test-camera?${params}`;
}

async function cameraHealth(request) {
  const health = await request('/health');
  return JSON.parse(health.body.toString()).cameras.find(
    (camera) => camera.id === 'test-camera',
  );
}

test('repeated polls of one camera call Street View once', async (t) => {
  const google = mockGoogle(t);
  // Cache hits neither call Google nor spend the client's budget.
  const request = installCctv(t, { GEV_RATELIMIT_GOOGLE_PER_MIN: '2' });
  const bodies = new Set();
  for (let polls = 0; polls < 10; polls += 1) {
    const frame = await request(frameUrl());
    assert.equal(frame.statusCode, 200);
    assert.equal(frame.headers['x-cctv-source'], 'streetview');
    assert.equal(frame.headers['content-type'], 'image/jpeg');
    bodies.add(frame.body.toString('hex'));
  }
  assert.equal(google.requests.length, 1);
  assert.equal(bodies.size, 1);

  const camera = await cameraHealth(request);
  assert.equal(camera.status, 'degraded');
  assert.equal(camera.sourceKind, 'streetview');
});

test('each pose gets its own frame', async (t) => {
  const google = mockGoogle(t);
  const request = installCctv(t);
  const poses = [
    frameUrl(),
    frameUrl({ heading: 180 }),
    frameUrl({ fov: 60 }),
    frameUrl({ pitch: 10 }),
  ];
  for (let round = 0; round < 3; round += 1) {
    for (const url of poses) {
      const frame = await request(url);
      assert.equal(frame.headers['x-cctv-source'], 'streetview');
    }
  }
  assert.equal(google.requests.length, poses.length);
});

test('a cached frame is fetched again after 30 minutes', async (t) => {
  const google = mockGoogle(t);
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const request = installCctv(t);
  await request(frameUrl());
  t.mock.timers.tick(CCTV_STREET_VIEW_CACHE_TTL_MS - 1);
  await request(frameUrl());
  assert.equal(google.requests.length, 1);

  t.mock.timers.tick(1);
  const refreshed = await request(frameUrl());
  assert.equal(refreshed.headers['x-cctv-source'], 'streetview');
  assert.equal(google.requests.length, 2);
});

test(`the cache holds at most ${CCTV_STREET_VIEW_CACHE_MAX_ENTRIES} frames`, async (t) => {
  const google = mockGoogle(t);
  const request = installCctv(t);
  const pose = (index) => frameUrl({ heading: index });
  for (let index = 0; index <= CCTV_STREET_VIEW_CACHE_MAX_ENTRIES; index += 1) {
    await request(pose(index));
  }
  const misses = CCTV_STREET_VIEW_CACHE_MAX_ENTRIES + 1;
  assert.equal(google.requests.length, misses);

  // The newest frames are still cached...
  await request(pose(CCTV_STREET_VIEW_CACHE_MAX_ENTRIES));
  await request(pose(1));
  assert.equal(google.requests.length, misses);
  // ...and the oldest was evicted to make room.
  await request(pose(0));
  assert.equal(google.requests.length, misses + 1);
});

test('failed Street View responses are not cached', async (t) => {
  const google = mockGoogle(t);
  google.status = 404;
  const request = installCctv(t);
  const missing = await request(frameUrl());
  assert.equal(missing.headers['x-cctv-source'], 'synthetic');

  google.status = 200;
  const found = await request(frameUrl());
  assert.equal(found.headers['x-cctv-source'], 'streetview');
  await request(frameUrl());
  assert.equal(google.requests.length, 2);
});

test('a cached frame is still served once the budget is spent', async (t) => {
  const google = mockGoogle(t);
  const request = installCctv(t, { GEV_RATELIMIT_GOOGLE_PER_MIN: '2' });
  const sources = [];
  for (const heading of [0, 1, 2, 1]) {
    const frame = await request(frameUrl({ heading }));
    sources.push(frame.headers['x-cctv-source']);
  }
  assert.deepEqual(sources, [
    'streetview',
    'streetview',
    'synthetic',
    'streetview',
  ]);
  assert.equal(google.requests.length, 2);
});

test('without a Google key the frame is synthetic, even for a cached pose', async (t) => {
  const google = mockGoogle(t);
  const request = installCctv(t);
  await request(frameUrl());
  setEnv(t, {
    GOOGLE_MAPS_SERVER_API_KEY: undefined,
    GOOGLE_MAPS_API_KEY: undefined,
  });
  const frame = await request(frameUrl());
  assert.equal(frame.headers['x-cctv-source'], 'synthetic');
  assert.equal(google.requests.length, 1);
});
