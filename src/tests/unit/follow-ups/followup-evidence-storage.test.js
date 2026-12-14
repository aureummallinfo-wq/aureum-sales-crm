const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, Readable } = require('node:stream');

const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aureum-evidence-storage-'));
process.env.AUREUM_FOLLOWUP_EVIDENCE_DIR = storageRoot;
process.env.AUREUM_MAX_FOLLOWUP_EVIDENCE_BYTES = '16';
const storage = require('../../../../backend/followup-evidence-storage');

test.after(() => fs.rmSync(storageRoot, { recursive: true, force: true }));

function requestFor(buffer, headers = {}) {
  const request = Readable.from([buffer]);
  request.headers = headers;
  return request;
}

test('private evidence storage validates magic bytes and writes atomically', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const stored = await storage.writeImageRequest(requestFor(png), 'valid.png', 'image/png');
  assert.equal(stored.byteSize, png.length);
  assert.equal(stored.mimeType, 'image/png');
  assert.equal(storage.fileExists('valid.png'), true);
  assert.deepEqual(fs.readFileSync(path.join(storageRoot, 'valid.png')), png);
  await assert.rejects(
    storage.writeImageRequest(requestFor(Buffer.from('not an image')), 'invalid.png', 'image/png'),
    /does not match/i
  );
  assert.equal(storage.fileExists('invalid.png'), false);
});

test('oversize streams reject without leaving partial files', async () => {
  const oversized = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(20)
  ]);
  await assert.rejects(
    storage.writeImageRequest(requestFor(oversized), 'oversized.png', 'image/png'),
    error => error.code === 'PAYLOAD_TOO_LARGE'
  );
  assert.equal(storage.fileExists('oversized.png'), false);
  assert.equal(fs.readdirSync(storageRoot).some(name => name.endsWith('.part')), false);
});

test('aborted streams release the writer and remove partial files', async () => {
  const request = new PassThrough();
  request.headers = {};
  const controller = new AbortController();
  const pending = storage.writeImageRequest(request, 'aborted.png', 'image/png', { signal: controller.signal });
  request.write(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  controller.abort(new Error('Client disconnected.'));
  await assert.rejects(pending, error => error.code === 'UPLOAD_ABORTED');
  request.end();
  assert.equal(storage.fileExists('aborted.png'), false);
  assert.equal(fs.readdirSync(storageRoot).some(name => name.endsWith('.part')), false);
});

test('stalled streams time out and remove partial files', async () => {
  const request = new PassThrough();
  request.headers = {};
  const pending = storage.writeImageRequest(request, 'stalled.png', 'image/png', { timeoutMs: 30 });
  request.write(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  await assert.rejects(pending, error => error.code === 'UPLOAD_TIMEOUT');
  request.end();
  assert.equal(storage.fileExists('stalled.png'), false);
  assert.equal(fs.readdirSync(storageRoot).some(name => name.endsWith('.part')), false);
});

test('encoded Unicode filenames are decoded and reduced to a safe basename', () => {
  assert.equal(storage.originalFileName(encodeURIComponent('../فالو اپ 📷.png')), 'فالو اپ 📷.png');
  assert.equal(storage.originalFileName('%E0%A4%A'), '%E0%A4%A');
});
