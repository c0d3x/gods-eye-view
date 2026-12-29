import { createBoundedCache } from '../common/bounded-cache.js';

/** How long a Street View fallback frame is reused. The imagery is static,
 * while the CCTV panel re-polls each camera every 10–60 s. */
export const CCTV_STREET_VIEW_CACHE_TTL_MS = 30 * 60 * 1000;

/** Street View frames kept at once, about 10 MB of 960x540 JPEGs. */
export const CCTV_STREET_VIEW_CACHE_MAX_ENTRIES = 64;

/**
 * Remembers the CCTV frame route's Google Street View fallback frames by
 * pose. Every Street View image is billed, and the CCTV panel re-polls each
 * camera every 10–60 s, so a repeated pose costs one image per half hour. A
 * hit does not touch the client's Street View budget; failures and refusals
 * are not kept.
 */
export function createStreetViewFrameCache() {
  const frames = createBoundedCache({
    maxEntries: CCTV_STREET_VIEW_CACHE_MAX_ENTRIES,
    ttlMs: CCTV_STREET_VIEW_CACHE_TTL_MS,
  });
  /**
   * @template {{ok?: boolean} | null} T
   * @param {{lat: number, lon: number, heading: number, fov: number, pitch: number}} pose
   * @param {(pose: {lat: number, lon: number, heading: number, fov: number, pitch: number}) => Promise<T>} load
   * @returns {Promise<T>}
   */
  return async function streetViewFrame(pose, load) {
    const key = [pose.lat, pose.lon, pose.heading, pose.fov, pose.pitch].join(
      '|',
    );
    const cached = frames.get(key);
    if (cached) return cached;
    const frame = await load(pose);
    if (frame?.ok) frames.set(key, frame);
    return frame;
  };
}
