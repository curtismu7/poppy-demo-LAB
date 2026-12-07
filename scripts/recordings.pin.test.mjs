// Canonical shared/recordings is vendored byte-for-byte. Change it upstream, re-vendor all files, then re-pin; never edit a local copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('every canonical recording runtime and badge file matches recordings.sha256', () => {
  const manifest = fs.readFileSync(path.join(root, 'recordings/recordings.sha256'), 'utf8');
  const entries = manifest.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(/\s+/));
  assert.equal(entries.length, 7);
  for (const [expected, file] of entries) {
    const folder = file.endsWith('.mjs') ? 'server/src/recordings' : 'web/src/recordings';
    const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, folder, file))).digest('hex');
    assert.equal(actual, expected, file);
  }
  // These two scanners run from the canonical meta checkout, per shared/recordings/README.md. They are not copied into this lab.
  assert.deepEqual(entries.map(([, file]) => file).sort(), ['RecordingBadge.jsx', 'capture.mjs', 'check-mock-text.mjs', 'check-recordings.mjs', 'recording-badge.css', 'replay.mjs', 'scrub.mjs'].sort());
});
