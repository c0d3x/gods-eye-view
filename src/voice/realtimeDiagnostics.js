import { t } from '../i18n/index.js';
import { sanitizeDebugValue } from './debugRedaction.js';

// The redaction rules live in debugRedaction.js, which the server applies too.
export { sanitizeDebugValue } from './debugRedaction.js';

/** The voice error when the server has no OpenAI key: where to add it. */
export const missingVoiceKeyText = () =>
  t('Needs {envVars} — add it in Provider Settings', {
    envVars: 'OPENAI_API_KEY',
  });

const ERROR_LOG_LIMIT = 30;

const ERROR_STORAGE_KEY = 'gev-realtime-errors';

export const DEBUG_LOG_URL = '/api/realtime/debug-log';

/** An id for one page's voice records: its start time and random hex. */
export function createDebugSessionId() {
  // getRandomValues, not randomUUID: the app also runs over plain HTTP on a
  // LAN, where randomUUID is unavailable.
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  const randomPart = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return `gev-${Date.now().toString(36)}-${randomPart}`;
}

/**
 * A sink that posts debug records to the server's log while the log is on.
 * The server answers 404 while it is off, and the sink then stops posting.
 * @param {{enabled?: boolean, fetchImpl?: typeof fetch}} [options]
 */
export function createDebugLogPoster({
  enabled = false,
  fetchImpl = (...args) => fetch(...args),
} = {}) {
  let on = enabled === true;
  function post(record) {
    if (!on) return;
    try {
      const body = JSON.stringify(record);
      // Not sendBeacon: its answer cannot be read. keepalive lets a small
      // record outlive the page, as a beacon would.
      fetchImpl(DEBUG_LOG_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: body.length < 60000,
      }).then(
        (response) => {
          if (response.status === 404) on = false;
        },
        () => {},
      );
    } catch {
      // Debug logging must never affect voice control.
    }
  }
  return { post, isEnabled: () => on };
}

// build/vite.js defines this from GEV_REALTIME_DEBUG_LOG. The log is off by
// default, and outside Vite (tests).
const debugLog = createDebugLogPoster({
  enabled:
    typeof import.meta.env === 'object' &&
    import.meta.env.GEV_REALTIME_DEBUG_LOG === true,
});

/** Post one record to the server's debug log, while it is on. */
export const postDebugLog = debugLog.post;

/** Whether voice debug records are posted to the server's log. */
export const isDebugLogEnabled = debugLog.isEnabled;

function createErrorRecord(source, error, extra = {}) {
  const rtcError = error?.error || error;
  return {
    timestamp: new Date().toISOString(),
    source,
    name: rtcError?.name || null,
    message:
      rtcError?.message ||
      extra.errorText ||
      String(error?.message || '').trim() ||
      'No browser error message supplied',
    errorDetail: rtcError?.errorDetail || null,
    code: typeof rtcError?.code === 'string' ? rtcError.code : null,
    sctpCauseCode: rtcError?.sctpCauseCode ?? null,
    receivedAlert: rtcError?.receivedAlert ?? null,
    sentAlert: rtcError?.sentAlert ?? null,
    ...removeEmptyValues(extra),
  };
}

function formatErrorForDisplay(record) {
  // A missing key is a setup step, not a connection fault: say where to add it.
  if (record.code === 'API_KEY_MISSING') return missingVoiceKeyText();
  const primary = [record.source, record.message].filter(Boolean).join(': ');
  const state = [
    record.errorDetail && `detail=${record.errorDetail}`,
    record.code && `code=${record.code}`,
    record.sctpCauseCode != null && `sctp=${record.sctpCauseCode}`,
    record.connectionState && `pc=${record.connectionState}`,
    record.iceConnectionState && `ice=${record.iceConnectionState}`,
    record.dataChannelState && `dc=${record.dataChannelState}`,
  ]
    .filter(Boolean)
    .join(' | ');
  return state ? `${primary}\n${state}` : primary;
}

function removeEmptyValues(value) {
  return Object.fromEntries(
    Object.entries(value || {}).filter(
      ([, item]) => item !== null && item !== undefined && item !== '',
    ),
  );
}

function loadStoredErrors() {
  try {
    const value = JSON.parse(localStorage.getItem(ERROR_STORAGE_KEY) || '[]');
    return Array.isArray(value) ? value.slice(0, ERROR_LOG_LIMIT) : [];
  } catch {
    return [];
  }
}

function storeErrors(errors) {
  try {
    localStorage.setItem(
      ERROR_STORAGE_KEY,
      JSON.stringify(errors.slice(0, ERROR_LOG_LIMIT)),
    );
  } catch {
    // Diagnostics still remain available in memory and the console.
  }
}

/** Own bounded error history and sanitized optional diagnostics. */
export class RealtimeDiagnostics {
  constructor({
    readStatus,
    readChannel,
    readPeer,
    readCostTracker,
    debugSink,
    operations,
  }) {
    Object.assign(
      this,
      { readStatus, readChannel, readPeer, readCostTracker },
      operations,
    );
    this.debugSink = debugSink;
    this.errors = loadStoredErrors();
    this.sessionId = createDebugSessionId();
  }
  get status() {
    return this.readStatus();
  }
  get dc() {
    return this.readChannel();
  }
  get pc() {
    return this.readPeer();
  }
  get costTracker() {
    return this.readCostTracker();
  }

  reportError(source, error = null, extra = {}) {
    const record = createErrorRecord(source, error, extra);
    this.errors.unshift(record);
    this.errors.length = Math.min(this.errors.length, ERROR_LOG_LIMIT);
    storeErrors(this.errors);
    console.error('[GEV Realtime]', record);
    this.debugLog('error', record);
    this.setStatus(
      'error',
      formatErrorForDisplay(record),
      record.code === 'API_KEY_MISSING' ? { missingKey: true } : undefined,
    );
    return record;
  }

  connectionDiagnostics(dataChannel = this.dc) {
    return {
      dataChannelState: dataChannel?.readyState || null,
      connectionState: this.pc?.connectionState || null,
      iceConnectionState: this.pc?.iceConnectionState || null,
      iceGatheringState: this.pc?.iceGatheringState || null,
      signalingState: this.pc?.signalingState || null,
      sctpState: this.pc?.sctp?.transport?.state || null,
    };
  }

  getDiagnostics() {
    return {
      status: this.status,
      connection: this.connectionDiagnostics(),
      recentErrors: this.errors.slice(),
      debugLog: this.debugSink
        ? {
            endpoint: DEBUG_LOG_URL,
            file: '.gev-logs/realtime-conversations.jsonl',
            sessionId: this.sessionId,
          }
        : null,
      cost: this.costTracker.state(),
    };
  }

  debugLog(event, payload = {}) {
    try {
      this.debugSink?.({
        timestamp: new Date().toISOString(),
        sessionId: this.sessionId,
        event,
        status: this.status,
        payload: sanitizeDebugValue(payload),
      });
    } catch {
      /* Diagnostics cannot interrupt voice. */
    }
  }
}
