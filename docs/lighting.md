# Local lighting

Available from version `0.4.0`.

`CrucibleRenderer` accepts lighting in its existing `environment` option. `frame.environment` overrides selected fields for each frame. Lights use world-space positions and linear RGB colors. Use meters consistently when authoring a physically scaled scene.

![Three objects on a floor lit by one warm point light with a dim sun](https://crucible.codepawl.com/docs-media/lighting-point-light.webp)

One warm `pointLights` entry lights the floor, and the sun and fill stay low so the point light shows.

```js
const renderer = new CrucibleRenderer(canvas, parts, {
  ground: false,
  world: true,
  hdr: true,
  environment: {
    lightDirection: [-0.8, 0.5, 0.3],
    keyIntensity: 0.7,
    fillIntensity: 0.35,
    ambientIntensity: 0.45,
    pointLights: [{
      position: [0, 3.34, -1],
      color: [1, 0.71, 0.43],
      intensity: 18,
      radius: 0.08,
      range: 9,
    }],
  },
});

renderer.render({ eye: [0, 2, 5], target: [0, 1, 0], fov: 40 });
```

With `world: true` the default `environment.fogDensity` is 0.006 per unit, which hazes a model 100 to 600 units wide into milky haze. Set a lower `fogDensity` for a large scene.

## Light controls

`keyIntensity` scales the existing shadowed directional light. `keyColor` optionally replaces its linear RGB radiance color. `fillIntensity` scales the two existing fill/rim lights. `ambientIntensity` scales procedural reflection and hemisphere fill. Each intensity defaults to one, preserving previous lighting when no controls are supplied. Set all three to zero to isolate local lights on standard PBR surfaces.

These controls do not disable the sky, emission, fog or special procedural floor/fire/smoke shading. They also scale foliage transmission, water reflection and the directional water glint. Without an environment map, reflections remain the procedural studio approximation. See [Environment maps (IBL)](#environment-maps-ibl) to light from a loaded HDR.

## Environment maps (IBL)

An equirectangular HDR image can replace the procedural studio reflection and the fixed ambient term. Poly Haven CC0 HDRIs at 1k or 2k work well; larger files only cost load time.

```js
import { CrucibleRenderer } from 'crucible';
import { loadHdri } from 'crucible/addons/hdri';

const map = await loadHdri('/studio_small_09_1k.hdr', { intensity: 1, rotation: 0.6 });
const renderer = new CrucibleRenderer(canvas, parts, { hdr: true, environment: { map } });
```

`loadHdri(url, options)` fetches and parses a Radiance `.hdr` (RGBE, `-Y height +X width`, flat, old-format run-length or run-length scanlines) and returns the descriptor. Like three.js, it leaves an `EXPOSURE=` header line out of the pixel values; scale with `intensity` instead. To build one from your own data, call `createEnvironmentMap({ width, height, data, intensity, rotation, showBackground, backgroundBlur })`, where `data` is a `Float32Array` of linear RGB or RGBA, top row first. In a map built this way the image centre looks toward -Z (an authored HDRI is turned first, see below), `rotation` turns it about +Y in radians (0 to 1,000,000 as a finite number), `intensity` is 0 to 1000, `backgroundBlur` is 0 to 1.

An HDRI faces the way it does in three.js (`EquirectangularReflectionMapping`) and Blender Cycles (default mapping): at `rotation` 0 the file's column 0.25 is seen toward -Z, the centre column toward +X, and the image turns clockwise seen from above. `loadHdri`, `registerCatalogEnvironment` and so `environment.hdri` turn the rows a quarter of the width as they load (`src/environment-orientation.js`), so the samplers, the path tracers, Cook and the probes keep one convention. Maps built with `createEnvironmentMap` from your own rows are used as given. A scene made before 0.21.0 gets its old look back with `environmentRotation` + `Math.PI / 2`. `tests/environment-orientation.test.js` pins the test spot; the table in the pull request for #1371 lists where it appeared in each renderer.

`sunFromEnvironmentMap(map)` finds the sun in an outdoor map: the brightest 3 by 3 block, then the luminance-weighted centre of the pixels within 10 degrees of it that reach half its brightness. It returns `{ lightDirection, keyColor, keyIntensity }` with `rotation` applied, or `null` when the peak is under 20 times the mean luminance (overcast). `keyLightFromHdri(map, { min, max })` (each corner three finite numbers, else it throws a TypeError) wraps it for a scene box and returns `{ environment: { lightDirection, keyColor, keyIntensity }, shadowBounds }`, so `new CrucibleRenderer(canvas, parts, { environment: { map, ...lit.environment }, shadowBounds: lit.shadowBounds })` gets sun shadows with no hand-tuned numbers. `keyIntensity` is an estimate (sun irradiance over pi); tune it by eye. On Poly Haven san_giuseppe_bridge_4k with `rotation` pi the direction is 0.04 degrees from the hand-tuned one.

Set `environment.map` in the constructor or in `frame.environment`. Maps spread from one created map, such as `{ ...map, rotation: time }`, reuse its GPU textures, so rotation animates for free. Passing a different map prefilters it on first use, and `map: null` returns to studio lighting. With no map the output is pixel-identical to before.

When a map is set:

- Standard PBR surfaces take specular reflection by roughness from a GGX-prefiltered chain and diffuse ambient from an exact cosine convolution of the map (a 64 by 32 irradiance grid, read by normal), with a split-sum BRDF lookup. `ambientIntensity` and occlusion maps still scale it.
- Liquid reflections sample the same chain.
- `showBackground: true` draws the map behind the scene in studio and world mode, blurred by `backgroundBlur`. It is skipped on transparent canvases.
- Key, fill and point lights still add direct light. Set `keyIntensity` and `fillIntensity` to zero to light a scene from the map alone.
- The procedural floor, water tag, fire and smoke keep their own shading.

Cost and memory: prefiltering runs once when a map is first used, not per frame (about 30 ms for a 512x256 map on an RTX 3060 after shader compilation, plus about 0.6 s of first-use shader compile). The renderer keeps a half-float chain of at most 1024 wide (about 8 MB for 1024x512, 1.4 MB for 512x256) and a 128x128 BRDF lookup, and counts both in the memory budget. The source upload is freed after prefiltering. A 2048x1024 source briefly needs about 11 MB of GPU memory and 32 MB of CPU memory while loading. Maps need `EXT_color_buffer_float`; without it the constructor throws.

Limits: the diffuse term is the map's cosine-weighted light by direction, so a very small intense sun gives soft diffuse light and no shadow. Before 0.21.0 it was a nine-term spherical harmonic fit, which on a map with a strong sun was off by up to 50 percent in the shade (it rang); the grid is within 4 percent of the exact integral on `assets/looks/sky-clouds.hdr` (`tests/environment-irradiance-grid.test.js`). The grid is built on the CPU from the map averaged down to at most 128 by 64 (about 30 ms) and shares the texture of the split-sum lookup, so a lit program needs no extra sampler and the GPU cost grows by 98 KB. The light shading preset still uses the first four spherical harmonic terms. Use the key light for sun shadows. Reflections have no parallax or occlusion, and the procedural water tag does not use the map.

## Point lights

At most 16 lights are supported per frame. Each light supplies `position`. Optional fields default to white `color`, `intensity: 1`, `radius: 0.05` and unlimited `range: 0`. `softFalloff: true` (point and spot lights, default false) makes a light with a radius an oriented disk facing the shaded point, as Blender's Soft Falloff; only the native `cycles` path tracer draws it, every other renderer keeps the sphere ([Cycles parity](https://github.com/codepawl/crucible/blob/main/docs/cycles-parity.md#soft-falloff-lights-1060)).

The light uses inverse-square falloff outside its radius. Doubling distance reduces incoming illumination to one quarter before material response. Intensity follows the candela convention for a point source, but the renderer's existing exposure and environment are not a calibrated photographic pipeline.

Radius limits near-source attenuation to avoid a singularity. It does not create an area emitter or soften shadows. Range zero preserves unlimited falloff. A shadow casting light draws its shadow out to its range, but never less than 0.1 m. A positive range smoothly fades the light to zero using `(max(1 - (distance / range)^4, 0))^2`. This artistic cutoff changes physical falloff near the range boundary.

Inputs must be finite numbers. Positions are within ±1,000,000 scene units. Colors are within zero and one. Intensity is within zero and 100,000. Radius is between 0.001 and 1,000,000. Range is zero or between 0.001 and 1,000,000.

Key/fill/ambient intensity is between zero and 100. Key color components are between zero and 1,000. Large coordinates still inherit Float32 rendering precision limits.

A point light casts a shadow only with `castShadow: true` (see [Local shadows](#local-shadows)); without it the light can illuminate through opaque walls. The original directional shadow map remains in use. Source-only [volume fog](https://crucible.codepawl.com/volumetric.md) receives directional scattering and shadows. Point-light scattering and indirect bounces remain unfinished.

## Spot lights

`environment.spotLights` holds at most eight lights. Each has `position` and `direction` (any nonzero length). Optional fields: `angle` (outer half angle in radians, 0.01 to just under pi/2, default pi/4), `penumbra` (0 to 1, default 0.15), `color`, `intensity`, `radius`, `range`, `castShadow` and `softFalloff`, with the point light defaults and limits.

`intensity` is candela, so a spot light and a point light of the same intensity give the same light inside the cone. The cone mask is a smoothstep from the outer cosine to `outer + (1 - outer) * penumbra`, which is Blender's spot blend, so a `bench/reference` Blender spot with `spot_size = 2 * angle` and `spot_blend = penumbra` matches. Falloff, `radius` and `range` work as for point lights.

## Area lights

`environment.areaLights` holds at most seven rectangles (see "Light counts and frame cost" below for why seven). Each has `position` (the center), `direction` (the side it emits to), `width` and `height` in scene units, and optional `up`, `color` and `intensity`. The width axis is `up x direction`, so a downward panel with `up: [0, 0, 1]` has its width along X. `intensity` is the candela of the whole rectangle seen head on, and the light has Lambert emission, so it fades with the cosine to the side.

Method: representative point, not a light-transform lookup table. The closest point of the rectangle to the shaded point stands in for the source, and the light is `intensity * cos(emission) / (d^2 + area / pi)`. The `area / pi` term keeps it finite at the surface and equals a disc source on its axis. Measured against Cycles on a white plane, a Blender area light of W watts matches `W / pi` candela, and this formula is within 1.2 percent on the axis for 1 m and 2 m squares from 0.2 m to 2 m away (measured). Off-axis error and the shape of a specular highlight are not measured: the highlight is a point highlight from the representative point, so a large panel does not give a stretched reflection. A rectangle seen from behind gives no light. An area light casts a shadow only with `castShadow: true` (see [Soft area shadows, soft sun and IES profiles](#soft-area-shadows-soft-sun-and-ies-profiles)).

## A light's own bounce limit

A point, spot or area light takes `maxBounces`, and the sun takes `environment.sunMaxBounces`: a whole number from 0 to 254 that stops the light after that many bounces, as the `max_bounces` of a Cycles light. A light with limit 2 adds direct light at the camera hit and the first two bounces, and a bounced ray that reaches it counts only from those same vertices. The scene's own bounces still apply on top. Leave it out for no limit, which is the default and draws what it always did. Anything but a whole number in range stops the build with the range to pass.

Only the native `cycles` path tracer reads it; the other tracers run every light to the scene's bounces, and `describeIgnoredFeatures` says so. The Blender add-on writes it for a light whose own limit is below the scene's, so a Blender scene with a sun limited to 2 bounces (the Classroom) exports the limit instead of a note. Cook keeps it in bits 8 to 15 of the light record's flags ([FORMAT-v2.md](https://github.com/codepawl/cook/blob/main/FORMAT-v2.md)). Cycles parity: [the Classroom sun gap](https://github.com/codepawl/crucible/blob/main/docs/cycles-parity.md).

## Light counts and frame cost

A frame takes at most 16 point lights, 8 spot lights and 7 area lights, and `agent-look`, the scene capabilities (`maxPointLights`, `maxSpotLights`, `maxAreaLights`) and the light bake use the same numbers. The three limits and the sun share the 32 bits of the light-linking mask, which is why the area limit is 7 and not 8: 1 + 16 + 8 + 7 fills all 32 bits. The uniform storage is not the constraint: the light arrays live in two std140 uniform blocks (`LightData`, about 3.8 KiB, and `LightProfiles`, 3.75 KiB, only with the light-shapes addon), which count against `MAX_UNIFORM_BLOCK_SIZE` (at least 16 KiB on every WebGL 2 device) and not against the fragment uniform vectors. Phones with a Qualcomm Adreno GPU expose only 256 of those vectors, and keeping these arrays in the default block took 439 packed rows with the light shapes on, so the shader did not link there (#3309). `tests/fragment-uniform-budget.test.js` counts the packed rows of the main fragment shader and keeps it 16 rows below 256. Raising one limit means widening the mask for every shader, or giving bits back from another kind; neither was done. A list over its limit throws an error that names the limit, this reason and the ways around it: merge lights into a wider or brighter one, light the room with an HDRI or emissive parts, or render with `backend: native`, which takes 256 lights and ignores the mask. Every light is added in a loop in the fragment shader, so a frame costs about the same for each light whether or not it reaches a pixel; a `range` lets the loop skip a light that is out of reach.

Measured on an RTX 3060 at 960x540 with 4 samples, a server hall of 49 boxes drawn with the lights spread over the ceiling (`node bench/lighting/frame-time.mjs gpu`, median of 3 runs of 200 frames each, below-normal priority; the machine was shared with other jobs, so read the spread as load). The 32 point light and 8 area light rows come from a run with the limits raised for the measurement:

| Lights | Median frame time |
| --- | --- |
| none | 1.07 ms |
| 8 point | 1.42 ms |
| 16 point | 1.81 ms |
| 32 point | 2.38 ms |
| 4 area | 1.28 ms |
| 7 area | 1.32 ms |
| 8 area | 1.38 ms |
| 12 point and 7 area | 1.88 ms |
| 16 point and 7 area | 1.92 ms |
| 32 point and 8 area | 2.53 ms |
| 32 point with `range: 6` | 1.63 ms |

A point light costs about 0.04 to 0.05 ms and an area light about 0.04 ms at this size, and a software rasterizer (SwiftShader, one run) shows the same order: 134 ms with no lights, 172 ms with 16 point lights and 246 ms with 12 point and 7 area lights. 32 point lights would have cost 2.4 ms and fit a uniform block, but they do not fit the mask without dropping spot or area lights, so the limit stays at 16. Point lights are not culled by tile or cluster; that would pay off at hundreds of lights, which the bit mask and the uniform arrays could not hold anyway.

`node bench/lighting/frame-time.mjs gpu --each-light` draws the hall with 12 point and 7 area lights and again without each light in turn; every removal changes the picture (checked on the software rasterizer).

The colour program rebuilds the sun shadow coordinate in the fragment shader from the world position, which it already interpolates, instead of carrying it as a fourth varying (`fragmentShadowPosition`, internal). On meshes with about one triangle per pixel every varying costs setup and interpolation per fragment: on a 5.2 million triangle scan at 1280 by 720 with 4 samples the opaque pass took 13.5 ms and now takes 11.5 ms (#1163). The picture is the same to within 1 of 255 on 63 pixels of 921,600.

## Bounced light in a lamp-lit room

A closed room lit by point, spot or area lights gets the light its walls bounce without a bake and at no cost per frame. `groundBounceEnvironment(parts, environment)` (`crucible/addons/ground-bounce`, the same call that adds the floor's bounce) finds the room with the closed-room ray test, measures the area of the faces that look at the middle of the scene and their mean albedo (colour times texture mean, per channel), and sets `bounce` on the environment map. With lamp flux `F` (point `4 pi I`, spot `2 pi (1 - cos angle) I`, area `pi I`, summed over the lamps inside the room), area `A` and albedo `rho`, the bounce is `0.8 * F / pi * rho / (A * (1 - rho))` in each colour channel, so red walls bounce red light. The renderer adds it to the diffuse light: it is one constant in the first irradiance coefficient, the map's data is shared, and a lamp that changes every frame rebuilds nothing. The 0.8 is fitted: at 1.0 `lit-interior` came out 10 percent brighter than Cycles.

It is left out when the scene has a bake (its light map holds the bounce), a sun (`keyColor` above zero or unset; a sun-lit room gets the light of its sunlit patches instead, see "Sunlit patches bounce light into a closed room"), no map, or `environment.roomBounce` is `false`. It is one average colour for the whole room, with no brighter corner beside a lamp and no colour bleeding next to a wall; a bake gives those, and `scene_inspect` names it (`closed-room-without-bake`, with the `standard` preset) for a closed room lit by lamps only.

Luminance of the Crucible picture over Cycles (linear, whole frame and 20th percentile, `bench/reference/luminance-ratio.py`, GPU renders against the committed Cycles panels):

| Scene | Mean before | Mean after | p20 before | p20 after |
| --- | --- | --- | --- | --- |
| `lit-interior` | 0.51 | 0.98 | 0.33 | 1.00 |
| `metal-room` | 0.49 | 0.88 | 0.32 | 0.85 |
| `brick-room` | 0.57 | 0.86 | 0.37 | 0.95 |
| `temple-hall` | 0.97 | 0.97 | 1.62 | 1.64 |

The two `temple-hall` p20 values differ only by the rescaling of the picture (the scene has a sun, so no bounce is added).

## Sunlit patches bounce light into a closed room

A closed room a sun lights gets the light its sunlit patches send on, so the floor, walls and pillars around a patch are lit and the far end of the room is not (`temple-hall`, `dark-shaft`; before this, everything outside the patch was nearly black next to Cycles). `withSunBounce(parts, environment)` (a lazy module that loads with the floor sky trace, `src/sun-bounce.js`) finds the patches once when the scene is prepared. For a room inside the light bake's 200,000-triangle limit, a coarse pass of 5 000 samples over the sun-facing surfaces finds the triangles that a lit sample inside the room lands on (a fan of 16 rays must mostly hit something, so a roof's outer side is not inside the room); 20 000 samples then go only to those triangles, so a lawn outside a window does not take them. The lit samples are grouped into at most 6 patches by position and facing, and each patch becomes an unshadowed point light above it: one patch radius, and at most half the free distance in front of the patch, so the light cannot end up behind a wall. Its intensity is `0.3 * sunBounce * flux / (2 pi)` per channel, with flux = sun key colour x intensity x lit area x albedo (so a red carpet bounces red and a warm sun gives warm light; the light colour is that product, normalised). The lights add to the scene's own point lights (16 in all, never more), cost no shader code and one more point light each in every frame. Open scenes, rooms with no sun, baked scenes and `sunBounce: 0` come back unchanged. A room past the 200,000-triangle limit gets no patches by default (`largeScenes: 'skip'`, with `report.reason` set to `'too many triangles'` instead of failing silently); `largeScenes: 'proxy'` (used by file scenes, and available directly as `findSunBounceLightsOnShell`) samples the boundary faces of the occupancy grid (`src/sun-bounce-shell.js`) instead, independent of any triangle budget so the same room gives the same patches at any mesh density. When `interiorFill` is passed on a predominantly interior shell (`interiorShare >= 0.5`), `withSunBounce` also solves and attaches the room's analytical multi-bounce radiance (`P * rho / (A * (1 - rho) * pi)`) to `environment.map.bounce` via `withMapBounce`. On the 606,026-triangle Classroom demo (RTX 3060, 960 x 540), proxy sky trace plus shell bounce runs in 1.50 s (`0.98 s` sky proxy, `13` point lights, `map.bounce`), raising the dark shadow fifth percentile from 11.8 (proxy sky occlusion alone) to 17.5 against the 8-bounce GPU path tracer's 21.5, and increasing structural similarity from 0.619 to 0.665 (worst-region 0.32 to 0.46) while leaving open showcase scenes such as `port` untouched. (#2771)

The room test is `fittedClosedRoomShare` (`src/fitted-closed-room.js`), not the core `closedRoomShare`: the core test shoots its rays from the middle of the scene's bounds, and a lawn and a hedge outside a window moved that point out of a reading-corner room (share 0.50, 0.90 needed), so no patch was found and `sunBounce` 1 and 2 drew the same picture. The fitted test also tries the middle of the parts near the rest (share 0.98 there), leaves out the heaviest parts when the scene has more than 150 000 triangles (scanned props no longer switch the test off), and still calls open ground and a lone solid open. The inspect diagnostic `closed-room-without-bake` keeps the core test. A ray origin inside a part (a mug, a table) tests that part, not the room, so the core test starts from the first point of the bounds, the middle first and then points lifted and offset within them, that lies inside no part's bounds, and gives no answer when every candidate is inside a part (#1197).

Walls built from default-bevel boxes leak at their joins: the box rounds each edge by 0.08, so two boxes that meet leave an open groove, and the sun, the sky and the vertex sky trace all shine through it (bright slivers at the corners, lamps or not). Boxes that touch are drawn with sharp edges where they meet when at least four pairs touch and the joined boxes close the room on at least five of its six sides, thin slabs at the outside of the set (a room walled all round, or a set open on one side with a floor, three walls and a ceiling, which the sky trace also treats as a room, #3433; a ceiling that overhangs its walls still counts), so no groove lets light in; a set with fewer sides, or boxes that only stand on a floor, keeps the default rounded boxes, byte for byte (`src/room-box-joins.js`). `scene_inspect` reports `room-edge-leak` for a closed room with at least four touching beveled box pairs (`src/room-edge-leak.js`); set `"bevel": 0` on the wall geometry (#2291).

`environment.sunBounce` is a number of 0 or more (`withSunBounce` refuses NaN, Infinity and anything above 100000): 0 is off (the look before sun bounce existed, byte for byte: the pixels of all 6 scenes below match a tree without it), 1 is the default, fitted to Cycles on the reference halls (the tables below), above 1 is stronger. The 0.3 is fitted: at 0.6 `dark-shaft` came out brighter than Cycles around its patch (mean 1.19 times) and FLIP got worse by 0.01.

Luminance of the Crucible picture over Cycles in the ring around the lit patch (mean and 20th percentile, linear, 480 x 270 panels of the committed Cycles sheets, patch = Cycles pixels above 0.35 of its 99.5th percentile, ring from 3 to 25 pixels away), and FLIP of the whole panel against Cycles (RTX 3060, `bench/reference/render-gpu.mjs --sun-bounce <n>`, scored on the 960 x 540 draws scaled to the panel):

| Scene | Ring mean 0 / 1 / 2 | Ring p20 0 / 1 / 2 | FLIP 0 / 1 / 2 | FLIP main (#465) at 1 |
| --- | --- | --- | --- | --- |
| `temple-hall` | 0.70 / 0.72 / 0.74 | 0.73 / 0.74 / 0.79 | 0.0660 / 0.0667 / 0.0676 | 0.0678 |
| `dark-shaft` | 0.80 / 0.94 / 1.13 | 0.61 / 0.72 / 0.91 | 0.0600 / 0.0618 / 0.0682 | 0.0622 |
| `temple-hall-a` | 0.37 / 0.40 / 0.47 | 0.60 / 0.65 / 0.65 | 0.1608 / 0.1601 / 0.1580 | 0.1609 |
| `temple-hall-b` | 0.54 / 0.58 / 0.62 | 1.57 / 1.66 / 1.68 | 0.1484 / 0.1457 / 0.1436 | 0.1441 |
| `temple-hall-c` | 0.99 / 1.03 / 1.04 | 1.17 / 1.31 / 1.26 | 0.1163 / 0.1177 / 0.1189 | 0.1185 |
| `long-street` (open) | unchanged | unchanged | 0.1260 / 0.1260 / 0.1260 | 0.1260 |

Over the whole frame the mean is 0.96 / 0.98 / 0.99 of Cycles in `temple-hall` and 1.11 / 1.20 / 1.29 in `dark-shaft`, and the 20th percentile is already 1.1 to 2.7 times Cycles with no bounce, so the dark parts of the frame are too light before the bounce and more light only moves them further. That is why FLIP gets a little worse at 1 on `temple-hall` (+0.0007), `dark-shaft` (+0.0018) and `temple-hall-c` (+0.0014) against 0, and better on `temple-hall-a` (-0.0007) and `temple-hall-b` (-0.0027). Against main it is better on four of five (`temple-hall-b` is 0.0016 worse). Cutting each light off at 12 patch heights (`--sun-bounce-range 12`) keeps FLIP within +0.0006 of 0 everywhere but moves the ring by at most 0.09, so it was not adopted; the look is An's call. The edge of a lit patch stays as sharp: the mean gradient of the luminance on its outline changes by -1.0 to +1.0 percent at 1.

Warmth: the light's colour carries the sun's colour times the surface albedo per channel (in the reading-corner room the lights have R/B of 3 to 9 for a sun of 1, 0.68, 0.36, where the floor and rug are white and the wall cream). The R/B of the mean picture still reaches only 1.07 (Cycles 1.44) because the light is small next to the room's ambient and sky term, not because the hue is lost; a bounce at full flux (gain 1 instead of 0.3, `sunBounce` about 3) is what a warm whole room needs.

Frame cost (median of 3 plain frames, RTX 3060, machine busy): `temple-hall` 3.64 ms with `sunBounce` 0 and 3.64 ms with 1, `dark-shaft` 2.91 and 3.00 ms, a difference inside the run-to-run noise. Patch search (once, when the parts are prepared): 0.07 to 0.24 s on the five halls, none on open scenes; the reading-corner room, whose lawn took most samples before the coarse pass, takes 3 s under load.

## Sun shadows fill under a low sun

A scene with a sun that is not a closed room or a bake gets one more constant diffuse light under a low sun, the same `bounce` colour the room uses, so it costs nothing per frame and changes no shader. Slopes, walls and roofs that face a low sun send its light back into the shadows, and the ground term does not see them (`mountain-valley` has no level ground at all). The fill is `0.4 * albedo * sun colour / pi * (wall - ground)^2`, where `ground` is the sun's vertical share on a level surface, `wall` its horizontal share on a vertical one and `albedo` the floor's (at least 0.2). A high sun gives zero, so the studio scenes and `long-street` are unchanged, and so are `temple-hall` and `dark-shaft`. `environment.outdoorFill: false` turns it off.

Measured on SwiftShader against the committed Cycles panels (960 x 540 picture scaled to the panel, FLIP of the panel pair):

| Scene | Mean before | Mean after | p20 before | p20 after | FLIP before | FLIP after |
| --- | --- | --- | --- | --- | --- | --- |
| `mountain-valley` | 0.90 | 0.99 | 0.60 | 0.79 | 0.1699 | 0.1259 |
| `megacity-dusk` | 0.93 | 0.97 | 0.59 | 0.85 | 0.1686 | 0.1431 |
| `fog-valley` | 1.07 | 1.09 | 0.86 | 0.92 | 0.1906 | 0.1810 |
| `temple-hall`, `dark-shaft` | | | | unchanged | | unchanged |

The other 19 reference scenes drew the same pixels (mean, p20 and FLIP identical).

## Sky seen from the floor

`applyFloorSkyVisibility(parts, { strength, includeClosedRooms, onlyClosedRooms })` (`crucible/addons/floor-sky-visibility`) is opt-in and returns `{ parts, report }`. It cuts the floor parts into texels, shoots 64 cosine-weighted rays from each against the other opaque parts and stores the share that escapes as the floor's `skyVisibility`, so the world and sky light on a floor under a roof or between walls is scaled down and open ground is not. Pass the returned parts to the renderer. `strength` 1 uses the traced share, 0.5 keeps half of what it hides. `onlyClosedRooms: true` is the setting that helped: it traces closed rooms only, at strength 0.2 unless you pass one, and leaves open scenes alone. Use it for a room a sun lights through its openings (the reference halls); a room lit by lamps alone and open ground are better without it. A closed room is left alone unless `includeClosedRooms` is `true`, and a scene that is too large (over 200,000 triangles or 6 million rays), has no floor or runs past `maxSeconds` (20) comes back unchanged with `report.reason`; for a size limit `report.fallbackReason` says which one, and a file scene logs it. `largeScenes: 'proxy'` traces such a scene through a coarse occupancy grid instead (`src/sky-voxel-proxy.js`, at most 2 million cells, pair budget `proxyPairBudget(grid)` scaled with occupied cells between 400,000 and 1,500,000 cell-normal pairs of 32 rays): it gives the same values for a coarse and a dense mesh of the same room and takes about 1 to 2 s on large scenes; file scenes enable it alongside shell bounce (`withFileSceneInteriorLight`). `openScenes: 'proxy'` does the same for an open scene that `onlyClosedRooms` would skip, tracing every opaque part through the grid at strength 1. It is opt-in too: on the Pabellon demo it brought the darkest 5 percent from 130 to 16 (Cook 62) but turned the soffit and the glazed interior black, and on the Monster demo half strength came closest (shadow 89, Cook 52) while full strength left blotches. The recipe path turns it on for closed rooms a sun lights (`environment.floorSkyTrace`, `false` opts out; see agent-look.md) via `applyDefaultFloorSky(parts, environment)`. Every other use is opt-in: on open ground it makes sunlit streets too dark (`long-street` +0.0135 FLIP at 0.5). The trace takes 0.5 to 1.7 s, and the floor grows to about 66,000 triangles, which adds 0.1 to 0.3 ms per frame in the reference scenes. Numbers: `bench/reference/README.md`, "Sky visibility traced from the floor texels".

## Coloured and partial shadows

Blended parts (`alphaMode: 'blend'`) and transmissive parts (`transmission` above zero) cast a sun shadow that lets light through. They no longer write the sun's depth map. When such a caster exists the renderer draws them once more from the sun into one 1024 x 1024 half float map (8 MiB, allocated on first use): rgb is the light that passes, alpha the depth of the nearest caster. A caster passes `(1 - coverage) + coverage * transmission * colour`, where coverage is the part's opacity times the alpha of its base map and colour is the part's colour times the base map. A transmissive part also loses what each drawn face reflects (Fresnel at normal incidence from `ior`, 4 percent a face at 1.5) and half of the absorption of `attenuationColor` over `thickness` per face, so a ball, which draws two faces, takes the whole of it: clear glass keeps about 92 percent of the sun and a part with `attenuationDistance` throws a shadow tinted by its attenuation colour (`src/glass-shadow.js`). Parts without transmission lose nothing extra, so blended sheets and opaque scenes draw the same bytes. The path tracer's shadow ray is the reference (`tests/path-tracer-transparent-shadow.test.js`); like it, this ignores light bent around the part (caustics), and it uses head-on Fresnel at every angle. So a red `transmission: 0.9` pane throws a red patch, a grey blended sheet throws a grey one, and a leaf card with an alpha texture throws the leaf shape at the strength of its alpha. A point behind the nearest caster takes the map's colour on its sun light, and a point in front takes none. Light that an opaque caster already stops is not tinted.

- Off with `castShadow: false`. A blended part with a `depthLayer` (a decal) casts only when it sets `castShadow: true`, so it does not darken the surface it lies on. `add` parts cast only when asked and then cast an opaque shadow, as before.
- A scene without such a caster compiles no tint code, draws no extra pass and allocates no map; its pixels are unchanged.
- The tint is drawn from the sun's view and read by the single shadow map and by the cascades alike (`shadowCascades`, and the soft sun that `environment.sunAngularRadius` turns on). Under the soft sun the lookup takes the blocker search and disc filter of the cascades on the tint map, so the tinted shadow of a pane has a penumbra of `tan(sunAngularRadius)` times the gap between the pane and the wall, as the opaque shadows do; without an angle it is the same hard lookup as the single map. The tint map covers `shadow.extent` (1024 texels over twice that), not the camera slices, so a large extent makes its texels large. Without `EXT_color_buffer_float`, blended parts that did not ask to cast cast nothing and transmissive parts cast an opaque shadow, as before. A scene with cascades and a blended or transmissive caster now draws the extra 1024 map, which moves those casters out of the cascade depth maps: a transmissive part that cast an opaque cascade shadow before now casts the tinted one.
- A part that a node `opacity` track fades also casts through the depth shadow maps (cascades, local light tiles, and the sun map without `EXT_color_buffer_float`) with a dithered alpha test: it keeps the fraction of texels equal to its current opacity, so its shadow thins with it, opacity 0 casts nothing and opacity 1 casts the whole shape. Such a part casts there without `castShadow: true`. Only a scene with a fading caster compiles the test; scenes without an opacity track render the same pixels. Point and spot light shadows have no tint map: a blended part casts an opaque shadow there, except a part an opacity track fades (next item). Parts with three layer textures or splat layers receive no tint, because they use the texture unit the map needs.
- Layers stack by multiplying, but only the nearest caster's depth counts: a point between two panes takes the tint of both.
- Alpha masked parts keep their hard cut-out shadow.

## Local shadows

`castShadow: true` on a point or spot light draws that light's depth into one shared atlas of 2048 x 3072 texels: 24 tiles of 512 x 512, a 24 MiB depth texture allocated on first use. A spot light takes one tile with a perspective view of `2 * angle + 4` degrees (170 at most). A point light takes six tiles, one per cube face, each 92 degrees wide. A shadowed area light also takes one tile (see [Soft area shadows](#soft-area-shadows-soft-sun-and-ies-profiles)). Lights are given tiles in order: point lights, spot lights, then area lights. `scene_capabilities` topic `localShadows` lists `pointLights`, `spotLights` and `areaLights` with their tile costs. A request for more than 24 tiles, for example five shadowed point lights, throws `RangeError` and changes nothing; the message gives the tiles needed, the shadowed lights of each kind and the `castShadow` fields to turn off, and no setting raises the 24. So the most is four shadowed point lights, or for example two point lights and eight spot lights.

Shadows reach `range`, or 30 units when `range` is zero; farther surfaces are lit. Filtering is one bilinear 2 x 2 comparison, and the receiver is moved off its surface by about two texels, so edges are slightly hard and a very thin wall can leak. The atlas is drawn again only when a light moves, a shadow-casting part changes or sways, so a static scene pays the depth passes once. A scene with no shadow casting lights allocates nothing and compiles none of this code.

## Soft area shadows, soft sun and IES profiles

Three opt-in looks share one lazy module (`crucible/addons/light-shapes`, loaded by `loadAgentSceneModules` for a recipe that names them, and automatically by headless scene files in `src/file-scene.js` when `areaLights` enables `castShadow` or a light sets `ies`; a Renderer that is not fed by a recipe must import the addon, or `castShadow` on an area light and `ies` are ignored). A scene that uses none of them draws the same pixels as before (checked by hashing the default stills against main).

- **Area light shadows.** `castShadow: true` on an `areaLights` entry takes one tile of the local shadow atlas, drawn from the centre of the rectangle with a 170 degree view along its emitting side, after the point and spot tiles. The shader searches 16 taps for blockers, derives the penumbra as `half size * (receiver - blocker) / blocker` (the usual percentage closer soft shadow estimate, from the larger half side of the rectangle) and filters with 32 taps over that radius, clamped to 1 to 24 texels. Per-pixel rotation of the taps makes a little grain in a wide penumbra. The shadow comes from the centre, so a wide panel close to a wall can still leak a hard edge at the rectangle's border.
- **Soft sun.** `environment.sunAngularRadius` is the radius of the sun disk in radians (0.0005 to 0.2; half a degree is 0.0087, which is what the path tracer always used and still uses when the field is absent). The path tracer and the GPU tracer sample that disk. The raster softens the sun shadow through the cascades (in both recipes and file scenes when `shadowCascades` is omitted; file scenes also read `extras.sunAngularRadius` from `KHR_lights_punctual` directional lights and `sky.sunSizeRadians / 2` from `world.json` sky exports): naming the field gives at least one slice (`shadowCascades: 0` keeps the single hard map), and the cascade shader searches 16 taps plus the centre texel for blockers with receiver-plane slope bias on the uphill side, sets the penumbra to `tan(radius) * gap` (clamped to 48 texels) and filters with 24 taps. The shadow stays sharp at contact and widens with the distance between blocker and receiver.
- **IES profiles.** `ies` on a spot or area light is a bundled name (`wide-flood`, `downlight`, `narrow-spot`, `batwing`, made for Crucible as cosine powers) or `{ angles, candela }` (degrees from the axis, 2 to 32 rising points, every entry filled, with candela above zero somewhere from 0 to 90 degrees, since that is the range it is sampled over). It is stored as 16 values from 0 to 90 degrees divided by the axis value, so `intensity` stays the candela head on; a spot light multiplies its cone by it and an area light multiplies its Lambert emission by it. `parseIesPhotometry(text)` (`crucible/addons/light-shapes`) turns an LM-63 file with `TILT=NONE` into that shape, averaging the horizontal planes. The raster and the CPU path tracer read the same samples; the GPU path tracer and the light bake ignore profiles. Point lights and bundled catalog file IDs for `.ies` files are not supported yet.

Frame time on an RTX 3060 at 480x270 with 4 samples (`node bench/lighting/soft-lights.mjs`, median of 3 runs of 60 frames, shared machine, read the spread as load): hard sun 0.94 ms (range 0.73 to 0.99), soft sun 0.92 (0.79 to 0.99); unshadowed area light 0.88 (0.71 to 0.93), shadowed 0.97 (0.82 to 1.08); spot 0.79 (0.63 to 1.17), spot with an IES profile 0.71 (0.60 to 0.96). The scene is tiny and the machine was loaded, so the differences are inside the spread: the soft paths cost under a tenth of a millisecond here, and cost more as more of the frame is penumbra. Render tests: \`tests/light-shapes.test.js\` (state, shaders inputs, tracer agreement) and the stills the bench writes.

## Default sun shadow view

When `shadowBounds` sets neither `target` nor `extent`, a `world: true` renderer fits the sun's shadow box to the parts that cast shadows: the floor and parts with `castShadow: false` do not count. A 6 m room gets a box about 11 m across instead of the fixed 130 m one, so the shadow bias falls from about 22 cm to about 2 cm, and sun no longer leaks through walls 0.2 m thick (issue #1695). Scenes as large as the fixed box, and scenes with skinned, morphed or crowd casters, keep the fixed box. Other `shadowBounds` fields such as `eye` or `near` still apply on top of the fitted box.

A renderer outside world mode keeps the studio view, 3.5 m round the origin, so a set a few metres from the origin casts no shadows. When every shadow caster lies outside that view, `renderer.diagnostics` carries one `shadow-view-misses-casters` warning that names `renderer.shadowBounds`; pass `{ target, extent }` round the set to fix it. A scene with a skinned, morphed or crowd caster gets no warning, since those have no fixed box. A scene that writes no `shadowBounds` target or extent and reaches past that view while some caster is still inside it gets a view fitted to the box of all its parts (`fitStudioShadowView` in `src/studio-shadow-fit.js`; skinned, morphed and crowd parts are boxed where they rest), because a receiver outside the sun map reads as lit: a 13 m classroom had a hard-edged patch of sun on a wall that the 7 m view did not reach. A scene that fits inside the default view keeps it unchanged, and one as large as the fixed world view keeps the default. The 2048 map then spreads over the room, so a texel is about 9 mm in a 13 m room.

## Cascaded sun shadows

The directional light uses one 2048 x 2048 map over the box that `shadowBounds` gives, or a 4096 x 4096 map (64 MiB) when that box is more than 1000 m either side (`extent` above 1000, for example a mountain valley), so a texel there stays near a metre instead of 2.25 m and the edge of a shadow on a slope has no visible steps. In a scene as long as a street that box is 100 m or more across, so a texel is 6 to 8 cm and a lamp post near the camera is two texels wide. Cascades cut the camera's view into up to four slices by depth and fit one map to each, so the slice near the camera has texels of about 1 cm.

```js
import { CrucibleRenderer } from '@codepawlhq/crucible';
import { createCascadedShadows } from '@codepawlhq/crucible/addons/cascaded-shadows';

const renderer = new CrucibleRenderer(canvas, parts, {
  world: true,
  shadowBounds, // still gives the light direction (eye minus target)
  shadowCascades: createCascadedShadows({ count: 3 }),
});
```

Options: `count` (1 to 4, default 3), `resolution` (256 to 4096, default 2048), `maximumDistance` (default 150 m: the near slices split the view up to it, and a value nearer than the camera near plane acts as the near plane; when the camera sees farther inside the scene's shadow bounds (the bounds the scene wrote in `shadowBounds`, or, for a scene that is not a world and wrote none, the box around its parts, so a room wider than the default view is shadowed to its far wall), one more far slice covers 150 m out to the far end of the bounds, so a far slope still gets the shadow of a peak, and a request for 4 slices keeps 3 near ones; the far slice is one layer and 16 MiB more depth array, at about 1.5 m a texel for a 3 km view, and its casters reach the whole scene radius toward the sun), `splitLambda` (0 uniform to 1 logarithmic, default 0.7) and `casterReach` (how far toward the light a caster may stand, default 200 m). Each slice is a bounding sphere, so turning the camera does not change its size, and its centre snaps to whole texels, so edges do not crawl. The last tenth of a slice blends into the next. The slice maps are drawn again when the camera, the light or a caster moves, so a still camera pays the depth passes once and a moving one pays `count` passes per frame; the measured cost is in `bench/reference/README.md`. Three slices of 2048 x 2048 are a 48 MiB depth array. The single map shrinks to one texel while cascades are on, because the main shader and the underwater lookup read the cascades; it is allocated and drawn at 2048 x 2048 again only on a frame with volume fog, or when a material has `subsurface`, which still read it (a cascaded scene at 960 x 540 holds 77.66 MiB of render targets, 93.66 MiB with the single map). A scene without cascades compiles none of this code.

Recipes reach it through `environment.shadowCascades` (an integer from 1 to 4, or 0 for the single map). Without the field a scene gets three cascades when `shadow.extent` is above 40, because the single map then covers more than 80 m and a texel is 4 cm or wider (`extent / 1024` metres); a scene with the default extent of 3.5 and any scene at or below 40 draws exactly as before. The rule reads only recipe numbers, so a recipe always resolves the same way; set `shadowCascades: 0` to keep the single map on a wide scene. The preview loads the cascade code only for a scene that gets cascades, and rebuilds its renderer when the count changes.

When an active low sun (elevation above 0 and at most 15 degrees) lights a scene whose shadow-casting bounds span more than 40 m with fewer than 4 cascades (including the default 3), raster findings (`scene_look`, `scene_review`, raster `scene_render_submit`) and `scene_inspect` emit a `low-sun-shadow-cascades` warning naming the measured sun elevation and scene extent, recommending `environment.shadowCascades: 4` or `castShadow: false` on distant scenery. Path-traced jobs do not emit this warning.

### View transform and look

`environment.viewTransform` picks the display curve: `aces` (default, contrasty), `agx` (keeps bright saturated colour without clipping; pick it for a lit scene or to compare with a reference render that uses AgX) `neutral` (Khronos PBR Neutral, base colours show as authored; pick it for product shots and brand colours) `standard` (the sRGB curve with no tone mapping, so a channel above 1 clips; pick it to match a Cycles render that uses Standard, such as the explosion reference, and keep emission within 1 where you can) or `filmic` (the Filmic transform at its base contrast, a soft shoulder with a lower mid grey than `agx`; pick it for scenes and references graded under Filmic) {since 0.27.0}. Filmic follows the reference Filmic transform within 0.0004 on a ramp of greys and saturated colours whose largest channel is up to 12. A single channel far above 16 (a lamp or a sun disc against a dark colour) is not desaturated toward white as the reference does: 0.03 off at 20, 0.21 off at 50. `environment.look` adds a graded look after the curve: `warm`, `cool`, `contrast` or `faded`. In code, `new CrucibleRenderer(canvas, parts, { viewTransform: 'agx', look })` takes a look from `parseCube(text)` (a 3D `.cube` file, up to size 65) in `@codepawlhq/crucible/addons/view-transform`; recipes and MCP never take a file path. The curves and the look live in `@codepawlhq/crucible/addons/view-transform-shader`, which a recipe loads through `loadAgentSceneModules`; the default curve costs nothing extra. The path tracer takes the same `viewTransform` and `look` options, so a still and its path-traced image match. The look is not applied to Gaussian splats.

## Light linking

A light can be limited to some parts, as Blender's receiver collection does. Give a light an `affects` list of part names (and `environment.keyAffects` for the sun) and pass the parts through `applyLightLinks`:

```js
import { applyLightLinks } from '@codepawlhq/crucible/addons/light-linking';

const environment = { pointLights: [{ position: [-1.8, 2.4, 1.2], intensity: 14, affects: ['sphere-left'] }], keyAffects: ['floor'] };
const renderer = new CrucibleRenderer(canvas, applyLightLinks(parts, environment), { environment });
```

A part gets a bit mask in `material.lightMask` (bit 0 the sun, bits 1 to 16 the point lights, 17 to 24 the spot lights, 25 to 31 the area lights, in list order); the shader skips a light whose bit is clear. Linking changes what a light adds, not what it shadows: a part a light does not reach still blocks that light for the others, and in Blender too. Parts with different masks are different batches. The path tracer ignores linking and says so in `report.ignored`; the light bake honours it, so a lamp linked to some parts bakes no light onto the others, not even as a bounce off a part it lights.

Recipes reach it through `affects` (a list of node IDs) on a point, spot or area light and `environment.keyAffects` for the sun; a light without the list lights every node. A name that is not a node with a geometry is refused with an error that names the list you set (for example `environment.spotLights[2].affects`) and the names to check (`scene_inspect`); a group or placed-asset node is not accepted, since it draws no part of its own, so list the geometry nodes inside it, and removing a node that a list names is refused until the list changes. `set-environment` carries the lists, `scene_export_recipe` keeps them, and the code loads on demand only for a recipe that names them. A scene without links compiles none of this code. The reference scene `light-linking` is the measured case.

## Animation and resources

Pass the entire point-light list in `frame.environment.pointLights` to replace the constructor list. An empty list removes all local lights. Omitted fields continue using constructor defaults.

```js
renderer.render({
  eye: [0, 2, 5], target: [0, 1, 0], fov: 40,
  environment: {
    pointLights: [{ position: [Math.sin(time), 2, 0], intensity: 4 }],
  },
});
```

Absolute-time animation keeps light movement independent of seek order. Each renderer retains one set of light uniform arrays, containing 75 floats. Light updates add no geometry, texture, framebuffer or draw pass. Shading cost grows with active lights and covered pixels. Excessive brightness clips at the finite half-float HDR target limit of 65,504 before bloom and tone mapping.

Validation runs before light arrays or the framebuffer change. Invalid later lights leave the previous lighting state intact. This guarantee applies to ordinary data objects. Caller-defined getters and proxies are not a supported scene format.

## Design and references

Two shapes were considered: mutable light nodes with independent scene ownership, and serializable lights in the existing environment contract. Environment data was chosen because film samples already provide absolute-time frame overrides. Light hierarchy nodes and editor handles require a later authoring contract.

[Three.js PointLight](https://threejs.org/docs/pages/PointLight.html) documents candela intensity, inverse-square attenuation and a smooth finite cutoff. [Blender light objects](https://docs.blender.org/manual/en/dev/render/lights/light_object.html) distinguish source size and emitted power. Crucible radius currently regularizes attenuation. It does not reproduce Blender's spherical emitter or watt-based power.

Run `node --test tests/lighting.test.js` for retained-state checks and `node scripts/smoke-lighting.mjs` with the development server running for linear HDR pixel checks, native GPU timing and before/after laboratory images.

The recipe path's trace covers every surface of a closed room, not only the floor: the ceiling, walls and props get the sky they can see, so a sealed room renders near black like the path tracer and a room with a window keeps the light that comes through it (#1334, `bench/reference/interior-exposure.mjs`). A closed room also gets the sky light its surfaces bounce on to each other (`interiorSkyFill` in `src/floor-sky-visibility.js`, `report.interiorFill`): the traced visibility of every point that sees the room from inside (at most a quarter of its rays escape) is raised by `4 * albedo * open / (1 - albedo * (1 - open))`, at most 0.5, where `open` is one minus the closed-room ray share and `albedo` the mean diffuse albedo of the traced points. The fill is scaled down for a point whose rays meet a surface within 15 percent of the room's smallest span (up to 40 percent less, `interiorCornerWeight`), so corners and wall/floor junctions stay darker than the middle of a wall. It is tinted through the vertex colour by `interiorFillTint`: the mean albedo over the daylight hue, at the same luminance, so a room of plaster and wood bounces warm light where the sky term alone is blue-grey; a point the sun reaches directly keeps its colour. A sealed room has `open` 0 and gets nothing; open scenes are not traced this way. A set open on one side (three walls and a ceiling, as in a TV-style set) is traced the same way (#3389): the closed-room ray test passes it, and walls on at least 70 percent of the level rays (`OPEN_SIDED_ROOM_WALL_SHARE`, against 80 percent for a room walled all round) tell it from a roof on columns, so its ceiling and walls hide the sky they cover instead of taking the whole sky. The walls, ceiling and floor of such a room are cut twice as fine as a closed room's, its fill is not reduced in corners (`interiorCornerWeight`), and the fill fades out between a quarter and a half of escaping rays (`interiorWeight`) instead of cutting at a quarter, so no scalloped line shows along the rounded edges of its walls. A prop (a part whose largest face, the product of the two longest sides of its bounds, is under `PROP_MAXIMUM_FACE_AREA`, 4 m2, so a lamp, a stool or a bench but never a wall, however low, or a wall panel; `report.reducedParts` lists them) is cut at twice a closed room's edge, a ground slab wider than 10 m is traced on its top face only, and a prop or a ground slab gets 32 rays per point instead of 64 (the walls, ceiling and floor keep 64), so the demo room's trace costs 1.4 million rays and 66 thousand texels instead of 4.9 million and 109 thousand and stays well under the 20 s time limit on a slow machine. A trace that would pass the ray limit (6 million, `FLOOR_SKY_MAXIMUM_RAYS`) is cut coarser instead of skipped (#3433): the edge grows by the square root of the overshoot plus 10 percent, up to five times, and `report.edgeScale` says by how much (1 when the first cut fitted); a bare set of five thin slabs over 8 by 10 m, with no prop to take the budget, once cost 17.4 million rays at the fine cut, was skipped and left the ground plain, and now costs 4.0 million. A trace that still passes the limit after five coarser cuts leaves the parts as they were and shows the same `sky-trace-stopped` diagnostic, with a `fix` that names joining thin parts, removing parts and `environment.floorSkyTrace`. A trace that does stop at the time limit leaves the parts as they were and adds a sentence to `report.warnings`. A recipe scene shows it in `scene_inspect` as a `sky-trace-stopped` diagnostic (severity warning, with a `fix` that names `maxSeconds`, `maximumTexels` and `environment.floorSkyTrace`) until a build traces in time; a scene file prints it as a console warning. `report.branch` says which branch ran: `closed room, every surface traced`, `open-sided room, every surface traced`, `roof without walls, floors traced`, or `<reason>, skipped` (for example `open scene, skipped`). A scene file logs it as `Sky trace: <branch>.` On the window probe at exposure 3.6 the raster mean goes from 0.0388 to 0.0722 linear against 0.1014 from the path tracer (2.6 times darker before, 1.40 times after), the whole-frame RMSE against the tracer is 26.62, and the back wall's red over blue is 1.36 against 1.40 from the tracer; the gain 4, the daylight hue and the falloff are fitted on that one room, so they are a calibration, not a measurement of every room (the halls `temple-hall` and `dark-shaft` get fills of 0.13 and 0.09 and their mean moves by 2 percent). A recipe that leaves `shadow` out gets a sun shadow view fitted to its bounds when they are wider than the default 7 m view and narrower than 130 m (three automatic cascades past 40 m), so the sun no longer reaches past thin walls: the sealed probe room reads 0.0007 linear against 0.0006 from the path tracer (#1359). A recipe that sets `shadow` to anything but the defaults keeps exactly what it set; one that writes the default values out is read as having left it out. A flat horizontal slab wider than 10 m and under 15 percent as thick as it is wide, counted with the bounds padding (a ground plane) is left out of the fit when other parts exist, so a 1 m object on a 50 m plane keeps the default view and its sharp shadow instead of getting a 40 m one.
