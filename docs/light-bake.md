# Light bake

`crucible/addons/light-bake` writes the light that bounces between surfaces into one lightmap texture per part. It is in the current source and not yet published. Recipes reach it through the `bake` section (see below), so MCP agents can bake without code.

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

The bake traces cosine-weighted paths from each texel through up to `bounces` reflections. Each hit adds its own emission and the direct light it receives, with shadow rays. A texel stores that light times its own albedo.

Direct light is not baked. It stays live, so shadows and moving lights keep working. The stored light is only what has bounced at least once. A scene needs the same lights at run time that it gave the bake.

Spot lights take the cone and soft edge the renderer uses (`angle`, `penumbra`, default 0.15), with `range` and `radius` as for a point light. An area light is a rectangle that emits from its front side only. At most 8 spot and 7 area lights. An area light with `portal: true` is a window and emits nothing.

Not baked: the environment map, which already lights every surface at run time, and specular reflection. A metal part reflects no baked light. Fresnel and sheen are ignored.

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

The time limit is 90 s when the bake runs on a worker, as in the MCP preview. It is 20 s on the page's own thread when there is no Worker. A bake that passes its time limit fails the edit and leaves the scene as it was.

The preview's call deadline grows by 90 s for these calls. Other calls keep 30 s.

- A `scene_create` whose recipe has a `bake`.
- A `scene_apply` with `set-bake`.
- Any `scene_apply` while the active scene already has a bake, because an ordinary edit such as moving a part rebakes.

### When a bake cannot run

A rebake can fail to run because of a size limit. The limits are the part cap, too many texels at the lowest settings, and 1,024 parts for the irradiance grid and probes. On an existing scene this does not fail a `scene_apply`:

- The edit stays applied.
- The old bake is dropped, because it no longer fits the edited parts.
- The scene is drawn without baked light.
- The answer carries a `bake-skipped` diagnostic. It gives the reason and how to fit: fewer parts, or a lower `samples` or `texelsPerUnit`.

The next edit tries again. A `scene_create` with a bake that cannot run still fails.

### What `scene_inspect` returns

`scene_inspect` returns `bake` with these fields:

