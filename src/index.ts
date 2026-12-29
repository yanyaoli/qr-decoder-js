/**
 * Public entry point for the QR decoder package.
 *
 * Keep implementation details in `core/` private so they can evolve without
 * expanding the package's public compatibility surface.
 */
export { decodeQRImageData, decodeQRFile } from './core/decoder.js';
export type {
  DecodeResult,
  ReaderOptions,
  QRPoint,
  QRLocation,
  ImageDataInput,
  DecodeInput,
} from './types.js';
