import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeQRImageData } from '../dist/esm/index.js';
import { resampleGrid } from '../dist/esm/native/sampling.js';
import { BitMatrix } from '../dist/esm/native/matrix.js';
import { decode } from '../dist/esm/native/matrix-decoder.js';

const fixtures = JSON.parse(await readFile(new URL('./standard-matrices.json', import.meta.url), 'utf8'));
const fixture = fixtures.find(f => f.version === 7);
const n = fixture.rows.length;

test('local alignment corrects a bowed print without changing the payload', () => {
  const scale = 6;
  const image = BitMatrix.createEmpty(n * scale, n * scale + 6);
  for (let x = 0; x < n * scale; x++) {
    const shift = Math.round(5 * Math.max(0, 1 - Math.abs(x / scale - 22.5) / 16));
    for (let y = 0; y < n * scale; y++) {
      image.set(x, y + shift, fixture.rows[Math.floor(y / scale)][Math.floor(x / scale)] === '1');
    }
  }
  const corrected = resampleGrid(image, n, (x, y) => ({ x: scale * x, y: scale * y }));
  assert.equal(new TextDecoder().decode(Uint8Array.from(decode(corrected).bytes)), fixture.text);
});

test('live mode reads off-center symbols in an odd-sized camera frame and rejects blank frames', async () => {
  const width = 913, height = 661;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const frame = { width, height, data };
  assert.equal((await decodeQRImageData(frame, { mode: 'live' })).success, false);
  for (let y = 0; y < n * 5; y++) for (let x = 0; x < n * 5; x++) {
    if (fixture.rows[Math.floor(y / 5)][Math.floor(x / 5)] === '1') {
      data.set([26, 55, 175, 255], ((y + 53) * width + x + 633) * 4);
    }
  }
  const result = await decodeQRImageData(frame, { mode: 'live' });
  assert.equal(result.text, fixture.text);
  assert.equal(result.qrVersion, 7);
});
