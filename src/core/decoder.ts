// Main decoding pipeline using the bundled TypeScript QR engine
// with robust multi-channel (blue/red/contrast), edge sharpening, CLAHE, tilt shear compensation,
// center-zoom for distant codes, and universal multi-encoding detection.

import { scanBlueInk, scanBlueRegion, scanStretchedInk } from './live.js';
import { scanQR } from '../native/scanner.js';
import type { DecodeInput, DecodeResult, ImageDataInput, QRLocation, QRPoint, ReaderOptions } from '../types.js';
import type { Payload } from '../native/bitstream.js';
import {
  generatePreprocessVariants,
  sharpenImageData,
  generateCLAHEVariants,
  generateShearVariants,
  centerCrop,
  addQuietZone,
  generateInvertedVariant,
  generateDotMatrixFixVariants,
  toGray,
  toOtsuBinary,
  toAdaptiveBinary,
  grayToImageData,
  enlargeSmallColorCode,
  downscaleImageData,
  type ImageDataLike,
} from './preprocess.js';
import { decodeChunks } from './encoding.js';

const MODES = ['fast', 'live', 'balanced', 'aggressive'];
const LARGE_IMAGE_PIXELS = 2_500_000;
const ABORTED_RESULT: DecodeResult = { success: false, error: 'Decode aborted' };

type PointMapper = (point: QRPoint) => QRPoint;

interface DecodeAttempt {
  data: ImageDataLike;
  label: string;
  mapPoint?: PointMapper;
}

function mapLocation(location: QRLocation | undefined, mapPoint?: PointMapper): QRLocation | undefined {
  if (!location) return undefined;
  if (!mapPoint) return location;
  return {
    topLeft: mapPoint(location.topLeft),
    topRight: mapPoint(location.topRight),
    bottomLeft: mapPoint(location.bottomLeft),
    alignmentPattern: mapPoint(location.alignmentPattern),
    dimension: location.dimension,
  };
}

/**
 * Decode a QR code from ImageData.
 *
 * @param {ImageData} imageData
 * @param {object} [options]
 * @param {'fast'|'live'|'balanced'|'aggressive'} [options.mode='aggressive']
 *   - fast: original only;
 *   - live: original + adaptive ink, small color codes and bounded local crops;
 *   - balanced: live ink passes + contrast-stretched red/blue-enhanced + sharpen + CLAHE + fast tilt shear + center-zoom;
 *   - aggressive: balanced + full 6-angle shear + color-aware quiet-zone, morphology,
 *     Otsu, adaptive-binary, and inverted variants.
 * @returns {Promise<import('../types').DecodeResult>}
 */
