import { BitMatrix } from './matrix.js';

/** Convert RGBA pixels to a locally thresholded QR matrix and, optionally, its inverse. */
export function binarize(data: Uint8ClampedArray, width: number, height: number, returnInverted: boolean, camera = false) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || data.length !== width * height * 4) {
    throw new Error('Malformed image data');
  }
  // Estimate thresholds from a quarter of the pixels on large opaque video
  // frames. Classification still uses every pixel, preserving narrow modules.
  const step = camera ? 2 : 1;
  const samples = Math.ceil(width / step) * Math.ceil(height / step);
  const gray = camera ? null : new Uint8Array(width * height);
  const histogram = new Uint32Array(256);
  const tile = 16, columns = Math.ceil(width / tile), rows = Math.ceil(height / tile);
  const minimum = new Uint8Array(columns * rows).fill(255), maximum = new Uint8Array(columns * rows);
  // Keep extrema in registers within a tile instead of indexing two arrays per pixel.
  for (let y = 0; y < height; y += step) {
    const tileRow = (y >> 4) * columns;
    for (let tx = 0; tx < columns; tx++) {
      const index = tileRow + tx;
      let lo = minimum[index], hi = maximum[index];
      const end = y * width + Math.min((tx + 1) * tile, width);
      for (let i = y * width + tx * tile; i < end; i += step) {
        const k = i * 4;
        const alpha = data[k + 3];
        const luma = data[k] * 299 + data[k + 1] * 587 + data[k + 2] * 114;
        const value = alpha === 255 ? ((luma + 500) / 1000) | 0
          : Math.round(luma * alpha / 255000 + (255 - alpha));
        if (gray) gray[i] = value;
        histogram[value]++;
        if (value < lo) lo = value;
        if (value > hi) hi = value;
      }
      minimum[index] = lo;
      maximum[index] = hi;
    }
  }
  let total = 0;
  for (let i = 0; i < 256; i++) total += i * histogram[i];
  let leftCount = 0, leftSum = 0, best = -1, globalThreshold = 127;
  for (let i = 0; i < 255; i++) {
    leftCount += histogram[i]; leftSum += i * histogram[i];
    const rightCount = samples - leftCount;
    if (!leftCount || !rightCount) continue;
    const difference = leftSum / leftCount - (total - leftSum) / rightCount;
    const variance = leftCount * rightCount * difference * difference;
    if (variance > best) { best = variance; globalThreshold = i; }
  }
  const thresholds = new Uint8Array(columns * rows);
  for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < columns; tx++) {
    let low = 255, high = 0;
    for (let y = Math.max(0, ty - 1); y <= Math.min(rows - 1, ty + 1); y++) for (let x = Math.max(0, tx - 1); x <= Math.min(columns - 1, tx + 1); x++) {
      const index = y * columns + x;
      low = Math.min(low, minimum[index]); high = Math.max(high, maximum[index]);
    }
    thresholds[ty * columns + tx] = high - low >= 24 ? Math.floor((low + high) / 2) : globalThreshold;
  }
  const binarized = BitMatrix.createEmpty(width, height);
  const inverted = returnInverted ? BitMatrix.createEmpty(width, height) : null;
  for (let y = 0; y < height; y++) {
    const row = binarized.row(y), inverse = inverted?.row(y);
    const tileRow = Math.floor(y / tile) * columns;
    for (let tx = 0; tx < columns; tx++) {
      const threshold = thresholds[tileRow + tx];
      const end = Math.min((tx + 1) * tile, width);
      if (gray) {
        for (let x = tx * tile; x < end; x++) row[x] = Number(gray[y * width + x] <= threshold);
      } else {
        const limit = (threshold + 1) * 256 - 128;
        for (let x = tx * tile; x < end; x++) {
          const k = (y * width + x) * 4;
          row[x] = Number(77 * data[k] + 150 * data[k + 1] + 29 * data[k + 2] < limit);
        }
      }
    }
    if (inverse) {
      for (let x = 0; x < width; x++) inverse[x] = 1 - row[x];
    }
  }
  return { binarized, inverted };
}