| Field | Meaning |
| --- | --- |
| resolved fields | The preset and settings after resolving. |
| `used` | The samples, bounces and texelsPerUnit that were traced. |
| `reduced`, `reduction` | Whether the work budget cut the settings, and what was asked against what ran. |
| `texels`, `rayWork` | The size of the bake. |
| `seconds` | The run that made the lightmaps. |
| `bakedParts` | The parts that got a lightmap. |
| `skipped` | Name and reason of each part left out. |
| `reused` | Whether the scene kept its own bake. |
| `backend`, `gpu`, `gpuCompileSeconds`, `backendNote` | Which backend traced it, see [GPU backend](#gpu-backend). |
| `pending` | `true` until a deferred bake lands. |
| `skippedLocalVolumes`, `warnings` | Only while the recipe has `environment.localVolumes`. The bake leaves volumes out, and `skippedLocalVolumes` lists index, shape and emissive. |

### Work budget

The work of a bake is path steps, which is texels x samples x bounces. It does not depend on machine speed, so the same recipe always resolves to the same numbers. A scene that does not fit the budget is scaled down instead of refused.

| Setting | Budget | How it is scaled down |
| --- | --- | --- |
| A preset (all three fields equal to `draft` or `standard`, and `fine` counts as `standard`) | 5 million path steps | Samples by a fifth and texelsPerUnit by a tenth, repeatedly, to a floor of 16 samples and texelsPerUnit 1. Then one bounce at a time, down to one bounce. |
| Explicit `samples`, `bounces` or `texelsPerUnit` | Hard bound of 24 million path steps | Only over the bound, the same way. |

At 5 million steps a bake takes 9 to 16 s of tracing on an idle machine, under the 20 s inline limit.

A bake that passes its time limit fails with a message that suggests half of what was asked.

When a bake is scaled down, `bake.used` shows what ran and `bake.reduced` is `true`. A house-sized scene gets some baked light instead of none. A scene is refused only when it cannot fit at the floor of 16 samples, 1 bounce and texelsPerUnit 1. The message says how many texels it needs against the 1,000,000 a bake takes, and asks for fewer parts or lights.

A node that hosts cloth is skipped like a hair host, because the cloth simulation replaces its geometry every frame. The renderer also refuses a light map on geometry without `lightUvs`. Baked parts read every other material field live, so motion tracks on colour still work. The lightmap itself is fixed at the rest pose.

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
| `webgpu` | The same bake as WGSL compute. It needs `navigator.gpu` instead of WebGL2 and gives the same light as `gpu` to within float rounding. |

On a 28,784 texel room at 512 samples, the WebGPU bake takes 0.54 s against 0.76 s on WebGL2. Its kernel compiles in 0.39 s against 9.1 s.

The GPU backend is its own addon, so the CPU bake and the core bundle do not carry it. Its requirements and limits:

- It needs a page with WebGL2 and float render targets (`EXT_color_buffer_float`, `EXT_float_blend`), or it throws.
- It takes up to 1,024 parts, with the CPU bake's texel and ray limits.
- It takes no light with `affects`, because the kernel has no light linking, and no `skyOnly`.
- `report` adds `gpu` and `gpuCompileSeconds`, and the kernel compiles once per page.

The GPU result is not byte identical to the CPU one. The CPU bake treats every part as a diffuse surface, while the kernel also follows specular lobes, clear coat and glass. On a room of diffuse surfaces the two agree to about 1 percent. A rough dielectric adds about 3 percent of light on the GPU and a glossy floor about 5.

Use the CPU backend for a lightmap with no light from specular surfaces. Use the GPU backend when rooms hold glossy floors, metal or clear coat, because it scores nearer to a path tracer.

### Recipe bakes choose the backend themselves

A recipe `bake` built in a runtime on the GPU backend traces first on the native ray query tracer. That runtime is the MCP server's default, `scene_inspect` and render jobs. It needs [Cook](https://github.com/codepawl/cook/blob/main/README.md) installed and built. Then `bake.backend` is `native`.

A failed native bake falls back to the page's GPU kernel with `bake.backendNote`.

The native bake is the fastest. On a 28,784 texel room at 256 samples it took 0.26 s. WebGPU took 0.30 s and WebGL2 0.42 s. It also traces fog and subsurface scattering as the native render job does.

Without Cook the bake traces on the GPU when the page has WebGL2 with `EXT_color_buffer_float` and `EXT_float_blend`. Otherwise it traces on the CPU worker. These cases use the CPU:

- SwiftShader runtimes (`--backend cpu`).
- A recipe whose lights use `affects`.
- A GPU bake that fails.

`scene_inspect` reports `bake.backend` (`cpu` or `gpu`). The CPU path is unchanged, so the same recipe gives the same bytes there. The irradiance grid and probes still trace on the CPU.

## How a part draws it

A baked part is a copy with new geometry and a new material. The input parts are not changed. A plain part (no maps, pattern, layers or emission) gets lightmap UVs in channel 0. Its material gets these fields, so every scene without a bake stays as it is:

- `emissiveMap`, the lightmap (`srgb`, linear filter, clamped).
- `emissiveColor [1, 1, 1]`.
- `emission`, set to the brightest texel.

A curved part, a sphere for one, shows no step where its charts meet. A part with more charts takes a few percent more texels.

A part with texture maps, a pattern, layers or its own emission takes the light through the renderer's `lightMap` slot instead:

- Its geometry keeps `uvs` and gains `lightUvs`, the second UV set.
- Its material keeps every field and gains `lightMap` (`srgb`, linear filter, clamped) and `lightMapScale` (the brightest texel).
- The texture holds the light that arrives, not the light times an albedo. The pattern or texture tints it at run time.
- The bake traces such a part with its colour times the mean colour of its base map. A brick wall then reflects brick coloured light and not white light.

An opaque two-sided part (`doubleSided`) bakes each face on its own texels, and the triangle count doubles. An opaque lampshade around a lamp has a lit inside and an outside lit only by the room. A two-sided part that lets light through (transmission or subsurface) keeps one texel for both faces, so a paper or cloth shade still glows on the outside.

These parts are skipped, with the reason in `report.skipped`:

- Transparent parts.
- A part with a map or layer map (clearcoat, anisotropy, sheen) that reads the second UV set (`TEXCOORD_1`).
- A material tag that draws its own look (water, fire, foliage).
- Skinned or morphing parts.
- A cloth sheet.
- A node that hosts a hair or particle system.

Skipped parts still block and reflect light.

GLB export writes `lightUvs` as `TEXCOORD_1` and the light map as the emissive texture on `texCoord` 1. glTF has no light map slot, so the export is an approximation for viewers, not for reference renders. Export throws a `RangeError` naming `geometry.lightUvs` when a part has a `lightMap` or a map with `uvChannel: 1` but no `lightUvs`.

The path tracer ignores `lightMap` and `emissiveMap` on purpose. It traces indirect light itself, so reading a baked map would count the same light twice.

## Sky visibility alone

`bakeSkyVisibility(parts, lighting, options)` (or `bakeLightmaps` with `skyOnly: true`) shoots one cosine ray per sample from each texel. It writes only the occlusion map of the parts that see under 98 percent of the sky. It writes no light and shades nothing. It takes a second where a bake takes seconds to a minute. The recipe does not use it.

## Ground bounce without a bake

An open scene with a floor gets the light the floor bounces without a bake and without a frame of extra cost. `groundBounceEnvironment(parts, environment)` from `crucible/addons/ground-bounce` finds the floor, which is the lowest thin part that spans the scene, with a plain colored, non-metal, opaque, untextured material. It returns the environment with an `irradianceSource` on its map. The lower half of that copy is the floor's albedo times the sun and sky light on a level surface.

Only the diffuse light reads that copy. Walls and figures get the ground's light, while the background and the reflections keep the real sky. The floor is taken as unshadowed, level and infinite.

The environment is returned unchanged in these cases:

- There is no such floor.
- A part is baked, because its light map holds the bounce.
- The scene is a closed room.
- A point, spot or area light is present, because the term counts the sun and the sky only.
- There is no map.
- `environment.groundBounce` is `false`.

`automaticAlbedo` gives the colour of a floor the preview adds when no part forms one. `withGroundBounce(map, { albedo, keyColor, lightDirection })` is the same with the floor given by hand.

## Irradiance grid

`bake: { preset: 'standard', irradianceGrid: true }` bakes a grid of diffuse light instead of lightmaps. The value can also be a node count from 8 to 40 along the longest side, within the 65,536 node cap. `true` picks up to 48 along the longest side within 8,192 nodes, so the trace fits the bake's time limit.

For each node of the parts' bounds, the bake traces the light that surfaces send toward it along the six axis directions. The values become first order spherical harmonics per colour channel in one 3D texture. A lit surface reads it with one trilinear lookup and its normal. The warm light a sunlit floor sends up to the walls and the ceiling then costs no ray per frame.

A ray that leaves the scene adds nothing, so the sky stays with the environment map. The grid replaces lightmaps for the scene. Probes still run.

`bake: { irradianceGrid: true, gridFog: true }` lets the grid's paths scatter inside the scene's `volumeFog`, up to 8 scatterings. It is off by default and needs `irradianceGrid` and a scene with fog. Use it for a sunlit closed room with fog. It makes a dark shaft too bright, so leave it off there.

Grid details:

- Nodes inside a solid are filled from their neighbours.
- A wall thinner than a cell can still leak light.
- The grid is static. It is traced again when the parts, the lights or the bake change. A part that moves does not move its bounce.
- The report is `bake.irradianceGrid` (`size`, `cellSize`, `nodes`, `solidNodes`, `seconds`).

## Reflection probes

A probe is the room around a point, traced once and prefiltered like an environment map. A glossy part then reflects the room and not only the sky. `crucible/addons/reflection-probes` holds placement and the renderer link.

The probe tracer runs on the CPU. It traces direct light, bounced light and emission. A ray that leaves the scene reads the environment map or the sky colours. A probe is 64 by 32 texels, 32 samples and 2 bounces. It takes about 0.2 to 0.3 s.

A part takes the nearest probe whose `radius` reaches the middle of its bounds, else the environment. A probe lights the specular term only. Diffuse stays with the environment and the bake. There is no parallax correction, so a probe at the centre of a room is wrong near the walls. Put it in front of a long wall. Glass that transmits light reflects its probe too.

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

A recipe with `bake` gets `'room'` unless `probes` is set. The report has `bake.probes` (placed probes, `partsWithProbe`, `skipped`, `glb`). A probe is not written to GLB, because glTF has no standard for it.

A probe helps baked rooms and hurts open scenes. Against Cycles (FLIP, lower is better), `lit-interior` goes from 0.1444 to 0.1213 with a probe on top of a bake. Open scenes get worse with a hand placed probe, because each sphere reflects itself where it should reflect the others. A probe costs about 0.1 ms per frame at 960 by 540.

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

The result is deterministic. The same parts, lights and options give the same bytes. `report.seconds` is the only value that varies from run to run.

A reference room of about 25,000 texels bakes in about 6 s in the page, and the bake costs no measurable draw time. It adds one texture read per baked part.

## When to rebake

The bake is traced at the authored pose. A cache key covers the bake settings, the lights, the materials and the world matrix of every part. Any recipe edit that changes one of them traces again on the next build, so an edit never leaves a stale bake.

Motion is the exception. A motion track can move a light, the sun or a part after the bake was traced, and the baked light stays where it was. When a bake and motion both exist, `scene_inspect` reports a `bake-stale` diagnostic if the key at the sampled time differs from the baked key. Material animation is not part of the check.

To fix it, choose one of these:

- Bake a pose that stays put. Keep lit lights and parts still, or animate only unlit things.
- Set `bake.rebake` to `true` with `set-bake`.

With `rebake`, a frame sampled at a new pose is lit by a bake traced at that pose. The last 4 poses are kept, so a seek back to a held pose traces nothing. The cost is one full bake per new pose, about 0.7 to 0.8 s on a small room at `draft`. A render that steps through many distinct poses pays that every frame. Keep rebake for a few key poses or short moves, and leave it off when the scene is final.

### What is reused (issue #3052)

A bake costs seconds, so two things outlive the scene that made them. They are kept by content, never by object identity:

- **The traced light.** A scene built again from the same recipe finds its light and traces nothing. That covers a Studio load of the same file and an agent edit that changes nothing the bake reads. The cache holds the last 4 bakes and at most 128 MiB. `scene_inspect` still reports `bake.reused: false` for a fresh scene, because that flag says the scene itself kept its own bake.
- **The unwrap.** The cache keeps the last 256 unwraps, at most 96 MiB. Moving a node, recolouring a material or changing a light does not unwrap again.

Each scene gets its own copy of what it finds, so one scene cannot change what the next gets.

Moving a part, changing a light or the sun, and changing a material colour all run the bake again in full. Bounced light reaches every surface.

A glowing part whose bounds hold a point light does not shadow that light in the CPU bake. A bulb mesh around its lamp is an example. The part still lights the room by its own emission. A part that does not glow, such as a shade, blocks the light as any wall does.

### An edit that shows before its bake (issue #3052)

Studio does not make an edit wait for its bake. A load or an edit of a scene that is already built swaps the scene in at once. The bake runs right after, in slices of about 8 ms on the same thread, so the page does not pause. When the bake lands, the parts are staged again with the baked light, the floor sky and the object reflections.

While the bake runs, the scene shows one of these, chosen by `createAgentScene` `options.deferBake` or `scene.setBakeDeferral(mode)`. Studio sets it from its `bakeWhileSettling` option.

- `'previous'` (Studio's default): a part the edit left alone keeps its baked light, floor sky and reflections. A part whose mesh changed is drawn without baked light. A moved node keeps the light it had at its old place until the bake lands. When a light is linked to parts (`affects` on a light, or `keyAffects`), this falls back to `'none'`.
- `'none'`: every part is drawn without baked light until the bake lands.
- `null` or Studio's `'wait'`: the edit waits for its bake.

`scene.bakePending` is true while a bake is out of date. `scene.settleBake()` finishes it now and returns whether it had to. Call it before an export or a still. `scene_inspect` shows `bake.pending: true` until the bake lands.

A later edit that changes nothing the bake reads (a camera move) keeps the running bake. One that changes an input drops it and starts again, so a drag does not trace each step. A size or time limit can stop a bake while it runs. The scene is then drawn without light and reports `bake-skipped`.

A scene built from nothing still bakes before it returns. That covers `createAgentScene`, a render job, an MCP session and a Studio load that cannot be applied in place. `bake.rebake` scenes also bake before an edit returns.

On a 57 node room at `draft`, a load that moves one node returns in 0.5 to 2.8 s, not 8.5 s. A material colour change returns in 0.9 to 1.4 s, not 6 to 9 s. The settled bake equals a fresh build byte for byte.
