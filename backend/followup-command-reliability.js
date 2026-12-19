const crypto = require('node:crypto');

const FOLLOW_UP_ERROR_DEFINITIONS = Object.freeze({
  FOLLOW_UP_NOT_FOUND: Object.freeze({ status: 404, retryable: false, message: 'Follow-up not found.' }),
  FOLLOW_UP_SCOPE_DENIED: Object.freeze({ status: 403, retryable: false, message: 'Follow-up is outside your ownership scope.' }),
  FOLLOW_UP_CLOSED: Object.freeze({ status: 409, retryable: false, message: 'This follow-up is closed.' }),
  FOLLOW_UP_CHANGED: Object.freeze({ status: 409, retryable: false, message: 'This follow-up changed after it was opened. Refresh it and review the latest details.' }),
  IDEMPOTENCY_KEY_REQUIRED: Object.freeze({ status: 422, retryable: false, message: 'An Idempotency-Key is required for this Follow-up command.' }),
  IDEMPOTENCY_KEY_INVALID: Object.freeze({ status: 422, retryable: false, message: 'Choose a valid Idempotency-Key.' }),
  IDEMPOTENCY_KEY_REUSED: Object.freeze({ status: 409, retryable: false, message: 'This Idempotency-Key was already used for a different Follow-up command.' }),
  FOLLOW_UP_VALIDATION_FAILED: Object.freeze({ status: 422, retryable: false, message: 'The Follow-up command is invalid.' }),
  TRANSACTION_UNAVAILABLE: Object.freeze({ status: 503, retryable: true, message: 'Follow-up saving is temporarily unavailable. Please try again.' }),
  TEMPORARY_DATABASE_ERROR: Object.freeze({ status: 503, retryable: true, message: 'The CRM database is temporarily unavailable. Please try again.' }),
  FOLLOW_UP_INTERNAL_ERROR: Object.freeze({ status: 500, retryable: false, message: 'The Follow-up command could not be completed.' })
});

class FollowUpDomainError extends Error {
  constructor(code, message, { details, cause } = {}) {
    const definition = FOLLOW_UP_ERROR_DEFINITIONS[code];
    if (!definition) throw new RangeError(`Unknown Follow-up error code: ${code}`);
    super(String(message || definition.message), cause ? { cause } : undefined);
    this.name = 'FollowUpDomainError';
    this.code = code;
    this.status = definition.status;
    this.retryable = definition.retryable;
    if (details !== undefined) this.details = details;
  }

  toResponse({ requestId } = {}) {
    return {
      error: this.message,
      code: this.code,
      retryable: this.retryable,
      ...(this.details === undefined ? {} : { details: this.details }),
      ...(requestId ? { request_id: String(requestId) } : {})
    };
  }
}

function createFollowUpDomainError(code, message, options) {
  return new FollowUpDomainError(code, message, options);
}

function canonicalValue(value, seen) {
  if (value === null) return null;
  if (value === undefined) return undefined;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Follow-up command values must contain only finite numbers.');
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
    throw new TypeError(`Unsupported Follow-up command value: ${typeof value}.`);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new TypeError('Follow-up command values cannot contain an invalid date.');
    return value.toISOString();
  }
  if (typeof value !== 'object') return value;
  if (seen.has(value)) throw new TypeError('Follow-up command values cannot contain circular references.');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map(item => {
        const canonical = canonicalValue(item, seen);
        return canonical === undefined ? null : canonical;
      });
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Follow-up command values must use plain objects.');
    }
    const result = {};
    for (const key of Object.keys(value).sort()) {
      const canonical = canonicalValue(value[key], seen);
      if (canonical !== undefined) result[key] = canonical;
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

function stableCanonicalJson(value) {
  const canonical = canonicalValue(value, new WeakSet());
  if (canonical === undefined) throw new TypeError('A Follow-up command request body is required.');
  return JSON.stringify(canonical);
}

function hashFollowUpCommandRequest(value) {
  return crypto.createHash('sha256').update(stableCanonicalJson(value), 'utf8').digest('hex');
}

function legacyFollowUpIdempotencyKey(followUpId, body, now = Date.now(), windowMs = 60 * 60 * 1000) {
  const timestamp = Number(now);
  const interval = Number(windowMs);
  if (!Number.isFinite(timestamp) || !Number.isFinite(interval) || interval < 1) throw new TypeError('A valid legacy idempotency window is required.');
  const bucket = Math.floor(timestamp / interval);
  return `legacy:${hashFollowUpCommandRequest({ follow_up_id: String(followUpId || ''), body, bucket })}`;
}

function normalizeFollowUpIdempotencyKey(value, { required = true } = {}) {
  const key = String(value ?? '').trim();
  if (!key) {
    if (!required) return '';
    throw createFollowUpDomainError('IDEMPOTENCY_KEY_REQUIRED');
  }
  if (key.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(key)) {
    throw createFollowUpDomainError('IDEMPOTENCY_KEY_INVALID');
  }
  return key;
}

const TRANSIENT_DATABASE_CODES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '53300', // too_many_connections
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT'
]);

function isTransientDatabaseError(error) {
  const code = String(error?.code || '');
  return TRANSIENT_DATABASE_CODES.has(code) || code.startsWith('08');
}

function classifyFollowUpError(error) {
  if (error instanceof FollowUpDomainError) return error;
  if (isTransientDatabaseError(error)) {
    return createFollowUpDomainError('TEMPORARY_DATABASE_ERROR', undefined, { cause: error });
  }
  return createFollowUpDomainError('FOLLOW_UP_INTERNAL_ERROR', undefined, { cause: error });
}

module.exports = {
  FOLLOW_UP_ERROR_DEFINITIONS,
  FollowUpDomainError,
  createFollowUpDomainError,
  stableCanonicalJson,
  hashFollowUpCommandRequest,
  legacyFollowUpIdempotencyKey,
  normalizeFollowUpIdempotencyKey,
  isTransientDatabaseError,
  classifyFollowUpError
};
