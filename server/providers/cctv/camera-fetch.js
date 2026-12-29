/**
 * Keeps camera requests off private networks.
 *
 * A camera from the operator's own config (CCTV_SOURCES_FILE or
 * CCTV_SOURCES_JSON) may sit on a private network, so its own origin is
 * fetched as configured. Any other host, which is every host of a camera from
 * an open-data feed and every playlist or segment host off the configured
 * origin, must resolve only to public addresses, and the connection is pinned
 * to them. Redirects are never followed here: media.js follows them within
 * the camera's own origin, one hop at a time.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import {
  fetchPublicResponse,
  requestPinned,
} from '../common/public-address.js';

/**
 * The request options a camera fetch passes on each hop.
 * @typedef {{method?: string, headers?: Record<string, string>, signal?: AbortSignal, redirect?: 'manual' | 'follow' | 'error'}} CameraRequestInit
 */

/**
 * The transport for one camera request: never follows a redirect. A request
 * to `localOrigin`, the origin of a camera from the operator's own config, is
 * a plain fetch(); any other must resolve only to public addresses and is
 * pinned to them (PrivateAddressError otherwise).
 * @param {object} [options]
 * @param {string | null} [options.localOrigin]
 * @param {typeof dnsLookup} [options.lookup]
 * @param {typeof requestPinned} [options.request] Makes the pinned request;
 *   for tests.
 * @returns {(url: string | URL, init?: CameraRequestInit) => Promise<Response>}
 */
export function cameraTransport({
  localOrigin = null,
  lookup = dnsLookup,
  request = requestPinned,
} = {}) {
  return (url, init = {}) => {
    const target = new URL(url);
    const hop = { ...init, redirect: /** @type {const} */ ('manual') };
    if (localOrigin && target.origin === localOrigin) return fetch(target, hop);
    return fetchPublicResponse(target, hop, { lookup, request });
  };
}

/**
 * The CCTV proxy's camera transports, which localProviderPlugins passes to
 * cctvProxy(). Without them the proxy uses plain fetch(), which reaches any
 * address a camera feed names.
 * @param {{lookup?: typeof dnsLookup, request?: typeof requestPinned}} [options]
 */
export function createCameraTransports(options = {}) {
  /** Origins of HLS cameras from the operator's own config. */
  const localHlsOrigins = new Set();
  /**
   * A camera's own origin when it comes from the operator's config.
   * @param {{localConfig?: unknown} | null | undefined} source
   * @param {string} url
   */
  const localOriginOf = (source, url) =>
    source?.localConfig === true && URL.canParse(url)
      ? new URL(url).origin
      : null;
  return {
    /**
     * The transport for one camera's frames and media.
     * @param {{localConfig?: unknown} | null | undefined} source
     * @param {string} url
     */
    forSource: (source, url) =>
      cameraTransport({ ...options, localOrigin: localOriginOf(source, url) }),
    /**
     * The HLS puller's transport, for every playlist and segment request.
     * @param {string | URL} url
     * @param {CameraRequestInit} [init]
     */
    hls(url, init) {
      const { origin } = new URL(url);
      const localOrigin = localHlsOrigins.has(origin) ? origin : null;
      return cameraTransport({ ...options, localOrigin })(url, init);
    },
    /**
     * Note a stream about to open, so an operator's own HLS camera is
     * reachable on a private address.
     * @param {{localConfig?: unknown} | null | undefined} source
     * @param {string} url
     */
    openHls(source, url) {
      const origin = localOriginOf(source, url);
      if (origin) localHlsOrigins.add(origin);
    },
  };
}
