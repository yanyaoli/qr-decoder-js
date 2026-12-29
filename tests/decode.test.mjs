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
});
