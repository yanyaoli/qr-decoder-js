import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeQRImageData } from '../dist/esm/index.js';

const fixtures = JSON.parse(await readFile(new URL('./qr-fixtures.json', import.meta.url), 'utf8'));
for (const fixture of fixtures) {
  test(`decodes synthetic ${fixture.name} QR payload`, async () => {
    const scale = 5;
    const width = fixture.rows[0].length * scale;
    const height = fixture.rows.length * scale;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const value = fixture.rows[Math.floor(y / scale)][Math.floor(x / scale)] === '1' ? 0 : 255;
        const index = (y * width + x) * 4;
        data[index] = data[index + 1] = data[index + 2] = value;
        data[index + 3] = 255;
      }
    }
    const result = await decodeQRImageData({ width, height, data }, { mode: 'fast' });
    assert.equal(result.success, true);
    assert.equal(result.text, fixture.text);
    assert.ok(result.rawBytes instanceof Uint8Array);
  });
}

test('respects AbortSignal cancellation', async () => {
  const controller = new AbortController();
  controller.abort();
  const data = new Uint8ClampedArray(100 * 100 * 4).fill(255);
  const result = await decodeQRImageData({ width: 100, height: 100, data }, { signal: controller.signal });
  assert.equal(result.success, false);
  assert.equal(result.error, 'Decode aborted');
});

test('falls back to aggressive when mode is invalid', async () => {
  const fixture = fixtures[0];
  const scale = 5;
  const width = fixture.rows[0].length * scale;
  const height = fixture.rows.length * scale;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dark = fixture.rows[Math.floor(y / scale)][Math.floor(x / scale)] === '1';
      const index = (y * width + x) * 4;
      // Inverted colors require tryInvert / aggressive handling
      const v = dark ? 255 : 0;
      data[index] = data[index + 1] = data[index + 2] = v;
      data[index + 3] = 255;
    }
  }
  const result = await decodeQRImageData({ width, height, data }, { mode: 'unknown-mode' });
  assert.equal(result.success, true);
  assert.equal(result.text, fixture.text);
});

test('decodes large (>2.5MP) image via downscaled fast path', async () => {
  const fixture = fixtures[0];
  const rows = fixture.rows;
  const n = rows.length;
  const width = 1800, height = 1800; // 3.24MP
  const scale = 30;
  const qrSize = n * scale;
  const ox = Math.floor((width - qrSize) / 2);
  const oy = Math.floor((height - qrSize) / 2);
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < qrSize; y++) {
    for (let x = 0; x < qrSize; x++) {
      if (rows[Math.floor(y / scale)][Math.floor(x / scale)] === '1') {
        const i = ((oy + y) * width + ox + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
    }
  }
  const result = await decodeQRImageData({ width, height, data }, { mode: 'aggressive' });
  assert.equal(result.success, true);
  assert.equal(result.text, fixture.text);
  assert.equal(result.version, 'downscaled-original');
  assert.ok(result.location);
  // Fixture rows include a 4-module white quiet zone on all sides.
  const expectedTL = { x: ox + 7.5 * scale, y: oy + 7.5 * scale };
  const expectedTR = { x: ox + (n - 7.5) * scale, y: oy + 7.5 * scale };
  assert.ok(Math.abs(result.location.topLeft.x - expectedTL.x) < scale, `topLeft.x ${result.location.topLeft.x} vs ${expectedTL.x}`);
  assert.ok(Math.abs(result.location.topLeft.y - expectedTL.y) < scale, `topLeft.y ${result.location.topLeft.y} vs ${expectedTL.y}`);
  assert.ok(Math.abs(result.location.topRight.x - expectedTR.x) < scale, `topRight.x ${result.location.topRight.x} vs ${expectedTR.x}`);
});

test('returns accurate location coordinates for normal and quiet-zone-cropped images', async () => {
  const fixture = fixtures[0];
  const rows = fixture.rows;
  // Crop out the 4-module white quiet zone present in the fixture
  const cropped = rows.slice(4, rows.length - 4).map(r => r.slice(4, r.length - 4));
  const n = cropped.length;
  const scale = 6;
  const width = n * scale;
  const height = n * scale;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dark = cropped[Math.floor(y / scale)][Math.floor(x / scale)] === '1';
      const v = dark ? 0 : 255;
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  const result = await decodeQRImageData({ width, height, data }, { mode: 'aggressive' });
  assert.equal(result.success, true);
  assert.equal(result.text, fixture.text);
  assert.ok(result.location);
  assert.ok(Math.abs(result.location.topLeft.x - 3.5 * scale) < scale);
  assert.ok(Math.abs(result.location.topLeft.y - 3.5 * scale) < scale);
  assert.ok(Math.abs(result.location.topRight.x - (n - 3.5) * scale) < scale);
  assert.ok(Math.abs(result.location.bottomLeft.y - (n - 3.5) * scale) < scale);
});
