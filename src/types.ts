export interface QRPoint {
  x: number;
  y: number;
}

export interface QRLocation {
  topLeft: QRPoint;
  topRight: QRPoint;
  bottomLeft: QRPoint;
  alignmentPattern: QRPoint;
  dimension: number;
}

export type ImageDataInput =
  | ImageData
  | { width: number; height: number; data: Uint8ClampedArray | Uint8Array | number[] };

export type DecodeInput =
  | File
  | Blob
  | ImageData
  | ImageBitmap
  | HTMLImageElement
  | HTMLCanvasElement
  | OffscreenCanvas
  | { width: number; height: number; data: Uint8ClampedArray | Uint8Array | number[] };

export interface DecodeResult {
  success: boolean;
  /** The decoded text content. */
  text?: string;
  /** The TextDecoder character encoding label used (e.g. "utf-8", "gb18030", "shift_jis"). */
  encoding?: string;
  /** Detected encoding identifier. */
  detectedEncoding?: string | null;
  /** QR payload bytes before text decoding. */
  rawBytes?: Uint8Array;
  /** QR symbol version (1–40). */
  qrVersion?: number;
  /** QR finder/alignment corner coordinates mapped to the input image space. */
  location?: QRLocation;
  /** Preprocess version that matched, such as original, color rescue, adaptive binary, or inverted. */
  version?: string;
  error?: string;
}

export interface ReaderOptions {
  /** Rescue depth:
   *  - fast: original only (fastest for high-framerate video stream)
   *  - live: original + adaptive blue ink, small color codes and bounded local crops
   *  - balanced: original + color rescue + sharpening + CLAHE + fast shear + center crop
   *  - aggressive: balanced + quiet-zone, dot-matrix, Otsu, adaptive binary, and inverted variants
   */
  mode?: 'fast' | 'live' | 'balanced' | 'aggressive';
  /** Whether to scan the inverse image; defaults to true. */
  tryInvert?: boolean;
  /** Character set for byte segments without an ECI marker (e.g. "gbk", "shift_jis"). */
  characterSet?: string;
  /** Optional AbortSignal to cancel long-running decoding attempts. */
  signal?: AbortSignal;
}
