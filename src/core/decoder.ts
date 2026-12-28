// Main decoding pipeline using the bundled TypeScript QR engine
// with robust multi-channel (blue/red/contrast), edge sharpening, CLAHE, tilt shear compensation,
// center-zoom for distant codes, and universal multi-encoding detection.

import { scanBlueInk, scanBlueRegion, scanStretchedInk } from './live.js';
import { scanQR } from '../native/scanner.js';
import type { ReaderOptions } from '../types.js';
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
} from './preprocess.js';
import { decodeChunks } from './encoding.js';

const DEFAULT_READER_OPTIONS = {
  tryInvert: true,
};

const MODES = ['fast', 'live', 'balanced', 'aggressive'];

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
export async function decodeQRImageData(imageData, options: ReaderOptions = {}) {
  if (
    !imageData ||
    !Number.isInteger(imageData.width) || imageData.width <= 0 ||
    !Number.isInteger(imageData.height) || imageData.height <= 0 ||
    imageData.data?.length !== imageData.width * imageData.height * 4
  ) {
    return { success: false, error: 'Invalid image data (expected ImageData or {width,height,data})' };
  }

  const { mode = 'aggressive', ...readerOverrides } = options;
  const effectiveMode = MODES.includes(mode) ? mode : 'balanced';
  const readerOptions = { ...DEFAULT_READER_OPTIONS, ...readerOverrides };

  const invert = readerOptions.tryInvert !== false;
  const { width, height, data } = imageData;
  const pixels = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data);
  const step = effectiveMode === 'live' && Math.min(width, height) >= 640 ? 3 : 1;
  let hit = scanQR(pixels, width, height, invert, false, step);
  let successVersion = 'original';

  // Run inexpensive ink-specific passes before allocating full-frame colour variants.
  if (!hit && effectiveMode !== 'fast') {
    hit = scanBlueInk(imageData);
    successVersion = 'adaptive-binary-blue-enhanced';
    if (!hit && Math.max(width, height) <= 350) {
      const enlarged = enlargeSmallColorCode(imageData);
      if (enlarged) hit = scanQR(enlarged.data, enlarged.width, enlarged.height, invert, true);
      successVersion = 'small-color-upscaled';
    }
    if (!hit && Math.min(width, height) > 960) {
      hit = scanStretchedInk(imageData);
      successVersion = 'otsu-binary-blue-enhanced-stretched';
    }
    if (!hit) {
      for (const center of [0.5, 0.6, 0.4]) {
        hit = scanBlueRegion(imageData, center);
        if (hit) {
          successVersion = 'blue-region';
          break;
        }
      }
    }
  }

  if (!hit && (effectiveMode === 'balanced' || effectiveMode === 'aggressive')) {
    const attempts = buildDecodeAttempts(imageData, effectiveMode, invert);
    for (const ver of attempts) {
      try {
        const variant = ver.data.data instanceof Uint8ClampedArray
          ? ver.data.data : new Uint8ClampedArray(ver.data.data);
        hit = scanQR(variant, ver.data.width, ver.data.height, invert);
        if (hit) {
          successVersion = ver.label;
          break;
        }
      } catch (e) {
        console.warn(`Preprocess version "${ver.label}" decode failed:`, e);
      }
    }
  }
  if (!hit) {
    return { success: false, error: 'No QR code found in the image' };
  }

  try {
    const result = decodeChunks(hit.chunks, options.characterSet);
    return {
      success: true,
      text: result.text,
      encoding: result.encoding,
      detectedEncoding: result.detectedEncoding,
      rawBytes: new Uint8Array(hit.bytes),
      qrVersion: hit.version,
      version: successVersion,
    };
  } catch (e) {
    return { success: false, error: `Unable to decode QR text: ${e.message}` };
  }
}

/**
 * Build an ordered list of decode attempts lazily.
 *
 * @param {ImageData} imageData
 * @param {'balanced'|'aggressive'} mode
 * @yields {{ data: ImageData, label: string }}
 */
function* buildDecodeAttempts(imageData, mode = 'balanced', tryInvert = true) {
  const { width, height } = imageData;

  // Stage 2: high-efficiency color/blue-ink rescue channels (contrast-stretched 2*R-B and red-channel)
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
    const sources = [
      { data: imageData, label: 'gray' },
      ...preprocessVariants.map((variant) => ({ data: variant.data, label: variant.label })),
    ];
    for (const source of sources) {
      const gray = toGray(source.data);
      yield { data: grayToImageData(toOtsuBinary(gray, width, height), width, height), label: `otsu-binary-${source.label}` };
      yield { data: grayToImageData(toAdaptiveBinary(gray, width, height), width, height), label: `adaptive-binary-${source.label}` };
    }
    const rescueSources = [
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
    yield { data: variant.data, label: `${variant.label}-red` };
  }

  // Stage 6: Center crop for distant QR codes in large frames (>= 380px)
  if (width >= 380 && height >= 380) {
    const cropped = centerCrop(imageData, 0.6);
    const croppedVariants = generatePreprocessVariants(cropped);
    const croppedRed = croppedVariants.find((variant) => variant.label === 'red-stretched') ||
      croppedVariants.find((variant) => variant.label === 'red-channel');
    if (croppedRed) {
      yield { data: croppedRed.data, label: 'center-crop-red' };
      yield { data: sharpenImageData(croppedRed.data, 1.2), label: 'center-crop-sharpen-red' };
    }
  }

  if (mode === 'balanced') return;

  // Stage 7: Full 6-direction tilt shear on original image
  for (const variant of generateShearVariants(imageData)) {
    yield { data: variant.data, label: variant.label };
  }

  // Stage 8: Pad each color-rescue channel so edge-cropped codes regain a quiet zone.
  const quietZoneSources = [
    { data: imageData, label: 'quiet-zone' },
    ...preprocessVariants.map((variant) => ({
      data: variant.data,
      label: `quiet-zone-${variant.label}`,
    })),
  ];
  for (const source of quietZoneSources) {
    const padded = addQuietZone(source.data);
    if (padded) {
      yield { data: padded, label: source.label };
    }
  }

  const binarySources = [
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
export async function decodeQRFile(input, options: ReaderOptions = {}) {
  const imgData = await toImageData(input);
  const effectiveOptions: ReaderOptions = { mode: 'aggressive', ...options };
  return decodeQRImageData(imgData, effectiveOptions);
}

/** Convert input types into a single ImageData. */
async function toImageData(input) {
  if (typeof ImageData !== 'undefined' && input instanceof ImageData) return input;
  if (
    input &&
    typeof input.width === 'number' &&
    typeof input.height === 'number' &&
    input.data
  ) {
    return input;
  }

  if (typeof HTMLImageElement !== 'undefined' && input instanceof HTMLImageElement) {
    return imageDataFromElement(input);
  }
  if (typeof HTMLCanvasElement !== 'undefined' && input instanceof HTMLCanvasElement) {
    const ctx = input.getContext('2d');
    return ctx.getImageData(0, 0, input.width, input.height);
  }
  if (typeof OffscreenCanvas !== 'undefined' && input instanceof OffscreenCanvas) {
    const ctx = input.getContext('2d');
    return ctx.getImageData(0, 0, input.width, input.height);
  }

  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    return imageDataFromBlob(input);
  }

  throw new TypeError(
    'Unsupported input type; expected File, Blob, ImageData, HTMLImageElement, or Canvas'
  );
}

function imageDataFromElement(img) {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

function imageDataFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(imageDataFromElement(img));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load image from blob'));
    };
    img.src = url;
  });
}
