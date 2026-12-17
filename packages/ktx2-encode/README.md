# `@codepawlhq/crucible-ktx2-encode`

Turns a PNG or JPEG texture into a KTX2 file that stays compressed on the GPU. It runs on WebAssembly, so there is no native tool to install.

With this package installed beside `@codepawlhq/crucible`, the MCP tool `scene_export_glb` accepts `textureCompression: 'ktx2'` and `'ktx2-sharp'` on any machine. See [GLB export](../../docs/export-glb.md).

## What you get

Measured on three 2048 px maps of a brick scan (base colour, normal, roughness and metal) on one CPU thread:

| Kind | Format | Time per map | File per map | Against the source |
| --- | --- | --- | --- | --- |
| `colour`, `data` | ETC1S | 4 to 12 s | 0.4 to 0.7 MiB | 27 to 32 dB |
| `colourSharp`, `normal` | UASTC | 8 to 10 s | 5.0 to 5.3 MiB | 38 to 40 dB, normals 1.7 degrees off |

Every kind takes a quarter of the GPU memory of the uncompressed image. ETC1S gives a small download and softens fine detail. UASTC keeps the detail and downloads about seven times larger.

## Use

```js
import { loadKtx2Encoder } from '@codepawlhq/crucible-ktx2-encode';

const encoder = await loadKtx2Encoder();
const ktx2 = encoder.encode(pngBytes, { kind: 'colour', format: 'png', width: 2048, height: 2048 });
```

`kind` is `colour` or `colourSharp` for sRGB images, `normal` for normal maps and `data` for roughness, metal and other linear maps. `format` is `png` or `jpeg`. The result is a `Uint8Array` holding one KTX2 file with a full mip chain.

In a browser, load `vendor/basis_encoder.cjs` and `vendor/basis_encoder.wasm` yourself and pass the module to `createKtx2Encoder` from `@codepawlhq/crucible-ktx2-encode/encoder`.

## Limits

- An image may hold at most 12,582,912 pixels: 2048 px square, or 4096 by 2048. A 4096 px square image is refused with an error that says so.
- `encode` blocks its thread until it returns. Call it from a worker when a page must stay responsive.
- One encode of a 2048 px map uses about 750 MiB of memory.

## The encoder inside

`vendor/` holds the single-threaded WebAssembly build of [Basis Universal](https://github.com/BinomialLLC/basis_universal) from commit `c9891ef68870d5e9e46b4ba73a9d7be960e2a019`, folder `webgl/encoder/build`. The two files are byte for byte the upstream ones; `basis_encoder.js` is renamed to `.cjs` so Node loads it as CommonJS. Basis Universal is distributed under the Apache License, Version 2.0, in `vendor/LICENSE`. The code of this package outside `vendor/` is MIT.
