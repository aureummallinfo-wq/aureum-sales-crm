const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_EVIDENCE_BYTES = Number(process.env.AUREUM_MAX_FOLLOWUP_EVIDENCE_BYTES || 5 * 1024 * 1024);
const DEFAULT_STORAGE_ROOT = process.env.NODE_ENV === 'production'
  ? '/data/followup-evidence'
  : path.join(process.cwd(), 'storage', 'followup-evidence');
const STORAGE_ROOT = path.resolve(process.env.AUREUM_FOLLOWUP_EVIDENCE_DIR || DEFAULT_STORAGE_ROOT);
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function safeStorageKey(value) {
  const key = String(value || '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 160);
  if (!key || key.includes('..') || path.isAbsolute(key)) throw new Error('Invalid evidence storage key.');
  return key;
}

function storagePath(storageKey) {
  const key = safeStorageKey(storageKey);
  const target = path.resolve(STORAGE_ROOT, key);
  const relative = path.relative(STORAGE_ROOT, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Evidence storage path is outside the configured directory.');
  return target;
}

function declaredMimeType(value) {
  return String(value || '').split(';', 1)[0].trim().toLowerCase();
}

function originalFileName(value, fallback = 'meeting-evidence') {
  const encoded = String(value || fallback).slice(0, 600);
  let decoded = encoded;
  try { decoded = decodeURIComponent(encoded); } catch { /* Keep malformed legacy headers readable. */ }
  const baseName = path.posix.basename(decoded.replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180);
  return baseName || fallback;
}

function detectedMimeType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return '';
}

function uploadError(message, code, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

async function writeImageRequest(req, storageKey, contentType, { signal, timeoutMs = 0 } = {}) {
  const declared = declaredMimeType(contentType);
  if (!ALLOWED_MIME_TYPES.has(declared)) {
    throw uploadError('Upload a JPEG, PNG, or WebP image.', 'UNSUPPORTED_MEDIA_TYPE');
  }
  const declaredLength = Number(req.headers?.['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_EVIDENCE_BYTES) {
    req.resume?.();
    throw uploadError('Evidence image is too large.', 'PAYLOAD_TOO_LARGE');
  }
  if (signal?.aborted) throw uploadError('Evidence upload was interrupted.', 'UPLOAD_ABORTED', signal.reason);
  const target = storagePath(storageKey);
  await fs.promises.mkdir(STORAGE_ROOT, { recursive: true, mode: 0o750 });
  const temporary = `${target}.${crypto.randomUUID()}.part`;
  const hash = crypto.createHash('sha256');
  let byteSize = 0;
  let signature = Buffer.alloc(0);
  const output = fs.createWriteStream(temporary, { flags: 'wx', mode: 0o640 });
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      let timer;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onSignalAbort);
        req.removeListener('data', onData);
        req.removeListener('end', onEnd);
        req.removeListener('aborted', onRequestAborted);
        req.removeListener('error', onRequestError);
        output.removeListener('drain', onDrain);
        output.removeListener('error', onOutputError);
      };
      const settle = (error, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        error ? reject(error) : resolve(value);
      };
      const failAndDrain = error => {
        req.resume?.();
        settle(error);
      };
      const onData = chunk => {
        if (settled) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        byteSize += buffer.length;
        if (signature.length < 16) signature = Buffer.concat([signature, buffer]).subarray(0, 16);
        if (byteSize > MAX_EVIDENCE_BYTES) {
          // Leave the response socket intact so the API can return a clean JSON
          // 413. Subsequent bytes are ignored by the settled handler and drained.
          failAndDrain(uploadError('Evidence image is too large.', 'PAYLOAD_TOO_LARGE'));
          return;
        }
        hash.update(buffer);
        if (!output.write(buffer)) req.pause();
      };
      const onDrain = () => req.resume?.();
      const onEnd = () => output.end(() => settle(null));
      const onRequestAborted = () => settle(uploadError('Evidence upload was interrupted.', 'UPLOAD_ABORTED'));
      const onRequestError = cause => settle(uploadError('Evidence upload was interrupted.', 'UPLOAD_ABORTED', cause));
      const onOutputError = cause => settle(cause);
      const onSignalAbort = () => {
        const reason = signal?.reason;
        if (reason?.code === 'UPLOAD_TIMEOUT') failAndDrain(reason);
        else failAndDrain(uploadError('Evidence upload was interrupted.', 'UPLOAD_ABORTED', reason));
      };

      req.on('data', onData);
      req.on('end', onEnd);
      req.on('aborted', onRequestAborted);
      req.on('error', onRequestError);
      output.on('drain', onDrain);
      output.on('error', onOutputError);
      signal?.addEventListener('abort', onSignalAbort, { once: true });
      if (signal?.aborted) { onSignalAbort(); return; }
      const deadline = Number(timeoutMs);
      if (Number.isFinite(deadline) && deadline > 0) {
        timer = setTimeout(() => failAndDrain(uploadError('Evidence upload timed out.', 'UPLOAD_TIMEOUT')), deadline);
      }
    });
    const detected = detectedMimeType(signature);
    if (!byteSize || !detected || detected !== declared) {
      throw uploadError('The uploaded file does not match its declared image type.', 'INVALID_IMAGE');
    }
    await fs.promises.rename(temporary, target);
    return { byteSize, sha256: hash.digest('hex'), storageKey: safeStorageKey(storageKey), mimeType: detected };
  } catch (error) {
    if (!output.closed) {
      await new Promise(resolve => {
        output.once('close', resolve);
        output.destroy();
      });
    }
    await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

function createReadStream(storageKey) { return fs.createReadStream(storagePath(storageKey)); }
function fileExists(storageKey) { try { return fs.statSync(storagePath(storageKey)).isFile(); } catch { return false; } }
async function remove(storageKey) { await fs.promises.rm(storagePath(storageKey), { force: true }); }

module.exports = { MAX_EVIDENCE_BYTES, STORAGE_ROOT, ALLOWED_MIME_TYPES, detectedMimeType, originalFileName, writeImageRequest, createReadStream, fileExists, remove };
