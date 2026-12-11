# Editable static GLB export

`exportGlb(parts)` returns a self-contained GLB `ArrayBuffer` for the current static scene.
`downloadGlb(parts)` saves that same snapshot through the browser.
The exporter stores each part matrix as a root node transform.
It preserves shared geometry accessors and shared meshes when materials match.
Available from version `0.4.0`.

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
| `geometry.normals` | `NORMAL`, Float32 `VEC3` | One finite unit vector per vertex, with length tolerance `0.001`. |
| `geometry.indices` | Unsigned integer `SCALAR` | Nonempty `Uint32Array` of triangles with valid vertex indices. |
| `geometry.colors` | `COLOR_0`, Float32 `VEC3` | Optional opaque linear RGB multipliers within `[0,1]`. |
| `geometry.uvs` | `TEXCOORD_0`, Float32 `VEC2` | Optional finite coordinates, including values outside `[0,1]`. |
| `geometry.morphTargets` | Relative `POSITION` and `NORMAL` accessors | One to 256 targets with matching Float32 channel counts. |
| `part.morph.weights` | Independent `node.weights` | Current finite signed Float32 weights. |

Every vertex channel must match the position count.
Typed arrays can reference a subsection of a larger buffer.
The exporter stores only that subsection and preserves its Float32 values.
Colors multiply the base material color in linear space, following the [glTF geometry specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#meshes).
UV coordinates remain editable even though this exporter rejects textures.

## Materials and emission

`material.color` contains three linear RGB components within `[0,1]`.
`material.emissiveColor` takes three finite components of 0 or more. A channel above 1 is divided out and its factor goes into the emissive strength, so `emissiveColor [2, 1, 0.5]` with `emission 2` writes factor `[1, 0.5, 0.25]` and strength 4.
`metallic` and `roughness` must each lie within `[0,1]`.
`emission` defaults to zero and must be finite, nonnegative, and representable as Float32.
An omitted `emissiveColor` uses `material.color`.

Positive emission keeps the emissive RGB factor separate from its scalar intensity.
A positive intensity other than one uses [KHR_materials_emissive_strength](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_emissive_strength).
The file requires that extension so unsupported viewers cannot silently reinterpret its radiance.
An intensity of one uses the core emissive factor without an extension.
Zero emission writes a black emissive factor without an extension.
The snapshot does not preserve a dormant emissive color when its intensity is zero.

The exporter validates every part before constructing accessors or allocating the GLB binary.
Malformed channels, factors, matrices, morph pairs, and indices throw errors instead of undergoing conversion or clamping.

Matrices must contain 16 finite Float32-representable values and have an affine last row.
Their Float32 linear columns must have nonzero lengths and represent rotation with independent scales.
Shear fails when normalized column dot products exceed `8 * 2 ** -23`, allowing Float32 rotation rounding.
Zero scales and scales that collapse to Float32 zero fail before allocation.
Negative scales remain valid.

## Design choice

| Design | Editing and fidelity | Cost |
| --- | --- | --- |
| Vertex accessors and standard material factors | Preserves RGB, UV, morph channels, and active emission independently. | Stores the authored channels once per shared geometry. |
| Bake appearance into textures | Requires a texture bake and obscures authored vertex colors and material factors. | Requires texture support, UV baking, and image storage. |

The exporter uses accessors because its callers already supply editable vertex data.
A texture bake introduces a separate asset pipeline and cannot preserve the same source channels.

## Textures

`material.map`, `normalMap`, `metallicRoughnessMap`, `occlusionMap` and `emissiveMap` are renderer texture descriptors: `{ image, wrapS, wrapT, minFilter, magFilter, flipY }`. The sampler fields must be glTF enums (wrap 10497, 33071 or 33648; magFilter 9728 or 9729; minFilter 9728, 9729 or 9984 to 9987) and `boxMapAxis` must be 0, 1 or 2, or the export throws.
Each distinct image is written once, and samplers and textures are shared between channels.
An image that `loadGltf` or `parseGltf` decoded from a JPEG, PNG or WebP file, and that was not scaled to fit `maxTexturePixels`, is written with its source bytes and MIME type, so an imported asset exports at about the size it came in at (a WebP image goes out through `EXT_texture_webp`, marked required).
Every other image (a pattern bake, a copy, an `{ width, height, data }` image, a texture with `flipY: true`, a scaled one) is written as an embedded PNG, as RGB when it has no transparent texel.
A KTX2 image still has to be transcoded to RGBA8 to export.
`maxTextureSize` applies to both.
`normalScale[0]` and `occlusionStrength` are written with their textures.
`image` is `{ width, height, data }` with RGBA8 data, or a browser image, bitmap or canvas, which is read back through a canvas.
Rows are reversed for `flipY: true`.
A PNG the export writes itself is stored without compression so the export stays synchronous: a 2048 px RGBA map is about 16 MB.

Geometry with textures needs `uvs`.
Without them the export fails and names `uv_unwrap` (a mesh stack node) or `geometry.uvs`.
A recipe `box`, `cylinder` or `cone` gets UVs when a material with an image map is on it, so it exports with `TEXCOORD_0`; see [Which geometries have UVs](agent-scene.md#which-geometries-have-uvs).
An image larger than `maxTextureSize` (default 2048, up to 16384) fails with that option's name, before its pixels are read.

### Pattern materials

A recipe `pattern` is box projected in the shader, and glTF has no box projection.
The export writes the same projection as `TEXCOORD_0`: each triangle takes the object axis its normal is closest to, using the pattern's `size` and `axis` and the part's scale, and vertices are split only where neighbouring triangles choose different axes.
The baked textures go out as the three channels above.
This keeps the picture closest and needs no authoring step, so it was chosen over requiring `uv_unwrap`.
It replaces any `uvs` the geometry has, because the renderer ignores those for a pattern too.
Differences: the shader blends the three projections across an edge and the export switches at the edge, and the importer computes tangents for the normal map from these UVs.

## Skeletons and clips

A skinned part (`part.skin` with `joints`, `inverseBindMatrices` and `jointWorldMatrices`) needs joint nodes.
Pass `options.nodes`, the `nodes` of the parsed asset, to keep the asset's hierarchy and mesh nodes.

A part whose world transform has shear (axes not at right angles, such as a rotated child under a parent with non-uniform scale and its own rotation) fails with the part's name; glTF nodes cannot hold shear. `options.nodePaths` (part name to a label such as `parent > child`) adds the parent chain to that error, and `scene_export_glb` fills it in.
Without it the exporter derives one node per joint from the current joint world matrices.
Weights are normalised to sum to one, the skin's `bindMatrix` is folded into the inverse bind matrices, and a skinned mesh sits at the origin.

`options.clips` takes clips in `createAnimationClip` form (`clipFromGltfAnimation` converts an imported one) whose track targets are node names.
Translation, rotation and scale tracks are written as LINEAR, STEP or CUBICSPLINE.
SMOOTH becomes CUBICSPLINE with zero tangents, which equals its scalar easing and approximates rotation slerp.
A track with eased keyframes (`easing`) is written as LINEAR with 32 samples per segment, because glTF has no easing.
A track on another property, or on a node that is not exported, fails with the fix.

```js
import { exportGlb } from 'crucible';
import { parseGltf } from 'crucible/addons/gltf';
import { clipFromGltfAnimation } from 'crucible/addons/skeleton-pose';

const asset = await parseGltf(bytes);
const clips = asset.animations.map(clipFromGltfAnimation);
const glb = exportGlb(asset.parts, { nodes: asset.nodes, clips });
```

### Morph weight clips

A track `{ target: 'Face', property: 'weights', keyframes: [{ time, value: [w0, w1] }] }` writes a `weights` channel with one SCALAR output per target and keyframe.
Every keyframe needs the same nonzero count of finite weights, and the target is the node that carries the morph mesh.
`clipFromGltfAnimation` skips weight tracks because the mixer samples fixed-size properties.
`weightTracksFromGltfAnimation(animation)` in `src/export-skeleton.js` reads them from an imported animation, for linear and step keys; cubic weight keys fail.

## MCP tool

`scene_export_glb` exports the active MCP scene, recipe or imported asset, with `--jobs` configured.
The file goes to `<jobs>/exports/<uuid>.glb` (`.obj`, `.stl` or `.ply` with a mesh `format`); the call takes no path. Pass `fileName` (a bare name such as `hero`, or `hero.glb`; letters, digits, `-`, `_` and `.`, at most 64 characters with the extension, no separator, `..`, leading or trailing dot, and not a Windows device name such as `con` or `nul`) to get a stable name for a round trip: the file is `<jobs>/exports/hero.glb` (the extension is always lower case), the same name overwrites it, and the result adds `overwrote: true` or `false`. A name that differs from an earlier export only in letter case is refused, so reuse the exact earlier name. Any model file in the exports folder counts toward the newest eight, including one placed there by hand, and the oldest is removed first. A GLB result has the path, `bytes`, `sha256`, `parts`, `clips` and `omitted`. A mesh result has no `clips`, and its `omitted` lists only hidden and rest-shape parts, none of the lights, camera and motion entries below.
`omitted` lists each authored thing the file does not carry, such as `"motion tracks (2: camera 1, material 1)"` and `"area lights approximated as spot lights (1)"`; whatever the file does carry is not listed. `scene_capabilities` topic `export` says what the GLB writes and drops.
The newest eight files stay, counting the ones an earlier server run left in the folder, the GLB is at most 32 MiB, and `maxTextureSize` goes up to 4096.
Without `clip` it writes the current pose: pattern and imported textures, skins, morph weights and IK as posed.
It also writes the recipe camera as a glTF perspective camera at its current pose, and the point and spot lights and the sun with `KHR_lights_punctual`, the reverse of what the importer reads (`scene_asset_catalog` and the loader give the same positions, colors, intensities, cone angles and penumbra back). The sun is one directional light on its own node, pointing away from `lightDirection`, with `keyColor` times `keyIntensity` split into a 0 to 1 color and an intensity, and `sunAngularRadius` in its extras when the scene sets one. A recipe scene always has a sun, so its GLB carries one directional light unless the key light is off (`keyIntensity` 0). Custom node `properties` are written to `extras.properties` of the node.

The sun is written with `clip` too, by the same rule (no light at `keyIntensity` 0).

### Area lights

The extension has no area light, so each emitting area light becomes one spot light, named `area light <n>`, at the light's position and shining along its `direction`. A file lit this way looks lit in other viewers. The spot carries `extras.areaLight` with `width`, `height`, `shape` (`"rect"`) and the `up` hint when the recipe sets one, and Crucible's loader turns such a spot back into an area light with the same position, direction, size and power. A portal emits nothing, so it is not written and `omitted` lists it as `area light portals (n)`.

The spot has the same total power as the area light. The area light emits a Lambert pattern, `intensity * cos(angle)` on the front hemisphere, so its flux is `pi * intensity`. A spot of `S` candela with a flat cone of half-angle `a` sends out `2 * pi * (1 - cos(a)) * S`. The exported cone is the whole front hemisphere (`a` = 90 degrees, the widest glTF allows) with a hard edge, so `S = pi * intensity / (2 * pi * (1 - cos(90 degrees))) = intensity / 2`. The color is kept. The match is in total power only: the spot is flat across its cone where the panel fades with the cosine, so head on it is half as bright as the panel and toward the edge it is brighter. Width and height are not part of a spot, so the soft shadow of a large panel is not either. Loading the file back uses `intensity = S * 2 * (1 - cos(a))`.
Node `translation`, `rotation` and `scale` tracks, with the bone tracks of a rig, become one clip named `motion`, sampled at 30 frames a second like the bone clip. Every part the motion moves gets its world translation, rotation and scale as keys (a part under a moved group moves with it, and an eased or smooth track becomes linear keys), so the clip re-imports with the same duration and, within `1e-5`, the same values the scene shows at each key time. A clip has at most 901 keys (the 30 s a motion can last) and at most 128 moving parts; past that the call fails and says to shorten `motion.duration` or pass `motionTime`.
`motionTime` seeks authored motion first, leaves the preview there, like `scene_look`, and exports that one pose without the node clip, which the result then lists in `omitted`.
With `clip` (imported assets, an index or the clip name from `scene_asset_catalog` or `scene_inspect`; an unknown name lists the valid ones) it writes that source clip, translation, rotation, scale and weights, on the source skeleton, so the scene must carry no animation, node overrides or motion.
`node scripts/smoke-glb-export.mjs cpu` runs a patterned recipe, the robot with IK and its Walking clip through the real server and leaves the files in `artifacts/`.

## OBJ, STL and PLY

`exportObj(parts, { mtlFilename, unit, up })` returns `{ obj, mtl }` as text, `exportStl(parts, { unit, up })` returns a binary STL `ArrayBuffer`, and `exportPly(parts, { unit, up })` returns a binary little-endian PLY `ArrayBuffer`.
All three take the same `parts` as `exportGlb`, apply each part matrix so every vertex is in world space, and write the same bytes for the same input.
Save the OBJ and MTL side by side; the OBJ names the MTL by `mtlFilename` (default `model.mtl`, a plain file name ending in `.mtl`).

They live in the `@codepawlhq/crucible/addons/export-mesh` addon, so the core bundle does not grow.

```js
import { exportObj, exportPly, exportStl } from '@codepawlhq/crucible/addons/export-mesh';

const { obj, mtl } = exportObj(parts);
const stl = exportStl(parts, { unit: 'mm', up: 'z' }); // a slicer reads millimeters with Z up
const ply = exportPly(parts);
```

| Format | Written | Not written |
| --- | --- | --- |
| OBJ | One `o` object per part, positions, UVs and normals when the geometry has them, faces as triangles | Textures, lights, cameras, animation, skins, morph weights |
| MTL | One material per distinct base color, emission, roughness and metallic: `Kd`, `Ke` (when emission is positive), `Pr`, `Pm`, and `d` (opacity) for mask, blend and add materials | Texture maps, alpha cutoff, layers, patterns |
| STL | Triangles with face normals, 80 byte header, no color | Everything but shape |
| PLY | One vertex list with float32 positions, normals and vertex colors (`red green blue`, 0 to 255) when every part has them, triangle faces | UVs, materials, everything but shape and vertex data |

By default Y stays up and units stay in meters, which is how Crucible authors a scene.
`unit` is `'m'` (default), `'cm'`, `'mm'`, `'in'` or `'ft'` and scales the positions, so a 1 m cube exported with `unit: 'mm'` is 1000 wide.
`up` is `'y'` (default) or `'z'`; `'z'` turns the model a quarter turn about X, which keeps faces pointing outward, so a slicer that expects Z up sees the part upright.
Any other `unit` or `up` throws an error that lists the allowed values.
A mirrored part (negative scale) has its winding swapped so faces still point outward.
A skinned part exports its bind shape.
Export stops with an error past `MAX_MESH_EXPORT_TRIANGLES` (1,000,000), and names the field it rejected: positions, indices, `part.matrix`, and for OBJ also `geometry.uvs`, `geometry.normals` and the `material` fields.
Colors in the MTL are the linear base colors of the parts.
Blender 5.2 imports both files with the same triangle count (`File > Import > Wavefront (.obj)` and `STL (.stl)`).
These functions are library calls; `scene_export_glb` calls them for you, as the next section says.

### OBJ, STL and PLY from `scene_export_glb` {since 0.28.0}

`format: 'stl'` (or `'obj'`, `'ply'`) writes the current scene as that file in the jobs folder, in the unit and up axis a slicer or another tool expects:

```json
{ "sessionId": "...", "format": "stl", "unit": "mm", "up": "z" }
```

The result has the same `path`, `filename`, `mimeType`, `bytes`, `sha256` and `keptExports` as a GLB, with the extension of the format, plus `triangles`, `parts`, `unit` and `up`.
The media types are `model/obj`, `model/stl`, `model/3mf` and `application/octet-stream` for PLY.
Leave `format` out and the call writes the same GLB as before.

- With no `unit`, the file is written in the recipe's `output.units` (metres when the recipe has none), so a recipe set to millimetres gives a file a slicer reads at the right size. The result says which unit it wrote in `unit` and where it came from in `unitFrom`: `request`, `recipe` or `default`. Before this, the file was always in metres, so pass `unit: 'm'` if something downstream expects that. Check the file with `crucible check-print` ([cli-agent.md](cli-agent.md#check-a-mesh-file-before-you-print-it-crucible-check-print)).
- `unit` (`m` by default, `cm`, `mm`, `in`, `ft`) and `up` (`y` by default, or `z`) apply to OBJ, STL and PLY. With a GLB the call fails and says to pass a mesh `format` or drop them.
- `format: '3mf'` writes a 3MF file, the file most slicers prefer, because it carries its unit and a part never arrives 1000 times too small. It is always in millimetres with Z up, so passing `unit` or `up` with it fails and says so. Each exported part is one named object. `nodes`, `motionTime` and the hidden-part rules work as for the other mesh formats.
- `nodes` lists up to 256 node IDs. Only those nodes and the nodes below them are written. It is for the mesh formats only; a GLB always holds the whole scene.
- `motionTime` seeks the motion and writes that pose, as it does for a GLB. `clip` and `maxTextureSize` belong to the GLB and fail with a mesh format.
- Hidden parts (a hidden node or a hidden parent, at the pose written) are left out. A hidden node named in `nodes` fails and says to show it. `omitted` lists what was left out, such as `"2 hidden parts"`.
- An OBJ call saves the `.obj` only, with no material library lines. Skinned and morphed parts are written in the rest shape, and `omitted` says so.
- `nodes` needs a recipe scene; an imported asset scene exports whole.
- Past 1,000,000 triangles or 32 MiB the call fails and says to pass `nodes` or simplify the scene.
- The kept-file limit of eight counts every format together.

## Limits

Node `visible` and `opacity`, material, morph, camera, light, sky and effects tracks are not written, nor are area light portals, sky and fog (area lights are written as spots, see above), and an imported clip cannot be combined with IK or node overrides in the MCP tool.
A glTF mesh with several primitives comes back as one Blender object per part, so Blender counts more objects than the original, with the same bones, actions and materials.
The library `exportGlb` takes `options.camera` and `options.lights` the same way; `options.clips` is the only motion it writes. Material tracks and IK are not exported by `exportGlb`; bake IK into rotation tracks first.
It stores opaque metallic roughness materials without renderer tags, procedural weathering, custom shaders, the sky, area lights (the MCP tool adds them as spots), or postprocessing.
It does not promise identical rendered pixels across tools.
Materials tagged `unlit` still export through this documented metallic roughness snapshot contract.
The writer refuses accessor data that would make an invalid file: NaN or Infinity where bounds are computed (positions, normals, colours, morph targets) and a length that is not a multiple of the component count. An empty accessor is written without `min` and `max`.

The [Blender glTF workflow](https://docs.blender.org/manual/en/5.3/addons/scene_gltf2.html) supports vertex colors, UV coordinates, shape keys, and emissive strength.
These editable fields remain available to compatible tools after import.

## Render verification

`node scripts/smoke-glb-fidelity.mjs 960 540` compares source parts and imported GLB parts through the built modules in native Chrome.
The fixture covers the film head, a cube with RGB multipliers and UVs outside `[0,1]`, and independent HDR emission.
At 960 by 540 and 540 by 960, all three source and imported images matched exactly on the RTX 3060.
Every draw reported zero WebGL errors.

The original exporter lost vertex channels and produced maximum channel differences of 31, 194 and 185 in those respective fixtures.
Each draw uses one renderer, which is disposed before the next draw.
These measurements establish fidelity for the fixtures, not identical rendering across tools or recognizable character quality.

## 3MF

`export3mf(parts)` returns a 3MF package as a `Uint8Array`: a zip file with no compression, the same bytes for the same parts, holding `[Content_Types].xml`, `_rels/.rels` and `3D/3dmodel.model`.
The model has `unit="millimeter"`, one object per part with its name (XML characters escaped, at most 64 characters, `part_<n>` when empty), every vertex in world space, and triangles with outward winding.
The scene's Y up is turned a quarter turn to Z up, and sizes are millimetres whatever the scene unit, so it takes no `unit` or `up`.
Parts keep their place in the scene; they are not moved onto a print bed, so move them in the slicer. An open mesh is written as it is, with no repair. A triangle that repeats a vertex is dropped, as the 3MF core specification forbids it, and a part left with no triangle is refused.
The parts carry no colors, materials or textures. A scene past 1,000,000 triangles is refused, as for STL. One part at that limit (999,698 triangles) writes in about 3 seconds to a 78 MB file.
It lives in its own addon so the other writers do not grow:

```js
import { export3mf } from '@codepawlhq/crucible/addons/export-3mf';

const bytes = export3mf(parts); // save as part.3mf
```

Reading 3MF is not supported: `crucible convert` refuses a `.3mf` input and says so.

## Reading OBJ, STL and PLY files

`parseObj(textOrBytes, options)`, `parseStl(bytes, options)` and `parsePly(bytes, options)` read a mesh file into the `parts` that `exportGlb` takes, so a scan or a mesh from an AI tool becomes a GLB.
They live in the `@codepawlhq/crucible/addons/import-mesh` addon. `options` are `{ unit, up, name }`: `unit` and `up` are the ones the writers take, applied in reverse, so a file in millimeters with Z up reads back as meters with Y up.

```js
import { parseStl } from '@codepawlhq/crucible/addons/import-mesh';
import { exportGlb } from '@codepawlhq/crucible';

const glb = exportGlb(parseStl(stlBytes, { unit: 'mm', up: 'z' }));
```

Drop an `.obj`, `.stl` or `.ply` file into the `--assets` folder and `scene_asset_catalog` lists it as a GLB asset (in meters, Y up) that `scene_create_asset` opens.

| Format | Read | Not read |
| --- | --- | --- |
| OBJ | Positions, `vt`, `vn`, `v x y z r g b` colors, one part per `o` or `g` name, faces of any size fanned into triangles, negative indices, line continuations | `mtllib` and `usemtl` (every part gets a neutral gray), textures, lines, points, smoothing groups |
| STL | ASCII and binary, flat face normals computed from the winding (stored normals are ignored) | Colors |
| PLY | ASCII, little and big endian binary, `x y z`, `nx ny nz`, `red green blue`, face lists of any size | UVs, edges, any element other than vertex and face |

A file without normals gets smooth area-weighted ones. A file past 1,000,000 vertices or triangles, a face or list of more than 65,536 vertices, or a PLY with no `element face` (a point cloud or a splat), throws a `RangeError`. A syntax error is a `SyntaxError` that names the line (or the element row of a binary file) and what to pass. A PLY whose header promises more rows than the file holds fails before any row is read. An STL may carry bytes after its last triangle.

The catalog does not stop on a mesh file it cannot read: an empty, truncated, malformed or over-limit file is skipped and listed under `skipped` with the error as its reason (for example `broken.obj: OBJ line 4: vertex index "9" is outside ...`), so one broken scan never hides the other files. Naming such a file directly still throws that error.
