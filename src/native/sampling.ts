import { VERSIONS } from './versions.js';
import { BitMatrix } from './matrix.js';
import { isVersionValid } from './matrix-decoder.js';
import type { Point, QRLocation } from './locator.js';

// Solve a projective mapping from four module coordinates to four image coordinates.
function projection(from: Point[], to: Point[]): (x: number, y: number) => Point {
  const rows: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i];
    const { x: u, y: v } = to[i];
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let row = col + 1; row < 8; row++) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    }
    if (Math.abs(rows[pivot][col]) < 1e-10) throw new Error('Degenerate QR geometry');
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const divisor = rows[col][col];
    for (let j = col; j <= 8; j++) rows[col][j] /= divisor;
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const factor = rows[row][col];
      for (let j = col; j <= 8; j++) rows[row][j] -= factor * rows[col][j];
    }
  }
  const h = rows.map(row => row[8]);
  return (x, y) => {
    const scale = h[6] * x + h[7] * y + 1;
    return { x: (h[0] * x + h[1] * y + h[2]) / scale, y: (h[3] * x + h[4] * y + h[5]) / scale };
  };
}

export function extract(image: BitMatrix, location: QRLocation, soft = false, checkVersion = false) {
  const n = location.dimension;
  const mappingFunction = projection(
    [{ x: 3.5, y: 3.5 }, { x: n - 3.5, y: 3.5 }, { x: n - 6.5, y: n - 6.5 }, { x: 3.5, y: n - 3.5 }],
    [location.topLeft, location.topRight, location.alignmentPattern, location.bottomLeft],
  );
  // The two version fields swap when mirrored, so one check covers both orientations.
  if (checkVersion && !soft && !isVersionValid(n, (x, y) => {
    const point = mappingFunction(x + 0.5, y + 0.5);
    return image.get(Math.floor(point.x), Math.floor(point.y));
  })) return null;

  const matrix = BitMatrix.createEmpty(n, n);
  const confidence = soft ? new Uint8Array(n * n) : undefined;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const point = mappingFunction(x + 0.5, y + 0.5);
    if (point.x < 0 || point.x >= image.width || point.y < 0 || point.y >= image.height) {
      if (confidence) confidence[y * n + x] = 0;
      continue;
    }
    const sample = (dx: number, dy: number) => image.get(Math.floor(point.x + dx), Math.floor(point.y + dy));
    const center = sample(0, 0);
    if (!confidence) { matrix.set(x, y, center); continue; }
    const votes = Number(center) * 2 + Number(sample(-0.25, 0)) + Number(sample(0.25, 0)) + Number(sample(0, -0.25)) + Number(sample(0, 0.25));
    matrix.set(x, y, votes >= 3);
    confidence[y * n + x] = votes === 0 || votes === 6 ? 210 : 40 + Math.abs(2 * votes - 6) * 20;
  }
  return { matrix, mappingFunction, confidence };
}

// On bent paper the four-point projection can miss the middle by a whole module.
// Match the 5x5 alignment targets locally, then interpolate their residual offsets.
function alignmentOffset(image: BitMatrix, project: (x: number, y: number) => Point, x: number, y: number): Point {
  const center = project(x, y), right = project(x + 1, y);
  const radius = Math.min(16, Math.ceil(3 * Math.hypot(right.x - center.x, right.y - center.y)));
  const pattern: Array<{ x: number; y: number; black: boolean }> = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const p = project(x + dx, y + dy);
    pattern.push({ x: Math.floor(p.x), y: Math.floor(p.y), black: Math.max(Math.abs(dx), Math.abs(dy)) !== 1 });
  }

  let fewest = 3, nearest = Infinity;
  let anchor = { x: 0, y: 0 };
  const matches: Point[] = [];
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
    let errors = 0;
    for (const p of pattern) {
      if (image.get(p.x + dx, p.y + dy) !== p.black && ++errors > fewest) break;
    }
    if (errors > fewest) continue;
    if (errors < fewest) {
      fewest = errors;
      matches.length = 0;
      nearest = Infinity;
    }
    const distance = dx * dx + dy * dy;
    const offset = { x: dx, y: dy };
    matches.push(offset);
    if (distance < nearest) {
      nearest = distance;
      anchor = offset;
    }
  }
  // Average only the connected neighbourhood of the closest match. Picking
  // one edge of a flat response biases the projection on low-resolution frames.
  let sx = 0, sy = 0, count = 0;
  for (const p of matches) {
    if (Math.hypot(p.x - anchor.x, p.y - anchor.y) >= radius * 0.48) continue;
    sx += p.x;
    sy += p.y;
    count++;
  }
  return count ? { x: sx / count, y: sy / count } : { x: 0, y: 0 };
}

export function resampleGrid(image: BitMatrix, n: number, project: (x: number, y: number) => Point) {
  const centers = VERSIONS[(n - 21) / 4].alignment;
  const end = centers.length - 1;
  if (end < 2) return null;
  const offsets = centers.map((y, j) => centers.map((x, i) => {
    // The three corners occupied by finder patterns already anchor the projection.
    if ((i === 0 && j === end) || (j === 0 && (i === 0 || i === end))) return { x: 0, y: 0 };
    return alignmentOffset(image, project, x + 0.5, y + 0.5);
  }));
  const axis = Array.from({ length: n }, (_, u) => {
    let index = 0;
    while (index < end - 1 && u > centers[index + 1]) index++;
    const span = centers[index + 1] - centers[index];
    return { index, weight: Math.max(0, Math.min(1, (u - centers[index]) / span)) };
  });
  const matrix = BitMatrix.createEmpty(n, n);
  for (let y = 0; y < n; y++) {
    const { index: j, weight: v } = axis[y];
    for (let x = 0; x < n; x++) {
      const { index: i, weight: u } = axis[x];
      const a = offsets[j][i], b = offsets[j][i + 1], c = offsets[j + 1][i], d = offsets[j + 1][i + 1];
      const p = project(x + 0.5, y + 0.5);
      const dx = (1 - v) * ((1 - u) * a.x + u * b.x) + v * ((1 - u) * c.x + u * d.x);
      const dy = (1 - v) * ((1 - u) * a.y + u * b.y) + v * ((1 - u) * c.y + u * d.y);
      matrix.set(x, y, image.get(Math.floor(p.x + dx), Math.floor(p.y + dy)));
    }
  }
  return matrix;
}
