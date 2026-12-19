# Material maps

`CrucibleRenderer` supports five texture channels on standard metallic/roughness materials.
Each channel uses an image descriptor. All channels sample `geometry.uvs`, which holds two finite values per vertex.

![A sphere with a two-color base map and a bump normal map, lit from the side](https://crucible.codepawl.com/docs-media/material-maps-bumps.webp)

The sphere uses `map` for the blue and gold squares and `normalMap` for the raised bumps in the gold ones.

```js
const colorTexture = { image: colorImage, colorSpace: 'srgb' };
const surfaceTexture = { image: packedImage, colorSpace: 'linear' };
const material = {
  color: [1, 1, 1],
  metallic: 0.8,
  roughness: 0.6,
  emission: 1,
  emissiveColor: [0.1, 0.2, 0.3],
  map: colorTexture,
  normalMap: { image: normalImage, colorSpace: 'linear' },
  normalScale: [1, 1],
  metallicRoughnessMap: surfaceTexture,
  occlusionMap: surfaceTexture,
  occlusionStrength: 0.7,
  emissiveMap: { image: emissionImage, colorSpace: 'srgb' },
};
```

The packed image can hold occlusion in R, roughness in G and metallic in B.
The channel rules follow the [glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#materials).

| Field | Input | Effect |
| --- | --- | --- |
| `map` | sRGB by default, or explicit linear RGB | Multiplies the linear base color and vertex tint. |
| `normalMap` | Explicit linear RGB | Decodes tangent-space XYZ from `[0, 1]` to `[-1, 1]`. |
| `metallicRoughnessMap` | Explicit linear RGB | Multiplies roughness by G and metallic by B. |
| `occlusionMap` | Explicit linear RGB | Uses R to attenuate indirect lighting. |
| `emissiveMap` | sRGB | Multiplies linear `emissiveColor * emission`. |

- Color maps decode from sRGB storage before shading. Data maps use linear storage.
- Occlusion uses `mix(1, R, occlusionStrength)`. It does not attenuate direct lights or emission.
- Roughness keeps the renderer's minimum of `0.075` and derivative-based specular filtering.
- `normalScale` holds two finite floats for X and Y. A negative value inverts that tangent axis.

## Vertex colors

On WebGL2 and WebGPU, `geometry.colors` supplies three linear RGB values per vertex. The interpolated tint multiplies the material's base color and its color map. For example, a tint of `[1, 0.5, 0.5]` keeps red and halves green and blue. A level of detail without colors keeps the original base color.

## Tangents and normal maps

A geometry with `tangents`, a `Float32Array` of four values per vertex (x, y, z, handedness 1 or -1), shades its normal map with them. The bitangent is `cross(normal, tangent) * handedness`, as in glTF. A `tangents` array that does not match the vertex count is refused.

| Case | Result |
| --- | --- |
| The glTF file has `TANGENT` | The loader reads it into `geometry.tangents`. |
| The glTF file has none | The loader generates tangents from the UVs the map samples (MikkTSpace on a mesh split at UV seams). |
| A `TANGENT` that is not four finite values per vertex, or a rotated or mirrored `KHR_texture_transform` that no longer fits it | Generated tangents replace it, with a note in `warnings`. |
| A Draco `TANGENT` | It is regenerated. |
| A primitive without the UVs the map samples | It carries no tangents. |
| No `tangents` (recipe meshes, box-mapped materials, a primitive without UVs) | The renderer derives a tangent basis from position and UV screen derivatives. Degenerate UVs keep the geometric normal. |

Derivative tangents differ from authored ones on curved meshes, so a map baked in MikkTSpace wants `tangents`.

A normal map can hold detail finer than a pixel, such as a one-texel bevel. The renderer averages that out, so it does not light one pixel per light along a silhouette. `specularAntiAliasing: 0` switches this off together with the roughness widening. A material without a normal map has the same shader as before.

A map that was precompressed or changed with `updateTexture` has no baked normal spread and keeps the plain behavior.

## Tiled detail normals and micro-roughness

A standard material with UVs can layer a tiled tangent-space normal map (`detailNormalMap`, linear) over `normalMap`. Close-ups stay crisp without bigger atlases:

```js
import '@codepawlhq/crucible/addons/detail-normal-shader';

const material = {
  color: [0.75, 0.75, 0.78],
  metallic: 0.9,
  roughness: 0.35,
  normalMap: { image: baseNormalImage, colorSpace: 'linear' },
  detailNormalMap: { image: grainNormalImage, colorSpace: 'linear' },
  detailNormalScale: [1, 1],
  detailUvScale: 8,
  detailRoughnessStrength: 0.45,
};
```

| Field | Default | Meaning |
| --- | --- | --- |
| `detailNormalMap` | none | Linear tangent-space normal descriptor. |
| `detailNormalScale` | `[1, 1]` | Finite `[scaleX, scaleY]` pair, or one number for both. |
| `detailUvScale` | `1` | Tiling multiplier in `(0, 1024]`, a number or `[u, v]`. |
| `detailRoughnessStrength` | `0` | Roughness modulation in `[0, 1]`. `0` leaves roughness unchanged. |

- With a `normalMap`, the detail map is reoriented onto the primary normal. Without one, it perturbs the geometric normal.
- `detailNormalScale`, `detailUvScale` and `detailRoughnessStrength` need `detailNormalMap`.
- Procedural tags, `unlit` and `boxMapScale` reject it.

## Baking a detailed mesh into the material {since 0.28.0}

A recipe material with `bakeFrom` writes the detail of another geometry into the UV space of the meshes that use it, so a low mesh (a `retopo` result, or a flat copy) keeps the sculpted look in every renderer and in the GLB export:

```js
{ id: 'rock', bakeFrom: { geometry: 'rock-high', maps: ['normal', 'ao'], resolution: 1024 } }
```

| Field | Default | Meaning |
| --- | --- | --- |
| `geometry` | required unless `source` is `true` | Id of the detailed geometry in the recipe (or an imported part ID such as `mesh-0` in an asset scene). Both meshes are read in their own object space, so a low copy of the high mesh lines up with it. |
| `source` | omitted | Set `true` on an edited imported part (`crucible.asset` `materialOverrides` / `set-material`) to bake from that part's own unedited source mesh and texture. |
| `maps` | `['normal']` | Any of `normal`, `ao`, `curvature`, `color`. `normal`, `ao` and `color` become the material `normalMap`, `occlusionMap` and sRGB `map` (carried from the high mesh's colour texture onto the low mesh's new UVs). `curvature` is baked and reported as `curvatureMap` on the built material; no shader reads it yet. |
| `resolution` | `1024` | Texture side in pixels, a whole number from 8 to 2048. |
| `cage` | a tenth of the low mesh size | Metres the rays start above the low surface. |

Build time, measured on one CPU core of a laptop with a high mesh of 50 thousand and of 200 thousand triangles (best of three; other jobs shared the machine, so runs vary by up to a factor of two):

| Maps | 256 | 512 | 1024 |
| --- | --- | --- | --- |
| `normal`, 50k triangles | 0.1 s | 0.3 s | 1.7 s |
| `normal`, 122k triangles (smooth vertex normals, padded) | not measured | not measured | 4.7 s |
| `normal`, `ao`, 50k triangles | 1.2 s | 4.5 s | 18 s or more |
| `normal`, `ao`, 122k triangles | not measured | 10.6 s | not measured |
| `normal`, `ao`, `curvature`, 50k triangles | 1.7 s | 4.9 s | 20 s or more |

The 122k rows were re-measured after the smooth-normal bake (best of three, on a machine with a load average near 20, so an idle machine should be faster); 1024 stays the default because the build takes about 5 s or less. The 50k rows and the 256 and 512 columns of the first rows date from before it. `ao` casts 16 rays for every texel, so it is opt-in: ask for it at 512 or below unless a slow build is fine, or pass `resolution` 256 while you iterate.

The occlusion map `bakeFrom` binds is 1 (white) where unoccluded and darker inside crevices, as the renderer and glTF read it; Studio's Bake popover attaches baked normal and AO maps directly to the selected surface material with the same unoccluded AO polarity and undo support (saving a loose PNG only for curvature or materials that cannot take texture maps). A bake where under 90 percent of the covered texels found detail says so in `bakedDetail.note`. Each texel casts a ray from the low surface at the high mesh and takes its normal at the hit; `color` reads the high mesh's colour texture at the hit triangle's UV with bilinear filtering, and occlusion and curvature are measured on the high mesh at that hit point (`bakeHighToLowMaps` in `src/mesh-map-bake.js`). The bake runs when the part is built and is kept per pair of geometries, source texture and options, so the same input gives the same bytes and a rebuild does not bake again. A low mesh without UVs, an unknown `geometry` or a high mesh out of reach of the low one fails with what to pass. The material takes the surface tag and neither a `pattern` nor its own `normalMap`, `occlusionMap`, `colorMap` or `map` for a map `bakeFrom` bakes. `scene_inspect` shows the resolved `bakeFrom`; the built material carries `bakedDetail` with the maps, resolution, number of texels that hit and the milliseconds the bake took.

### Asynchronous WebGPU and Worker pool baking

`bakeMeshMapAsync(geometry, name, options)` and `bakeHighToLowMapsAsync(geometry, highMesh, options)` (in `src/mesh-map-bake.js`, accelerated via `setMeshMapBakeAccelerator`) bake `ao`, `thickness`, `curvature`, and high-to-low `normal` maps without blocking the main thread. Pass `backend` (`'auto'` default, `'webgpu'`, `'wasm'`, or `'cpu'`) to select the execution path. An explicit `'webgpu'` never falls back quietly: if WebGPU is missing or fails it throws and tells you to pass `'auto'`. `'gpu'` is read as `'auto'` (WebGPU first, then the same fallback, the reason kept in `device.tried`), and `'webgl2'` and `'native'` are refused with an error that lists what to pass. The result is still the map (or the set of maps) and gains a `device` field, `{ requested, backend, gpu, software, tried }`, that says which path ran. A WebGPU failure that fell back is kept in `device.tried` with its reason, and the bake and the renderer share one `GPUDevice` through the device policy (`docs/device-policy.md`):

```js
import { createMeshWasmPool, createMapBakeAccelerator } from '@codepawlhq/crucible-mesh-wasm';

const pool = createMeshWasmPool({ workers: 4 });
const mapBakeAccelerator = createMapBakeAccelerator(pool);
```

- `'auto'` tries WebGPU compute (`src/mesh-map-bake-gpu.js`) when an adapter is available, falls back cleanly to the registered `@codepawlhq/crucible-mesh-wasm` Worker pool (`OP_BAKE_MAPS_CHUNK` with per-worker cached BVH) on adapter loss or unsupported hosts, and finally falls back to deterministic CPU baking.
- `'wasm'` matches `'cpu'` within `<= 2/255` per texel (uint8 rounding tolerance for identical seeds), and `'webgpu'` matches `'cpu'` within 1 LSB per texel.

## Descriptors and batching

A descriptor holds `image`, `uvChannel` (default 0), `colorSpace`, `flipY` (default false), `wrapS`, `wrapT`, `minFilter` and `magFilter`.

- Sampler fields use WebGL enum values.
- Wrapping supports repeat, clamp-to-edge and mirrored repeat.
- Magnification supports nearest and linear. Minification also supports the four mipmap filters.
- A nearest-filtered texture stays hard-edged. Anisotropic filtering applies only to textures that filter linearly both ways.
- Anisotropic filtering is 16x by default, or the GPU limit when lower. `new CrucibleRenderer(canvas, parts, { maxAnisotropy: 4 })` or `"renderer": { "maxAnisotropy": 4 }` in a scene file lowers it. `1` turns it off. Set it at construction.

Descriptor identity decides GPU texture reuse. Parts that share a descriptor share one GPU texture. Different descriptors allocate separately even for the same image. Every channel and its mipmaps count toward `textureBytes` and the render memory plan.

A batch groups geometry identity, all five map identities, `normalScale`, `occlusionStrength`, `moss` and `mossColor`.

- Changing a batch field needs a new renderer or `renderer.replaceParts(parts)`. `updateParts()` rejects the change before uploading.
- `replaceParts(parts)` can swap materials across passes (`transmission` to plain and back) for existing parts, including textured, skinned and morphed `loadGltf` parts.
- Import `@codepawlhq/crucible/addons/liquid-shader` if no first material used transmission. Import `@codepawlhq/crucible/addons/replace-textured-parts` if the swap adds new texture descriptors.
- Color, metallic, roughness, emission, emissive color and transforms update as before.
- Do not change a descriptor while a renderer uses it. Image pixels change only through `updateTexture`.
- Arbitrary channel routing and texture transforms are not supported.

## Updating pixels

`renderer.updateTexture(descriptor, update)` replaces the pixels of a texture the renderer has already uploaded. It needs `import '@codepawlhq/crucible/addons/texture-update'`.

```js
import '@codepawlhq/crucible/addons/texture-update';

renderer.updateTexture(descriptor);
renderer.updateTexture(descriptor, { image: video });
renderer.updateTexture(descriptor, { region: { x: 64, y: 32, width: 16, height: 16, data: rgbaBytes } });
```

- With no `update`, the descriptor image uploads again. This suits a canvas you draw on.
- `image` replaces every pixel and must match the uploaded size.
- `region` replaces one rectangle. `data` holds `width * height * 4` RGBA bytes (`Uint8Array` or `Uint8ClampedArray`), top row first. `x` and `y` count from the top left. Give `image` or `region`, not both.
- Color space, `flipY` and unpack state follow the first upload. A texture with mipmaps regenerates all of them, so a small region still costs one mipmap pass.
- The size cannot change, and compressed textures reject updates.
- A descriptor never uploaded, a region outside the texture or a wrong data length throws a named error.
- Update between two `render()` calls. The change shows on the next frame.

## glTF import and lifetime

`parseGltf()` and `loadGltf()` import base color, normal, metallic/roughness, occlusion and emissive textures. They keep `normalTexture.scale`, `occlusionTexture.strength`, color spaces, samplers and shared descriptor identities. A texture used for both color and data gets separate descriptors. Invalid sampler values, texture indices, scales or missing UVs fail before resources load. See [glTF](gltf.md) for limits.

1. Dispose the renderer before disposing its imported asset.
2. Call `asset.dispose()` to release decoded textures and images.

## Alpha and double-sided materials

| Field | Default | Meaning |
| --- | --- | --- |
| `alphaMode` | `'opaque'` | `'opaque'`, `'mask'` (cutout), `'blend'` (translucent) or `'add'` (additive light). |
| `alphaCutoff` | `0.5` | Mask only. Fragments with alpha below it are discarded. |
| `opacity` | `1` | Multiplies the base map alpha. Ignored by `opaque`. For `blend` and `add` it is a per-part value that `updateParts` may change every frame. |
| `doubleSided` | `false` | Draws both faces and flips the normal on back faces so each side lights correctly. |
| `throughGlass` | `false` | For `add` materials: draws after blended and transmissive shells, so additive beams stay bright through glass and opaque geometry still hides them. |

Final alpha is the base map alpha (when `material.map` is set) times `opacity`. Vertex colors stay RGB.

- `mask` discards below `alphaCutoff` in the color pass and the shadow pass, so shadows follow the cutout. With MSAA the edge uses alpha-to-coverage, so leaf edges stay smooth.
- `blend` draws after all opaque and masked batches. Texels with alpha 1 draw first as a cutout that writes depth. Translucent texels then blend with depth writes off.
- Blend batches sort back to front by mean distance to the eye. Instances inside a batch sort each frame. Intersecting translucent surfaces and large meshes can still show ordering artifacts.
- Blend parts skip shadows unless `castShadow: true`, and then cast a fully opaque shadow.
- A `blend` part fades its diffuse body with opacity, but not its specular. Lamp highlights and the reflected sky keep their strength, as glTF says for a blended dielectric. Where the color map's own alpha is below 1, the specular scales by that alpha. Clear coat and sheen fade with opacity.
- `add` draws after all opaque, masked and blend batches. The color times opacity is added to the frame, so overlaps brighten and opacity 0 adds nothing. It tests depth, writes none, needs no sorting and skips shadows unless `castShadow: true`.
- Fog fades additive light to black. Additive parts do not occlude bounce, sky-visibility or closed-room checks.
- Blended glass (`alphaMode: 'blend'` with `transmission > 0`) does not block additive batches drawn after it.
- `alphaMode`, `alphaCutoff`, `doubleSided`, `depthTest`, `throughGlass` and, for `mask`, `opacity` are batch state like `castShadow`. Parts that differ never share a draw call, and `updateParts` rejects changes after upload. Use `replaceParts` or rebuild the renderer.
- The opacity of `blend` and `add` parts is stored per instance. Parts that differ only in opacity share one batch, so a fading trail needs one part, not one per step.
- Invalid values throw: an unknown mode, a cutoff or opacity outside 0 to 1, a non-boolean `doubleSided`.
- The benchmark preset ignores alpha.

glTF import maps `alphaMode` MASK and BLEND, `alphaCutoff`, `doubleSided` and `baseColorFactor[3]` (to `opacity`) onto these fields, and keeps the base color texture alpha. `exportGlb` writes them back. glTF has no additive blending, so an `add` material exports as `BLEND` and loads back as `blend`.

## Retro look

`material.retro` gives the PlayStation 1 look in the raster renderer:

```json
{ "retro": { "vertexSnap": [160, 120], "affineUV": true } }
```

| Field | Accepts | Does |
|---|---|---|
| `vertexSnap` | `[width, height]`, whole numbers from 16 to 4096 | Rounds each vertex to a width by height grid across the screen, so vertices jitter as the camera moves. |
| `affineUV` | `true` | Interpolates texture coordinates without perspective correction, so textures swim on large triangles. |

- Set either or both. Anything else, or an empty object, throws with what to pass.
- Raster only.
- The code is the lazy `retro-shader` addon (`@codepawlhq/crucible/addons/retro-shader`). A recipe loads it on its own. A renderer that draws a retro part without it throws an error that names the import.
- Parts with different `retro` objects never share a draw call. `updateParts` rejects a `retro` change after the part exists.

## Water glints

`material.waterGlint` adds stylized highlights to a `water` material. Sparkles come on top of the physical sun glint, and the edge redraws it. Both parts are off until the field names them.

```json
{ "tag": "water", "waterGlint": { "edge": { "threshold": 0.4 }, "sparkle": { "shape": "star", "size": 0.4 } } }
```

| Part | Field | Accepts (default) | Does |
|---|---|---|---|
| `edge` | `threshold` | 0.05 to 0.95 (0.4) | Replaces the soft glint with the lobe cut at this share of its peak, a flat shape with a clean border that follows the waves. Higher is smaller. |
| `edge` | `intensity` | 0 to 4 (1) | Brightness of that shape. |
| `sparkle` | `density` | 0 to 1 (0.35) | Share of cells that carry a sparkle. |
| `sparkle` | `size` | 0.02 to 2 m (0.12) | Width of a cell on the water, so how big a sparkle is. |
| `sparkle` | `threshold` | 0.9 to 0.9999 (0.985) | A sparkle lights when its mirror direction has at least this cosine to the sun. Higher is fewer and tighter. |
| `sparkle` | `shape` | `dot` or `star` (`star`) | Four-point star, or a round dot. |
| `sparkle` | `twinkle` | 0 to 8 per second (1) | How fast each facet turns. 0 keeps them still. |
| `sparkle` | `intensity` | 0 to 4 (1) | Brightness. |

- Sparkles show on the sun path only. None appear away from the sun, in foam or in shadow.
- Far sparkles flatten with perspective, and a cell under two pixels fades out.
- Raster only. Any tag other than `water` throws with what to pass.
- The code is the lazy `glitter-shader` addon (`@codepawlhq/crucible/addons/glitter-shader`). A recipe loads it on its own.
- Parts with different `waterGlint` objects never share a draw call, and `updateParts` rejects a change after the part exists.

## Moss layer

A standard-tag material can grow moss. `moss` (0 to 1, default 0) sets how much of the up-facing surface it covers. `mossColor` (linear RGB, default `[0.05, 0.085, 0.02]`) sets its color.

```js
const rock = { color: [0.3, 0.29, 0.27], roughness: 0.85, moss: 0.6 };
```

- Moss is shaded as its own material. Where it grows, roughness becomes 1 and metal 0, with a soft sheen at grazing angles.
- Coverage follows world position, so moss slides across a moving object. Use it on static parts.
- Parts with different `moss` or `mossColor` draw separately, and changing either needs a new renderer.
- Procedural tags reject it.

## Splat layers

A standard-tag material can carry `layers` (up to four `{ color, normal, roughness, height, scale, tint, triplanar }` entries from `loadTextureSet`) and a `splat` rule object instead of single maps. The layers blend by slope, height and a weight mask. They replace `map`, `normalMap`, `metallicRoughnessMap` and `occlusionMap`, which must be absent. See [Terrain](https://github.com/codepawl/crucible/blob/main/docs/terrain.md).

## Material layers

A material on a standard tag (`surface` in recipes, `gltf` and `armor` in code) can carry these layers. The names follow the glTF `KHR_materials_*` extensions. Each is checked at the boundary with an error that names the fix.

| Field | Range | Meaning |
| --- | --- | --- |
| `clearcoat`, `clearcoatRoughness` | 0 to 1 | A clear lacquer lobe over the base (car paint, varnish). |
| `transmission` | 0 to 1 | The share of light that passes through. The material draws after the opaque scene and refracts it. The share is multiplied by `1 - metallic`, so `metallic: 1` stays opaque. |
| `thickness` | 0 to 1000 metres | How far light travels inside. 0 is a thin sheet that does not bend the view. |
| `ior` | 1 to 2.5 | Index of refraction. It bends transmitted light and sets the reflectance at normal incidence, 4 percent at 1.5. |
| `dispersion` | 0 to 10 | Color fringes through glass. The rasterizer ignores it. |
| `attenuationColor`, `attenuationDistance` | color 0 to 1, distance above 0 | The color light keeps after that many metres inside. Leave the distance out for no absorption. |
| `sheenColor`, `sheenRoughness` | color 0 to 1, 0 to 1 | A soft glow at grazing angles for cloth. Black is off. |
| `specular`, `specularColor` | 0 to 4, color 0 to 1000 | Strength and tint of the non-metal reflection. `specular: 0` removes grazing Fresnel rims on dielectrics. Metals keep theirs. |
| `anisotropy`, `anisotropyRotation` | 0 to 1, -2π to 2π | Stretches highlights along a grain (brushed metal, hair). The grain follows the UV direction, or rings the world up axis on a mesh without UVs. The rotation turns it in radians. |
| `iridescence`, `iridescenceIor`, `iridescenceThickness` | 0 to 1, 1 to 3, 0 to 1200 nm | A thin film (soap, oil, anodised metal) that shifts the reflection color with the view angle. The film is as thick as `iridescenceThickness` everywhere. |
| `softEdge` | 0 to 8 (0, off) | Fades a translucent surface toward its silhouette, so a sphere reads as a soft round blob. Use it with `opacity` on an unlit material for dust or haze. |
| `subsurface` (`weight`, `radius`, `scale`, `color`) | 0 to 1, each channel 0 to 100 (units of `scale`), 0 to 10 m, 0 to 1 | Light scattered under the surface (skin, wax, leaves). `radius` is the mean free path of red, green and blue in units of `scale`. Defaults are `[1, 0.2, 0.1]` and `0.05`. `weight` 0 is off. |

- `subsurface` works for the sun only, on a surface tag, without anisotropy. A recipe with a `subsurface` block loads `@codepawlhq/crucible/addons/subsurface-shader` itself.
- A material that uses none of these costs nothing extra.
- Anisotropy and iridescence shader code lives in `@codepawlhq/crucible/addons/material-layer-shaders`. In code, import it before rendering such a part, or the renderer throws a message that names the import.
- A recipe loads it through `await loadAgentSceneModules(recipe)`, and the MCP server does so itself. The glTF loader brings it in for a file that uses `KHR_materials_anisotropy` or `KHR_materials_iridescence`.

Limits:

- Transmission refracts through the front surface. A closed glass shape bends the ray again where it leaves, found from its own back faces.
- Nested closed glass shapes take their exit from the right shape's back face. Non-nested closed glass shapes that overlap on screen draw back to front across up to 8 layers.
- Frames with over 64 closed glass shells use the single-pass path. Instances beyond the 254th in one frame reuse identifiers.
- Roughness blurs the reflection only, not the view behind. Blended non-transmissive surfaces do not show through glass.
- A transmissive material takes no clear coat, sheen or maps, and ignores anisotropy and iridescence. `scene_inspect` diagnostics say so.
- The clear coat uses the surface normal and the key light. Point lights add no coat highlight.
- Sheen is the Charlie distribution on the key light plus an ambient rim.
- Anisotropy shapes the key, fill, point, spot and area lights and the reflected environment. The clear coat above it stays isotropic.
- Iridescence follows the view angle, not each light separately.
- Textures inside the layer extensions are ignored, with the exceptions listed in [glTF](gltf.md#material-layers).

glTF import and export carry these layers through `KHR_materials_clearcoat`, `transmission`, `volume`, `ior`, `specular`, `sheen`, `anisotropy` and `iridescence`.

## Baked graphs and UV patterns

A recipe material `pattern` of type `graph` bakes a bounded node graph into these maps, each only when the graph has that output:

- `map`, with `opacity` in its alpha.
- `normalMap`, from the graph's height.
- `metallicRoughnessMap` and `emissiveMap`.
- `layerMaps.clearcoatTexture` from `clearcoat`, and `transmissionMap` from `transmission`.

With `mapping: "uv"` every map, the emissive map included, samples the geometry's UV channel 0, and GLB export writes the maps with the authored UVs. With the default `box` mapping the maps project along the object axes. The graph never becomes shader source. See "Material graphs" in agent-scene.md.

## Limits

- The PBR maps need a standard material tag, including `gltf` or `armor`.
- Procedural tags such as water, terrain, foliage, floor, fire and smoke reject them.
- Unlit materials accept base and emissive maps only.
- Texture alpha is ignored for opaque materials, as glTF requires.
- Compressed textures cannot be updated.

See also [Material layer stack](https://github.com/codepawl/crucible/blob/main/docs/material-layers.md) for blending up to four PBR materials with `heightBlend`.
