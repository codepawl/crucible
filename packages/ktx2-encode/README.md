# `@codepawlhq/crucible-ktx2-encode`

Turns a PNG or JPEG texture into a KTX2 file that stays compressed on the GPU. It runs on WebAssembly, so there is no native tool to install.

With this package installed beside `@codepawlhq/crucible`, the MCP tool `scene_export_glb` accepts `textureCompression: 'ktx2-download'` and `'ktx2-hero'` on any machine. See [GLB export](../../docs/export-glb.md).

## What you get

Measured on 2048 px maps of a brick scan and a rock scan (base colour, normal, roughness and metal) on one CPU thread:

| Kind | Format | Time per map | File per map | Against the source |
| --- | --- | --- | --- | --- |
| `colour`, `data` | ETC1S | 2 to 8 s | 0.34 to 0.72 MiB | 28 to 36 dB |
| `colourSharp` | UASTC | 7 to 8 s | 5.2 to 5.3 MiB | 41 to 46 dB |
| `normal` | UASTC | 7 to 8 s | 5.1 to 5.2 MiB | 2.2 to 3.1 degrees off |

The KTX2 encoders section of Crucible's GLB export guide compares these with `toktx`.

Every kind takes a quarter of the GPU memory of the uncompressed image. ETC1S gives a small download and softens fine detail. UASTC keeps the detail and downloads about seven times larger.

## Use

```js
import { loadKtx2Encoder } from '@codepawlhq/crucible-ktx2-encode';

const encoder = await loadKtx2Encoder();
const ktx2 = encoder.encode(pngBytes, { kind: 'colour', format: 'png', width: 2048, height: 2048 });
```

`kind` is `colour` or `colourSharp` for sRGB images, `normal` for normal maps and `data` for roughness, metal and other linear maps. `format` is `png` or `jpeg`. The result is a `Uint8Array` holding one KTX2 file with a full mip chain.

Pass `maximumEdge` to cap the long edge: the image is encoded at its own size and its largest mip levels are dropped until it fits, so `maximumEdge: 1024` turns a 2048 px map into a 1024 px one with the same filtered levels below. The new top level must have both edges a multiple of 4, so when no such level fits the cap the smallest one that does is kept: a 1000 px image capped at 256 stays at 500 px. Read the width from the KTX2 header if you need to know. `trimKtx2Levels(ktx2, maximumEdge)` does the same to a KTX2 file this package wrote.

In a browser, load `vendor/basis_encoder.cjs` and `vendor/basis_encoder.wasm` yourself and pass the module to `createKtx2Encoder` from `@codepawlhq/crucible-ktx2-encode/encoder`.

## Limits

- An image may hold at most 12,582,912 pixels: 2048 px square, or 4096 by 2048. A 4096 px square image is refused with an error that says so.
- `encode` blocks its thread until it returns. Call it from a worker when a page must stay responsive.
- One encode of a 2048 px map uses about 750 MiB of memory.

## The encoder inside

`vendor/` holds the single-threaded WebAssembly build of [Basis Universal](https://github.com/BinomialLLC/basis_universal) from commit `c9891ef68870d5e9e46b4ba73a9d7be960e2a019`, folder `webgl/encoder/build`. The two files are byte for byte the upstream ones; `basis_encoder.js` is renamed to `.cjs` so Node loads it as CommonJS. Basis Universal is distributed under the Apache License, Version 2.0, in `vendor/LICENSE`. The code of this package outside `vendor/` is MIT.
