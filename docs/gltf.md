# glTF asset bridge

`src/gltf.js` turns glTF 2.0 files into CrucibleRenderer parts.
It uses its own decoder (`src/gltf-decode.js`), so the addon never imports Three.js.
The core renderer does not import the addon.

![A laboratory microscope loaded from a GLB with loadGltf and drawn by CrucibleRenderer](https://crucible.codepawl.com/docs-media/gltf-sample-model.webp)

```js
import { loadGltf } from 'crucible/addons/gltf';
import { CrucibleRenderer } from 'crucible';

const asset = await loadGltf('/models/object.glb');
const renderer = new CrucibleRenderer(canvas, asset.parts, {
  ground: false,
  samples: 4,
  memoryBudgetMiB: 256,
});
renderer.render({ eye: [0, 2, 5], target: [0, 1, 0] });
```

## Input

`loadGltf(source, options)` takes a URL string, a `URL`, a local `File` or a `Blob`.
`parseGltf(data, options)` takes an `ArrayBuffer` or a glTF JSON string.
Both return a promise for the decoded asset.

HTTP, HTTPS, blob URLs and base64 data URIs work. A data URI must hold standard base64 (no `-` or `_`).
External requests are streamed with a size bound.

| Option | Default | What it does |
| --- | --- | --- |
| `baseUrl` | Directory of the asset URL | Directory that relative resources load from. A local glTF file with relative resources needs it. |
| `signal` | none | Aborts the external fetches. |
| `allowExternalResources` | `true` | `false` refuses every non-data resource URI before any request, with an error that names it. |
| `textures` | `true` | `false` skips image decoding and keeps material factors. Use it in Node for geometry, skeleton and pose checks. |
| `checkMesh` | `false` | Adds one warning per primitive with the count of repeated triangles and of edges shared by more than two triangles. It adds load time. |
| `keepDegenerateTriangles` | `false` | Keeps repeated-index and zero-area triangles instead of dropping them. |
| `strict` with `validator` | off | `strict: true` with `validator: await import('gltf-validator')` runs the Khronos glTF-Validator first and fails on any error. Without the validator, `strict` throws. |
| `decoders` | none | `{ draco, ktx2, meshopt }` loaders, see [Decoders](#decoders). |

`checkMesh` compares triangles and edges by position, so a seam that repeats its vertices does not hide them. Nothing is merged or rewritten.

Through MCP, `scene_create_asset` takes `checkMesh: true` and returns the decoder warnings in `assetWarnings`. They also show in `scene_inspect` diagnostics. `strict` and `validator` are not offered there.

To run the validator over real files:

```sh
npm run validate:gltf -- [--validator <folder>] [file or folder ...]
```

It loads each GLB with `strict` and `checkMesh` and prints one line per file (`pass` or `FAIL` with the first errors), then a summary. With no path it checks the GLBs the repository ships. `gltf-validator` is a devDependency. `--validator` or `GLTF_VALIDATOR` names another package folder. The exit code is 0 when every file passes, 1 when one fails and 2 when the validator or the files are missing. Textures decode to a 1 x 1 stand-in, so the run judges structure and meshes.

### Limits

Every limit must be a positive safe integer. `GLTF_CAPABILITIES.limits` holds the defaults.

| Option | Default | What it caps |
| --- | ---: | --- |
| `maxBytes` | 268,435,456 | Encoded input plus fetched external resources. |
| `maxDecodedBytes` | 1,073,741,824 | Decoded accessor bytes and skinned pose copies (448 bytes per joint per skinned primitive). Defaults to four times `maxBytes` when only that is set. |
| `maxVertices` | 8,000,000 | Declared and decoded vertices. Indices are capped at twelve times this value. |
| `maxParts` | 65,536 | Declared nodes and decoded mesh parts. |
| `maxResources` | 256 | Unique resource URIs. |
| `maxTexturePixels` | 16,777,216 | Combined texture pixels, read from the file headers. Over the budget, the largest images are halved together until they fit. Base color and emission maps stay at twice the size of the other maps. |
| `maxTextureImagePixels` | 67,108,864 | One image. Larger images are rejected, never scaled. |
| `maxJoints` | 4,096 | Joints of all skins. A skin worn by many primitives counts once. |
| `maxCheckedTriangles` | 600,000 | Triangles of one primitive that `checkMesh` counts. A larger primitive skips the counts with a warning. |
| `maxInstances` | 65,536 | Instances of one `EXT_mesh_gpu_instancing` node. |

A file over its limits fails with one `RangeError` that names each limit, the measured value and the value that fits:

```text
glTF over its limits: vertices 9120000, over maxVertices 8000000. Fix: pass { maxVertices: 9120000 }.
```

When textures are scaled, `asset.scaledTextures` lists each one as `{ name, from, to }`. `asset.warnings` reports the total pixels, the budget that keeps full resolution and every affected material and map slot.

Other checks run before decoding:

- File size, vertices and parts are checked as they are read.
- PNG, JPEG and WebP sizes are read from the headers.
- Cyclic hierarchies, multiple parents and hierarchies deeper than 256 levels are rejected.
- Meshopt buffer views count against `maxDecodedBytes`, even a view no accessor uses.
- A dangling index or a wrong glTF field type fails with the field name and valid range.
- A bad `byteStride`, `byteOffset` or sparse index type fails by name.

Accessors decode one primitive at a time and are released after their last node. Peak memory is the file bytes, the converted geometry and one primitive. These limits bound inputs and geometry, not the renderer's GPU memory, which has its own budget.

The MCP server decodes catalog files with tighter limits from `src/agent-asset-limits.js`, because it sends the whole file to the preview page in one browser call:

| Limit | MCP server value |
| --- | ---: |
| File size | 64 MiB |
| Vertices | 1,000,000 |
| Parts | 4,096 |
| Joints | 1,024 |
| Texture pixels | 4,194,304 (larger images are scaled down) |
| Clips | 256 |
| Catalog files | 256 (a scene places at most 32 different assets) |

A larger scene loads through `loadGltf` in code. Meshopt compression shrinks a file for the catalog. See [mcp.md](mcp.md).

## Output

The result holds `parts`, `warnings`, `animations`, `applyAnimation`, `dispose` and `capabilities`.

| Part field | Meaning |
| --- | --- |
| `name` | Decoded node name. Clip tracks and `pose.jointWorld` address it. Periods, slashes, brackets and colons are stripped. |
| `label` | Node name as authored. Find a part with `asset.parts.find(part => part.label === authored)`. |
| `matrix` | Column-major world transform, parents included. |
| `geometry` | `positions` and `normals` (`Float32Array`), `indices` (`Uint32Array`), and optional fields below. |
| `material` | Material factors and maps, see below. |

Repeated primitives share geometry objects. Mirrored instances keep their authored winding, and the renderer draws parts with a negative-determinant matrix in their own batches with clockwise front faces.

The importer computes missing normals and normalizes supplied ones. It rejects non-finite attributes, invalid indices, singular transforms and unusable normals.

| Geometry field | Source |
| --- | --- |
| `uvs` | `TEXCOORD_0`, two floats per vertex. |
| `tangents` | Four floats per vertex, for primitives with a normal map. The file's `TANGENT` when usable, else generated from the UVs the map samples. See [material maps](material-maps.md). |
| `colors` | RGB of `COLOR_0`, three linear floats per vertex. |
| `colorAlpha` | Alpha of an RGBA `COLOR_0` below one, one float per vertex. |

`colorAlpha` multiplies into the opacity of `blend` and `mask` materials, lit or unlit. An opaque material ignores it. A part with `surfaceMasks` (material wear) keeps those instead, and the scene diagnostics warn with `vertex-alpha-dropped`. The CPU and WebGL (`backend: "gpu"`) path tracers read it too. A `blend` material is traced as a cutout at 0.5. The WebGPU tracer and the native Cook kernel do not read it, and `traceNotes` says so.

Materials keep linear `color`, `metallic`, `roughness` and `emissiveColor` factors. `emission` holds the emissive intensity, and `KHR_materials_emissive_strength` is read into it. The `gltf` tag uses standard PBR shading without studio finish overrides. The [exporter](export-glb.md) writes opaque colors, UVs and active HDR emission back to GLB.

A base color texture adds this descriptor:

```js
material.map = {
  image,                 // Decoded browser image or ImageBitmap.
  uvChannel: 0,
  wrapS: 10497,          // Native WebGL sampler enum.
  wrapT: 33071,
  minFilter: 9729,
  magFilter: 9729,
  flipY: false,
  colorSpace: 'srgb',
};
```

Materials that reuse a texture share one descriptor. Images are sampled as sRGB and converted to linear before lighting. A texture that fails to decode rejects the load.

## Animation and ownership

`animations` holds the decoded clips with their names, durations and tracks. Each track has `name` (`Node.position`, `Node.quaternion`, `Node.scale` or `Node.morphTargetInfluences`), `times`, `values`, `getInterpolation()` and `createInterpolant(result)`.

`applyAnimation(time, clipIndex = 0)` evaluates node and joint animation at an absolute time in seconds, clamped to the clip duration. It updates the part matrices in place and returns the same `parts` array. Seeking in any order gives the same matrices.

```js
const changedParts = asset.applyAnimation(1.25, 0);
renderer.updateParts(changedParts);
renderer.render(camera);
```

Translation, rotation and scale tracks work. Poses that become singular or flip triangle winding are rejected.

To hide one instance of a crowd, set `visible = false` on its parts and skip `applyAnimation` for it. A hidden part is not drawn, casts no shadow and skips the matrix and skin pose checks, so it may keep a zero-scale matrix. A visible part with a zero-scale matrix fails with `Singular transform`. A hidden part's material is still checked.

Skinning and morphs:

- Four-influence [GPU skinning](https://crucible.codepawl.com/skinning.md) is supported.
- Negative skin weights are clamped to 0 and each vertex is renormalised. A vertex with no positive weight binds to joint 0, and `warnings` counts the clamped weights. NaN and Infinity weights fail.
- Relative POSITION and NORMAL morph targets and weight animations are supported, see [morph import](https://crucible.codepawl.com/gltf-morph.md).
- A morph primitive without a base NORMAL gets generated normals and loses its morph NORMAL deltas, with a warning.
- TANGENT morph deltas are ignored with a warning (`unsupported-asset-feature` in `scene_create_asset`). Any other morph semantic is refused.

The caller owns the CrucibleRenderer. `asset.dispose()` releases importer textures, image bitmaps, parser resources and temporary object URLs, but not the renderer. It is idempotent, and animation calls after it fail.

1. Call `renderer.dispose()` before replacing its imported asset.
2. Call `asset.dispose()` once the renderer has finished with the asset's images.

## Supported subset

`GLTF_CAPABILITIES` lists supported and unsupported features. The bridge reads:

- Triangle meshes, rigid and skinned animation, and metallic-roughness factors.
- Base color, normal, metallic-roughness, occlusion and emissive textures (PNG, JPEG, WebP, KTX2).
- Alpha masking, alpha blending and double-sided materials, mapped onto `alphaMode`, `alphaCutoff`, `opacity` and `doubleSided` (see [material maps](material-maps.md)).
- `KHR_mesh_quantization`, loaded exactly as stored.

Quantized positions keep the precision chosen when the file was packed. `gltfpack` puts all positions on one grid sized to the whole scene. With the default 14 bits, a 170 m street gets a 9.7 cm step. Pack a large scene with `-vp 16` (about 1 cm) or `-vpf` (float positions). Both still compress with `-cc`.

Unsupported content:

- An optional extension Crucible does not read is ignored and named in `warnings`.
- An unread extension in `extensionsRequired` fails with `Unsupported glTF extension`.
- POINTS, LINES, LINE_LOOP and LINE_STRIP primitives are skipped with a warning. Read POINTS as point clouds with `readGltfPointClouds` (see [Gaussian splats](https://crucible.codepawl.com/gaussian-splats.md#point-clouds-from-a-gltf-file)).
- TRIANGLE_STRIP and TRIANGLE_FAN are refused.

### Skipped and repaired content

A primitive that cannot be drawn is skipped with one warning naming its mesh, index and reason, and the rest of the file loads. Reasons are a missing or short POSITION accessor, a bad index count, an index outside the POSITION range, or only zero-area triangles. A file with nothing left to show, no skin and no animation throws with those warnings.

Each repair adds one warning:

- Triangles with a repeated index or zero area are dropped.
- Vertex normals of zero length are rebuilt from the triangles.
- A mesh on a node with a non-finite or singular world transform is skipped. A transform is singular when its smallest axis scale is not above 1e-12 times its largest. A pose that later makes a node singular still throws.

A file with a skin or animation but no mesh loads with `parts: []`. `nodes` marks the joints with `joint: true`, so `clipFromGltfAnimation`, `createAssetPose` and `pose.jointWorld` work on it.

### UV sets and texture warnings

Maps may read `TEXCOORD_0` or `TEXCOORD_1`. A map on `TEXCOORD_1` needs `geometry.lightUvs` on every part that uses it, or the path tracer refuses the scene and names the part.

- All maps on `TEXCOORD_1` with a base color map, layer map or transform: the primitives take it as `TEXCOORD_0`. A warning names the material.
- The same material with maps on `TEXCOORD_0` too: only the `TEXCOORD_1` map with a transform is dropped, with a warning.
- A light bake skips a part whose maps read `TEXCOORD_1` and lists it in `report.skipped`.
- A texture on a primitive without its UV set is dropped with a warning. The mesh still loads.
- A negative `texCoord` or one above 1 drops that map. A `metallicFactor` or `roughnessFactor` outside 0..1 is clamped. Each case warns with the material name.

`KHR_materials_pbrSpecularGlossiness` is converted to metallic-roughness: the diffuse color and texture become the base color, metallic is 0 and roughness is 1 minus `glossinessFactor`. The specular color and `specularGlossinessTexture` are not read, and `warnings` says so.

## Extensions

| Extension | Behavior |
| --- | --- |
| `KHR_mesh_quantization`, `KHR_materials_emissive_strength` | Supported. |
| `KHR_texture_transform` | Offset, rotation and scale are baked into `geometry.uvs`. See the rules below. |
| `EXT_mesh_gpu_instancing` | The node expands into one part per instance and primitive. Parts of one primitive share one geometry object. Skinned or morphed instancing is rejected. |
| `KHR_materials_unlit` | The material gets the `unlit` tag and shows its base color and base color map alone. Other maps and layers are dropped. |
| `KHR_lights_punctual` | Becomes `asset.lights`, see below. |
| Node `extras` | `parseGltf` returns the raw `extras` on `asset.nodes`. See below. |
| `KHR_materials_clearcoat`, `_transmission`, `_ior`, `_dispersion`, `_specular`, `_sheen`, `_volume`, `_anisotropy`, `_iridescence` | Read as factors and rendered as material layers, see [material maps](material-maps.md). Export writes them back. |
| `KHR_materials_variants` | Named in `warnings` by the import as accepted but not rendered: the default import draws each part's own material. `readMaterialVariants` lists the variants on demand, see Material variants below. |
| `KHR_materials_diffuse_roughness`, `EXT_materials_bump`, `EXT_texture_avif` and any other optional extension | Ignored and named in `warnings`. |
| `KHR_draco_mesh_compression` | Needs `options.decoders.draco`. |
| `EXT_meshopt_compression` | Decoded by Crucible, no option needed. See below. |
| `KHR_texture_basisu` | Needs `options.decoders.ktx2`. MCP catalog assets are transcoded to PNG on the server first. |
| `EXT_texture_webp` | Decoded by the browser like PNG and JPEG. If the texture also has a PNG or JPEG `source` and the browser cannot decode WebP, that source is used. |

### Texture transform

The maps of one material share one baked transform.

- A normal map may differ by an offset and a positive scale. The shader applies the difference on top of the baked UVs.
- Any other map that differs is resampled into the shared UV space and named in `warnings`. The difference must be a whole-number tiling, for example a tiled base color beside an untransformed emissive map.
- A resampled map grows to at most 4 times its source pixels and never past `maxTextureImagePixels`.
- A map that cannot be resampled (a clamped or mirrored sampler, a compressed texture, a ratio such as scale 2 against scale 3) fails the import and names the material.
- `texCoord` overrides are rejected.

### Lights

Point and spot lights (up to 16 point and 8 spot lights, in candela) and the first directional light become `asset.lights`, a partial `environment`.

- `pointLights` and `spotLights`. A spot's `penumbra` is `(outer - inner) / outer`.
- `keyColor` (color times lux), `lightDirection`, `keyIntensity` and an optional `sunAngularRadius` for the key light. It comes from `extras.sunAngularRadius`, a half-angle in radians from 0.0005 to 0.2. Other values are ignored with a warning.
- A file with lights sets `fillIntensity` to 0. Without a directional light it sets `keyIntensity` to 0 too.
- Lights over the limits, a second directional light, a zero direction and invalid lights are skipped with a warning.

Pass `asset.lights` as the `environment` option of `CrucibleRenderer` or as `frame.environment`. The renderer has no calibrated photometric units, so judge the level by eye.

### Node extras

The custom properties are read when the asset becomes a scene (`createAgentAssetScene`). `extras.properties` becomes `properties` on the source node, on `scene_inspect` node and mesh entries, and on the parts that GLB export writes back.

- Up to 32 names of 1 to 64 characters.
- A value is a finite number, a boolean, a string up to 256 characters or up to 16 finite numbers.
- Other values and the reserved names `locked` and `lockedAxes` are dropped. The raw `extras` go no further.

### Meshopt

Attribute, triangle and index modes with the NONE, OCTAHEDRAL, QUATERNION and EXPONENTIAL filters are decoded. The decoder is a separate chunk that loads only when the file lists the extension.

- The fallback buffer is never read, so it may be absent, zero-filled or an unreachable `uri`. It does not count against `maxBytes`.
- A view with a bad `byteOffset`, `byteLength`, `count`, `byteStride`, `mode` or `filter` fails before decoding and names the field.
- `byteStride` is a multiple of 4 from 4 to 256 for ATTRIBUTES, and 2 or 4 for TRIANGLES and INDICES.
- `options.decoders.meshopt` replaces the built-in decoder.

### Material layers

Clearcoat, anisotropy and sheen textures are read into `material.layerMaps`. A renderer draws at most three different ones, and none beside splat layers. Transmission, iridescence and specular textures are not read, and their factors are used instead.

- An `ior` above 2.5 loads as 2.5 with a warning. An `ior` of 0 loads as 1. Any other value below 1 is refused.
- `specularColorFactor` may be up to 1000. The reflectance is capped at 1 after the IOR term.
- An iridescent film takes the thickness maximum.
- Occlusion, emissive, metallic-roughness, normal, base color and layer maps may use `TEXCOORD_1`. A map left on `TEXCOORD_1` cannot carry `KHR_texture_transform`.
- The anisotropy direction follows `TEXCOORD_0`, so an `anisotropyTexture` on `TEXCOORD_1` is right only when both sets are oriented alike.

### Transmission

`KHR_materials_transmission` above zero sets `material.transmission`. The rasterizer refracts the opaque scene behind the part using its `ior` and `thickness`, tints it with the attenuation and blurs it with the roughness.

- Thickness `0` is thin-walled and does not bend the view. Otherwise glass bends the ray on entry and exit.
- An explicit `KHR_materials_volume` `thicknessFactor` always wins.
- Without one, a closed shell takes its smallest extent as thickness. A bulging open cap takes half its largest extent. A flat open sheet stays thin-walled.
- The refraction sees the opaque pass plus closed glass drawn in an earlier layer, up to 8 layers. Hidden objects, open caps and blended surfaces do not appear.
- Roughness blurs the refracted picture. The blur mip chain is built only on frames with glass of roughness above about 0.16.
- A blended transmissive material still draws in this pass. Its alpha counts only for light that does not transmit.
- A transmissive part also glows. Its `emission` is added to the surface light, so a blended pane shows a Fresnel rim. The pass reads `emission` and `emissiveColor` only, not an `emissiveMap` or `emissionMask`.

A transmissive part draws in the liquid pass. It refracts the opaque scene and reflects the environment by Fresnel. A flat, smooth part with an `ior` below 1.45 (water is 1.33) also joins the water reflection when the scene asks for it (`waterReflection` in a file scene, or `applyWaterReflection` in code). A part with an `ior` of 1.45 or more, or none, is not taken for water.

### Decoders

The Draco and KTX2 decoders are the Three.js loaders, and only an application that passes one imports Three.js. Crucible does not bundle or fetch their wasm files, so you choose where they are served. Any subset works. Without the matching decoder, a file that uses Draco or KTX2 fails with `Unsupported glTF extension` and the option name.

A Draco loader needs `decodeDracoFile(buffer, onLoad, attributeIds, attributeTypes, colorSpace, onError)`. A KTX2 loader needs `load(url, onLoad, onProgress, onError)`.

```js
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { loadGltf, ktx2WorkerConfigFor } from 'crucible/addons/gltf';

const draco = new DRACOLoader().setDecoderPath('/vendor/draco/');   // copy three/examples/jsm/libs/draco/
const ktx2 = new KTX2Loader().setTranscoderPath('/vendor/basis/');  // copy three/examples/jsm/libs/basis/
// Transcode to a GPU-compressed format the renderer's context takes, or to RGBA8 where it takes none.
ktx2.workerConfig = ktx2WorkerConfigFor(renderer.context);

const asset = await loadGltf('/models/car.glb', { decoders: { draco, ktx2 } });
```

Both decode in browser workers. Dispose the loaders yourself (`draco.dispose()`, `ktx2.dispose()`).

A `sparse` block on an accessor of a Draco primitive is applied on top of the decoded data.

Through MCP an agent cannot pass a decoder. The server decodes Draco assets with the optional `draco3d` package. It transcodes KTX2 textures to PNG with the Basis transcoder of the optional `three` package ([mcp.md](mcp.md)).

### KTX2 texture formats

`ktx2WorkerConfigFor(context)` reads the extensions of a WebGL2 context and returns the `workerConfig` for the loader. Set it before the first load, because a loader without a config throws. The loader then picks one format per file, and the renderer uploads these formats as they are:

| Format | Needs | Bytes a texel |
| --- | --- | --- |
| BC7 | `EXT_texture_compression_bptc` | 1 |
| BC1 or BC3 | `WEBGL_compressed_texture_s3tc` and `WEBGL_compressed_texture_s3tc_srgb` | 0.5 or 1 |
| ASTC 4x4 | `WEBGL_compressed_texture_astc` | 1 |
| ETC2 | `WEBGL_compressed_texture_etc` | 0.5 or 1 |

A context with none of these gets RGBA8 (4 bytes a texel).

- Color maps upload as sRGB and data maps as linear.
- A file with a partial mip chain keeps only its first level. A missing level in a full chain fails the load and names the level.
- A compressed texture cannot be exported to GLB or read by the path tracer. Transcode to RGBA8 for those.
- `asset.textureFormats` lists `{ format, width, height, colorSpace, bytes }` per texture. `format` is `bc7`, `bc1-rgb`, `bc1-rgba`, `bc3`, `astc-4x4`, `etc2-rgb`, `etc2-rgba` or `rgba8`.
- KTX2 sizes count toward `maxTexturePixels` before decoding, and KTX2 images are never scaled. When a compressed format is allowed, an image counts a quarter of its pixels. A KTX2 file over the budget still fails.

On one four-map lamp asset, `bc7` took 16 MiB of texture memory against 85 MiB for PNG. It loaded in 0.27 s against 0.12 s.

### Making KTX2 textures

`scene_export_glb` runs the same encoder, or the WebAssembly one of `@codepawlhq/crucible-ktx2-encode` when `toktx` is not installed, when you pass `textureCompression: 'ktx2'` (or `'ktx2-sharp'` for the script's `--quality high`); see [GLB export](export-glb.md#mcp-tool). The script below does the same for a file on disk. To read the texture memory of a loaded scene as the renderer counts it, call `scene_inspect` with `profile: true` and read `profile.textureBytes`.

`scripts/encode-glb-ktx2.mjs` re-encodes the textures of a GLB as KTX2 (`KHR_texture_basisu`) with `toktx` from [KTX-Software](https://github.com/KhronosGroup/KTX-Software/releases).

```sh
node scripts/encode-glb-ktx2.mjs scan.glb scan-ktx2.glb [--max-texture 2048] [--toktx <path>] [--threads 2] [--quality default|high]
```

- Color maps (base color, emissive) and data maps (roughness, occlusion and the rest) become ETC1S. Normal maps become UASTC with RDO and are capped at 1024 pixels.
- `--quality high` encodes color maps as UASTC with RDO. Use it for small printed text or fine lines, where ETC1S blurs. The file grows several times, and the GPU copy is BC7 either way.
- Every image gets a full mip chain, and both edges are rounded to a multiple of 4.
- PNG, JPEG and WebP images are read. Images that are already KTX2 stay. Meshopt geometry is copied byte for byte.
- `toktx` comes from `--toktx`, then `CRUCIBLE_TOKTX`, then `~/.local/bin/ktx-software`, then `PATH`. Without it the script stops and says where to get it.
- The file needs a KTX2 decoder to load. The MCP server keeps KTX2 textures compressed on the preview and realtime render path. It falls back to RGBA8 or PNG when the context lacks compression or a texture transform needs resampling. It does the same for path tracers, light bakes and web export ([mcp.md](mcp.md)). `exportGlb` keeps unchanged KTX2 textures compressed.

## Material variants

A file can carry named looks, such as "day" and "night", that swap the material of chosen primitives. The import draws each part's own material. Ask for the variants only when you need them: `readMaterialVariants` loads on demand, so a plain import pays nothing. Only the library reaches this: no MCP tool passes or lists variants yet, and `scene_capabilities` does not mention them.

`readMaterialVariants(imported, source, options)` returns `[{ name, materials: { <part name>: <material record> } }]`, the shape of the `variants` option of the GLB export, and also sets it as `imported.variants`. A part a variant does not map is left out, and it keeps its own material in that look. Pass the same source and options you gave the importer: the ArrayBuffer or glTF JSON string (or the File or Blob given to `loadGltf`) with the same `resources`. A file without the extension gives an empty list.

```js
import { loadGltf } from 'crucible/addons/gltf';
import { loadGltfMaterialVariants } from 'crucible/addons/mesh';

const file = await (await fetch('shoe.glb')).blob();
const imported = await loadGltf(file);
const { readMaterialVariants, applyMaterialVariant, restoreDefaultMaterials } = await loadGltfMaterialVariants();
const variants = await readMaterialVariants(imported, file);
console.log(variants.map(variant => variant.name));
applyMaterialVariant(imported, 'night');
restoreDefaultMaterials(imported);
```

`applyMaterialVariant` changes `material` on the mapped parts in place and applying one variant after another starts from the defaults each time. It throws and names the valid choices for a name the file does not have, and for a result you did not pass through `readMaterialVariants`. A material that only a variant uses is read from the file with its textures, by importing the file again with that material on the mapped primitives.

`readMaterialVariants` refuses a bad block before it decodes anything. The error names the mesh, the primitive and the index: a variant index outside the declared list, a material index outside the file's materials, `mappings` that is not an array, a variant mapped twice on one primitive, or a variant list with a duplicate or empty name. The importer reads at most 256 variants, but the GLB export takes at most 16, so a file with more must drop some before it is exported. Glass thickness is not derived for a variant-only material.

A source that is not the file the import came from is refused: the first re-import must match `imported` on part names in order, each part's vertex and index counts, and its default material name and base colour, and the error names the first part that differs.

The cost is one more import of the file per distinct variant material on the busiest primitive, with its geometry and textures decoded again. Measured: a 50,000-triangle mesh with 2 distinct variant materials takes about 76 ms, against about 30 ms for a plain import; 20 distinct materials take about 570 ms.

## Very large files

A 224 MiB GLB (5.4 million vertices, 65 small textures) takes about 460 MB of JavaScript heap once decoded, plus the file bytes and the converted vertex arrays. `parseGltf` drops its reference to the file bytes once the decoder has read them. It frees a primitive's decoded arrays after the last node that uses them.

A file over `maxBytes` fails before decoding with an error that names the size, the limit and the value to pass.

`scripts/render-media.mjs --scene file` and `scripts/render-file-native.mjs` serve a GLB above 32 MiB from a local HTTP server that streams it from disk. A Playwright route would copy it as one message and can close the browser tab.

### Loading without a long freeze

Building a renderer on a big asset blocks the page while the driver links shaders, uploads textures and packs batches. Three pieces split that work across frames:

```js
import { CrucibleRenderer, shaderFeatureRepresentatives } from 'crucible';
import 'crucible/addons/replace-textured-parts';

// 1. Start on a few parts that need the same shader features as the whole scene, and do not wait for the link.
const renderer = new CrucibleRenderer(canvas, shaderFeatureRepresentatives(asset.parts), { deferProgramLink: true });
// 2. Upload textures in short slices: renderer.createTexture(descriptor) caches each one, then yield to the page.
// 3. Wait for the program with a poll that leaves the main thread free, then take the whole scene.
await renderer.programsReady();
renderer.replaceParts(asset.parts);
```

Starting on `shaderFeatureRepresentatives` matters. A scene whose first parts lack a feature recompiles the program inside `replaceParts`, which blocks again.

| Call | What it does |
| --- | --- |
| `programsReady()` | Polls `KHR_parallel_shader_compile`, then finishes construction. A renderer made with `deferProgramLink` must not render before it resolves. After `dispose()` it resolves at once. |
| `prepareFrame(frame)` | Draws `frame` once without freezing the page for the programs a first draw links. Resolves `true`, or `false` after `timeoutMilliseconds` (6000 by default) when it draws the frame in one block. After `dispose()` it resolves `false`. Start the next scene's `prepareFrame` while the current scene plays and fade when it resolves. |
| `preloadTextures(parts)` | Uploads textures larger than `maximumBytes` (1 MiB by default) a band of rows at a time, with `checkpoint` (an async function that yields, `createSlicer()` by default) after each band. Call it before `replaceParts`. |
| `replaceParts(prefix, { retainedUnchanged: true })` | For a world that arrives in growing prefixes. Only parts appended since the last call are grouped and checked. A prefix that changes, reorders or removes earlier parts groups the whole list. |

Two live renderers on one canvas context are not supported, because disposing one deletes the in-flight programs of the other.

## Scene files

These apply to scenes rendered with `scripts/render-media.mjs --scene file` and `scripts/render-file-native.mjs`. The renderer does not import cameras or scene environments from a glTF file, so the caller supplies its own camera and base lighting.

### Animation clips

A GLB with a clip plays its first clip on a loop in `render-media.mjs --scene file`. The pose at a frame time is the clip at that time modulo the clip length. `render-file-native.mjs` poses the same clip at `--time <seconds>` (default 0), so render a video as one run per frame time. Staged files (`glbRest`) are not posed. For frame ranges and motion blur see [agent-render-jobs.md](agent-render-jobs.md#a-scene-file-as-a-numbered-frame-range-3233).

For a character of rigid parts joined by parent-child nodes, without skinning, export one GLB per shot. Bake translation, rotation and scale channels per node with `LINEAR` interpolation. The 2048 keyframe cap of the motion recipe does not apply.

- Write one key per frame with key time `frame / fps` as float32, and render the frame at `frame / fps` seconds.
- Times within 0.1 ms of the clip length hold the last key. Later times wrap modulo the length.
- `node scripts/make-baked-rig-scene.mjs <folder>` writes a 120 node by 90 frame example and its scene file.
- Limits: the first clip only, one clip per file, no skin, and the clip loops.

### Lights and sky

A scene file passes on the GLB's `KHR_lights_punctual` lights as its environment. Keys in the scene file's `renderer.environment` override them one by one.

A GLB without lights, in a scene whose `renderer.environment` names no key light, is lit by the HDRI's sun. `splitHdriSun` (`src/hdri.js`) takes the sun disc out of the map and turns its energy into the key light, with fill set to 0. The background still draws the disc, and the sun's shadow view is fitted to the scene (`sunShadowBounds`). A scene file's `renderer.shadowBounds` overrides it. Set `"hdriSun": false` to keep the whole map and the renderer's default key. The native trace always gets the whole map.

A scene file that lists its own `pointLights`, `spotLights` or emitting `areaLights` in `renderer.environment` is lit by them alone. The studio fill goes off, and so does the studio key unless the file writes `keyIntensity`, `fillIntensity`, `lightDirection` or `keyColor` itself.

| Scene file key | What it does |
| --- | --- |
| `"hdriSun": false` | Keeps the whole HDRI map and the default key. |
| `"reflectionHdri": "sunset.hdr"` | A local Radiance file that glass, water and metal reflect, while `"hdri"` keeps lighting every surface. It turns and dims with `environmentRotation` and `environmentIntensity`, and with `"world"` on it is also the sky behind the scene. Only `render-media.mjs --scene file` draws it. A remote URL or a missing file is an error. An agent scene uses `environment.reflectionHdri` ([agent-look](agent-look.md)). |
| `"renderer": { "environment": { "skyOcclusion": true } }` | Takes sky light away under canopies, eaves and porch roofs. Off by default. |

`skyOcclusion` traces a coarse grid once at load (`src/sky-occlusion-grid.js`): nodes 2 m apart, 32 rays up from each. The share that leaves the scene is multiplied into the light the HDRI and sky give a surface. Sun and other lights are not scaled. Opaque parts block the sky and blended or additive parts let it through. A scene with baked light, no parts or more than 2,000,000 triangles is drawn as before with a console warning. `node scripts/make-canopy-street-scene.mjs <folder>` writes a test street.

### Effects that read depth

A scene file gets a renderer with depth on when `frame.effects` sets `ambientOcclusion`, `depthOfField.blur`, `motionBlur.shutter` or `sunRays` intensity above 0. A `"depth": false` in the same file loses.

### Grass on named surfaces

Add `environment.groundCover` to scene.json and render with `scripts/render-media.mjs --scene file`:

```json
{ "environment": { "groundCover": [{ "surfaces": "Lawn", "length": 0.12, "density": 900 }] } }
```

| Field | Default | What it does |
| --- | --- | --- |
| `surfaces` | required | A node name, a material name or a list of them. If none match, the error lists the names the GLB has. |
| `preset` | `lawn` | `lawn`, `meadow`, `savanna` or `wild`. |
| `density` | preset value | Blades per square metre. |
| `length` | preset value | Blade length in metres. |
| `color` | `"preset"` | `"preset"`, `"surface"` for the surface material color, or three linear RGB numbers. |
| `wind` | 1 | Share of the scene wind these blades feel, 0 to 1. |
| `seed` | none | Seed for the blade layout. |

- Blades grow on upward faces and skip spots where another part stands within `length` above.
- The field is built once, for the first camera frame, on a worker in the browser. Every rerender draws the same blades, and they sway with the frame time.
- The limit is 2,000,000 blades for all entries together. Crucible estimates the lowest count for each entry (area times density times 0.12) and refuses before growing anything when the total is over.
- Wind bends a blade tip by a share of its length, so lawn and meadow lean to the same angle.
- `showcase.html` logs a warning and ignores the field.

## Verification

- `node --test tests/gltf.test.js` covers generated GLBs, the `exportGlb` roundtrip, transforms, normals, UVs, PBR factors, animation seeks and input limits.
- `node --test tests/gltf-extensions.test.js` covers texture transform baking, instancing, ignored material extensions and decoder options. The meshopt tests decode real encoded buffers. The Draco and KTX2 tests use stand-in loaders, so they prove the wiring and not the wasm decoders.
- `tests/fixtures/textured-triangle.gltf` holds a triangle and a two-pixel PNG for the texture path.
