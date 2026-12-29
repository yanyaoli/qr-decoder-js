import { binarize } from './binarize.js';
import { BitMatrix } from './matrix.js';
import { locate, type QRLocation } from './locator.js';
import { extract, resampleGrid } from './sampling.js';
import { decode } from './matrix-decoder.js';
import type { Payload } from './bitstream.js';

export function scanMatrix(image: BitMatrix, soft: boolean, step = 1): Payload | null {
  const retryLocations: QRLocation[] = [];
  let gridTried = false;
  for (const location of locate(image, step)) {
    if (soft && retryLocations.length < 6) retryLocations.push(location);
    try {
      const sampled = extract(image, location, false, true);
      if (!sampled) continue;
      const result = decode(sampled.matrix);
      if (result) return { ...result, location };
      // Version 7+ has interior alignment marks and a checked version field.
      if (!gridTried && location.dimension >= 45) {
        gridTried = true;
        const corrected = resampleGrid(image, location.dimension, sampled.mappingFunction);
        if (corrected) {
          const recovered = decode(corrected);
          if (recovered) return { ...recovered, location };
        }
      }
    } catch {
      // A degenerate candidate does not prevent trying other finder triples.
    }
  }
  if (soft) {
    // Small, blurred symbols can shift a finder center by a fraction of a module.
    // Only accept a soft-corrected payload when two nearby samples agree.
    for (const location of retryLocations) {
      const moduleSize = (Math.hypot(location.topRight.x - location.topLeft.x, location.topRight.y - location.topLeft.y) +
        Math.hypot(location.bottomLeft.x - location.topLeft.x, location.bottomLeft.y - location.topLeft.y)) / (2 * (location.dimension - 7));
      for (const point of ['bottomLeft', 'topRight', 'topLeft', 'alignmentPattern'] as const) {
        for (const axis of ['x', 'y'] as const) for (const direction of [-1, 1]) {
          let previous: Payload | null = null;
          for (const offset of [0.08, 0.14]) {
            const adjusted = { ...location, [point]: { ...location[point], [axis]: location[point][axis] + direction * offset * moduleSize } };
            try {
              const sampled = extract(image, adjusted, true);
              if (!sampled) {
                previous = null;
                break;
              }
              const result = decode(sampled.matrix, sampled.confidence);
              const prev = previous;
              if (
                result &&
                prev &&
                result.version === prev.version &&
                result.bytes.length === prev.bytes.length &&
                result.bytes.every((byte, i) => byte === prev.bytes[i]) &&
                JSON.stringify(result.chunks) === JSON.stringify(prev.chunks)
              ) {
                return { ...result, location: adjusted };
              }
              previous = result;
            } catch { previous = null; }
            if (!previous) break;
          }
        }
      }
    }
  }
  return null;
}

export function scanQR(data: Uint8ClampedArray, width: number, height: number, tryInvert = true, soft = false, step = 1): Payload | null {
  const { binarized } = binarize(data, width, height, false, step > 1);
  const result = scanMatrix(binarized, soft, step);
  if (result || !tryInvert) return result;
  // Only invert on a miss; the original matrix is private to this scan.
  for (let y = 0; y < height; y++) {
    const row = binarized.row(y);
    for (let x = 0; x < width; x++) row[x] ^= 1;
  }
  return scanMatrix(binarized, soft, step);
}
