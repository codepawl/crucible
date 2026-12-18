# Editable static GLB export

`exportGlb(parts)` returns a self-contained GLB `ArrayBuffer` for the current static scene. `downloadGlb(parts)` saves the same snapshot through the browser.
The exporter stores each part matrix as a root node transform. It shares accessors and meshes when geometry and materials match.

![Three parts exported to a GLB and read back: an emissive cube, a gold sphere and a blue cube](https://crucible.codepawl.com/docs-media/export-glb-roundtrip.webp)

The picture shows the parts after `exportGlb` wrote them and `parseGltf` read the file back. Color, metal and emission survive the trip.

```js
import { box, exportGlb } from 'crucible';

const geometry = box();
geometry.colors = new Float32Array(geometry.positions.length).fill(0.5);
geometry.uvs = new Float32Array(geometry.positions.length / 3 * 2);
const part = {
  name: 'Editable surface',
  geometry,
  matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  material: {
    color: [0.2, 0.4, 0.6],
    metallic: 0,
    roughness: 0.7,
    emissiveColor: [1, 0.1, 0.05],
    emission: 8,
  },
};
const binary = exportGlb([part]);
```

## Stored channels

| Input | GLB data | Rules |
| --- | --- | --- |
| `geometry.positions` | `POSITION`, Float32 `VEC3` | Nonempty finite XYZ vectors. |
| `geometry.normals` | `NORMAL`, Float32 `VEC3` | One finite unit vector per vertex, length tolerance `0.001`. |
| `geometry.indices` | Unsigned integer `SCALAR` | Nonempty `Uint32Array` of triangles with valid vertex indices. |
| `geometry.colors` | `COLOR_0`, Float32 `VEC3` | Optional opaque linear RGB multipliers within `[0,1]`. |
| `geometry.uvs` | `TEXCOORD_0`, Float32 `VEC2` | Optional finite coordinates, including values outside `[0,1]`. |
| `geometry.morphTargets` | Relative `POSITION` and `NORMAL` accessors | One to 256 targets with matching Float32 channel counts. |
| `part.morph.weights` | Independent `node.weights` | Current finite signed Float32 weights. |

Every vertex channel must match the position count. A typed array that views part of a larger buffer exports only that part. Colors multiply the base material color in linear space.

## Materials and emission

- `material.color` holds three linear RGB components within `[0,1]`.
- `metallic` and `roughness` must each lie within `[0,1]`.
- `material.emissiveColor` takes three finite components of 0 or more. An omitted one uses `material.color`.
- A channel above 1 is divided out and its factor goes into the emissive strength. `emissiveColor [2, 1, 0.5]` with `emission 2` writes factor `[1, 0.5, 0.25]` and strength 4.
- `emission` defaults to 0 and must be finite and nonnegative.

| Emission | What the file holds |
| --- | --- |
| Zero | A black emissive factor, no extension. The dormant emissive color is not kept. |
| One | The core emissive factor, no extension. |
| Any other positive value | The emissive factor plus [KHR_materials_emissive_strength](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_emissive_strength), marked required so other viewers do not misread the radiance. |

The exporter validates every part before it builds accessors. Malformed channels, factors, matrices, morph pairs and indices throw errors, and nothing is converted or clamped.

A matrix needs 16 finite values with an affine last row. Its linear columns must have nonzero lengths and represent rotation with independent scales. Shear fails, and so do zero scales. Negative scales are valid.

Vertex accessors and standard material factors keep RGB, UV, morph channels and active emission editable. Baking appearance into textures would hide the authored vertex colors and factors, which is why the exporter does not.

## Textures

`material.map`, `normalMap`, `metallicRoughnessMap`, `occlusionMap` and `emissiveMap` are renderer texture descriptors: `{ image, wrapS, wrapT, minFilter, magFilter, flipY }`. Each distinct image is written once, and samplers and textures are shared between channels. `normalScale[0]` and `occlusionStrength` are written with their textures.

| Field or image | Rule |
| --- | --- |
| `wrapS`, `wrapT` | glTF enum: 10497, 33071 or 33648. |
| `magFilter` | glTF enum: 9728 or 9729. |
| `minFilter` | glTF enum: 9728, 9729 or 9984 to 9987. |
| `boxMapAxis` | 0, 1 or 2. Any other value in these fields makes the export throw. |
| `image` | `{ width, height, data }` with RGBA8 data, or a browser image, bitmap or canvas. |
| `flipY: true` | Reverses the rows. |
| JPEG, PNG or WebP decoded by `loadGltf` or `parseGltf` and not scaled | Written with its source bytes and MIME type, so an imported asset exports at about its original size. WebP goes out through `EXT_texture_webp`, marked required. |
| Every other image | Written as an embedded PNG, as RGB when it has no transparent texel. The PNG is stored uncompressed so the export stays synchronous. A 2048 px RGBA map is about 16 MB. |
| KTX2 image | Transcode to RGBA8 to export. |
| `maxTextureSize` | Default 2048, up to 16384. An image over it fails with the option's name before its pixels are read. |

Geometry with textures needs `uvs`. Without them the export fails and names `uv_unwrap` (a mesh stack node) or `geometry.uvs`. A recipe `box`, `cylinder` or `cone` gets UVs when a material with an image map is on it. See [Which geometries have UVs](agent-scene.md#which-geometries-have-uvs).

### Pattern materials

A recipe `pattern` is box projected in the shader, and glTF has no box projection. The export writes the same projection as `TEXCOORD_0`:

- Each triangle takes the object axis closest to its normal, using the pattern's `size`, `axis` and the part's scale.
- Vertices split only where neighbouring triangles choose different axes.
- The baked textures go out as the channels above.
- It replaces any `uvs` the geometry has, because the renderer ignores those for a pattern too.

The shader blends the three projections across an edge, and the export switches at the edge.

## Skeletons and clips

A skinned part (`part.skin` with `joints`, `inverseBindMatrices` and `jointWorldMatrices`) needs joint nodes. Pass `options.nodes`, the `nodes` of the parsed asset, to keep the asset's hierarchy. Without it the exporter derives one node per joint from the current joint world matrices.

- Weights are normalised to sum to one.
- The skin's `bindMatrix` is folded into the inverse bind matrices, and a skinned mesh sits at the origin.
- A part whose world transform has shear fails with the part's name, because glTF nodes cannot hold shear. `options.nodePaths` (part name to a label such as `parent > child`) adds the parent chain to the error. `scene_export_glb` fills it in.

`options.clips` takes clips in `createAnimationClip` form, with node names as track targets. `clipFromGltfAnimation` converts an imported clip.

- Translation, rotation and scale tracks are written as LINEAR, STEP or CUBICSPLINE.
- SMOOTH becomes CUBICSPLINE with zero tangents.
- A track with `easing` is written as LINEAR with 32 samples per segment, because glTF has no easing.
- A track on another property, or on a node that is not exported, fails with the fix.

```js
import { exportGlb } from 'crucible';
import { parseGltf } from 'crucible/addons/gltf';
import { clipFromGltfAnimation } from 'crucible/addons/skeleton-pose';

const asset = await parseGltf(bytes);
const clips = asset.animations.map(clipFromGltfAnimation);
const glb = exportGlb(asset.parts, { nodes: asset.nodes, clips });
```

### Morph weight clips

A track `{ target: 'Face', property: 'weights', keyframes: [{ time, value: [w0, w1] }] }` writes a `weights` channel with one SCALAR output per target and keyframe. Every keyframe needs the same nonzero count of finite weights. The target is the node that carries the morph mesh.

`clipFromGltfAnimation` skips weight tracks. `weightTracksFromGltfAnimation(animation)` in `src/export-skeleton.js` reads them for linear and step keys. Cubic weight keys fail.

## MCP tool

`scene_export_glb` exports the active MCP scene, recipe or imported asset, with `--jobs` configured.

| Item | Value |
| --- | --- |
| File | `<jobs>/exports/<uuid>.glb`, or `.obj`, `.stl` or `.ply` with a mesh `format`. The call takes no path. |
| `fileName` | A stable name for a round trip, such as `hero` or `hero.glb`: the file is `<jobs>/exports/hero.glb`, the same name overwrites it, and the result adds `overwrote: true` or `false`. Letters, digits, `-`, `_` and `.`, at most 64 characters with the extension. No separator, `..`, leading or trailing dot, or Windows device name such as `con`. The extension is always lower case. A name that differs from an earlier export only in letter case is refused. |
| GLB result | `path`, `bytes`, `sha256`, `parts`, `clips` and `omitted`. |
| Mesh result | No `clips`. `omitted` lists only hidden and rest-shape parts. |
| `omitted` | Each authored thing the file does not carry, such as `"motion tracks (2: camera 1, material 1)"`. `scene_capabilities` topic `export` says what the GLB writes and drops. |
| Kept files | The newest eight stay, across all formats, counting files an earlier server run left or a person placed there by hand. The oldest goes first. |
| Size limits | The GLB is at most 32 MiB. `maxTextureSize` goes up to 4096. |
| `compression` | `'none'` (default) or `'meshopt'` (GLB only). Reorders triangles for vertex-cache locality and writes `EXT_meshopt_compression` fallback buffer views. |
| `textureCompression` {since 0.28.0} | GLB only. `'none'` (default) keeps the PNG, JPEG or WebP images. The two KTX2 choices (`KHR_texture_basisu`) take a quarter of the GPU memory and differ in the base colour. `'ktx2-download'` makes the lightest file to download: ETC1S for colour and data maps, UASTC for normal maps, and fine colour detail gets slightly soft. `'ktx2-hero'` is for an asset seen up close: base colour becomes UASTC too and stays sharp, in a file about seven times larger. Two encoders can do it, and the first one found is used. `toktx` (on PATH, in `~/.local/bin/ktx-software` or named by `CRUCIBLE_TOKTX`) is native and threaded; it needs `scripts/encode-glb-ktx2.mjs` and `sharp`, so it works from a Crucible checkout only. The WebAssembly encoder needs no tool: run `npm install @codepawlhq/crucible-ktx2-encode` beside the MCP server. It takes about 2 to 9 seconds for a 2048 px map, keeps colour and data images at their exported size, and leaves WebP images and images above 12,582,912 pixels (a 4096 px square is one) unchanged. [KTX2 encoders](#ktx2-encoders) compares the two. `CRUCIBLE_KTX2_ENCODER` set to `toktx` or `wasm` picks one. With no encoder the call fails before the scene is touched and says what to install. |
| `maxNormalTextureSize` {since 0.28.0} | With a KTX2 `textureCompression`: the longest edge of a normal map in the file, 4 to 4096 px, default 1024. A normal map shows less of its resolution than a colour map, and 1024 px keeps a quarter of a 2048 px map's bytes. Raise it to 2048 for a hero asset whose surface detail is seen close. |
| `textureMemory` | In a GLB result: `images` and `estimatedGpuBytes`, the GPU memory of the exported images (RGBA8 with a full mip chain, or BC7 at a quarter of that for a KTX2 image). With a KTX2 `textureCompression` it adds `sourceEstimatedGpuBytes` for the images before encoding, `encoder` (`toktx` or `wasm`) and, when the WebAssembly encoder left an image unchanged, `kept` with the image index and the reason. It is an estimate from the image headers: compare the two numbers, do not read them as a driver report. |

Without `clip` it writes the current pose:

| Scene part | Written as |
| --- | --- |
| Pose | Pattern and imported textures, skins, morph weights and IK as posed. |
| Camera | The recipe camera as a glTF perspective camera at its current pose. |
| Point and spot lights | `KHR_lights_punctual`. The loader gives the same positions, colors, intensities, cone angles and penumbra back. |
| Sun | One directional light on its own node, pointing away from `lightDirection`. `keyColor` times `keyIntensity` splits into a 0 to 1 color and an intensity. `sunAngularRadius` goes in its extras when set. |
| Node `properties` | `extras.properties` of the node. |

A recipe scene always has a sun, so its GLB carries one directional light unless `keyIntensity` is 0.

### Area lights

The extension has no area light, so each emitting area light becomes one spot light named `area light <n>`, at the light's position and along its `direction`. The spot carries `extras.areaLight` with `width`, `height`, `shape` (`"rect"`) and the `up` hint when set. Crucible's loader turns such a spot back into an area light with the same position, direction, size and power. A portal emits nothing, so it is not written and `omitted` lists it as `area light portals (n)`.

The spot has the same total power as the area light. The exported cone is the whole front hemisphere with a hard edge, and its intensity is half the area light's. Head on it is half as bright as the panel, and toward the edge it is brighter. A spot has no width or height, so a large panel's soft shadow is not kept.

### Motion and clip options

| Option | What it does |
| --- | --- |
| Motion (no option) | Node `translation`, `rotation` and `scale` tracks, with the bone tracks of a rig, become one clip named `motion`, sampled at 30 frames a second. |
| Motion keys | Every part the motion moves gets its world translation, rotation and scale as keys. A part under a moved group moves with it, and eased tracks become linear keys. |
| Motion limits | At most 901 keys and 128 moving parts. Past that the call fails and says to shorten `motion.duration` or pass `motionTime`. |
| `motionTime` | Seeks authored motion first, leaves the preview there like `scene_look`, and exports that one pose without the node clip. The result lists the clip in `omitted`. |
| `clip` | For imported assets: an index or a clip name from `scene_asset_catalog` or `scene_inspect`. It writes that source clip on the source skeleton, so the scene must carry no animation, node overrides or motion. |

`node scripts/smoke-glb-export.mjs cpu` runs a patterned recipe and the robot with IK through the real server and leaves the files in `artifacts/`.

### Compressed GLB export (`EXT_meshopt_compression`)

Pass `compression: 'meshopt'` to `scene_export_glb` (or call `exportGlbWithMeshopt(parts, options)` in `src/export-meshopt.js`) to pack vertex attributes and triangle indices with vertex-cache optimization and `EXT_meshopt_compression`. Crucible writes compressed streams in buffer 0 and declares a matching fallback buffer 1 so compliant viewers decode geometry cleanly with `meshopt_decoder`.

```json
{ "sessionId": "...", "format": "glb", "compression": "meshopt" }
```

```js
import { createMeshWasmPool, createPackOptAccelerator } from '@codepawlhq/crucible-mesh-wasm';

const pool = createMeshWasmPool({ workers: 4 });
const packOptAccelerator = createPackOptAccelerator(pool);
```

- `compression: 'meshopt'` is valid for GLB only; passing it with `obj`, `stl`, or `ply` throws a `RangeError`.
- By default (`quantize: false`), `POSITION` and `TEXCOORD_*` use `EXPONENTIAL` Float32 encoding so coordinates stay exact for skinned and morphed meshes without `KHR_mesh_quantization`. Passing `quantize: true` emits `KHR_mesh_quantization` `SHORT` positions and `OCTAHEDRAL` normals on static parts.
- Registering `setMeshPackOptAccelerator(...)` runs vertex-cache reordering, fetch optimization, and `EXT_meshopt_compression` encoding inside WebAssembly workers in browsers and Node; Node callers without a registered accelerator fall back to the optional `meshoptimizer` peer dependency.

### KTX2 encoders

The two encoders give the same GPU memory, a quarter of the uncompressed images, and differ in time, file size and how close the picture stays to the source. Measured on two 2048 px Poly Haven scans (a brick wall and a rock field: base colour, normal, and roughness with metal) at below-normal priority on a 28-thread PC, decoded back to RGBA8 and compared with the source:

| Map | Encoder | Time per map | File per map | Against the source |
| --- | --- | --- | --- | --- |
| Colour or data, ETC1S (`ktx2-download`) | WebAssembly | 2 to 8 s | 0.34 to 0.72 MiB | 28.4 to 35.5 dB |
| | toktx, 1 thread | 2 to 6 s | 0.27 to 0.64 MiB | 28.0 to 35.0 dB |
| | toktx, 2 threads | 2 to 4 s | 0.27 to 0.64 MiB | 28.0 to 35.0 dB |
| | toktx, 8 threads | 2 to 4 s | 0.27 to 0.64 MiB | 28.0 to 35.0 dB |
| Colour, UASTC (`ktx2-hero`) | WebAssembly | 7 to 8 s | 5.2 to 5.3 MiB | 40.8 to 46.2 dB |
| | toktx, 1 thread | 29 to 37 s | 3.8 to 4.8 MiB | 37.6 to 39.5 dB |
| | toktx, 2 threads | 14 to 18 s | 3.8 to 4.8 MiB | 37.6 to 39.5 dB |
| | toktx, 8 threads | 10 to 13 s | 3.8 to 4.8 MiB | 37.6 to 39.5 dB |
| Normal, UASTC, at 2048 px | WebAssembly | 7 to 8 s | 5.1 to 5.2 MiB | 2.2 to 3.1 degrees off |
| | toktx, 2 threads | 17 to 20 s | 4.4 to 4.5 MiB | 2.6 to 3.5 degrees off |
| | toktx, 8 threads | 12 to 13 s | 4.4 to 4.5 MiB | 2.6 to 3.5 degrees off |

The machine was shared with other jobs, so read the times as rough. For ETC1S the two match within half a decibel, toktx writes files 8 to 21 percent smaller, and with 8 threads it takes about half the time. For UASTC toktx runs rate-distortion optimisation and Zstandard level 18, so its file is 9 to 27 percent smaller and a few decibels further from the source, and it takes four to five times as long on one thread. The WebAssembly encoder skips that optimisation and keeps more detail. Either is fine for a scene: pick toktx in a checkout for the smallest download, and the WebAssembly addon everywhere else.

A normal map is written at most `maxNormalTextureSize` (1024 px by default) on the long edge, which cuts a 2048 px normal map's file and GPU memory to a quarter. toktx resizes the source first. The WebAssembly encoder has no resampler, so it encodes the map at its own size and drops the largest mip levels, which keeps the same filtered, renormalised levels below. `KHR_texture_basisu` needs both edges of the top level to be a multiple of 4, so when no such level fits under the cap the encoder keeps the smallest one that does: a 1000 px map capped at 256 stays at 500 px, because its 250 px level is not a multiple of 4. `textureMemory.estimatedGpuBytes` counts the size that was written, so check it, or export a map whose edge is a power of 2.

## OBJ, STL and PLY

`exportObj(parts, { mtlFilename, unit, up })` returns `{ obj, mtl }` as text. `exportStl(parts, { unit, up })` returns a binary STL `ArrayBuffer`. `exportPly(parts, { unit, up })` returns a binary little-endian PLY `ArrayBuffer`.

All three take the same `parts` as `exportGlb`. They apply each part matrix, so every vertex is in world space. The same input gives the same bytes. They live in the `@codepawlhq/crucible/addons/export-mesh` addon.

```js
import { exportObj, exportPly, exportStl } from '@codepawlhq/crucible/addons/export-mesh';

const { obj, mtl } = exportObj(parts);
const stl = exportStl(parts, { unit: 'mm', up: 'z' }); // a slicer reads millimeters with Z up
const ply = exportPly(parts);
```

| Format | Written | Not written |
| --- | --- | --- |
| OBJ | One `o` object per part, positions, UVs and normals when present, faces as triangles | Textures, lights, cameras, animation, skins, morph weights |
| MTL | One material per distinct base color, emission, roughness and metallic: `Kd`, `Ke` (when emission is positive), `Pr`, `Pm`, and `d` (opacity) for mask, blend and add materials | Texture maps, alpha cutoff, layers, patterns |
| STL | Triangles with face normals, 80 byte header, no color | Everything but shape |
| PLY | One vertex list with float32 positions, normals and vertex colors (`red green blue`, 0 to 255) when every part has them, triangle faces | UVs, materials |

- Save the OBJ and MTL side by side. The OBJ names the MTL by `mtlFilename` (default `model.mtl`, a plain file name ending in `.mtl`).
- `unit` is `'m'` (default), `'cm'`, `'mm'`, `'in'` or `'ft'` and scales the positions.
- `up` is `'y'` (default) or `'z'`. `'z'` turns the model a quarter turn about X, so a slicer that expects Z up sees it upright.
- Any other `unit` or `up` throws an error that lists the allowed values.
- A mirrored part has its winding swapped so faces still point outward. A skinned part exports its bind shape.
- Export stops past `MAX_MESH_EXPORT_TRIANGLES` (1,000,000) and names the field it rejected.
- MTL colors are the linear base colors of the parts.

### OBJ, STL and PLY from `scene_export_glb`

`format: 'stl'` (or `'obj'`, `'ply'`) writes the current scene as that file in the jobs folder:

```json
{ "sessionId": "...", "format": "stl", "unit": "mm", "up": "z" }
```

The result has the same `path`, `filename`, `mimeType`, `bytes`, `sha256` and `keptExports` as a GLB, plus `triangles`, `parts`, `unit` and `up`. Leave `format` out and the call writes a GLB.

- With no `unit`, the file uses the recipe's `output.units` (metres when it has none). `unitFrom` says where the unit came from: `request`, `recipe` or `default`. Pass `unit: 'm'` if something downstream expects metres.
- `unit` and `up` apply to OBJ, STL and PLY. With a GLB the call fails and says to pass a mesh `format` or drop them.
- `nodes` lists up to 256 node IDs. Only those nodes and the nodes below them are written. It works for mesh formats on a recipe scene only. A GLB always holds the whole scene.
- `motionTime` seeks the motion and writes that pose, as for a GLB. `clip` and `maxTextureSize` fail with a mesh format.
- Hidden parts are left out and `omitted` lists them, such as `"2 hidden parts"`. A hidden node named in `nodes` fails and says to show it.
- OBJ saves the `.obj` only, with no material library lines.
- Skinned and morphed parts are written in the rest shape, and `omitted` says so.
- Past 1,000,000 triangles or 32 MiB the call fails and says to pass `nodes` or simplify the scene.

## Reading OBJ, STL and PLY files

`parseObj(textOrBytes, options)`, `parseStl(bytes, options)` and `parsePly(bytes, options)` read a mesh file into `parts` for `exportGlb`, so a scan becomes a GLB. They live in the `@codepawlhq/crucible/addons/import-mesh` addon.

`options` are `{ unit, up, name }`. `unit` and `up` are the writers' options applied in reverse, so a file in millimeters with Z up reads back as meters with Y up.

```js
import { parseStl } from '@codepawlhq/crucible/addons/import-mesh';
import { exportGlb } from '@codepawlhq/crucible';

const glb = exportGlb(parseStl(stlBytes, { unit: 'mm', up: 'z' }));
```

Drop an `.obj`, `.stl` or `.ply` file into the `--assets` folder and `scene_asset_catalog` lists it as a GLB asset (in meters, Y up) that `scene_create_asset` opens.

| Format | Read | Not read |
| --- | --- | --- |
| OBJ | Positions, `vt`, `vn`, `v x y z r g b` colors, one part per `o` or `g` name, faces of any size fanned into triangles, negative indices, line continuations | `mtllib` and `usemtl` (every part gets a neutral gray), textures, lines, points, smoothing groups |
| STL | ASCII and binary. Flat face normals come from the winding. | Colors, stored normals |
| PLY | ASCII, little and big endian binary, `x y z`, `nx ny nz`, `red green blue`, face lists of any size | UVs, edges, any element other than vertex and face |

- A file without normals gets smooth area-weighted ones.
- A `RangeError` covers over 1,000,000 vertices or triangles and a face over 65,536 vertices.
- A PLY with no `element face` also throws a `RangeError`.
- A syntax error is a `SyntaxError` that names the line and what to pass.
- The catalog skips a mesh file it cannot read and lists it under `skipped` with the error as its reason. Naming such a file directly still throws.

## Material variants

A GLB can carry named looks, such as "night" and "day", that swap the material of chosen parts. A viewer that reads `KHR_materials_variants` lets the person pick one; every other viewer draws each part's own material. Pass `variants` to `exportGlb` in the library. The `scene_export_glb` tool does not take it, and `scene_capabilities` does not list it.

```js
import { exportGlb } from 'crucible';

const glb = exportGlb(parts, {
  variants: [
    { name: 'night', materials: { Body: { color: [0, 0, 1], metallic: 1, roughness: 0.25 }, Lid: { color: [0, 0, 1], metallic: 1, roughness: 0.25 } } },
    { name: 'day', materials: { Body: 'Lid' } },
  ],
});
```

Each key is a part name. Each value is a material record or the name of another part, which reuses that part's material. A part a variant leaves out keeps its own material in that look. Parts that share a mesh and get different variants are written as separate meshes. Material slots take one record for every slot of the part. LOD levels keep their own materials.

At most 16 variants. The call throws, naming what to pass, for a duplicate or empty name, a part that does not exist, a material the exporter cannot write, or a texture on a part with no uvs. Without `variants` the bytes are the same as before. The file lists the extension in `extensionsUsed` and passes the Khronos validator. The importer reads such a file and draws each part's own material; it does not expose the variants yet, and it names `KHR_materials_variants` in its warnings.

## Limits

- Node `visible` and `opacity`, material, morph, camera, light, sky and effects tracks are not written.
- Area light portals, sky and fog are not written. Area lights become spots.
- An imported clip cannot be combined with IK or node overrides in the MCP tool.
- `exportGlb` takes `options.camera` and `options.lights`. `options.clips` is the only motion it writes. Bake IK into rotation tracks first.
- It stores opaque metallic roughness materials without renderer tags, procedural weathering, custom shaders, the sky or postprocessing. `unlit` materials also export as metallic roughness.
- It does not promise identical rendered pixels across tools.
- A glTF mesh with several primitives comes back as one object per part, so object counts can grow.
- The writer refuses NaN or Infinity where bounds are computed. It also refuses a length that is not a multiple of the component count.

## Render verification

`node scripts/smoke-glb-fidelity.mjs 960 540` compares source parts and imported GLB parts in native Chrome. The fixture covers the film head, a cube with RGB multipliers and UVs outside `[0,1]`, and independent HDR emission. At 960 by 540 and 540 by 960, all three source and imported images matched exactly with zero WebGL errors.