export async function decodeQRImageData(
  imageData: ImageDataInput,
  options: ReaderOptions = {}
): Promise<DecodeResult> {
  if (
    !imageData ||
    !Number.isInteger(imageData.width) || imageData.width <= 0 ||
    !Number.isInteger(imageData.height) || imageData.height <= 0 ||
    imageData.data?.length !== imageData.width * imageData.height * 4
  ) {
    return { success: false, error: 'Invalid image data (expected ImageData or {width,height,data})' };
  }

  const { mode = 'aggressive', tryInvert = true, characterSet, signal } = options;
  const aborted = () => Boolean(signal?.aborted);
  if (aborted()) return ABORTED_RESULT;

  const effectiveMode = MODES.includes(mode) ? mode : 'aggressive';
  const invert = tryInvert !== false;
  const { width, height, data } = imageData;
  const pixels = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data);
  const step = effectiveMode === 'live' && Math.min(width, height) >= 640 ? 3 : 1;
  const isLargeImage = width * height > LARGE_IMAGE_PIXELS;

  let hit: Payload | null = null;
  let successVersion = 'original';
  let attemptTarget: ImageDataInput = imageData;
  let hitMapper: PointMapper | undefined;
  let baseScaleMapper: PointMapper | undefined;

  if (isLargeImage) {
    // Fast path for high-megapixel photos: avoid running full-frame rescue passes
    // on 10MP+ buffers before trying a 1280px copy and 480px local crops.
    const scaled = downscaleImageData(imageData, 1280);
    attemptTarget = scaled;
    const scaleX = width / scaled.width;
    const scaleY = height / scaled.height;
    baseScaleMapper = (p) => ({ x: p.x * scaleX, y: p.y * scaleY });
    hit = scanQR(scaled.data, scaled.width, scaled.height, invert, false, effectiveMode === 'live' ? 2 : 1);
    successVersion = 'downscaled-original';
    hitMapper = baseScaleMapper;

    if (!hit && effectiveMode !== 'fast') {
      if (aborted()) return ABORTED_RESULT;
      for (const center of [0.5, 0.6, 0.4]) {
        if (aborted()) return ABORTED_RESULT;
        hit = scanBlueRegion(imageData, center);
        if (hit) {
          successVersion = 'blue-region';
          hitMapper = undefined;
          break;
        }
      }
      if (!hit && !aborted()) {
        hit = scanBlueInk(scaled);
        successVersion = 'downscaled-adaptive-binary-blue-enhanced';
        hitMapper = baseScaleMapper;
      }
      if (!hit && !aborted()) {
        hit = scanStretchedInk(scaled);
        successVersion = 'downscaled-otsu-binary-blue-enhanced-stretched';
        hitMapper = baseScaleMapper;
      }
    }

    if (!hit && !aborted()) {
      hit = scanQR(pixels, width, height, invert, false, step);
      successVersion = 'original';
      hitMapper = undefined;
    }
  } else {
    hit = scanQR(pixels, width, height, invert, false, step);
    successVersion = 'original';

    // Run inexpensive ink-specific passes before allocating full-frame colour variants.
    if (!hit && effectiveMode !== 'fast') {
      if (aborted()) return ABORTED_RESULT;
      hit = scanBlueInk(imageData);
      successVersion = 'adaptive-binary-blue-enhanced';
      if (!hit && !aborted() && Math.max(width, height) <= 350) {
        const enlarged = enlargeSmallColorCode(imageData);
        if (enlarged) {
          hit = scanQR(enlarged.data, enlarged.width, enlarged.height, invert, true);
          if (hit) {
            const scaleX = width / enlarged.width;
            const scaleY = height / enlarged.height;
            hitMapper = (p) => ({ x: p.x * scaleX, y: p.y * scaleY });
          }
        }
        successVersion = 'small-color-upscaled';
      }
      if (!hit && !aborted() && Math.min(width, height) > 960) {
        hit = scanStretchedInk(imageData);
        successVersion = 'otsu-binary-blue-enhanced-stretched';
        hitMapper = undefined;
      }
      if (!hit && !aborted()) {
        for (const center of [0.5, 0.6, 0.4]) {
          if (aborted()) return ABORTED_RESULT;
          hit = scanBlueRegion(imageData, center);
          if (hit) {
            successVersion = 'blue-region';
            hitMapper = undefined;
            break;
          }
        }
      }
    }
  }

  if (aborted()) return ABORTED_RESULT;

  if (!hit && (effectiveMode === 'balanced' || effectiveMode === 'aggressive')) {
    const attempts = buildDecodeAttempts(attemptTarget, effectiveMode, invert);
    for (const ver of attempts) {
      if (aborted()) return ABORTED_RESULT;
      try {
        hit = scanQR(ver.data.data, ver.data.width, ver.data.height, invert);
        if (hit) {
          successVersion = isLargeImage ? `downscaled-${ver.label}` : ver.label;
          if (baseScaleMapper && ver.mapPoint) {
            const inner = ver.mapPoint;
            const outer = baseScaleMapper;
            hitMapper = (p) => outer(inner(p));
          } else {
            hitMapper = ver.mapPoint ?? baseScaleMapper;
          }
          break;
        }
      } catch (e) {
        console.warn(`Preprocess version "${ver.label}" decode failed:`, e);
      }
    }
  }
  if (aborted()) return ABORTED_RESULT;
  if (!hit) {
    return { success: false, error: 'No QR code found in the image' };
  }

  try {
    const result = decodeChunks(hit.chunks, characterSet);
    const location = mapLocation(hit.location, hitMapper);
    return {
      success: true,
      text: result.text,
      encoding: result.encoding,
      detectedEncoding: result.detectedEncoding,
      rawBytes: new Uint8Array(hit.bytes),
      qrVersion: hit.version,
      ...(location ? { location } : {}),
      version: successVersion,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { success: false, error: `Unable to decode QR text: ${message}` };
  }
}

/**
 * Build an ordered list of decode attempts lazily.
 */
