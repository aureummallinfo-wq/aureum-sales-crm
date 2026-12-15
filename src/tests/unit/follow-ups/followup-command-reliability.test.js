const test = require('node:test');
const assert = require('node:assert/strict');

const {
  FOLLOW_UP_ERROR_DEFINITIONS,
  FollowUpDomainError,
  createFollowUpDomainError,
  stableCanonicalJson,
  hashFollowUpCommandRequest,
  legacyFollowUpIdempotencyKey,
  normalizeFollowUpIdempotencyKey,
  isTransientDatabaseError,
  classifyFollowUpError
} = require('../../../../backend/followup-command-reliability');

test('canonical Follow-up request hashing is stable across object key order', () => {
  const first = {
    temperature: 'Hot',
    recent: { notes: 'Customer answered.', task_type: 'Call', task_outcome: 'Connected' },
    next: { due_time: '14:30', due_date: '2026-12-16', task_type: 'Meeting' }
  };
  const second = {
    next: { task_type: 'Meeting', due_date: '2026-12-16', due_time: '14:30' },
    recent: { task_outcome: 'Connected', task_type: 'Call', notes: 'Customer answered.' },
    temperature: 'Hot'
  };

  assert.equal(stableCanonicalJson(first), stableCanonicalJson(second));
  assert.match(hashFollowUpCommandRequest(first), /^[0-9a-f]{64}$/);
  assert.equal(hashFollowUpCommandRequest(first), hashFollowUpCommandRequest(second));
});

test('canonical hashing preserves array order and follows JSON omission semantics', () => {
  assert.equal(stableCanonicalJson({ omitted: undefined, values: [1, undefined, 3], negativeZero: -0 }), '{"negativeZero":0,"values":[1,null,3]}');
  assert.notEqual(hashFollowUpCommandRequest({ evidence_ids: ['a', 'b'] }), hashFollowUpCommandRequest({ evidence_ids: ['b', 'a'] }));
  assert.equal(stableCanonicalJson({ when: new Date('2026-12-15T10:00:00.000Z') }), '{"when":"2026-12-15T10:00:00.000Z"}');
});

test('canonical hashing rejects unsafe or non-JSON command values', () => {
  const circular = {};
  circular.self = circular;
  assert.throws(() => stableCanonicalJson(circular), /circular references/);
  assert.throws(() => stableCanonicalJson({ amount: Number.POSITIVE_INFINITY }), /finite numbers/);
  assert.throws(() => stableCanonicalJson({ amount: 1n }), /Unsupported Follow-up command value: bigint/);
  assert.throws(() => stableCanonicalJson(new Map()), /plain objects/);
  assert.throws(() => stableCanonicalJson(undefined), /request body is required/);
});

test('Follow-up idempotency keys are normalized and validated', () => {
  assert.equal(normalizeFollowUpIdempotencyKey('  task-centre:abc_123.4  '), 'task-centre:abc_123.4');
  assert.equal(normalizeFollowUpIdempotencyKey('', { required: false }), '');
  assert.throws(() => normalizeFollowUpIdempotencyKey(''), error => error instanceof FollowUpDomainError && error.code === 'IDEMPOTENCY_KEY_REQUIRED' && error.status === 422);
  assert.throws(() => normalizeFollowUpIdempotencyKey('contains spaces'), error => error instanceof FollowUpDomainError && error.code === 'IDEMPOTENCY_KEY_INVALID');
  assert.throws(() => normalizeFollowUpIdempotencyKey(`a${'b'.repeat(128)}`), error => error.code === 'IDEMPOTENCY_KEY_INVALID');
});

test('legacy clients deduplicate retries within a bounded window without replaying forever', () => {
  const body = { recent: { task_type: 'Call', notes: 'Same command' } };
  const first = legacyFollowUpIdempotencyKey('followup-1', body, 1_000, 10_000);
  assert.equal(first, legacyFollowUpIdempotencyKey('followup-1', body, 9_999, 10_000));
  assert.notEqual(first, legacyFollowUpIdempotencyKey('followup-1', body, 10_001, 10_000));
  assert.notEqual(first, legacyFollowUpIdempotencyKey('followup-2', body, 1_000, 10_000));
});

test('typed Follow-up errors expose stable status, retryability, and safe response data', () => {
  const error = createFollowUpDomainError('FOLLOW_UP_CHANGED', undefined, { details: { updated_at: '2026-12-15T10:00:00Z' } });
  assert.equal(error.name, 'FollowUpDomainError');
  assert.equal(error.status, 409);
  assert.equal(error.retryable, false);
  assert.deepEqual(error.toResponse({ requestId: 'request-123' }), {
    error: FOLLOW_UP_ERROR_DEFINITIONS.FOLLOW_UP_CHANGED.message,
    code: 'FOLLOW_UP_CHANGED',
    retryable: false,
    details: { updated_at: '2026-12-15T10:00:00Z' },
    request_id: 'request-123'
  });
  assert.throws(() => createFollowUpDomainError('UNKNOWN_CODE'), /Unknown Follow-up error code/);
});

test('database error classification marks only known transient failures retryable', () => {
  for (const code of ['40001', '40P01', '53300', '57P03', '08006', 'ECONNRESET', 'ETIMEDOUT']) {
    assert.equal(isTransientDatabaseError({ code }), true, code);
    const classified = classifyFollowUpError(Object.assign(new Error('sensitive database detail'), { code }));
    assert.equal(classified.code, 'TEMPORARY_DATABASE_ERROR');
    assert.equal(classified.status, 503);
    assert.equal(classified.retryable, true);
    assert.doesNotMatch(classified.toResponse().error, /sensitive database detail/);
  }

  const unknown = classifyFollowUpError(new Error('private stack detail'));
  assert.equal(unknown.code, 'FOLLOW_UP_INTERNAL_ERROR');
  assert.equal(unknown.status, 500);
  assert.equal(unknown.retryable, false);
  assert.doesNotMatch(unknown.toResponse().error, /private stack detail/);

  const existing = createFollowUpDomainError('FOLLOW_UP_CLOSED');
  assert.equal(classifyFollowUpError(existing), existing);
});
