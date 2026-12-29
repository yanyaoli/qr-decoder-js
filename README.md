# qr-decoder-js

Dependency-free TypeScript QR code decoder for browsers and JavaScript runtimes.

[中文](README_ZH.md)

- Decodes from `File`, `Blob`, images, canvases, `ImageData`, or raw RGBA pixel data.
- Supports UTF-8, GBK/GB18030, Big5, Shift_JIS, EUC-JP, EUC-KR, ECI, and automatic encoding detection.
- Handles inverted, colored/blue-ink, blurred, tilted, curved, dot-matrix, and edge-cropped QR codes.
- Zero runtime dependencies; ships as both ESM and CommonJS.

## Install

```sh
npm install qr-decoder-js
```

## Usage

```js
import { decodeQRFile, decodeQRImageData } from 'qr-decoder-js';

// From File, Blob, ImageBitmap, HTMLImageElement, HTMLCanvasElement, OffscreenCanvas, or ImageData
const result = await decodeQRFile(file);
if (result.success) {
  console.log(result.text, result.encoding, result.rawBytes);
} else {
  console.error(result.error);
}

// From live camera frames (recommended in a Web Worker, short edge ~960px)
const liveResult = await decodeQRImageData(frame, { mode: 'live' });
```

## API

### Functions

- `decodeQRFile(input, options?)` — converts common browser image inputs to `ImageData` and decodes them (defaults to `mode: 'aggressive'`).
- `decodeQRImageData(imageData, options?)` — decodes directly from `ImageData` or `{ width, height, data }`.

### `ReaderOptions`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `mode` | `'fast' \| 'live' \| 'balanced' \| 'aggressive'` | `'aggressive'` | Rescue depth: `fast` (original only), `live` (camera frames), `balanced` (color/sharpen/CLAHE/shear/crop), `aggressive` (all variants). |
| `tryInvert` | `boolean` | `true` | Scan inverted (light-on-dark) images on miss. |
| `characterSet` | `string` | — | Explicit charset for byte segments without an ECI marker (e.g. `'gbk'`, `'shift_jis'`). |
| `signal` | `AbortSignal` | — | Optional signal to cancel decoding attempts. |

### `DecodeResult`

| Field | Type | Description |
| --- | --- | --- |
| `success` | `boolean` | Whether a QR code was decoded. |
| `text` | `string` | Decoded text content. |
| `encoding` | `string` | Encoding label used (`'utf-8'`, `'gb18030'`, `'mixed'`, etc.). |
| `detectedEncoding` | `string \| null` | Auto-detected encoding when guessed. |
| `rawBytes` | `Uint8Array` | Raw QR payload bytes before text decoding. |
| `qrVersion` | `number` | QR symbol version (1–40). |
| `location` | `QRLocation` | Finder and alignment coordinates (`topLeft`, `topRight`, `bottomLeft`, `alignmentPattern`, `dimension`) mapped to the input image space. |
| `version` | `string` | Preprocessing stage that succeeded (e.g. `'original'`, `'clahe-red'`). |
| `error` | `string` | Error message when decoding fails. |

## Development

```sh
pnpm install
pnpm test
pnpm build
pnpm typecheck
pnpm build:demo
```

## License

[MIT](LICENSE)
