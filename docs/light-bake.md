# Light bake

`crucible/addons/light-bake` writes the light that bounces between surfaces into one lightmap texture per part. It is in the current source and not yet published. Recipes reach it through the `bake` section (see below), so MCP agents can bake without code (issue #55).

![A white room with red and green walls lit by one ceiling light, with wall colors bleeding onto the floor and block](https://crucible.codepawl.com/docs-media/light-bake-bleed.webp)

The picture shows a room after `bakeLightmaps`: one point light, two bounces, and soft color bleed from the red and green walls.

```js
import { bakeLightmaps } from 'crucible/addons/light-bake';

const { parts: bakedParts, report } = bakeLightmaps(parts, {
  pointLights: environment.pointLights,
  keyColor: environment.keyColor,
  lightDirection: environment.lightDirection,
}, { samples: 128, bounces: 2 });

const renderer = new CrucibleRenderer(canvas, bakedParts, rendererOptions);
```

The bake traces cosine-weighted paths from each texel through up to `bounces` reflections. Each hit adds its own emission and the direct light it receives from the point lights and the sun, with shadow rays. A texel stores that light times its own albedo.

Direct light is not baked. It stays live, so shadows and moving lights keep working. The stored light is only what has bounced at least once. A scene needs the same lights at run time that it gave the bake.

Spot lights take the cone and soft edge the renderer uses (`angle`, `penumbra`, default 0.15), with `range` and `radius` as for a point light. An area light is a rectangle that emits from its front side only, with the path tracer's `intensity * cosine / distance squared`. At most 8 spot and 7 area lights.

A hit is lit by one shadow ray per area light, to a point of the rectangle that changes on every call. The sequence is a hash of the call count, so it repeats exactly, and the many paths of a texel average the soft shadow. A scene without spot or area lights bakes the same bytes as before. An area light with `portal: true` is a window and emits nothing. The bake, the object reflection probes and the room bounce estimate leave it out, as the raster view does.

Not baked: the environment map (it already lights every surface at run time) and specular reflection. A metal part reflects no baked light. Fresnel and sheen are ignored.

## In a recipe

```json
{ "bake": { "preset": "standard" } }
```

`bake` takes a `preset` and optional `samples`, `bounces` and `texelsPerUnit` that override it. The `set-bake` operation does the same, and `null` clears it.

| Preset | samples | bounces | texelsPerUnit |
| --- | --- | --- | --- |
| `draft` | 32 | 1 | 3 |
| `standard` (default) | 128 | 2 | 6 |
| `fine` | 192 | 2 | 7 |

Ranges are 1 to 256 samples, 1 to 8 bounces and 1 to 12 texels per unit. The bake lights the rest pose with the recipe's point lights and key light (key colour times `keyIntensity`). The same recipe gives the same lightmap bytes.

### When it runs

The bake runs when the scene builds. It runs again only when a part, its matrix, a light, a material or the bake fields change. Camera edits, effects edits, motion seeks and renders reuse the result.

The time limit is 90 s when the bake runs on a worker (the MCP preview does this, so it blocks nothing). It is 20 s on the page's own thread when there is no Worker. A bake that passes its time limit fails the edit and leaves the scene as it was.

The preview's call deadline grows by 90 s for these calls. Other calls keep 30 s.

- A `scene_create` whose recipe has a `bake`.
- A `scene_apply` with `set-bake`.
- Any `scene_apply` while the active scene already has a bake, because an ordinary edit such as moving a part rebakes.

### When a bake cannot run

A rebake can fail to run because of a size limit. Three limits apply. One is the part cap. One is too many texels even at the lowest settings. One is the part cap of 1,024 for the irradiance grid and probes, which trace on the CPU. On a scene that already exists, this does not fail a `scene_apply`:

- The edit stays applied.
- The old bake is dropped, because it no longer fits the edited parts.
- The scene is drawn without baked light.
- The answer carries a `bake-skipped` diagnostic. It gives the reason and how to fit: fewer parts, or a lower `samples` or `texelsPerUnit`.

The next edit tries again, and a `set-bake` that fits bakes. A `scene_create` with a bake that cannot run still fails.

### What `scene_inspect` returns

`scene_inspect` returns `bake` with these fields:

| Field | Meaning |
| --- | --- |
| resolved fields | The preset and settings after resolving. |
| `used` | The samples, bounces and texelsPerUnit that were traced. |
| `reduced` | Whether the work budget cut the settings. |
| `texels`, `rayWork` | The size of the bake. |
| `seconds` | The run that made the lightmaps. |
| `bakedParts` | The parts that got a lightmap. |
| `skipped` | Name and reason of each part left out. |
| `reused` | Whether the scene kept its own bake. |
| `skippedLocalVolumes`, `warnings` | Only while the recipe has `environment.localVolumes`. The bake leaves volumes out. They are read from the recipe on every call, so adding or clearing one updates them without a rebake. `skippedLocalVolumes` lists index, shape and emissive. |

### Work budget

The unwrap gives the texel count before any ray is traced. The work of a bake is then plain arithmetic: path steps, which is texels x samples x bounces. It reads no clock and does not depend on machine speed, so the same recipe always resolves to the same numbers. A path step costs about 1.8 to 3.1 microseconds on the test machine. The number of lights did not change it, so it is not counted.

A preset that does not fit the budget is scaled down. An explicit setting that does not fit is scaled down only past a hard bound.

| Setting | Budget | How it is scaled down |
| --- | --- | --- |
| A preset (all three fields equal to `draft` or `standard`, and `fine` counts as `standard`) | 5 million path steps | Samples by a fifth and texelsPerUnit by a tenth, repeatedly, to a floor of 16 samples and texelsPerUnit 1. Then one bounce at a time, down to one bounce. |
| Explicit `samples`, `bounces` or `texelsPerUnit` (any combination that is not exactly a preset) | Hard bound of 24 million path steps | Only over the bound, the same way: samples by a fifth and texel density by a tenth, then one bounce at a time. |

A preset bakes any scene the explicit limit allows. At 5 million steps a bake takes 9 to 16 s of tracing on an idle machine, under the 20 s inline limit. A busy machine still finishes inside the 90 s worker limit. The demo room at `standard` runs at about 64 samples.

The hard bound is about 5 times the demo room at samples 96, bounces 2, texelsPerUnit 3, which bakes in 11 to 17 s. That bound and the real time limit cap explicit settings. A bake that passes its time limit fails with "The scene is unchanged. Try samples 128, or texelsPerUnit 3.5." That is half of what was asked. The clock decides only that failure, never what is traced.

When a bake is scaled down, `bake.used` shows what ran. `bake.reduced` is `true`, and `bake.reduction` says what was asked, what ran and how to ask for more (explicit settings). A house-sized scene gets some baked light instead of none.

A scene is refused only when it cannot fit at the floor: 16 samples (or what was asked if lower), 1 bounce and texelsPerUnit 1. The message says how many texels it needs against the 1,000,000 a bake takes, or the path steps against the bound. It asks for fewer parts or lights.

On the 56-part test room asked for 256 samples, 3 bounces and texelsPerUnit 12, the bake now runs at samples 83 and texelsPerUnit 7.09. That is 17.7 million path steps, with all 56 parts baked in 10.6 s. Before the budget it was 86.5 million steps and a refusal.

A node that hosts cloth is skipped like a hair host. The cloth simulation replaces its geometry every frame, so a lightmap built on the rest geometry would not follow it. The renderer also refuses a light map on geometry without `lightUvs`. Baked parts read every other material field live, so motion tracks on colour still work. The lightmap itself is fixed at the rest pose.

## GPU backend

```js
import { bakeLightmapsAsync } from 'crucible/addons/light-bake-gpu';

const { parts: bakedParts, report } = await bakeLightmapsAsync(parts, lighting, { backend: 'gpu', samples: 512, bounces: 2 });
```

`bakeLightmapsAsync` takes the same arguments and options as `bakeLightmaps` and resolves with the same `{ parts, report }`. The synchronous `bakeLightmaps` throws a `TypeError` for `gpu` and names this addon.

| `backend` | What it is |
| --- | --- |
| `cpu` | The default and the reference. |
| `gpu` | WebGL2. Named as for the path tracer's `backend`. |
| `webgpu` | The same texel bake as WGSL compute (the `bakeTexels` entry of `src/path-tracer-webgpu-kernel.js`, loaded only for this backend). It needs `navigator.gpu` instead of WebGL2. It takes the same options, limits and report fields (`gpu`, `gpuCompileSeconds`). It gives the same light as `gpu` to within float rounding. |

On `lit-interior` (28,784 texels, 512 samples, `bench/reference/bake-compare.mjs`, RTX 3060, one run on a loaded machine), the WebGPU bake takes 0.54 s against 0.76 s on WebGL2 once compiled. Its kernel compiles in 0.39 s against 9.1 s. The mean light differs by 0.0004 percent (gap share 0.0000035).

How a GPU bake works (`src/light-bake-gpu.js`, `src/path-tracer-gpu.js`):

1. It rasterizes the texels as the CPU bake does.
2. It sends all covered texels of all parts to the path tracer's kernel in one batch.
3. The kernel starts a cosine weighted path at each texel and follows `bounces` hits. It uses the tracer's own lights, materials and maps, and returns the light that arrives.
4. The albedo, smoothing, dilation, sky visibility and the baked parts come from the same code as on the CPU.

The GPU backend is its own addon (`crucible/addons/light-bake-gpu`), so the CPU bake and the core bundle do not carry it. Its requirements and limits:

- It needs a page with WebGL2 and float render targets (`EXT_color_buffer_float`, `EXT_float_blend`). It throws without them.
- It takes up to 1,024 parts where the CPU bake takes 256 (`MAX_GPU_BAKE_PARTS`). The texel and ray work limits are the same.
- It does not take a light with `affects`, because the kernel has no light linking. It does not take `skyOnly` either.
- `report` adds `gpu` and `gpuCompileSeconds`. The kernel compiles once per page.

The GPU result is not byte identical to the CPU one. The CPU gatherer treats every part as a diffuse surface. The kernel also follows specular lobes, clear coat and glass, and it draws other random numbers. On a room of diffuse surfaces the two agree to about 1 percent. A rough dielectric adds about 3 percent of light on the GPU and a glossy floor about 5 (see "Why the GPU light is brighter").

### Recipe bakes choose the backend themselves

A recipe `bake` built in a runtime on the GPU backend traces its lightmaps first on the native ray query tracer. That runtime is the MCP server's default, `scene_inspect` and render jobs. It needs [Cook](https://github.com/codepawl/cook/blob/main/README.md) installed and built. Then `bake.backend` is `native`. Its texel entry is `bakeTexels` in the same Vulkan kernel as the render jobs. A failed native bake falls back to the page's GPU kernel with `bake.backendNote`.

On `lit-interior` (28,784 texels, 256 samples, `bake-compare.mjs` with a `native` variant), the native bake took 0.26 s once compiled. WebGPU took 0.30 s and WebGL2 0.42 s. The native kernel compiles in 4 ms against 0.36 s and 8.2 s. The mean light is 0.12 percent above WebGL2 (gap share 0.0032). The first leg of a bake counts as one bounce, so the kernel runs `bounces - 1`.

The native bake traces fog and subsurface scattering as the native render job does. Without Cook the bake traces on the GPU when the page has WebGL2 with `EXT_color_buffer_float` and `EXT_float_blend`. Otherwise it traces on the CPU worker. These cases use the CPU:

- SwiftShader runtimes (`--backend cpu`).
- A recipe whose lights use `affects`.
- A GPU bake that fails.

`scene_inspect` reports `bake.backend` (`cpu` or `gpu`) and, for the GPU, `bake.gpu` and `bake.gpuCompileSeconds`. The CPU path is unchanged, so the same recipe gives the same bytes there. The irradiance grid and probes still trace on the CPU.

## How a part draws it

A baked part is a copy with new geometry and a new material. The input parts are not changed. A plain part (no maps, pattern, layers or emission) gets lightmap UVs from the `uv_unwrap` unwrap in channel 0. Its material gets these fields, so the renderer, its shaders and every scene without a bake stay as they are:

- `emissiveMap`, the lightmap (`srgb`, linear filter, clamped).
- `emissiveColor [1, 1, 1]`.
- `emission`, set to the brightest texel.

The unwrap leaves about two and a half texels between charts. A texel read at a chart edge is then the chart's own light and not its neighbour's. The smoothing finds neighbours by distance in the world, so the two sides of a chart seam average the same patch. A curved part, a sphere for one, shows no step where its charts meet. A part with more charts or a bigger gap takes a few percent more texels.

A part with texture maps, a pattern, layers or its own emission cannot lend its emissive map or its UV channel 0. It takes the light through the renderer's `lightMap` slot instead:

- Its geometry keeps `uvs` and gains `lightUvs`, the second UV set. The unwrap splits vertices along its seams. Each new vertex copies the `uvs` and `colors` of its source vertex.
- Its material keeps every field and gains `lightMap` (`srgb`, linear filter, clamped) and `lightMapScale` (the brightest texel).
- The texture holds the light that arrives, not the light times an albedo. The fragment shader adds `color * (1 - metallic) * lightMap * lightMapScale` under the existing shading. The pattern or texture (box projected or UV mapped) tints it at run time.
- The renderer uploads the two UV sets as one four-wide attribute. The shader branch, the sampler and the uniforms compile out of any scene with no `lightMap`.
- The bake traces such a part with its colour times the mean colour of its base map. A brick wall then reflects brick coloured light and not white light.

An opaque two-sided part (`doubleSided`) bakes each face on its own texels. The bake adds its back faces as reversed triangles with flipped normals, and the baked part is drawn one-sided. An opaque lampshade around a lamp has a lit inside and an outside lit only by the room, and the triangle count doubles. A two-sided part that lets light through (transmission or subsurface) keeps one texel for both faces, so a paper or cloth shade still glows on the outside.

These parts are skipped, with the reason in `report.skipped`:

- Transparent parts.
- A part with a map or layer map (clearcoat, anisotropy, sheen) that reads the second UV set (`TEXCOORD_1`). The bake would replace that set with the lightmap atlas.
- A material tag that draws its own look (water, fire, foliage).
- Skinned or morphing parts.
- A cloth sheet.
- A node that hosts a hair or particle system. Its geometry is rebuilt every frame and has no UVs, and the recipe bake marks these.

Skipped parts still block and reflect light.

GLB export writes `lightUvs` as `TEXCOORD_1`. It writes the light map as the emissive texture on `texCoord` 1, with the base colour factor as `emissiveFactor`. glTF has no light map slot, so a base colour texture does not tint it there. The export is an approximation for viewers, not for reference renders.

The path tracer ignores `lightMap` and `emissiveMap` on purpose. It traces indirect light itself, so reading a baked map would count the same light twice.

Export throws a `RangeError` naming `geometry.lightUvs` when a part has a `lightMap` or a map with `uvChannel: 1` but its geometry has no `lightUvs`. Otherwise the file would point at a `TEXCOORD_1` that is not written.

## Sky visibility alone

`bakeSkyVisibility(parts, lighting, options)` (or `bakeLightmaps` with `skyOnly: true`) shoots one cosine ray per sample from each texel. It writes only the occlusion map of the parts that see under 98 percent of the sky. It writes no light and shades nothing.

It takes a second where a bake takes seconds to a minute, and density barely matters (0.5 and 1.5 texels per unit scored the same). On `dark-shaft` and `temple-hall` it gives about half of the improvement a full bake gives (see "Closed rooms without a bake" in `bench/reference/README.md`). The recipe does not use it. A recipe asks for a closed room's bake because `scene_inspect` reports `closed-room-without-bake`.

## Ground bounce without a bake

An open scene with a floor gets the light the floor bounces without a bake and without a frame of extra cost. `groundBounceEnvironment(parts, environment)` from `crucible/addons/ground-bounce` does this in two steps:

1. It finds the floor: the lowest thin part that spans the scene, with a plain coloured, non-metal, opaque, untextured material.
2. It returns the environment with an `irradianceSource` on its map. That is a copy whose lower half is `albedo * (keyColor * keyIntensity * max(lightDirection.y, 0) / pi + sky irradiance on a level surface)`.

Only the diffuse light reads that copy. Walls and figures get the ground's light, while the background and the reflections keep the real sky. The floor is taken as unshadowed, level and infinite.

The environment is returned unchanged in these cases:

- There is no such floor.
- A part is baked, because its light map holds the bounce.
- The scene is a closed room.
- A point, spot or area light is present, because the term counts the sun and the sky only.
- There is no map.
- `environment.groundBounce` is `false`.

`automaticAlbedo` gives the colour of a floor the preview adds when no part forms one. `withGroundBounce(map, { albedo, keyColor, lightDirection })` is the same with the floor given by hand. On the `brick-flat` wall the mean luminance goes from 0.556 to 0.609 (Cycles 0.615). See "Ground bounce" in `bench/reference/README.md` for every scene.

## Irradiance grid

`bake: { preset: 'standard', irradianceGrid: true }` bakes a grid of diffuse light instead of lightmaps. The value can also be a node count from 8 to 40 along the longest side, the largest cube within the 65,536 node cap. `true` picks up to 48 along the longest side within 8,192 nodes, so the trace fits the bake's time limit.

`src/irradiance-grid.js` is a lazy module that loads with the bake. It places a node every cell of the parts' bounds. For each node it traces the light that surfaces send toward it along the six axis directions, with the bake's gatherer. The gatherer uses emission and direct light at every hit, `bounces` reflections and about a quarter of the preset's samples.

The six values become first order spherical harmonics per colour channel, stored in one RGBA16F 3D texture (three texels per node). A lit surface reads it with one trilinear lookup and its normal. The warm light a sunlit floor sends up to the walls and the ceiling then costs no ray per frame. A ray that leaves the scene adds nothing, so the sky stays with the environment map. The grid replaces lightmaps for the scene. Probes still run.

`bake: { irradianceGrid: true, gridFog: true }` lets the grid's paths scatter inside the scene's `volumeFog`. It is opt in and off by default, so a bake without it keeps its bytes. It needs `irradianceGrid` and a scene with fog.

A path scatters in the fog with the probability a photon would. It adds the sun at each scattering and goes on from the point, up to 8 scatterings. So the fog's bounce light reaches the walls. Use it for a sunlit closed room with fog. Measured against Cycles, it brings the sunlit halls closer and makes a dark shaft too bright, so leave it off there.

Grid details:

- Nodes inside a solid (most rays hit the back of a face) are filled from their neighbours. The lookup moves half a cell along the normal.
- A wall thinner than a cell can still leak light.
- The grid is static. It is traced again when the parts, the lights or the bake change. A part that moves does not move its bounce.
- The report is `bake.irradianceGrid` (`size`, `cellSize`, `nodes`, `solidNodes`, `seconds`).
- The sampler has its own texture unit, 16, so it works beside splat layers.
- A 3x3x3 [1 2 1] filter over the valid nodes' coefficients removes the low-frequency noise of each node's few samples.

## Reflection probes

A probe is the room around a point, traced once and prefiltered like an environment map (`createEnvironmentResources`). A glossy part then reflects the room and not only the sky. `crucible/addons/reflection-probes` holds placement and the renderer link.

The probe tracer runs on the CPU with the bake's ray tracer. It traces direct light, bounced light and emission. A ray that leaves the scene reads the environment map or the sky colours. A probe is 64 by 32 texels, 32 samples and 2 bounces. It is deterministic and takes about 0.2 to 0.3 s.

A probe placed by hand also lights the surfaces it sees with the diffuse light of the environment map. This does not apply to the automatic `room` probe, whose walls the sky does not reach. So a building seen from an open scene shows its colour and not black.

A part takes the nearest probe whose `radius` reaches the middle of its bounds, else the environment. A probe lights the specular term only. Diffuse stays with the environment and the bake. There is no parallax correction. A probe at the centre of a room is wrong near the walls.

```js
import { applyReflectionProbes } from 'crucible/addons/reflection-probes';
const { parts: probedParts } = applyReflectionProbes(parts, lighting, [{ position: [0, 1.5, 0], radius: 6 }], { environment, environmentMap: environment.map, rotation: environment.map.rotation });
```

In a recipe, `bake.probes` takes one of these values:

| Value | Meaning |
| --- | --- |
| `'room'` | One probe in the middle of the parts' bounds. It is kept only when at least 90 percent of its rays hit a part, so an open scene gets none. |
| A list of up to 4 `{ position, radius? }` | Probes you place. |
| `false` | Opts out. |

A recipe with `bake` gets `'room'` unless `probes` is set. A bake brings the probe along because the probe lowered the score of all three baked rooms below. The report has `bake.probes` (placed probes, `partsWithProbe`, `skipped`, `glb`). A probe is not written to GLB, because glTF has no standard for it.

A scene without a probe loads none of this, and its fragment shader is unchanged. The renderer links through the material field `environmentProbe`, which batches parts by probe, and one shader slot that only a probe scene fills. With a probe, the prefilter runs once when the first batch that uses it draws, and nothing after.

Glass that transmits light (`transmission` above 0, drawn by the liquid pass) reflects its probe too. A probe placed on a glass part shows the room in the glass at grazing angles instead of only the sky. The liquid pass binds the probe per batch and hands the environment back after its last batch.

A probe is a point, so a long wall sees the room from the probe's position. Put it in front of the wall. Only a part with a probe reflects it. Screen-space reflection is not in the core.

Score against Cycles (FLIP, GPU), from `npm run reference -- --skip-blender --probes ...`. Lower is better.

| Scene | No bake: without probe | No bake: with probe | Bake: without probe | Bake: with probe |
| --- | --- | --- | --- | --- |
| `lit-interior` | 0.5055 | 0.4791 | 0.1444 | 0.1213 |
| `brick-room` | 0.5102 | 0.4828 | 0.1515 | 0.1266 |
| `metal-room` | 0.5128 | 0.4520 | 0.1754 | 0.1537 |
| `material-spheres` | 0.1598 | 0.1740 | | |
| `metal` | 0.1868 | 0.2246 | | |

Open scenes get worse with a hand placed probe. The probe sits among the objects, and each sphere reflects itself where it should reflect the others.

An earlier note said the picture was byte identical with and without a probe on a baked room. That was wrong. Rendered side by side in one page, `metal-room` with a bake differs in 507,573 of 518,400 pixels between the two. The earlier report is not reproduced, and its cause was not found. A `--scene` run of `npm run reference` does not rescore, so an old score can be read as a new one.

Cost per frame (RTX 3060, `lit-interior`, medians of three alternating rounds of 200 frames, 960 by 540):

| Variant | Frame time |
| --- | --- |
| Plain | 1.73 ms |
| Bake | 1.90 ms |
| Bake and probe | 2.04 ms |
| Probe alone | 1.65 ms |

The spread between rounds of the same variant was 0.2 ms, so the bake and the probe cost little per frame. What the bake replaces is the path tracer for indirect light. That takes 106.7 s for `lit-interior` at 64 samples on the CPU, against about 6 s of bake once.

## Limits

| Option | Default | Range | Meaning |
| --- | --- | --- | --- |
| `samples` | 128 | 1 to 512 | Paths per texel. |
| `bounces` | 3 | 1 to 4 | Reflections followed by each path. |
| `texelsPerUnit` | 6 | 0.5 to 64 | Lightmap density in world units. |
| `maxResolution` | 128 | 4 to 256 | Largest lightmap side for one part. |
| `maxSeconds` | 60 | 1 to 600 | Wall-clock limit. Passing it throws. A bake never returns a partial result. |

Also checked before any ray is traced:

- At most 256 parts (1,024 for the irradiance grid and probes, which trace on the CPU).
- At most 200,000 triangles in total.
- At most 16 point lights.
- At most 1,000,000 texels.
- At most 400 million units of ray work (texels, samples, bounces and lights multiplied).
- Positions, indices, matrices, colours and lights must be finite and in range. An error names the field.

The result is deterministic. The same parts, lights and options give the same bytes, with no `Math.random` and no clock in the output. `report.seconds` is the only value that varies from run to run.

## Measured

The `lit-interior` reference scene (25,648 texels at the defaults) bakes in about 6 s in the page on an RTX 3060 machine. Its score against Cycles goes from 0.5055 to 0.1444 with the bake (`npm run reference -- --bake lit-interior`, details in `bench/reference/README.md`).

Frame time on the same scene is a median of 2.08 and 2.02 ms without the bake. With it, the medians are 1.88 and 1.66 ms.

The test used 960x540, 4 samples, 200 frames and two runs of each. So the bake costs no measurable draw time. It adds one texture read per baked part. `node bench/reference/frame-time.mjs lit-interior gpu` repeats it. The recipe path on a closed room with 8 boxes bakes 13,184 texels in 4.8 s at `standard`.

### GPU against CPU (issue #302)

`lit-interior` (28,784 texels at texelsPerUnit 6, 3 bounces), RTX 3060, headless Chrome, kernel already compiled, from `node bench/reference/bake-compare.mjs lit-interior '<variants>'`:

| Bake | Samples | Path steps | Seconds | Mean light against the CPU bake at 512 samples | Mean gap, share of that light |
| --- | --- | --- | --- | --- | --- |
| CPU | 512 | 44.2 M | 17.8 | 1.000 | 0 |
| CPU | 128 | 11.1 M | 6.7 | 1.002 | 0.018 |
| GPU | 128 | 11.1 M | 0.26 | 1.049 | 0.056 |
| GPU | 512 | 44.2 M | 0.70 | 1.054 | 0.055 |

The recipe preset `standard` resolves to 81 samples, 3 bounces and 4.86 texels per unit on this scene. That is 4.7 M path steps and 1.7 s on the CPU. The GPU bake at 512 samples runs 9.4 times those path steps in 0.70 s.

The kernel compiles once per page and that takes 7.4 s. This comes on top of the first GPU bake of a page.

The GPU light is about 5 percent above the CPU's. The gap does not shrink with samples (0.056 at 128, 0.055 at 512, against 0.018 for the CPU's own noise at 128), so it is a bias and not noise. The cause is the specular lobe, which the two backends model differently on purpose (see "Why the GPU light is brighter"). The baked `lit-interior` scores 0.1129 with the CPU bake and 0.0914 with the GPU bake at 512 samples (FLIP against the same Cycles frame, 960 by 540).

#### Why the GPU light is brighter (issue #412)

This was measured on a closed 8 m room with one lamp (6 walls, 4,098 to 1,836 texels each, `texelsPerUnit` 8, 3 bounces, RTX 3060). The table shows the light summed over all texels, GPU divided by CPU:

| Surfaces | GPU / CPU | Bounces and samples |
| --- | --- | --- |
| diffuse only (`ior` 1, no specular lobe) | 1.006 (floor 1.003, ceiling 1.001, walls 1.008 to 1.011) | 3 bounces, 512 samples |
| diffuse only, direct light of the first hit | 1.006 (floor 1.001, ceiling 1.000, walls 1.012 to 1.019) | 1 bounce, 512 samples |
| rough dielectric walls (`roughness` 1, default `ior` 1.5) | 1.029 (1.018 to 1.051 by part) | 3 bounces, 128 samples |
| the same with a glossy floor (`roughness` 0.25) | 1.048 (1.025 to 1.087 by part) | 3 bounces, 128 samples |

The CPU gatherer treats every part as a Lambertian surface of its diffuse albedo. The kernel evaluates the tracer's own material. The diffuse part shrinks by the Fresnel share. The specular lobe (a GGX lobe of F0 0.04 at the default `ior`, the colour for a metal) reflects light from the other surfaces towards the texel.

With the lobe switched off, the two backends agree to 0.6 percent over the room. The 0.1 to 1.9 percent that is left sits on the walls, not on floor and ceiling. It does not move with the lamp radius (0.05 or 0.001). It is not isolated.

The diffuse-only room ruled out every other suspect from #412:

- The first bounce's cosine weighting.
- Emission and sky, because neither is present.
- The bounce count, because both follow `bounces` hits.
- Russian roulette, which starts after the third hit, so it never runs at 3 bounces or fewer.
- A texel offset or a wrong normal, which would show on the diffuse room too.

Both backends are right for their own model. The GPU light is the one a path tracer such as Cycles also sees, so it scores nearer to Cycles on `lit-interior`. The CPU light is the diffuse-only reference. Use the CPU backend for a lightmap with no light from specular surfaces. Use the GPU backend when rooms hold glossy floors, metal or clear coat. `tests/light-bake-backends.test.js` keeps the diffuse agreement under 1 percent and the GPU's extra light on a glossy room above 1.5 percent.

## When to rebake

The bake is traced at the authored pose. A cache key covers the bake settings, the lights, the materials and the world matrix of every part. Any recipe edit that changes one of them traces again on the next build, so an edit never leaves a stale bake.

Motion is the exception. A motion track can move a light, the sun or a part after the bake was traced, and the baked light stays where it was. When a bake and motion both exist, `scene_inspect` compares the key at the sampled time with the baked key. It reports a `bake-stale` diagnostic when they differ. A scene without motion, or at a time where nothing moved, pays nothing and gets no warning. Material animation is not part of the check.

To fix it, choose one of these:

- Bake a pose that stays put. Keep lit lights and parts still, or animate only unlit things.
- Set `bake.rebake` to `true` with `set-bake`.

With `rebake`, a frame sampled at a pose whose key differs from the bake in use is lit by a bake traced at that pose. That covers the lights, the sun and the part matrices as motion sets them. The bake is kept by that key for the last 4 poses (least recently used leaves first). A seek back to a held pose, or a second render at the same time, traces nothing. `bake-stale` is gone because the bake is current, not because it is hidden.

The cost is one full bake per new pose. On the closed test room at the `draft` preset, that is about 0.7 to 0.8 s each on a loaded machine. A render that steps through many distinct poses (a moving lamp over 120 frames) pays that every frame. Keep rebake for a few key poses or short moves, and leave it off when the scene is final. An edit that does not change the authored pose still reuses the cache.

### What is reused (issue #3052)

A bake costs seconds, so two things outlive the scene that made them. They are kept by content and never by object identity:

- **The traced light.** A fingerprint of everything the trace read keeps the light. That is the geometry, matrix and material of every part, the lights, the sky and the bake settings. A scene built again from the same recipe finds its light and traces nothing. That covers a Studio load of the same file and an agent edit that changes nothing the bake reads. The cache holds the last 4 bakes and at most 128 MiB (the bytes of their lightmaps, unwraps and probe data). The least recently used leaves first, and a bake over the byte limit is not kept. `scene_inspect` still reports `bake.reused: false` for a fresh scene, because that flag says the scene itself kept its own bake.
- **The unwrap.** The chart layout depends on the geometry, the axis scale, the chart margin and two flags (two-sided, light-map slot). The cache keeps the last 256 unwraps, at most 96 MiB, by those. Moving a node, recolouring a material or changing a light does not unwrap again.

Each scene gets its own copy of what it finds. The cache keeps one copy and hands out another. A scene that edits or recycles its lightmaps cannot change what the next scene of the same recipe gets. The key reads every function-free value the bake reads. A value it cannot read (a function, a Set, a raw ArrayBuffer, a class instance) gives no key, and the bake then traces and keeps nothing.

Moving a part, changing a light or the sun, and changing a material colour all change the light a fresh build would find. The bake then runs again in full. Tracing only the part an edit can affect is not possible with identical output, because bounced light reaches every surface. Studio's `loadRecipe` builds a side copy of the file without a bake. It applies the difference to the scene on screen, so one load bakes at most once.

A glowing part whose bounds hold a point light does not shadow that light in the CPU bake. A bulb mesh around its lamp is an example. Shadow rays of the light pass through it, and the part still lights the room by its own emission. A part that does not glow (a shade) blocks the light as any wall does.

### An edit that shows before its bake (issue #3052)

Studio does not make an edit wait for its bake. A load or an edit of a scene that is already built swaps the scene in at once. The bake runs right after, in slices of about 8 ms on the same thread, like the near-coplanar search.

When the bake lands, the parts are staged again with the baked light, the floor sky and the object reflections. A fresh build stages them the same way. The geometry buffers and the texture bytes are equal. The swap counts as a topology change.

While the bake runs, the scene shows one of these, chosen by `createAgentScene` `options.deferBake` or `scene.setBakeDeferral(mode)`. Studio sets it from its `bakeWhileSettling` option.

- `'previous'` (Studio's default): a part the edit left alone keeps its baked light, floor sky and reflections. A part whose mesh changed is drawn without baked light. A moved node keeps the light it had at its old place until the bake lands. When a light is linked to parts (`affects` on a light, or `keyAffects`), this falls back to `'none'`.
- `'none'`: every part is drawn without baked light until the bake lands.
- `null` or Studio's `'wait'`: the edit waits for its bake.

`scene.bakePending` is true while a bake is out of date. `scene.settleBake()` finishes it now and returns whether it had to. Call it before an export or a still. `scene_inspect` shows `bake.pending: true` until the bake lands.

A later edit that changes nothing the bake reads (a camera move) keeps the running bake. One that changes an input drops it and starts again, so a drag does not trace each step. A size or time limit can stop a bake while it runs. The scene is then drawn without light and reports `bake-skipped`, because nobody waits to read an error.

A scene built from nothing still bakes before it returns. That covers `createAgentScene`, a render job, an MCP session and a Studio load that cannot be applied in place. `bake.rebake` scenes also bake before an edit returns.

Measured on the 57 node demo room at the real `draft` preset (CPU in Node, loaded machine, 3 runs):

| Edit | Returned after (before) | Returns after (now) |
| --- | --- | --- |
| Load that moves one node | 8.5 to 8.6 s | 0.5 to 2.8 s |
| Load that changes one material colour | 6.2 to 8.7 s | 0.9 to 1.4 s |

The bake settles after about 8.2 to 9 s (once 17.9 s on a busier machine) and equals a fresh build byte for byte.

Each step of the bake runs in slices of about 8 ms, so the page does not pause while the bake lands:

- The unwrap and the rasterize go part by part.
- The BVH build runs every 20,000 triangles.
- The lightmap smoothing and dilation run every few hundred texels.
- The reuse key goes part by part.
- The scene's own work on the baked parts runs before the bake lands. That is reflections, the floor sky trace and the coplanar ranks. The landing only swaps the parts.

On the demo room with its boolean geometry left out, the longest gap between two turns of the event loop fell during a settle. A move went from 2.9 to 3.8 s down to 47 to 67 ms. A recolour went from 0.6 to 2.9 s down to the same range. The target is 50 ms. These are 3 runs each on a loaded machine.

The pieces are generators: `buildTriangleBvhSteps`, `buildWorldSteps`, `planLightmapsSteps`, `rasterizeEntriesSteps`, `finishLightmapsSteps` and `applyFloorSkyVisibilitySteps`. Their plain functions drain them, so a fresh build, `'wait'`, `settleBake()` and a render job give the same bytes.