function* buildDecodeAttempts(
  imageData: ImageDataInput,
  mode: 'balanced' | 'aggressive' = 'balanced',
  tryInvert = true
): Generator<DecodeAttempt> {
  const { width, height } = imageData;

  // Stage 2: high-efficiency color rescue channels (2*R-B, red, min-channel, and stretched variants)
  const preprocessVariants = generatePreprocessVariants(imageData);
  for (const variant of preprocessVariants) {
    yield { data: variant.data, label: variant.label };
  }

  // Stage 3: Sharpened red channel (directly restores blurry, out-of-focus, or distant blue QR codes)
  const redVariant = preprocessVariants.find((variant) => variant.label === 'red-stretched') ||
    preprocessVariants.find((variant) => variant.label === 'red-channel');
  if (redVariant) {
    yield {
      data: sharpenImageData(redVariant.data, 1.2),
      label: 'sharpen-red',
    };
  }

  // Try inexpensive threshold variants before the geometric rescue passes.
  // These often resolve colored and low-contrast codes without shearing or cropping.
  if (mode === 'aggressive') {
    const sources: Array<{ data: ImageDataInput; label: string }> = [
      { data: imageData, label: 'gray' },
      ...preprocessVariants.map((variant) => ({ data: variant.data, label: variant.label })),
    ];
    for (const source of sources) {
      const gray = toGray(source.data);
      yield { data: grayToImageData(toOtsuBinary(gray, width, height), width, height), label: `otsu-binary-${source.label}` };
      yield { data: grayToImageData(toAdaptiveBinary(gray, width, height), width, height), label: `adaptive-binary-${source.label}` };
    }
    const rescueSources: Array<{ data: ImageDataInput; label: string }> = [
      { data: imageData, label: '' },
      ...preprocessVariants.map((variant) => ({ data: variant.data, label: `${variant.label}-` })),
    ];
    for (const source of rescueSources) for (const variant of generateDotMatrixFixVariants(source.data)) {
      yield { data: variant.data, label: `${source.label}${variant.label}` };
    }
  }

  // Stage 4: CLAHE (local-contrast enhancement: directly rescues faint, shadow-covered, or unevenly lit codes)
  for (const variant of generateCLAHEVariants(imageData)) {
    yield { data: variant.data, label: variant.label };
  }

  // Stage 5: Fast Tilt / Perspective Shear on red-channel (primary pitch & yaw tilts)
  // Essential for live camera scanning when phone or target is tilted forward/backward or sideways
  const fastShearAngles = [
    { sx: 0, sy: 0.35, label: 'tilt-pitch-down' },
    { sx: 0, sy: -0.35, label: 'tilt-pitch-up' },
    { sx: 0.35, sy: 0, label: 'tilt-yaw-right' },
    { sx: -0.35, sy: 0, label: 'tilt-yaw-left' },
  ];
  for (const variant of generateShearVariants(redVariant ? redVariant.data : imageData, fastShearAngles)) {
    yield { data: variant.data, label: `${variant.label}-red`, mapPoint: variant.mapPoint };
  }

  // Stage 6: Center crop for distant QR codes in large frames (>= 380px)
  if (width >= 380 && height >= 380) {
    const ratio = 0.6;
    const cropW = Math.round(width * ratio);
    const cropH = Math.round(height * ratio);
    const startX = Math.round((width - cropW) / 2);
    const startY = Math.round((height - cropH) / 2);
    const cropMapper: PointMapper = (p) => ({ x: p.x + startX, y: p.y + startY });
    const cropped = centerCrop(imageData, ratio);
    const croppedVariants = generatePreprocessVariants(cropped);
    const croppedRed = croppedVariants.find((variant) => variant.label === 'red-stretched') ||
      croppedVariants.find((variant) => variant.label === 'red-channel');
    if (croppedRed) {
      yield { data: croppedRed.data, label: 'center-crop-red', mapPoint: cropMapper };
      yield { data: sharpenImageData(croppedRed.data, 1.2), label: 'center-crop-sharpen-red', mapPoint: cropMapper };
    }
  }

  if (mode === 'balanced') return;

  // Stage 7: Full 6-direction tilt shear on original image
  for (const variant of generateShearVariants(imageData)) {
    yield { data: variant.data, label: variant.label, mapPoint: variant.mapPoint };
  }

  // Stage 8: Pad each color-rescue channel so edge-cropped codes regain a quiet zone.
  const quietPad = Math.max(24, Math.round(Math.min(width, height) * 0.15));
  const quietMapper: PointMapper = (p) => ({ x: p.x - quietPad, y: p.y - quietPad });
  const quietZoneSources: Array<{ data: ImageDataInput; label: string }> = [
    { data: imageData, label: 'quiet-zone' },
    ...preprocessVariants.map((variant) => ({
      data: variant.data,
      label: `quiet-zone-${variant.label}`,
    })),
  ];
  for (const source of quietZoneSources) {
    const padded = addQuietZone(source.data);
    if (padded) {
      yield { data: padded, label: source.label, mapPoint: quietMapper };
    }
  }

  const binarySources: Array<{ data: ImageDataInput; label: string }> = [
    { data: imageData, label: 'gray' },
    ...preprocessVariants.map((variant) => ({
      data: variant.data,
      label: variant.label,
    })),
  ];
  if (tryInvert) for (const source of binarySources) {
    const inverted = generateInvertedVariant(source.data);
    yield { data: inverted.data, label: `inverted-${source.label}` };
  }
}

