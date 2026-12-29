/** Instance-owned military identity and active-layer classification.
 * Both aircraft layers share the same application-supplied registry. */

/**
 * `String(icao24 || '').toLowerCase()`, but a string with no upper-case or
 * non-ASCII letter (as the feeds' ids are) is returned as it is: checked by
 * its characters, which makes no new string. Asked per contact per frame.
 * @param {unknown} icao24
 * @returns {string}
 */
function lowerIcao(icao24) {
  if (typeof icao24 === 'string') {
    let lower = true;
    for (let i = 0; i < icao24.length; i++) {
      const c = icao24.charCodeAt(i);
      if ((c >= 65 && c <= 90) || c > 127) {
        lower = false;
        break;
      }
    }
    if (lower) return icao24;
  }
  return String(icao24 || '').toLowerCase();
}

/** Most hexes a registry keeps; the least recently seen go first. */
export const MILITARY_REGISTRY_MAX_ENTRIES = 4096;
/** A hex that no poll has listed for this long is forgotten. */
export const MILITARY_REGISTRY_TTL_MS = 6 * 60 * 60 * 1000;

export function createMilitaryRegistry({ source, now = Date.now } = {}) {
  const MIL_POLL_INTERVAL_MS = 60000;
  // Longest one refresh may take: time for a slow connection's download.
  const MIL_REQUEST_TIMEOUT_MS = 30_000;

  /**
   * @type {Map<string, number>} Lowercase ICAO24 hexes known to be military,
   * each mapped to when a poll last listed it. Insertion order is last-seen
   * order, oldest first, so pruning reads from the front.
   */
  const _milIcaos = new Map();
  // Changes whenever an identity is added or forgotten (militaryIcaoVersion).
  let _version = 0;
  /** @type {boolean} True while the dedicated military layer is enabled. */
  let _militaryLayerActive = false;
  /** @type {Set<(active: boolean) => void>} Fired on active-state TRANSITIONS. */
  const _activeChangeListeners = new Set();
  /** @type {number} Epoch ms of the last registry refresh (any source). */
  let _lastRefreshMs = 0;
  /** @type {boolean} A self-poll fetch is in flight. */
  let _polling = false;
  let currentSource = null;
  let lifetime = null;
  let releaseSource = null;

  /** Replace the classification source and cancel its outstanding work. */
  function configureSource(nextSource, { signal } = {}) {
    if (typeof nextSource?.getSnapshot !== 'function')
      throw new TypeError('A snapshot source is required');
    releaseSource?.();
    const controller = new AbortController();
    lifetime = controller;
    currentSource = nextSource;
    _milIcaos.clear();
    _version += 1;
    _lastRefreshMs = 0;
    _polling = false;
    const release = () => {
      controller.abort();
      signal?.removeEventListener('abort', release);
      if (lifetime !== controller) return;
      currentSource = null;
      lifetime = null;
      releaseSource = null;
      _milIcaos.clear();
      _version += 1;
      _lastRefreshMs = 0;
      _polling = false;
    };
    releaseSource = release;
    if (signal?.aborted) release();
    else signal?.addEventListener('abort', release, { once: true });
    return release;
  }

  /**
   * True when the dedicated military layer currently renders these aircraft
   * (the flights layer should suppress duplicates rather than restyle them).
   * @returns {boolean}
   */
  function isMilitaryLayerActive() {
    return _militaryLayerActive;
  }

  /**
   * Marks the dedicated military layer enabled/disabled. On a TRANSITION
   * (value actually changed) the registered change listeners fire so the
   * flights layer can reconcile its duplicates immediately instead of waiting
   * out its 30 s poll (pre-ship audit M2).
   * @param {boolean} active - Whether the military layer renders.
   * @returns {void}
   */
  function setMilitaryLayerActive(active) {
    const next = !!active;
    if (next === _militaryLayerActive) return;
    _militaryLayerActive = next;
    for (const listener of _activeChangeListeners) {
      try {
        listener(next);
      } catch {
        // a broken listener must never break the layer toggle
      }
    }
  }

  /**
   * Subscribes to military-layer active-state transitions (fired only when the
   * value changes, AFTER the new state is committed).
   * @param {(active: boolean) => void} listener - Change callback.
   * @returns {() => void} Unsubscribe function.
   */
  function onMilitaryLayerActiveChange(listener) {
    if (typeof listener !== 'function') return () => {};
    _activeChangeListeners.add(listener);
    return () => _activeChangeListeners.delete(listener);
  }

  /**
   * Extends the known-military set from a fresh poll.
   * A transient dropout from one poll must not declassify an aircraft, so a
   * hex stays until no poll has listed it for MILITARY_REGISTRY_TTL_MS. Past
   * MILITARY_REGISTRY_MAX_ENTRIES the least recently seen go first, so a long
   * session can't grow the registry without bound.
   * @param {Iterable<string>} icaos - ICAO24 hexes from a /v2/mil response.
   * @returns {void}
   */
  function registerMilitaryIcaos(icaos) {
    const seenMs = now();
    for (const icao of icaos || []) {
      const hex = String(icao || '')
        .trim()
        .toLowerCase();
      if (!hex) continue;
      // Delete first so the hex moves to the end: newest last.
      if (!_milIcaos.delete(hex)) _version += 1;
      _milIcaos.set(hex, seenMs);
    }
    _lastRefreshMs = seenMs;
    for (const [hex, lastSeenMs] of _milIcaos) {
      const expired = seenMs - lastSeenMs > MILITARY_REGISTRY_TTL_MS;
      if (!expired && _milIcaos.size <= MILITARY_REGISTRY_MAX_ENTRIES) break;
      _milIcaos.delete(hex);
      _version += 1;
    }
  }

  /** A number that changes whenever an identity is added or forgotten. */
  function militaryIcaoVersion() {
    return _version;
  }

  /** Every known military identity, lower case. */
  function militaryIcaoList() {
    return [..._milIcaos.keys()];
  }

  /**
   * Whether an aircraft is known military.
   * @param {string} icao24 - ICAO24 hex (any case).
   * @returns {boolean}
   */
  function isMilitaryIcao(icao24) {
    return _milIcaos.has(lowerIcao(icao24));
  }

  /** Refresh known identities while the dedicated layer is disabled.
   * A failed or cancelled request retains the current set and never swaps sources. */
  async function refreshMilitaryRegistryIfStale() {
    if (
      !currentSource ||
      !lifetime ||
      lifetime.signal.aborted ||
      _militaryLayerActive
    )
      return;
    if (_polling || now() - _lastRefreshMs < MIL_POLL_INTERVAL_MS) return;
    const owner = lifetime;
    const requestSource = currentSource;
    const request = new AbortController();
    const release = () => request.abort(owner.signal.reason);
    let signal = request.signal;
    if (typeof AbortSignal.any === 'function')
      signal = AbortSignal.any([owner.signal, request.signal]);
    // Without it, the request's own controller takes the owner's abort.
    else owner.signal.addEventListener('abort', release, { once: true });
    const timer = setTimeout(
      () =>
        request.abort(
          new DOMException('Military request timed out', 'TimeoutError'),
        ),
      MIL_REQUEST_TIMEOUT_MS,
    );
    _polling = true;
    try {
      const ids = await requestSource.getIdentities({}, { signal });
      signal.throwIfAborted();
      if (lifetime !== owner) return;
      if (!Array.isArray(ids))
        throw new TypeError('Expected aircraft identities');
      registerMilitaryIcaos(ids);
    } catch {
      // Keep the existing classification through source outages and for a source
      // without getIdentities.
    } finally {
      clearTimeout(timer);
      owner.signal.removeEventListener('abort', release);
      if (lifetime === owner) _polling = false;
    }
  }
  function dispose() {
    releaseSource?.();
    _milIcaos.clear();
    _version += 1;
    _lastRefreshMs = 0;
    _activeChangeListeners.clear();
    _militaryLayerActive = false;
  }
  if (source) configureSource(source);
  return {
    configureSource,
    dispose,
    isMilitaryLayerActive,
    setMilitaryLayerActive,
    onMilitaryLayerActiveChange,
    registerMilitaryIcaos,
    isMilitaryIcao,
    militaryIcaoVersion,
    militaryIcaoList,
    refreshMilitaryRegistryIfStale,
  };
}
