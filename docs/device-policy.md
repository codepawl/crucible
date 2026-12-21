# Device policy

One rule picks the device for every part of Crucible that can run on more than one: WebGPU where the page has it, WebGL2 next, then WASM, then the CPU. Each run reports which one it used and why it skipped the others. Nobody has to choose, and anybody can.

This page covers the module that holds the rule. Features move onto it one pull request at a time ([epic #4350](https://github.com/codepawl/crucible/issues/4350)); until a feature says it takes `backend`, it behaves as before.

Adopters so far: the mesh-map bakes (`bakeMeshMapAsync`, `bakeHighToLowMapsAsync`, see [material-maps.md](material-maps.md)), the light bake (see [light-bake.md](light-bake.md#device)), the `<crucible-scene>` element (see [pack.md](pack.md#which-device-draws)), `createShowcaseViewer` (`@codepawlhq/crucible/addons/showcase`) and every site page viewer (`index`, `object`, `motion`, `nature`, `showcase`, `view2d`, `assets`, `file`, `film`). In the mesh-map bakes an explicit `webgpu` that cannot run throws and says to pass `auto`; `auto` and `gpu` fall back to WASM or the CPU and say why in `device.tried`.

## Share a device with an addon

Pass the result of `acquireDevice` directly to the [fur solver](physics.md) for WebGL2, the [meshlet culler](meshlets.md) for WebGPU or [reference fitting](reference-fit.md) for either backend. The addon borrows the device. Disposing the addon leaves the device available to other callers.

## What you see

Pass `backend` and read `device`:

- `backend` takes `auto`, `webgpu`, `webgl2`, `wasm` or `cpu`. Leave it out to use the page preference, which is `auto` unless the page set one. Pass `auto` to ignore the page preference.
- `auto` tries the best device that works and falls back down the list. It skips a software WebGPU adapter (SwiftShader and the like), because that is slower than WebGL2 on the same machine.
- Any other value means exactly that device. If it cannot run, you get an error that says why and what to pass. It never falls back quietly.
- `gpu` still works and means `auto` limited to WebGPU and WebGL2. `webgl` means `webgl2`. `native` is gone: pass `auto` or `cpu`.
- A page sets a default for every call with a `?backend=` query or `setBackendPreference('webgl2')`. An unknown query value counts as `auto`. A preference of `webgl2` is an explicit request: it fails where WebGL2 is missing and does not fall back to WebGPU.

The report, called `device`:

```js
{ requested: 'auto', backend: 'webgl2', gpu: 'nvidia ampere', software: false,
  tried: [{ backend: 'webgpu', reason: 'mesh uses a feature WebGPU lacks' }] }
```

## Order

| Kind | Order |
| --- | --- |
| `render` | `webgpu`, `webgl2` |
| `compute` | `webgpu`, `webgl2`, `wasm`, `cpu` |

A feature lists the backends it implements in `supports`; the rest are skipped. A feature can also pass `blocked` (`{ webgpu: 'reason' }`) for an input a backend cannot take.

## What runs on WebGPU today

The WebGPU Glaze renderer draws plain PBR scenes and all features below. Every default recipe carries the default bloom, so default recipes run on WebGPU. In `auto`, anything outside WebGPU's specification limits or API boundaries goes to WebGL2 and the report says why, so a scene never loses an effect or a texture without a word. WebGL2 stays the backup, and the two renderers stay in sync ([#4359](https://github.com/codepawl/crucible/issues/4359)): every feature is now ported, and each remaining refusal ends with `(WebGPU limit)` or `(WebGL2 only)`.

<!-- One feature per bullet, so pull requests that port different features do not edit the same line. -->

- Materials: opaque, mask, blend and additive materials, colour, metallic, roughness, emission and double-sided.
- Additive and overlay parts (`alphaMode: 'add'`, `depthTest: false` and `opacityBias`): they draw in WebGL2's order. Blended parts go back to front, then additive ones, then both kinds again with the depth test off. Additive parts cast no shadow unless `castShadow` is set. Box-mapped additive materials, additive water, additive parts behind glass and `throughGlass` beams draw on WebGPU.
- Texture maps: colour `map`, normal, metallic-roughness, occlusion and emissive (see [Texture maps on WebGPU](#texture-maps-on-webgpu)).
- Geometry: skins, morphs, live geometries and levels of detail. Both renderers apply [`lodPixelError`](culling-lod.md) to visible meshes and their shadow levels. `updatePartVertices` and `updateParts` rewrite live vertex, normal, index, sky visibility, tangent and colour buffers in place on WebGPU.
- `shading: 'light'` uses one sun shadow lookup, a fitted BRDF and first-order environment lighting. The preset caps sampling at two. WebGPU supports one or four samples, so it uses one. Glass, liquid and foam draw under light shading too. The default remains `'full'`.
- Sampling: WebGPU accepts `samples` and `denseSamples` of 1 or 4, matching the WebGPU attachment limit. Other sample counts fall back to WebGL2. Glass, liquid and foam draw at both sample counts and without HDR.
- Benchmark mode (`benchmark: true`): draws each part in its flat base colour with skinning and morphing active. It disables HDR, reversed depth, shadows, environment prefiltering, clip planes and post effects.
- Reversed depth (`reversedDepth`): enabled for `'auto'` (default) and `true` outside benchmark mode. WebGPU clears depth to 0, tests with `greater`, and uses a camera-relative reversed projection. Ambient occlusion, depth of field, motion blur, refraction and depth layers invert their depth reads. Pass `reversedDepth: false` to use standard depth.
- Light: HDR with an environment map.
- Shadows: cascaded sun shadows too, hard or with a soft sun.
- Shadow parts: holdouts, shadow catchers, shadow-only parts and `shadowLods` (see [Shadow parts on WebGPU](#shadow-parts-on-webgpu)).
- Clip planes on the renderer and on parts (see [Clip planes](clip-planes.md#on-webgpu)).
- Point, spot and area lights draw with or without `castShadow`. They share a 2048-wide depth atlas of up to 24 tiles (6 per point light, 1 per spot or soft area light). Spot and area lights accept a bundled `ies` profile or an `{ angles, candela }` table. Both renderers sample the same 16 angles. Area lights use the direction to the closest point on the rectangle.
- Light linking: `keyAffects` and each light's `affects` turn into a mask on the part's material, and the lit shader skips a light whose bit is clear, for the sun and for every point, spot and area light.
- Post effects: ambient occlusion, auto exposure, camera and per-object motion blur (`effects.motionBlur.shutter`, `effects.motionBlur.objects`, `frame.previousCamera`, `frame.objectMotion`), depth of field, bloom (including `keepHue`), `frame.fade`, `frame.monochrome`, `frame.cinematic`, saturation, contrast, temperature, vignette, grain and dither. They need `hdr: true`, which every agent scene sets. `supportsWebGpuGlazeFrame(frame, { hdr })` refuses them without it.
- Built-in render passes: all 21 direct passes (`albedo`, `normal`, `emission`, `depth`, `objectId`, `diffuse`, `glossy`, `shadow`, `ao`, `mist`, `position`, `velocity`, `uv`, `transmission`, `volume`, `environment`, `cryptomatte`, `aov`, `roughness`, `metallic`, `lighting`) plus the composed `wireframe` pass (`withWireframe`), `passDepthRange`, `passFloat`, `emissionMaskPass`, `material.aov`, `material.aovMap` and `material.transmissionMap`. Passes draw without multisampling into a dedicated pass target and copy byte for byte to the canvas unless `emissionMaskPass` or `readFloatPixels` suppresses the copy.
- Installed passes (`options.passes`, `renderer.postStages`): installers declaring `'webgpu'` in `backends` run on `WebGPUGlazeRenderer`. Built-in `installMeshBlend`, `installPixelGrid`, `installLineArt` and `installUserPasses` run on WebGPU and in the MCP preview under `auto`. Line art covers outlines, bevel collapse, hatching, per-node overrides, polylines and default toon banding. User passes (`postPasses`) translate validated GLSL ES 3.00 `userPass(vec2 uv)` snippets to WGSL. They support `sceneColor`, `sceneDepth`, `resolution`, `time`, `cameraEye`, `depthAt`, `worldPointAt`, `worldNormalAt`, footprint helpers and `bandLimitedLine`. They also support `objectSlotAt`, `sceneObjectIds`, `needs`, `luts`, `objects`, `uniforms`, `scale`, `offset`, multi-pass chains, pixel-grid blocks and FXAA. Passes that cannot translate fall back cleanly to WebGL2. Undeclared `options.passes` and `outputFramebuffer` stay on WebGL2 (`(WebGL2 only)`).
- Distance fog: the default `fogDensity`, `fogColor`, the sun glow in the haze and the blend toward an environment-map background.
- Reflection probes (`material.environmentProbe`, which object reflections and baked reflections set): each probe is prefiltered once and its parts draw with it as the specular light, with the floor projection when the probe knows its floor, while the diffuse light stays the scene's. A probe that is not a well formed environment map goes to WebGL2 (`(WebGPU limit)`), and a probe cannot change after the renderer is built, as on WebGL2.
- On nonmetallic surfaces, `specular` controls reflection strength, `specularColor` tints the reflection and `ior` sets how much light reflects head on. Both renderers use the same values for direct and environment light.
- Clear coat (`material.clearcoat`, `clearcoatRoughness` and `layerMaps` coat textures): a second 0.04 specular lobe over the base that mirrors the surroundings and takes the sun's highlight, as WebGL2 does. Coat strength, roughness and normal textures draw on WebGPU.
- Baked light maps (`material.lightMap` and `lightMapScale`): the map adds its sRGB colour, scaled and tinted by the base colour, to the light of the surface, read at the second UV set `geometry.lightUvs`. As on WebGL2, a part with a light map must be rigid (no skin or morph), carry one `lightUvs` pair per vertex and use an sRGB map. Levels of detail and water draw on WebGPU too.
- Baked irradiance grids (`material.irradianceGrid`) upload as signed `rgba16float` 3D textures. WebGPU samples the same bounce light and sky occlusion as WebGL2.
- Sheen (`material.sheenColor`, `sheenRoughness` and `layerMaps` sheen textures): the Charlie sheen of cloth and velvet, with a rim of the ambient light, as WebGL2 does. Sheen colour and roughness textures draw on WebGPU.
- Anisotropy, iridescence and emission controls: WebGPU draws `anisotropy`, `anisotropyRotation`, `anisotropyTexture`, `iridescence`, `iridescenceIor`, `iridescenceThickness`, `emissionFresnel`, `emissionMask`, `softEdge` and `normalMap.uvTransform`. A batch binds up to three `layerMaps` textures.
- Surface cover (`material.surfaceCover`) layers snow, dust or moss over a mesh by `slope`, `normalY` or world `height`, with optional two-octave edge noise and clearcoat masking.
- Splat terrain (`material.layers` and `material.splat`) blends up to four layered PBR materials on WebGPU using 2D texture arrays, slope and height rules, vertex or `maskMap` weights, triplanar walls, two-scale anti-tiling, parallax relief and cavity occlusion.
- Subsurface scattering (`material.subsurface`): the sun's light wraps past the shadow edge and passes through thin parts lit from behind, with the thickness read from the sun shadow map, as WebGL2 does. Subsurface draws beside `shadowCascades` on WebGPU too.
- Glass, liquid and foam (`transmission` above 0, `tag: 'liquid'` and `tag: 'foam'`): WebGPU draws thin and thick glass (`thickness` above 0), back-face exits, nested shells, overlapping refraction layers, `mediumContinues`, rough transmission with mipmapped scene copies, blended glass coverage, `metallicRoughnessMap`, reflection probes, clip planes, skinning, morphing, vertex colours, behind-glass additive beams, `throughGlass`, non-HDR and single-sample frames, `liquid` optics (`environment.liquid` and `frame.liquid`) and `foam` crests. Depth modes also draw `mask` and `blend` glass coverage. Glass with `heightMap` or `detailNormalMap` also runs in depth modes within 16 fragment textures. `dispersion` is ignored as on WebGL2.
- Vertex colours (`geometry.colors`), vertex alpha (`geometry.vertexOpacity`, `geometry.colorAlpha`) and floor sky trace (`geometry.skyVisibility`): colours tint base colour, vertex alpha scales surface and object ID alpha, and sky visibility darkens ambient and outdoor fill light. Water surfaces and transmissive glass draw vertex colours on WebGPU too.
- Surface wear (`material.wear`) exposes metal under chipped paint and leaves dirt over the paint and metal. Supply one packed mask per vertex on every mesh level. The wear masks and baked sky visibility share a vertex slot.
- Terrain materials (`tag: "terrain"`) show ridges and fine grain that soften with distance. Set `material.moss` between 0 and 1 on a standard surface to grow moss on upward faces. `material.mossColor` takes three linear RGB values. These fields belong to the renderer material.
- Wet ground (`environment.wetness`) and standing-water puddles (`environment.puddles` with `from: 'height'`, `'cavity'` or `'mask'`, keep-out boxes and the shared planar wet mirror) draw on WebGPU: porous surfaces darken and turn satin, rough ground that faces up gets the road grit, and a road with a UV colour map takes its stone heights from the map's tone, as on WebGL2.
- Camera-local rain (`environment.rain` and `frame.rain`) draws falling streaks, splashes, intensity curves, `frame.loop` rain snapping and paired `rain.wetness` on WebGPU.
- Blend parts draw in WebGL2's order: batches whose depth ranges overlap interleave their instances back to front, a group that would take more than 48 runs draws each batch whole, and a batch with a fully opaque texel (opacity 0.999 or more) first draws those texels as a cutout that writes depth (`src/glaze-webgpu-blend-pass.js`), so they hide what lies behind them in any order.
- Material tags and deformations: `armor` (`armorColor`, `armorSurface`), `hair`, `fire` and `smoke`. WebGPU also draws `material.retro`, `frame.inspection`, `frame.explosionProgress`, `part.assembly` and `part.crowd`. Both backends apply assembly offsets when selecting `lods` and `shadowLods`. `part.skin`, `part.morph`, `part.crowd` and `part.assembly` run in `resolveCoplanar` depth modes.
- Foliage, wind and frame loops: `foliage`, `grass` and `impostor` tags with leaf transmission, `material.windScale`, `frame.wind` and `frame.loop`.
- Material snippets (`material.snippet`): WebGPU translates bounded GLSL ES 3.00 snippets to WGSL in `src/glaze-webgpu-glsl-to-wgsl.js`. It loads `src/glaze-webgpu-material-snippet.js` lazily when a scene uses snippets. It runs four-argument and five-argument `materialHook`, `waterHook` (`WaterInputs`), `snippetMask` (`mask: 'map'`), `uniforms`, `gl_FragCoord` and `discard`. All beauty, shadow, object ID and built-in render passes run the snippet. Uniform values update in place on `updateParts`. Unsupported GLSL constructs or snippets on transmissive glass fall back to WebGL2 with a reason (`(WebGPU limit)`).
- Volume fog, local volumes and volumetric explosions (`environment.volumeFog`, `environment.localVolumes` and `frame.volumeExplosion`): WebGPU loads `src/glaze-webgpu-volume-fog.js` on demand. Global fog supports 2D fields (`setFogField`), detail octaves, warp, contrast, 8-light chords, multi-scatter, `beamRadius`, glow, `skyOpenness` and `fogSkyVisibility`. Local volumes support boxes, spheres, 3D grids, velocity blur (`volumeShutter`), cloud banks, closed meshes (`fit: 'mesh'`), ramps and blackbody emission. They also support `lightsScene` fire lights, pre-bloom compositing, surface shadows with emission masks and background blur. `frame.volumeExplosion` composites after tone mapping and before finishing. All three require `hdr: true`, and `volumeFog` and `localVolumes` also require `depth: true` and an opaque canvas.

`supportsWebGpuGlazeScene(parts, options)` and `supportsWebGpuGlazeFrame(frame, options)` return `{ supported, reasons }`. They are an allowlist: a field they do not know counts as unsupported. A field is allowed when WebGPU draws it, when ignoring it changes nothing (memory budgets, timers), or when it holds its neutral value.

All Glaze rendering features now run on WebGPU. Only permanent WebGPU specification limits, input validation guards, untranslatable custom GLSL safety fallbacks and WebGL2-only API handles stay on WebGL2:

| Where | Sent to WebGL2 | Marker |
| --- | --- | --- |
| Material maps | more than 3 `layerMaps` textures or > 10 Group 2 maps (16-texture stage limit), `layerMaps` on glass, `baseMap`, UV channel 1 with parallax, water or box mapping, unsupported KTX2 formats or non-multiple-of-4 sizes, `LINEAR_MIPMAP_NEAREST` with linear magnification and anisotropy above 1 | `(WebGPU limit)` |
| Post and targets | non-HDR post effects (`effects.*`, `fade`, `monochrome`, `cinematic`, `look`, `linearOutput`, `volumeFog`, `localVolumes`, `volumeExplosion`), `accurate` depth above 262,144 translucent triangles | `(WebGPU limit)` |
| Shadows and clipping | point lights with `ies` (point lights have no emission axis on either backend), spot or area lights with an invalid `ies` profile | `(WebGPU limit)` |
| World materials | invalid or unknown material tags or fields, snippets with unsupported GLSL or on transmissive glass, wear on glass or water | `(WebGPU limit)` |
| Passes and readback | WebGL2-only or undeclared `options.passes`, untranslatable `postPasses` GLSL, raw `WebGLFramebuffer` (`outputFramebuffer`) | `(WebGL2 only)` |
| Other | sample counts (`samples`, `denseSamples`) other than 1 and 4 (WebGPU spec limit), unknown unclassified allowlist fields | `(WebGPU limit)` |

WebGPU and WebGL2 both draw the cut meshes and per-triangle ranks from [coplanar resolution](agent-look.md). WebGPU uses the same index ranges for colour and object IDs. It applies each rank in depth only, on top of the explicit depth layer. Shadows use the drawn mesh without the camera bias. The two panel scenes in the parity check exercise a static cut and a moving contact.

`createPreferredGlazeBackend` takes the scene verdict as `support` and returns a backend with `deviceReport`.

### Texture maps on WebGPU

<!-- One map per bullet, so pull requests that port different maps do not edit the same line. -->

- Colour map: WebGPU draws `material.map` (the WebGL2 name) with the same sRGB or linear format, filters, wrap modes and mip chain, plus `normalMap`, `metallicRoughnessMap`, `occlusionMap` and `emissiveMap`.
- Second UV set: set `uvChannel: 1` on any of the five maps above or on `detailNormalMap` to sample `geometry.lightUvs`. Supply one pair per vertex at every level of detail. Maps without this setting keep using `geometry.uvs`. When the renderer derives tangents, it uses the primary normal map’s UVs if present. Otherwise it uses the detail normal map’s UVs. A material that combines UV1 and a height map still needs WebGL2. The base colour map also selects the UVs for masked shadows and object IDs. A base colour map on UV1 with separate shadow geometry still needs WebGL2.
- Texture filtering: set `maxAnisotropy` to an integer from 1 to 16 (default 16). WebGPU accepts `LINEAR_MIPMAP_NEAREST` with nearest magnification or `maxAnisotropy: 1`. With linear magnification and a higher limit, WebGL2 handles this filter because WebGPU requires linear mip filtering for anisotropy.
- Normal map spread: a normal map keeps its baked spread in the alpha of each mip level, as WebGL2 does. Where that spread dims the reflection, the dimmed share goes back to the diffuse light on both backends.
- Box mapping: pattern materials (`material.pattern`) bake into these maps and set `boxMapScale` and `boxMapAxis`, and WebGPU box-maps them as WebGL2 does. Each map is read three times along the object's own axes and blended by the normal, so the pattern needs no UVs and keeps its size when the node is scaled. The alpha of a box-mapped colour map cuts a mask material and fades blend and additive materials, as on WebGL2. The shadow passes read that alpha through the geometry UVs, as WebGL2 does. The occlusion map still reads UVs, as on WebGL2.
- Height map (`heightMap` with `heightScale` above 0, plus `heightFade` and `heightSteps`): draws as parallax relief on both renderers. WebGPU (`src/glaze-webgpu-height-map.js`, with the march in `src/glaze-webgpu-height-wgsl.js`, which loads only for a scene with a height map) shifts the UV of every UV-0 map along the eye ray with the same step counts and fade as WebGL2, and keeps the normal frame on the unshifted UV. The cases where WebGL2 throws (box mapping, procedural and unlit tags, a height map that is not linear, `alphaMode` mask, a value out of range) stay refused, so the error stays WebGL2's. A `heightMap` with no `heightScale` draws nothing on either renderer.
- Supplied tangents: a normal map on geometry with glTF tangents (`geometry.tangents`) is shaded with the supplied tangent frame instead of one built from screen derivatives, on both backends. A detail normal map uses the same frame, even without a primary normal map. A missing or degenerate tangent falls back to screen derivatives. Box mapping ignores the tangents.
- Detail normal map (`detailNormalMap` with `detailNormalScale`, `detailUvScale` and `detailRoughnessStrength`): tiles over the surface UVs and blends into the normal map by reoriented normal mapping, or stands alone when the material has no `normalMap`. Its slope also adds micro-roughness, and with a height map it is read at the shifted UV like the other maps. The material must be a surface material with UVs and a linear descriptor, with no box mapping, and the values must pass the WebGL2 checks, or the frame stays on WebGL2.
- Precompressed KTX2 images: WebGPU uploads `bc7`, `bc1-rgba`, `bc3`, `etc2-rgb`, `etc2-rgba` and `astc-4x4` textures with multiple-of-4 sizes. The adapter must expose the matching compression feature. `bc1-rgb`, non-multiple-of-4 sizes and unsupported features fall back to WebGL2.
- Auxiliary pass maps (`aovMap` and `transmissionMap`): WebGPU binds these during `aov` and `transmission` passes, matching WebGL2, and ignores them on beauty frames.
- Base map: `material.baseMap` still goes to WebGL2, which does not read it.

Run `npm run parity:backends` to see the state on your machine: it draws the look diff scenes and plain PBR scenes with both renderers at 960x540, prints the mean LDR FLIP per scene against the limit of 0.02, and lists each scene the support check keeps on WebGL2 with its issues. A scene or page moves to WebGPU by default only at 0.02 or less and after a side-by-side review ([CONTRIBUTING.md](https://github.com/codepawl/crucible/blob/main/CONTRIBUTING.md#webgpu-and-webgl2-stay-in-sync)).

To port a field, teach the WebGPU renderer to draw it, then move it to the drawn list in `src/glaze-webgpu-support.js`. `tests/glaze-webgpu-support.test.js` fails when a renderer option, frame field or environment key (`WEBGPU_ENVIRONMENT_RULES`) is not classified, or a refused entry lacks a `(WebGPU limit)` or `(WebGL2 only)` tag.

## Shadow parts on WebGPU

`holdout`, `shadowCatcher`, `shadowOnly` and `shadowLods` draw like WebGL2 (#4362). A holdout ends its colour pass with zero colour and zero alpha. A shadow catcher ends it with black whose alpha is one minus the sun visibility, and casts no shadow unless `castShadow: true`. Both batch apart and get their own lit pipeline, so they cost no extra work for parts that use neither. A shadow-only part stays in every shadow pass and the receiver fit, and is left out of the colour, depth and object id passes. `shadowLods` pick one level per instance for each shadow map from the size of a shadow texel, with the same frustum test as WebGL2, and every sun map or cascade layer writes its own range of one index buffer. These four fields cannot change in `updateParts`; build a new renderer instead. A holdout or a catcher shows its alpha only on a transparent canvas.

For a transparent canvas, pass `{ transparent: true, world: false, ground: false }` to `createGlazeRenderer`. Add `hdr: true` when you also need `fade`, `monochrome`, `cinematic` or post effects. WebGPU clears alpha to zero on the direct path and grades straight colour before multiplying by coverage on the HDR path. An environment map still lights the scene but does not fill the background. A world sky still draws when `world` is on. Render jobs keep their existing WebGL2 path for transparent exports.

## Depth of field on both renderers

`effects.depthOfField` (`blur` and `focusDistance`), and a camera `fStop` and `focusDistance`, which the preview folds into it with `effectsWithFStop`, blur the frame the same way on both renderers. The blur circle follows the thin lens: `blur * 0.05` of the image height at most, zero at the focus plane and rising toward the full circle for very near and very far surfaces. 32 taps on a golden-angle spiral, turned per pixel by the same noise, gather the colour of every sample whose own circle reaches the pixel, so sharp foreground does not bleed onto a blurred background. The constants live in `src/depth-of-field-constants.js` and both shaders read them.

WebGL2 runs the blur as an optional stage between the resolve and the post pass (`installCameraEffects`, which needs `depth: true`). On WebGPU (`src/glaze-webgpu-depth-of-field.js`) a frame with a blur resolves the scene into a texture the pass owns, keeps the multisampled depth for that frame only (a sharp frame still discards it unless `depth: true` is set) and reads its sample 0 with `textureLoad`, then writes the blurred frame where bloom and the post pass read it. It needs `hdr: true`, like the other post effects. The thin lens fields `apertureBlades` and `apertureRotation` are read by no Glaze draw path on either renderer, so the blur is round on both. Look LUTs (`options.look` and `environment.look`), `frame.linearOutput` (`await renderer.readFloatPixels(frame, region)`), `environment.frameOverlay` (`renderer.drawOverlayCanvas`) and `depth: true` (`await renderer.readDepth(region)`) now run on WebGPU as well. Non-HDR post passes stay on WebGL2 (`(WebGPU limit)`).

## Ambient occlusion on both renderers

`effects.ambientOcclusion` (strength) and `ambientOcclusionRadius` (metres) darken creases the same way on both renderers. A pass reads the depth and writes one visibility value per pixel into a one-channel target at half the frame size, 12 taps on a golden-angle spiral, turned per pixel by the same noise. Each tap counts when it lies above the surface normal (taken from the screen derivatives of the view-space position) and falls off over `radius * 1.5`. The post pass then blurs that target with a 3 x 3 box and multiplies it into the colour before bloom, weighted by `1 / (1 + 0.4 * luma)` so bright, directly lit pixels keep more of their light.

WebGL2 needs `depth: true` for it and skips the pass without; the MCP preview and the parity page ask for it. On WebGPU (`src/glaze-webgpu-ambient-occlusion.js`) a frame with occlusion keeps the multisampled depth for that frame only (a frame without it discards depth unless `depth: true` is set) and reads the nearest sample of each pixel, so a silhouette does not speckle. It needs `hdr: true`, like the other post effects. Passing `depth: true` on WebGPU keeps the scene depth target stored after the opaque pass so `await renderer.readDepth(region)` can read it back.

## Auto exposure on both renderers

`effects.autoExposure` (`metering`, `key`, `minimum`, `maximum`, `speed`) meters the frame and scales it before the tone map, with the same maths on both renderers (`src/auto-exposure-math.js`). A 16 x 16 grid of 4 x 4 taps averages the log luminance of the frame after depth of field and before bloom. The grid weights come from `metering`, the target is `key` over that luminance clamped to the limits, and the exposure steps toward it on `frame.time` as `exp(-speed * elapsed)`. The first frame, a repeated time and a seek back snap to the target, and a frame with the effect off forgets the exposure.

WebGL2 reads the grid back with `readPixels` and adapts on the CPU. WebGPU cannot wait for a readback inside a frame, so `src/glaze-webgpu-auto-exposure.js` keeps the whole meter on the GPU: a meter pass writes the grid, a one-pixel adapt pass reads it and the last exposure, and a copy puts the scale into the post uniforms. It needs `hdr: true`, like the other post effects. `renderer.autoExposure` holds the choice on WebGL2 after the draw. On WebGPU `await renderer.readAutoExposure()` sets it and returns it, so `scene_inspect` keeps a frame with auto exposure on WebGL2, where it can read the exposure with no wait.

## Cascaded sun shadows on both renderers

A scene whose shadow extent is above 40 m, or that sets `environment.sunAngularRadius` or `environment.shadowCascades`, draws its sun shadow with cascades: the view is cut into up to four slices, each with its own depth map. Both renderers take the same `shadowCascades` option, the object `createCascadedShadows({ count })` returns, and fit the slices with it, so they cut the view at the same depths and snap each slice to the same texels.

On WebGPU the slices are layers of one `depth32float` array. A slice is drawn again only when its fit moved, a caster moved or the sun turned. The lit shader is a WGSL copy of the WebGL2 filter: the 3 x 3 hard filter, the soft sun's blocker search and disc filter, the blend over the last tenth of each slice, and the soft filter for light that passes through translucent casters. WebGPU counts texel rows and screen rows from the top, and WebGL2 from the bottom, so the WGSL flips both and every pixel reads the same texels and the same noise. WebGPU has no static caster cache yet, so a scene with moving casters redraws every slice when one moves.

## Water on both renderers

Opaque water (`tag: 'water'`) draws the same on both renderers: the slow swell that moves every water vertex, the eight wind ripples and the dropped ripple (`waterRipple`, `rippleTime`), foam from the ocean's foam mask with its edge, width, veins and colour, `waterRamp`, `waterGlint`, `waterPreset`, `absorption` and `turbidity`. A part under a flat water sheet takes the underwater look: the column above it dims and tints it, the sun reaches it along the refracted ray, and murky water widens its shadow. A water sheet casts no sun shadow unless the part sets `castShadow: true`, on both renderers. The WGSL lives in `src/glaze-webgpu-water-wgsl.js` and copies the WebGL2 slots of `src/world-material-shader.js`, and `tests/glaze-webgpu-water.test.js` checks that both keep the same constants.

On WebGPU, `caustics` casts moving bands of sunlight on objects beneath flat water. Blended water (`alphaMode: 'blend'`) resolves the opaque scene with signed height relative to the water level in alpha, refracts the bed behind the surface, and draws `contactFoam` around emergent geometry and shore edges. Planar water reflections (`applyWaterReflection`, `attachWaterReflection`, `attachWetMirror`, `material.waterReflection`, `frame.reflectionTarget`) draw the mirrored camera into a mipmapped non-multisampled target and sample it on lakes, smooth floors and wet-ground puddles with the same reuse cache, `updateEvery`, `pacing` and `mirrorOnly` levels as WebGL2.

## Object ids on both renderers

The WebGL2 renderer with render passes installed and the WebGPU renderer read object ids through the same two calls, so a caller awaits them without asking which backend draws. `await renderer.readObjectIds(frame)` draws the object id image and returns the bytes `gl.readPixels` gives for the WebGL2 object id pass: RGBA8, bottom row first, the id in red + 256 * green + 65536 * blue, background 0 with alpha 255. Parts are numbered by the WebGL2 batch order (`objectIdOrder` and `syncObjectIdOrder` in `src/object-id-order.js`), so the same part has the same id on both renderers. `await renderer.objectIdTable()` returns `{ names, nodes, parts }` like `passSupport.objectNames()` and `objectNodes()`. The pass draws every instance without multisampling. It culls back faces of single-sided parts, winds mirrored parts clockwise, and multiplies cutout alpha by part opacity scale and vertex alpha. Mask and blend parts leave see-through texels empty. Both renderers also draw `frame.pass` directly into the canvas (including `objectId`, `cryptomatte` and `wireframe`) and expose `passSupport` through `installRenderPasses(renderer)`.

The WebGPU read is asynchronous, because a GPU buffer maps asynchronously. The MCP preview awaits the ids for `scene_look` and `scene_review` labels and the penetration and floating overlays, reads them before it draws the lit frame, and draws and copies that frame with no wait in between. `scene_look` views (`wireframe`, `normals`, `depth`, `objectId`) and per-object motion blur run on WebGPU as well. `npm run parity:backends` compares the id images of the reference scenes and six stress scenes (repeated instances, a mirrored part, mask, blend, single-sided parts seen from behind, and all together) byte for byte and fails on an id that differs away from a silhouette. Keep stress parts apart: two instances with coplanar overlapping faces tie in depth, and the 24-bit WebGL2 buffer and the 32-bit float WebGPU buffer may break the tie differently.

## The MCP preview

`scene_look` draws on WebGPU when it can. The `crucible-mcp` server takes `--renderer auto` (the default) or `--renderer webgl2`. With `--backend gpu` and `auto`, the preview opens the shared WebGPU device once, and each scene that passes the support check draws on WebGPU. The look metadata says which renderer drew the picture:

```js
{ renderer: 'webgpu', graphics: 'WebGPU nvidia ampere', width: 960, height: 540, ... }
{ renderer: 'webgl2', rendererFallback: 'output framebuffers require WebGL2 (WebGL2 only)', ... }
```

`rendererFallback` gives the first reason the scene or the frame stayed on WebGL2. The preview keeps these on WebGL2 before it asks the support check: image sequences, reference images and wind environments. Mesh blends, line environments, the pixel grid and translatable `postPasses` run on WebGPU in the preview. Wet-ground puddles, the planar wet mirror and camera-local rain (`environment.rain`) run on WebGPU too. Frame overlays (`environment.frameOverlay`) composite directly onto the WebGPU swap chain after the frame finishes. Pattern textures and material snippets go through the support check like any other field. The WebGPU renderer uploads texture maps when it is built, so an edit that bakes new pattern maps builds a new one. Skinned, morphed, live-geometry and imported GLB parts draw on WebGPU. The renderer updates their joint palettes, morph weights and live vertex buffers in place. Image sequences and reference images have no WebGPU path yet. Built-in render pass views (`wireframe`, `normals`, `depth`, `objectId`) and per-object motion blur run on WebGPU. Float pass readbacks and timeline stage overrides stay on WebGL2. `profile` measures the WebGL2 renderer on purpose.

A frame or a look that needs WebGL2 keeps the scene on WebGL2 until its next edit, so all looks between two edits come from one renderer. The next edit checks again. A lost WebGPU device moves the scene to WebGL2 the same way. The preview then opens a fresh device in the background, and the first edit after it opens can draw on WebGPU again. `--backend cpu` always draws on WebGL2, because a software WebGPU adapter is slower than WebGL2 on SwiftShader. `scene_review` stays on WebGL2 for now.

A render job picks its device once, before the first frame, so a clip never changes device halfway. With the default `--renderer auto` a still or a video job draws on WebGPU when the support check passes for the scene. It asks for WebGL2 up front when its settings need it: `transparent`, `passes`, `mattes`, `png16` or `exr`, `loop`, and a timeline whose shots set their own look or hidden nodes, dip through a colour or crossfade, or add overlays. The result says which in `metrics.rendererFallback`. A timeline can dip through black on WebGPU. A direct frame can set `flatBackground` to an RGB clear colour in place of the sky or environment map. Timeline stage overrides still use WebGL2.

Two more places report the device. `scene_capabilities` carries `preview.renderer` (the renderer the server asks for, `auto` or `webgl2`) and `preview.lastDraw`, the `{ renderer, graphics, rendererFallback }` of the latest preview, review or job frame, or `null` before any scene has drawn. It never starts the browser just to answer. A render job writes `metrics.renderer` and, when the job stayed on WebGL2 for a reason, `metrics.rendererFallback`, next to `metrics.graphics`, so a person reading a result knows which device drew it.

On an RTX 3060, eight scenes that reach WebGPU (a box beside a sphere, and the chair, gear, mug, table, crates, dolly zoom and pack lit box recipes) drew at mean FLIP 0.0006 to 0.0054 between the two renderers at 960x540, below the 0.02 limit.

## The `<crucible-scene>` element

The element opens its renderer through the policy (`src/scene-pack-renderer.js`, loaded after the poster shows, so the entry stays small and a WebGL2-only page never loads the WebGPU code). `auto` takes WebGPU when the page has it, the scene passes `supportsWebGpuGlazeScene` and the first frame passes `supportsWebGpuGlazeFrame`, and WebGL2 otherwise. A `backend` attribute (or the page preference) picks one, and an explicit `webgpu` that cannot run raises `crucible-scene-error` instead of falling back. `element.device` and the `crucible-scene-ready` event carry the report.

The element asks WebGL2 for `depth: true`, which only the depth readback and the lens blur stage read. The WebGPU renderer draws depth of field itself, so the option is left out there. The WebGPU renderer takes the view transform from its options, so the element passes the scene's `viewTransform` as an option, as the parity page does. A canvas keeps the context type it was first asked for, so each attempt (WebGPU, then WebGL2) draws on a canvas of its own. A lost WebGPU device rebuilds the renderer from the scene in memory: the first loss opens a fresh WebGPU device, a second loss or a WebGPU frame that throws stays on WebGL2, and `crucible-scene-device` reports each rebuild. `npm run smoke:crucible-scene` packs scenes, draws each on both devices in headless Chrome, compares them by FLIP and destroys the WebGPU device twice under a live element.

## Page viewers and `createShowcaseViewer`

Every site viewer (`src/landing-scene.js`, `src/main.js`, `src/motion-player.js`, `src/nature-viewer.js`, `src/showcase.js`, `src/view2d.js`, `src/asset-viewer.js`, `src/file-scene.js`, `src/film-player.js`) and `createShowcaseViewer` (`src/showcase-viewer.js`) open renderers through `src/viewer-renderer.js`. Under `auto` or `?backend=`, each viewer checks `supportsWebGpuGlazeScene` and `supportsWebGpuGlazeFrame`. Supported scenes draw on WebGPU, while unsupported scenes fall back to WebGL2 with reasons in `device.tried`. Pages forced to `?backend=webgl2` or lacking WebGPU never download WebGPU modules.

Switching backends across scenes or recovering from device loss swaps in a fresh canvas element. The first WebGPU device loss retries on a fresh WebGPU device. A second loss or a failed WebGPU draw moves the viewer to WebGL2. `createShowcaseViewer` accepts a `backend` option and exposes the active report on `viewer.device`.

## One GPU device

Every WebGPU user shares one `GPUDevice`. It opens once with the largest limits the engine needs (10 storage buffers per stage and 1 GiB buffers, clamped to the adapter), so a bake that starts first and a renderer that starts later do not open a second device. When the device is lost, the next call opens a fresh one and `onLost` listeners hear about it.

## API

Import from `@codepawlhq/crucible/addons/device-policy`. The core entry does not import it.

- `BACKENDS`: `['webgpu', 'webgl2', 'wasm', 'cpu']`.
- `normalizeBackend(value, { feature, supports })`: returns the canonical value or throws an error that lists what to pass.
- `probeDevices()`: async, remembered per `navigator.gpu`, forgotten when the shared device is lost. Returns `{ webgpu: { available, gpu, software, limits, features, reason }, webgl2: { available, gpu, software }, wasm: { available } }`.
- `resolveBackends({ kind, requested, supports, probe, blocked })`: pure. Returns `{ requested, kind, candidates, skipped }`.
- `runWithBackends(candidates, runners, { requested, probe, skipped })`: tries each runner in order and returns `{ value, device }`. An explicit request does not fall back.
- `acquireDevice({ purpose, kind, backend, supports, blocked, minStorageBuffers, maxBufferBytes })`: returns `{ backend, gpuDevice, glContext, device, onLost(listener) }`. `onLost` returns a function that stops listening.
- `setBackendPreference(value)` and `backendPreference()`.

`src/webgpu-device.js` also gains `onWebGpuDeviceLost(listener)` and `summarizeWebGpuAdapter(adapter)`.

## Tests

`node --test tests/device-policy.test.js tests/webgpu-device.test.js` runs on a fake `navigator.gpu`. Real pixels and real devices need Chrome on a machine with a GPU; the `smoke:device-policy` script arrives with the renderer change.
