# qr-decoder-js

零运行时依赖的 TypeScript 二维码解码库，适用于浏览器和 JavaScript 运行时。

[English](README.md)

- 支持 `File`、`Blob`、图片、画布、`ImageData` 和 RGBA 像素数据。
- 支持 UTF-8、GBK/GB18030、Big5、Shift_JIS、EUC-JP、EUC-KR、ECI 及自动编码猜测。
- 支持反色、彩色/蓝墨、模糊、倾斜、曲面、点阵及无静区二维码。
- 零运行时依赖，同时提供 ESM 和 CommonJS 导出。

## 安装

```sh
npm install qr-decoder-js
```

## 使用

```js
import { decodeQRFile, decodeQRImageData } from 'qr-decoder-js';

// 从 File、Blob、ImageBitmap、HTMLImageElement、HTMLCanvasElement、OffscreenCanvas 或 ImageData 解码
const result = await decodeQRFile(file);
if (result.success) {
  console.log(result.text, result.encoding, result.rawBytes);
} else {
  console.error(result.error);
}

// 实时摄像头帧（建议在 Web Worker 中处理，短边约 960px）
const liveResult = await decodeQRImageData(frame, { mode: 'live' });
```

## API

### 方法

- `decodeQRFile(input, options?)` — 将常见浏览器图片输入转为 `ImageData` 后解码（默认 `mode: 'aggressive'`）。
- `decodeQRImageData(imageData, options?)` — 直接从 `ImageData` 或 `{ width, height, data }` 解码。

### `ReaderOptions`

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `mode` | `'fast' \| 'live' \| 'balanced' \| 'aggressive'` | `'aggressive'` | 解码深度：`fast`（仅原图）、`live`（实时帧）、`balanced`（色彩/锐化/CLAHE/错切/裁切）、`aggressive`（全部策略）。 |
| `tryInvert` | `boolean` | `true` | 未命中时是否尝试反色（深底浅码）识别。 |
| `characterSet` | `string` | — | 为无 ECI 标记的字节段指定字符集（如 `'gbk'`、`'shift_jis'`）。 |
| `signal` | `AbortSignal` | — | 可选的 `AbortSignal`，用于取消解码任务。 |

### `DecodeResult`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `success` | `boolean` | 是否解码成功。 |
| `text` | `string` | 解码后的文本内容。 |
| `encoding` | `string` | 最终使用的编码标签（如 `'utf-8'`、`'gb18030'`、`'mixed'`）。 |
| `detectedEncoding` | `string \| null` | 自动猜测得到的编码。 |
| `rawBytes` | `Uint8Array` | 文本解码前的原始字节数据。 |
| `qrVersion` | `number` | 二维码版本号（1–40）。 |
| `location` | `QRLocation` | 映射回原图坐标系的定位点与校正点坐标（`topLeft`、`topRight`、`bottomLeft`、`alignmentPattern`、`dimension`）。 |
| `version` | `string` | 命中的预处理阶段（如 `'original'`、`'clahe-red'`）。 |
| `error` | `string` | 解码失败原因。 |

## 开发

```sh
pnpm install
pnpm test
pnpm build
pnpm typecheck
pnpm build:demo
```

## 许可

[MIT](LICENSE)