/**
 * Decode a QR code from various input types:
 * File, Blob, ImageData, HTMLImageElement, HTMLCanvasElement, or OffscreenCanvas.
 *
 * @param {File|Blob|ImageData|HTMLImageElement|HTMLCanvasElement|OffscreenCanvas} input
 * @param {object} [options]
 * @returns {Promise<import('../types').DecodeResult>}
 */
export async function decodeQRFile(input: DecodeInput, options: ReaderOptions = {}): Promise<DecodeResult> {
  if (options.signal?.aborted) return ABORTED_RESULT;
  const imgData = await toImageData(input);
  if (options.signal?.aborted) return ABORTED_RESULT;
  const effectiveOptions: ReaderOptions = { mode: 'aggressive', ...options };
  return decodeQRImageData(imgData, effectiveOptions);
}

/** Convert input types into a single ImageData. */
async function toImageData(input: DecodeInput): Promise<ImageDataInput> {
  if (typeof ImageData !== 'undefined' && input instanceof ImageData) return input;
  if (
    input &&
    typeof input === 'object' &&
    'width' in input &&
    'height' in input &&
    'data' in input &&
    typeof input.width === 'number' &&
    typeof input.height === 'number' &&
    input.data
  ) {
    return input as ImageDataInput;
  }

  if (typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap) {
    return imageDataFromBitmap(input);
  }
  if (typeof HTMLImageElement !== 'undefined' && input instanceof HTMLImageElement) {
    if (!input.complete) {
      await waitForImageLoad(input);
    }
    return imageDataFromElement(input);
  }
  if (typeof HTMLCanvasElement !== 'undefined' && input instanceof HTMLCanvasElement) {
    const ctx = input.getContext('2d');
    if (!ctx) throw new Error('2D canvas context is unavailable');
    return ctx.getImageData(0, 0, input.width, input.height);
  }
  if (typeof OffscreenCanvas !== 'undefined' && input instanceof OffscreenCanvas) {
    const ctx = input.getContext('2d');
    if (!ctx) throw new Error('2D canvas context is unavailable');
    return ctx.getImageData(0, 0, input.width, input.height);
  }

  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    return imageDataFromBlob(input);
  }

  throw new TypeError(
    'Unsupported input type; expected File, Blob, ImageData, ImageBitmap, HTMLImageElement, or Canvas'
  );
}

function waitForImageLoad(img: HTMLImageElement): Promise<void> {
  if (typeof img.decode === 'function') {
    return img.decode().catch(() => new Promise<void>((resolve, reject) => {
      if (img.complete && (img.naturalWidth || img.width) > 0) {
        resolve();
        return;
      }
      img.addEventListener('load', () => resolve(), { once: true });
      img.addEventListener('error', () => reject(new Error('Failed to load image element')), { once: true });
    }));
  }
  return new Promise<void>((resolve, reject) => {
    img.addEventListener('load', () => resolve(), { once: true });
    img.addEventListener('error', () => reject(new Error('Failed to load image element')), { once: true });
  });
}

function imageDataFromBitmap(bitmap: ImageBitmap): ImageData {
  const width = bitmap.width;
  const height = bitmap.height;
  if (!width || !height) {
    throw new Error('Failed to read image dimensions');
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0);
      return ctx.getImageData(0, 0, width, height);
    }
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0);
      return ctx.getImageData(0, 0, width, height);
    }
  }
  throw new Error('Canvas API is unavailable in this environment');
}

function imageDataFromElement(img: HTMLImageElement): ImageData {
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) {
    throw new Error('Failed to load image from element');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas context is unavailable');
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

async function imageDataFromBlob(blob: Blob): Promise<ImageData> {
  // Prefer createImageBitmap + OffscreenCanvas so decodeQRFile(Blob/File) works inside Web Workers.
  if (
    typeof createImageBitmap === 'function' &&
    (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined')
  ) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
      return imageDataFromBitmap(bitmap);
    } catch {
      // Fall back to HTMLImageElement below when available.
    } finally {
      bitmap?.close?.();
    }
  }

  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    throw new Error('Failed to load image from blob');
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      try {
        resolve(imageDataFromElement(img));
      } catch (e) {
        reject(e);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load image from blob'));
    };
    img.src = url;
  });
}
