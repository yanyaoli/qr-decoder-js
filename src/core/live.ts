import { BitMatrix } from '../native/matrix.js';
import { scanMatrix } from '../native/scanner.js';
import { toAdaptiveBinary, toOtsuBinary } from './preprocess.js';
import type { ImageDataInput } from '../types.js';
import type { Payload } from '../native/bitstream.js';

function scanBinary(binary: Uint8ClampedArray, width: number, height: number): Payload | null {
  const matrix = BitMatrix.createEmpty(width, height);
  for (let y = 0; y < height; y++) {
    const row = matrix.row(y);
    for (let x = 0; x < width; x++) row[x] = binary[y * width + x] === 0 ? 1 : 0;
  }
  return scanMatrix(matrix, false);
}

// Compute the ink contrast directly, without allocating four RGBA variants.
export function scanBlueInk({ data, width, height }: ImageDataInput): Payload | null {
  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0; i < gray.length; i++) {
    const k = 4 * i;
    gray[i] = 2 * data[k] - data[k + 2];
  }
  return scanBinary(toAdaptiveBinary(gray, width, height), width, height);
}

// Sample the crop before clamping ink contrast, which avoids clipping pale strokes.
export function scanBlueRegion({ data, width, height }: ImageDataInput, center: number): Payload | null {
  const side = Math.round(Math.min(width, height) * 0.55);
  if (side < 160) return null;
  const left = Math.round(width * center - side / 2), top = Math.round((height - side) / 2);
  const size = Math.min(side, 480);
  const scale = side / size;
  const gray = new Uint8ClampedArray(size * size);
  for (let y = 0; y < size; y++) {
    const sy = (y + 0.5) * scale - 0.5, iy = Math.floor(sy), fy = sy - iy;
    const below = iy + 1 < side ? width * 4 : 0;
    for (let x = 0; x < size; x++) {
      const sx = (x + 0.5) * scale - 0.5, ix = Math.floor(sx), fx = sx - ix;
      const right = ix + 1 < side ? 4 : 0;
      const offset = ((top + iy) * width + left + ix) * 4;
      const sample = (k: number) => Math.round(
        (data[k] * (1 - fx) + data[k + right] * fx) * (1 - fy) +
        (data[k + below] * (1 - fx) + data[k + below + right] * fx) * fy);
      gray[y * size + x] = 2 * sample(offset) - sample(offset + 2);
    }
  }
  const hit = scanBinary(toOtsuBinary(gray, size, size), size, size);
  if (!hit?.location) return hit;
  const mapPoint = (p: { x: number; y: number }) => ({ x: left + p.x * scale, y: top + p.y * scale });
  return {
    ...hit,
    location: {
      topLeft: mapPoint(hit.location.topLeft),
      topRight: mapPoint(hit.location.topRight),
      bottomLeft: mapPoint(hit.location.bottomLeft),
      alignmentPattern: mapPoint(hit.location.alignmentPattern),
      dimension: hit.location.dimension,
    },
  };
}

// Clipping 2R-B before thresholding can erase detail in saturated ink.
export function scanStretchedInk({ data, width, height }: ImageDataInput): Payload | null {
  let low = 510, high = -255;
  for (let k = 0; k < data.length; k += 4) {
    const value = 2 * data[k] - data[k + 2];
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (high - low <= 15) return null;
  const plane = new Uint8ClampedArray(width * height);
  for (let i = 0; i < plane.length; i++) {
    const k = i * 4;
    plane[i] = Math.round((2 * data[k] - data[k + 2] - low) * 255 / (high - low));
  }
  return scanBinary(toOtsuBinary(plane, width, height), width, height);
}
