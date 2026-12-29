/**
 * What the nightly harnesses put between the app and the outside world. The
 * fork's own module, so upstream's harnesses need only a call each.
 */

const TERRAIN_HEIGHTS_PATH = '/api/terrain/heights';

/**
 * Ground height the terrain stub answers everywhere, in ellipsoid metres. It
 * is lower than the harness's grounded contacts report (150 m baro, about
 * 123 m here), so whether an answer has landed yet never moves their icons.
 */
export const STUB_GROUND_M = 100;

/** The app's proxies answer these when the server behind them has failed. */
const GATEWAY_STATUSES = new Set([502, 503, 504]);

/**
 * Whether a failed request says an outside server failed, not the app: any
 * request to another origin, or one of the app's own `/api/` proxies passing
 * on that the server behind it is down. A 500 is the proxy's own crash, and
 * a failure outside `/api/` is the dev server's: neither is excused.
 * @param {string} url
 * @param {number|null} status Null when the request got no response.
 * @param {string} appOrigin
 * @returns {boolean}
 */
export function isOutsideFailure(url, status, appOrigin) {
  if (!URL.canParse(url)) return false;
  const { origin, pathname, protocol } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') return false;
  if (origin !== appOrigin) return true;
  return pathname.startsWith('/api/') && GATEWAY_STATUSES.has(status);
}

/**
 * `isOutsideFailure` for the console error Chrome logs beside a failed
 * request. Anything else logged as an error is the app's.
 * @param {string} text
 * @param {string} url The message's source URL.
 * @param {string} appOrigin
 * @returns {boolean}
 */
export function isOutsideConsoleError(text, url, appOrigin) {
  if (!text.startsWith('Failed to load resource:')) return false;
  const status = text.match(/status of (\d{3})/)?.[1];
  return isOutsideFailure(url, status ? Number(status) : null, appOrigin);
}

/**
 * Answer an intercepted terrain height lookup with flat ground, so floors
 * warmed from it do not depend on the live terrain service. Returns false
 * for any other request, which the caller handles as before.
 * @param {import('puppeteer').HTTPRequest} request
 * @param {string} appOrigin
 * @returns {boolean} Whether the request was answered.
 */
export function respondToTerrainHeights(request, appOrigin) {
  const url = new URL(request.url());
  if (url.origin !== appOrigin || url.pathname !== TERRAIN_HEIGHTS_PATH)
    return false;
  const points = (url.searchParams.get('points') ?? '').split(';');
  request.respond({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      results: points.map(() => ({ ellipsoid: STUB_GROUND_M })),
    }),
  });
  return true;
}

/**
 * Let a harness's `scene.sampleHeight` stub answer every read of the drawn
 * surface. Over the globe alone the renderer reads the terrain instead of
 * sampling the scene, so the stub was never asked on the keyless map. While
 * the scene has a stub of its own, reads go to it; terrain reads never do.
 * @param {import('puppeteer').Page} page
 * @param {string} sourceBase The app's module prefix (`/src`).
 * @returns {Promise<void>}
 */
export async function routeSurfaceHeights(page, sourceBase) {
  await page.evaluateOnNewDocument((base) => {
    const timer = setInterval(async () => {
      const viewer = window.__godsEyeView?.viewer;
      if (!viewer) return;
      clearInterval(timer);
      const { queryOf } = await import(`${base}/render/rendererOf.js`);
      const query = queryOf(viewer);
      const read = query.sampleHeightNow;
      const radians = Math.PI / 180;
      query.sampleHeightNow = (point, options = {}) => {
        const { scene } = viewer;
        if (
          options.against === 'terrain' ||
          !Object.hasOwn(scene, 'sampleHeight')
        )
          return read.call(query, point, options);
        const height = scene.sampleHeight(
          {
            longitude: point.lon * radians,
            latitude: point.lat * radians,
            height: 0,
          },
          options.exclude,
        );
        return Number.isFinite(height) ? height : null;
      };
    }, 100);
  }, sourceBase);
}
