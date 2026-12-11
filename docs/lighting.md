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

With `world: true` the default `environment.fogDensity` is 0.006 per unit. That hazes a model 100 to 600 units wide into milky haze, so set a lower `fogDensity` for a large scene.

## Light controls

| Option | Default | What it does |
| --- | --- | --- |
| `keyIntensity` | 1 | Scales the shadowed directional light. |
| `keyColor` | unset | Replaces the linear RGB radiance color of that light. |
| `fillIntensity` | 1 | Scales the two fill and rim lights. |
| `ambientIntensity` | 1 | Scales procedural reflection and hemisphere fill. |

With no controls supplied, lighting stays as before. Set all three intensities to zero to isolate local lights on standard PBR surfaces.

The controls do not disable the sky, emission, fog or the procedural floor, fire and smoke shading. They also scale foliage transmission, water reflection and the directional water glint. Without an environment map, reflections stay the procedural studio approximation. To light from a loaded HDR, see [Environment maps (IBL)](#environment-maps-ibl).

## Environment maps (IBL)

An equirectangular HDR image can replace the procedural studio reflection and the fixed ambient term. Poly Haven CC0 HDRIs at 1k or 2k work well. Larger files only cost load time.

```js
import { CrucibleRenderer } from 'crucible';
import { loadHdri } from 'crucible/addons/hdri';

const map = await loadHdri('/studio_small_09_1k.hdr', { intensity: 1, rotation: 0.6 });
const renderer = new CrucibleRenderer(canvas, parts, { hdr: true, environment: { map } });
```

`loadHdri(url, options)` fetches and parses a Radiance `.hdr` and returns the descriptor. It reads RGBE with `-Y height +X width`, flat, old-format run-length or run-length scanlines. Like three.js, it leaves an `EXPOSURE=` header line out of the pixel values, so scale with `intensity` instead.

To build a map from your own data, call `createEnvironmentMap({ width, height, data, intensity, rotation, showBackground, backgroundBlur })`. Here `data` is a `Float32Array` of linear RGB or RGBA, top row first. Maps built this way are used as given.

| Field | Range | What it does |
| --- | --- | --- |
| `rotation` | finite, 0 to 1,000,000 radians | Turns the map about +Y. |
| `intensity` | 0 to 1000 | Scales the map. |
| `backgroundBlur` | 0 to 1 | Blurs the background when `showBackground` is on. |

An HDRI faces the way it does in three.js (`EquirectangularReflectionMapping`) and Cycles (default mapping). At `rotation` 0 the file's column 0.25 is seen toward -Z and the centre column toward +X. The image turns clockwise seen from above.

`loadHdri`, `registerCatalogEnvironment` and so `environment.hdri` turn the rows a quarter of the width as they load (`src/environment-orientation.js`). This keeps one convention for the samplers, the path tracers, Cook and the probes. A map from `createEnvironmentMap` is not turned, so its image centre looks toward -Z. A scene made before 0.21.0 gets its old look back with `environmentRotation` + `Math.PI / 2`. `tests/environment-orientation.test.js` pins the test spot.

### Sun from a map

`sunFromEnvironmentMap(map)` finds the sun in an outdoor map. It takes the brightest 3 by 3 block, then the luminance-weighted centre of the pixels within 10 degrees of it that reach half its brightness. It returns `{ lightDirection, keyColor, keyIntensity }` with `rotation` applied. It returns `null` when the peak is under 20 times the mean luminance (overcast).

`keyLightFromHdri(map, { min, max })` wraps it for a scene box. Each corner is three finite numbers, or it throws a TypeError. It returns `{ environment: { lightDirection, keyColor, keyIntensity }, shadowBounds }`, so this gets sun shadows with no hand-tuned numbers:

```js
const lit = keyLightFromHdri(map, { min, max });
new CrucibleRenderer(canvas, parts, { environment: { map, ...lit.environment }, shadowBounds: lit.shadowBounds });
```

`keyIntensity` is an estimate (sun irradiance over pi). Tune it by eye. On Poly Haven san_giuseppe_bridge_4k with `rotation` pi, the direction is 0.04 degrees from the hand-tuned one.

### Use a map

Set `environment.map` in the constructor or in `frame.environment`. Maps spread from one created map, such as `{ ...map, rotation: time }`, reuse its GPU textures, so rotation animates for free. A different map is prefiltered on first use. `map: null` returns to studio lighting. With no map the output is pixel-identical to before.

When a map is set:

- Standard PBR surfaces take specular reflection by roughness from a GGX-prefiltered chain.
- They take diffuse ambient from an exact cosine convolution of the map (a 64 by 32 irradiance grid, read by normal), with a split-sum BRDF lookup. `ambientIntensity` and occlusion maps still scale it.
- Liquid reflections sample the same chain.
- `showBackground: true` draws the map behind the scene in studio and world mode, blurred by `backgroundBlur`. It is skipped on transparent canvases.
- Key, fill and point lights still add direct light. Set `keyIntensity` and `fillIntensity` to zero to light a scene from the map alone.
- The procedural floor, water tag, fire and smoke keep their own shading.

### Cost and memory

Prefiltering runs once when a map is first used, not per frame. Maps need `EXT_color_buffer_float`. Without it the constructor throws.

| Item | Size or time |
| --- | --- |
| Prefilter, 512x256 map, RTX 3060 | about 30 ms, plus about 0.6 s of first-use shader compile |
| Half-float chain (at most 1024 wide) | about 8 MB for 1024x512, 1.4 MB for 512x256 |
| BRDF lookup | 128x128 |
| Irradiance grid | built on the CPU from the map averaged down to at most 128 by 64, about 30 ms, 98 KB on the GPU |
| 2048x1024 source while loading | about 11 MB GPU, 32 MB CPU |

The renderer counts the chain and the lookup in the memory budget. The source upload is freed after prefiltering. The grid shares the texture of the split-sum lookup, so a lit program needs no extra sampler.

### Limits

- The diffuse term is the map's cosine-weighted light by direction. A very small intense sun gives soft diffuse light and no shadow, so use the key light for sun shadows.
- The grid is within 4 percent of the exact integral on `assets/looks/sky-clouds.hdr` (`tests/environment-irradiance-grid.test.js`).
- The light shading preset still uses the first four spherical harmonic terms.
- Reflections have no parallax or occlusion.
- The procedural water tag does not use the map.

## Point lights

At most 16 lights are supported per frame. Each light supplies `position`.

| Field | Default | What it does |
| --- | --- | --- |
| `color` | white | Linear RGB, each channel 0 to 1. |
| `intensity` | 1 | Candela, 0 to 100,000. |
| `radius` | 0.05 | Limits near-source attenuation, 0.001 to 1,000,000. |
| `range` | 0 (unlimited) | Fades the light to zero, 0 or 0.001 to 1,000,000. |
| `castShadow` | false | Draws a local shadow, see [Local shadows](#local-shadows). |
| `softFalloff` | false | Point and spot lights. Makes a light with a radius an oriented disk facing the shaded point, as the Cycles soft falloff option does. |

Only the native `cycles` path tracer draws `softFalloff`. Every other renderer keeps the sphere ([Cycles parity](https://github.com/codepawl/crucible/blob/main/docs/cycles-parity.md#soft-falloff-lights-1060)).

Inputs must be finite numbers. Positions are within ±1,000,000 scene units. Key, fill and ambient intensity is between zero and 100. Key color components are between zero and 1,000. Large coordinates still inherit Float32 rendering precision limits.

The light uses inverse-square falloff outside its radius. Doubling distance reduces incoming illumination to one quarter before material response. Intensity follows the candela convention for a point source. The renderer's exposure and environment are not a calibrated photographic pipeline.

Radius limits near-source attenuation to avoid a singularity. It does not create an area emitter or soften shadows. A positive range fades the light with `(max(1 - (distance / range)^4, 0))^2`. This artistic cutoff changes physical falloff near the range boundary. A shadow casting light draws its shadow out to its range, but never less than 0.1 m.

A point light casts a shadow only with `castShadow: true`. Without it the light can illuminate through opaque walls. The original directional shadow map stays in use.

Source-only [volume fog](https://crucible.codepawl.com/volumetric.md) receives directional scattering and shadows. Point-light scattering and indirect bounces remain unfinished.

## Spot lights

`environment.spotLights` holds at most eight lights. Each has `position` and `direction` (any nonzero length). The other fields use the point light defaults and limits.

| Field | Default | What it does |
| --- | --- | --- |
| `angle` | pi/4 | Outer half angle in radians, 0.01 to just under pi/2. |
| `penumbra` | 0.15 | Soft edge, 0 to 1. |
| `color`, `intensity`, `radius`, `range` | as point | Same as a point light. |
| `castShadow`, `softFalloff` | false | Same as a point light. |

`intensity` is candela. A spot light and a point light of the same intensity give the same light inside the cone. Falloff, `radius` and `range` work as for point lights.

The cone mask is a smoothstep from the outer cosine to `outer + (1 - outer) * penumbra`. This is the Cycles spot blend. A `bench/reference` Cycles spot with `spot_size = 2 * angle` and `spot_blend = penumbra` matches.

## Area lights

`environment.areaLights` holds at most seven rectangles (see "Light counts and frame cost" below for why seven). The fields are:

| Field | What it does |
| --- | --- |
| `position` | The center. |
| `direction` | The side it emits to. |
| `width`, `height` | Size in scene units. |
| `up` | Optional. The width axis is `up x direction`, so a downward panel with `up: [0, 0, 1]` has its width along X. |
| `color`, `intensity` | Optional. `intensity` is the candela of the whole rectangle seen head on. |

The light has Lambert emission, so it fades with the cosine to the side. A rectangle seen from behind gives no light. An area light casts a shadow only with `castShadow: true` (see [Soft area shadows, soft sun and IES profiles](#soft-area-shadows-soft-sun-and-ies-profiles)).

The method is a representative point, not a light-transform lookup table. The closest point of the rectangle to the shaded point stands in for the source. The light is `intensity * cos(emission) / (d^2 + area / pi)`. The `area / pi` term keeps it finite at the surface and equals a disc source on its axis.

A Cycles area light of W watts matches `W / pi` candela. Measured on a white plane against Cycles, the formula is within 1.2 percent on the axis. That holds for 1 m and 2 m squares from 0.2 m to 2 m away. Off-axis error is not measured. The highlight is a point highlight from the representative point, so a large panel does not give a stretched reflection.

## A light's own bounce limit

A point, spot or area light takes `maxBounces`, and the sun takes `environment.sunMaxBounces`. The value is a whole number from 0 to 254. It stops the light after that many bounces, like the `max_bounces` of a Cycles light.

A light with limit 2 adds direct light at the camera hit and the first two bounces. A bounced ray that reaches it counts only from those same vertices. The scene's own bounces still apply on top. Leave the field out for no limit, which is the default. Any value that is not a whole number in range stops the build with the range to pass.

Only the native `cycles` path tracer reads it. The other tracers run every light to the scene's bounces, and `describeIgnoredFeatures` says so. The add-on that exports Cycles scenes writes it for a light whose own limit is below the scene's. A Cycles scene with a sun limited to 2 bounces (the Classroom) exports the limit instead of a note.

Cook keeps it in bits 8 to 15 of the light record's flags ([FORMAT-v2.md](https://github.com/codepawl/cook/blob/main/FORMAT-v2.md)). Cycles parity: [the Classroom sun gap](https://github.com/codepawl/crucible/blob/main/docs/cycles-parity.md).

## Light counts and frame cost

A frame takes at most 16 point lights, 8 spot lights and 7 area lights. `agent-look`, the scene capabilities (`maxPointLights`, `maxSpotLights`, `maxAreaLights`) and the light bake use the same numbers.

The three limits and the sun share the 32 bits of the light-linking mask. That is why the area limit is 7 and not 8: 1 + 16 + 8 + 7 fills all 32 bits. Raising one limit means widening the mask for every shader, or giving bits back from another kind.

Uniform storage is not the constraint. The light arrays live in two std140 uniform blocks, `LightData` (about 3.8 KiB) and `LightProfiles` (3.75 KiB, only with the light-shapes addon). They count against `MAX_UNIFORM_BLOCK_SIZE` (at least 16 KiB on every WebGL 2 device), not against the fragment uniform vectors.

Phones with a Qualcomm Adreno GPU expose only 256 of those vectors. Keeping the arrays in the default block took 439 packed rows with the light shapes on, so the shader did not link there (#3309). `tests/fragment-uniform-budget.test.js` counts the packed rows of the main fragment shader and keeps it 16 rows below 256.

A list over its limit throws an error that names the limit, the reason and the ways around it:

- Merge lights into a wider or brighter one.
- Light the room with an HDRI or emissive parts.
- Render with `backend: native`, which takes 256 lights and ignores the mask.

Every light is added in a loop in the fragment shader. A frame costs about the same for each light whether or not it reaches a pixel. A `range` lets the loop skip a light that is out of reach. The renderer does not cull point lights by tile or cluster. Culling pays off at hundreds of lights, and the bit mask and the uniform arrays cannot hold that many.

Measured on an RTX 3060 at 960x540 with 4 samples, with a server hall of 49 boxes and the lights spread over the ceiling. Each row is the median of 3 runs of 200 frames (`node bench/lighting/frame-time.mjs gpu`). The machine was shared, so read the spread as load. The 32 point light and 8 area light rows come from a run with the limits raised.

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

A point light costs about 0.04 to 0.05 ms and an area light about 0.04 ms at this size. A software rasterizer (SwiftShader, one run) shows the same order. It takes 134 ms with no lights, 172 ms with 16 point lights and 246 ms with 12 point and 7 area lights. The limit stays at 16 because 32 point lights do not fit the mask without dropping spot or area lights.

`node bench/lighting/frame-time.mjs gpu --each-light` draws the hall with 12 point and 7 area lights, then again without each light in turn. Every removal changes the picture.

The colour program rebuilds the sun shadow coordinate in the fragment shader from the world position instead of carrying it as a fourth varying (`fragmentShadowPosition`, internal). On a 5.2 million triangle scan the opaque pass dropped from 13.5 ms to 11.5 ms (#1163). The test ran at 1280 by 720 with 4 samples. The picture is the same to within 1 of 255 on 63 pixels of 921,600.

## Bounced light in a lamp-lit room

A closed room lit by point, spot or area lights gets the light its walls bounce, with no bake and no cost per frame. Call `groundBounceEnvironment(parts, environment)` from `crucible/addons/ground-bounce`, the same call that adds the floor's bounce. It works in three steps:

1. It finds the room with the closed-room ray test.
2. It measures the area of the faces that look at the middle of the scene, and their mean albedo (colour times texture mean, per channel).
3. It sets `bounce` on the environment map.

The bounce in each colour channel is `0.8 * F / pi * rho / (A * (1 - rho))`, so red walls bounce red light. `F` is the lamp flux, summed over the lamps inside the room. A point light gives `4 pi I`, a spot light `2 pi (1 - cos angle) I` and an area light `pi I`. `A` is the area and `rho` the albedo.

The renderer adds the bounce to the diffuse light as one constant in the first irradiance coefficient. The map's data is shared, so a lamp that changes every frame rebuilds nothing. The 0.8 is fitted. At 1.0, `lit-interior` came out 10 percent brighter than Cycles.

The bounce is left out in these cases:

- The scene has a bake, because its light map holds the bounce.
- The scene has a sun (`keyColor` above zero or unset). A sun-lit room gets the light of its sunlit patches instead, see "Sunlit patches bounce light into a closed room".
- The scene has no map.
- `environment.roomBounce` is `false`.

It is one average colour for the whole room. It has no brighter corner beside a lamp and no colour bleeding next to a wall. A bake gives those. `scene_inspect` names the gap (`closed-room-without-bake`, with the `standard` preset) for a closed room lit by lamps only.

Luminance of the Crucible picture over Cycles (linear, whole frame and 20th percentile, `bench/reference/luminance-ratio.py`, GPU renders against the committed Cycles panels):

| Scene | Mean before | Mean after | p20 before | p20 after |
| --- | --- | --- | --- | --- |
| `lit-interior` | 0.51 | 0.98 | 0.33 | 1.00 |
| `metal-room` | 0.49 | 0.88 | 0.32 | 0.85 |
| `brick-room` | 0.57 | 0.86 | 0.37 | 0.95 |
| `temple-hall` | 0.97 | 0.97 | 1.62 | 1.64 |

The two `temple-hall` p20 values differ only by the rescaling of the picture. The scene has a sun, so no bounce is added.

## Sunlit patches bounce light into a closed room

A closed room that a sun lights gets the light its sunlit patches send on. The floor, walls and pillars around a patch are lit, and the far end of the room is not (`temple-hall`, `dark-shaft`). `withSunBounce(parts, environment)` finds the patches once when the scene is prepared. It is a lazy module that loads with the floor sky trace (`src/sun-bounce.js`).

How a room is searched:

1. For a room inside the light bake's 200,000-triangle limit, a coarse pass takes 5,000 sun-facing samples.
2. It keeps the triangles that a lit sample inside the room lands on.
3. A fan of 16 rays must mostly hit something. So the outer side of a roof is not inside the room.
4. 20,000 samples then go only to those triangles, so a lawn outside a window does not take them.
5. The lit samples are grouped into at most 6 patches by position and facing.
6. Each patch becomes an unshadowed point light above it.
7. The light sits one patch radius up, and at most half the free distance in front of the patch. It cannot end up behind a wall.

The intensity per channel is `0.3 * sunBounce * flux / (2 pi)`. The flux is the sun key colour x intensity x lit area x albedo. A red carpet bounces red and a warm sun gives warm light. The light colour is that product, normalised.

The lights add to the scene's own point lights (16 in all, never more). They cost no shader code and one more point light each in every frame. Open scenes, rooms with no sun, baked scenes and `sunBounce: 0` come back unchanged.

| Option | Default | What it does |
| --- | --- | --- |
| `environment.sunBounce` | 1 | A number of 0 or more. `withSunBounce` refuses NaN, Infinity and anything above 100000. 0 is off, byte for byte. Above 1 is stronger. |
| `largeScenes` | `'skip'` | A room past 200,000 triangles gets no patches, and `report.reason` says `'too many triangles'`. |
| `largeScenes: 'proxy'` | | Samples the boundary faces of the occupancy grid (`src/sun-bounce-shell.js`). File scenes use it, and `findSunBounceLightsOnShell` is the direct call. The same room gives the same patches at any mesh density. |
| `interiorFill` | unset | On a mostly interior shell (`interiorShare >= 0.5`), `withSunBounce` also attaches the room's analytical multi-bounce radiance (`P * rho / (A * (1 - rho) * pi)`) to `environment.map.bounce` through `withMapBounce`. |

The 1 is fitted to Cycles on the reference halls. The 0.3 is fitted too. At 0.6, `dark-shaft` came out brighter than Cycles around its patch (mean 1.19 times) and FLIP got worse by 0.01.

The 606,026-triangle Classroom demo (RTX 3060, 960 x 540) runs the proxy sky trace plus the shell bounce in 1.50 s, with 13 point lights and `map.bounce`. It raises the dark shadow fifth percentile from 11.8 to 17.5 against 21.5 for the 8-bounce GPU path tracer. Structural similarity rises from 0.619 to 0.665. Open showcase scenes such as `port` stay untouched (#2771).

The room test is `fittedClosedRoomShare` (`src/fitted-closed-room.js`), not the core `closedRoomShare`. The core test shoots its rays from the middle of the scene's bounds. A lawn outside a window moved that point out of a reading-corner room, so no patch was found.

The fitted test also tries the middle of the parts near the rest. It leaves out the heaviest parts when the scene has more than 150,000 triangles. It still calls open ground and a lone solid open. The inspect diagnostic `closed-room-without-bake` keeps the core test (#1197).

Walls built from default-bevel boxes leak at their joins. The box rounds each edge by 0.08. Two boxes that meet leave an open groove, and the sun and the sky shine through it. Boxes that touch are drawn with sharp edges where they meet when both of these hold (`src/room-box-joins.js`):

- At least four pairs touch.
- The boxes close the room on at least five of its six sides, with thin slabs outside the set.

This covers a room walled all round. It also covers a set open on one side, with a floor, three walls and a ceiling (#3433). The sky trace treats that set as a room. A ceiling that overhangs its walls still counts.

A set with fewer sides, or boxes that only stand on a floor, keeps the default rounded boxes, byte for byte. `scene_inspect` reports `room-edge-leak` for a closed room with at least four touching beveled box pairs (`src/room-edge-leak.js`). Set `"bevel": 0` on the wall geometry to fix it (#2291).

Luminance of the Crucible picture over Cycles in the ring around the lit patch, and FLIP of the whole panel against Cycles. The ring is 3 to 25 pixels away from the patch (Cycles pixels above 0.35 of its 99.5th percentile), on 480 x 270 panels of the committed Cycles sheets. Values are linear. Scores are from an RTX 3060 (`bench/reference/render-gpu.mjs --sun-bounce <n>`), on the 960 x 540 draws scaled to the panel.

| Scene | Ring mean 0 / 1 / 2 | Ring p20 0 / 1 / 2 | FLIP 0 / 1 / 2 |
| --- | --- | --- | --- |
| `temple-hall` | 0.70 / 0.72 / 0.74 | 0.73 / 0.74 / 0.79 | 0.0660 / 0.0667 / 0.0676 |
| `dark-shaft` | 0.80 / 0.94 / 1.13 | 0.61 / 0.72 / 0.91 | 0.0600 / 0.0618 / 0.0682 |
| `temple-hall-a` | 0.37 / 0.40 / 0.47 | 0.60 / 0.65 / 0.65 | 0.1608 / 0.1601 / 0.1580 |
| `temple-hall-b` | 0.54 / 0.58 / 0.62 | 1.57 / 1.66 / 1.68 | 0.1484 / 0.1457 / 0.1436 |
| `temple-hall-c` | 0.99 / 1.03 / 1.04 | 1.17 / 1.31 / 1.26 | 0.1163 / 0.1177 / 0.1189 |
| `long-street` (open) | unchanged | unchanged | 0.1260 / 0.1260 / 0.1260 |

Over the whole frame, the mean against Cycles is 0.96 / 0.98 / 0.99 in `temple-hall`. In `dark-shaft` it is 1.11 / 1.20 / 1.29. The 20th percentile is already 1.1 to 2.7 times Cycles with no bounce. The dark parts of the frame are too light before the bounce, and more light only moves them further.

That is why FLIP gets a little worse at 1 on `temple-hall`, `dark-shaft` and `temple-hall-c`. It gets better on `temple-hall-a` and `temple-hall-b`.

Cutting each light off at 12 patch heights (`--sun-bounce-range 12`) keeps FLIP within +0.0006 of 0 everywhere. It moves the ring by at most 0.09, so it was not adopted. The look is An's call. The edge of a lit patch stays sharp. The mean gradient of the luminance on its outline changes by -1.0 to +1.0 percent at 1.

The light's colour carries the sun's colour times the surface albedo per channel. In the reading-corner room the lights have R/B of 3 to 9 for a sun of 1, 0.68, 0.36. The R/B of the mean picture still reaches only 1.07 (Cycles 1.44), because the light is small next to the room's ambient and sky term. A bounce at full flux (gain 1 instead of 0.3, `sunBounce` about 3) is what a warm whole room needs.

Frame cost is inside the run-to-run noise (median of 3 plain frames, RTX 3060, busy machine):

| Scene | `sunBounce` 0 | `sunBounce` 1 |
| --- | --- | --- |
| `temple-hall` | 3.64 ms | 3.64 ms |
| `dark-shaft` | 2.91 ms | 3.00 ms |

The patch search runs once, when the parts are prepared. It takes 0.07 to 0.24 s on the five halls and nothing on open scenes. The reading-corner room takes 3 s under load.

## Sun shadows fill under a low sun

A scene with a sun that is not a closed room or a bake gets one more constant diffuse light under a low sun. It is the same `bounce` colour the room uses, so it costs nothing per frame and changes no shader. Slopes, walls and roofs that face a low sun send its light back into the shadows, and the ground term does not see them (`mountain-valley` has no level ground at all).

The fill is `0.4 * albedo * sun colour / pi * (wall - ground)^2`. Here `ground` is the sun's vertical share on a level surface. `wall` is its horizontal share on a vertical one. `albedo` is the floor's, at least 0.2. A high sun gives zero, so the studio scenes, `long-street`, `temple-hall` and `dark-shaft` are unchanged. `environment.outdoorFill: false` turns it off.

Measured on SwiftShader against the committed Cycles panels (960 x 540 picture scaled to the panel, FLIP of the panel pair):

| Scene | Mean before | Mean after | p20 before | p20 after | FLIP before | FLIP after |
| --- | --- | --- | --- | --- | --- | --- |
| `mountain-valley` | 0.90 | 0.99 | 0.60 | 0.79 | 0.1699 | 0.1259 |
| `megacity-dusk` | 0.93 | 0.97 | 0.59 | 0.85 | 0.1686 | 0.1431 |
| `fog-valley` | 1.07 | 1.09 | 0.86 | 0.92 | 0.1906 | 0.1810 |
| `temple-hall`, `dark-shaft` | | | | unchanged | | unchanged |

The other 19 reference scenes drew the same pixels.

## Sky seen from the floor

`applyFloorSkyVisibility(parts, { strength, includeClosedRooms, onlyClosedRooms })` from `crucible/addons/floor-sky-visibility` is opt-in. It returns `{ parts, report }`. It cuts the floor parts into texels and shoots 64 cosine-weighted rays from each against the other opaque parts. It stores the share that escapes as the floor's `skyVisibility`. The world and sky light on a floor under a roof or between walls is scaled down, and open ground is not. Pass the returned parts to the renderer.

| Option | What it does |
| --- | --- |
| `strength` | 1 uses the traced share. 0.5 keeps half of what it hides. |
| `onlyClosedRooms: true` | Traces closed rooms only, at strength 0.2 unless you pass one, and leaves open scenes alone. This is the setting that helped. |
| `includeClosedRooms` | A closed room is left alone unless this is `true`. |
| `maxSeconds` | Default 20. |
| `largeScenes: 'proxy'` | Traces a scene that is too large through a coarse occupancy grid. |
| `openScenes: 'proxy'` | Does the same for an open scene that `onlyClosedRooms` would skip. It traces every opaque part through the grid at strength 1. |

Use `onlyClosedRooms` for a room that a sun lights through its openings (the reference halls). A room lit by lamps alone and open ground are better without it.

A scene comes back unchanged with `report.reason` in these cases. It is over 200,000 triangles or 6 million rays, it has no floor, or it runs past `maxSeconds`. For a size limit, `report.fallbackReason` says which one, and a file scene logs it.

The proxy grid (`src/sky-voxel-proxy.js`) has at most 2 million cells. Its pair budget `proxyPairBudget(grid)` scales with occupied cells between 400,000 and 1,500,000 cell-normal pairs of 32 rays. A coarse and a dense mesh of the same room give the same values. It takes about 1 to 2 s on large scenes. File scenes enable it alongside shell bounce (`withFileSceneInteriorLight`).

`openScenes: 'proxy'` is opt-in too. On the Pabellon demo it brought the darkest 5 percent from 130 to 16 (Cook 62), but turned the soffit and the glazed interior black. On the Monster demo half strength came closest (shadow 89, Cook 52), while full strength left blotches.

The recipe path turns the trace on for closed rooms that a sun lights, through `applyDefaultFloorSky(parts, environment)`. Set `environment.floorSkyTrace` to `false` to opt out (see agent-look.md). Every other use is opt-in. On open ground it makes sunlit streets too dark (`long-street` +0.0135 FLIP at 0.5).

The trace takes 0.5 to 1.7 s. The floor grows to about 66,000 triangles, which adds 0.1 to 0.3 ms per frame in the reference scenes. Numbers are in `bench/reference/README.md`, "Sky visibility traced from the floor texels".

## Coloured and partial shadows

Blended parts (`alphaMode: 'blend'`) and transmissive parts (`transmission` above zero) cast a sun shadow that lets light through. They no longer write the sun's depth map. When such a caster exists, the renderer draws them once more from the sun into one 1024 x 1024 half float map (8 MiB, allocated on first use). The rgb is the light that passes, and the alpha is the depth of the nearest caster.

A caster passes `(1 - coverage) + coverage * transmission * colour`. Coverage is the part's opacity times the alpha of its base map. The colour is the part's colour times the base map.

A transmissive part also loses two more things per drawn face:

- What the face reflects (Fresnel at normal incidence from `ior`, 4 percent a face at 1.5).
- Half of the absorption of `attenuationColor` over `thickness`.

A ball draws two faces, so it takes the whole absorption. Clear glass keeps about 92 percent of the sun. A part with `attenuationDistance` throws a shadow tinted by its attenuation colour (`src/glass-shadow.js`). Parts without transmission lose nothing extra, so blended sheets and opaque scenes draw the same bytes.

The path tracer's shadow ray is the reference (`tests/path-tracer-transparent-shadow.test.js`). Like it, this ignores light bent around the part (caustics). It uses head-on Fresnel at every angle.

So a red `transmission: 0.9` pane throws a red patch, and a grey blended sheet throws a grey one. A leaf card with an alpha texture throws the leaf shape at the strength of its alpha. A point behind the nearest caster takes the map's colour on its sun light, and a point in front takes none. Light that an opaque caster already stops is not tinted.

- Off with `castShadow: false`. A blended decal (a part with `depthLayer`) casts only with `castShadow: true`, so it does not darken its surface. `add` parts cast only when asked, and then cast an opaque shadow.
- A scene without such a caster compiles no tint code, draws no extra pass and allocates no map. Its pixels are unchanged.
- The single shadow map and the cascades read the tint alike (`shadowCascades`, and the soft sun that `environment.sunAngularRadius` turns on).
- Under the soft sun, the lookup takes the blocker search and disc filter of the cascades on the tint map. A pane's tinted shadow has a penumbra of `tan(sunAngularRadius)` times the gap between the pane and the wall. Without an angle it is the same hard lookup as the single map.
- The tint map covers `shadow.extent` (1024 texels over twice that), not the camera slices, so a large extent makes its texels large.
- Without `EXT_color_buffer_float`, blended parts that did not ask to cast cast nothing, and transmissive parts cast an opaque shadow.
- A scene with cascades and a blended or transmissive caster draws the extra 1024 map. This moves those casters out of the cascade depth maps.
- A part that a node `opacity` track fades also casts through the depth shadow maps with a dithered alpha test. The maps are the cascades, the local light tiles, and the sun map without `EXT_color_buffer_float`. The part keeps the fraction of texels equal to its current opacity. Its shadow thins with it, opacity 0 casts nothing and opacity 1 casts the whole shape. It casts there without `castShadow: true`. Only a scene with a fading caster compiles the test.
- Point and spot light shadows have no tint map. A blended part casts an opaque shadow there, except a part that an opacity track fades.
- Parts with three layer textures or splat layers receive no tint, because they use the texture unit the map needs.
- Layers stack by multiplying, but only the nearest caster's depth counts. A point between two panes takes the tint of both.
- Alpha masked parts keep their hard cut-out shadow.

## Local shadows

`castShadow: true` on a point or spot light draws that light's depth into one shared atlas. The atlas is 2048 x 3072 texels, which is 24 tiles of 512 x 512. It is a 24 MiB depth texture allocated on first use.

| Light | Tiles | View |
| --- | --- | --- |
| Spot | 1 | Perspective, `2 * angle + 4` degrees (170 at most). |
| Point | 6 | One per cube face, each 92 degrees wide. |
| Area | 1 | See [Soft area shadows](#soft-area-shadows-soft-sun-and-ies-profiles). |

Lights are given tiles in order: point lights, spot lights, then area lights. `scene_capabilities` topic `localShadows` lists `pointLights`, `spotLights` and `areaLights` with their tile costs.

A request for more than 24 tiles throws `RangeError` and changes nothing. Five shadowed point lights are an example. The message gives the tiles needed, the shadowed lights of each kind and the `castShadow` fields to turn off. No setting raises the 24. So the most is four shadowed point lights, or for example two point lights and eight spot lights.

Shadows reach `range`, or 30 units when `range` is zero. Farther surfaces are lit. Filtering is one bilinear 2 x 2 comparison, and the receiver is moved off its surface by about two texels. Edges are slightly hard, and a very thin wall can leak.

The atlas is drawn again only when a light moves, or a shadow-casting part changes or sways. A static scene pays the depth passes once. A scene with no shadow casting lights allocates nothing and compiles none of this code.

## Soft area shadows, soft sun and IES profiles

Three opt-in looks share one lazy module, `crucible/addons/light-shapes`. A recipe that names them loads it through `loadAgentSceneModules`. Headless scene files load it automatically in `src/file-scene.js` when `areaLights` enables `castShadow` or a light sets `ies`. A Renderer that a recipe does not feed must import the addon, or `castShadow` on an area light and `ies` are ignored. A scene that uses none of them draws the same pixels as before.

**Area light shadows.** `castShadow: true` on an `areaLights` entry takes one tile of the local shadow atlas, after the point and spot tiles. It is drawn from the centre of the rectangle with a 170 degree view along its emitting side.

- The shader searches 16 taps for blockers.
- It derives the penumbra as `half size * (receiver - blocker) / blocker`. This is the usual percentage closer soft shadow estimate, from the larger half side of the rectangle.
- It filters with 32 taps over that radius, clamped to 1 to 24 texels.
- Per-pixel rotation of the taps makes a little grain in a wide penumbra.
- The shadow comes from the centre. A wide panel close to a wall can leak a hard edge at its border.

**Soft sun.** `environment.sunAngularRadius` is the radius of the sun disk in radians, from 0.0005 to 0.2. Half a degree is 0.0087. That is what the path tracer always used, and it still uses it when the field is absent. The path tracer and the GPU tracer sample that disk.

The raster softens the sun shadow through the cascades. This holds in recipes and in file scenes when `shadowCascades` is omitted. Naming the field gives at least one slice, and `shadowCascades: 0` keeps the single hard map. File scenes also read these values:

- `extras.sunAngularRadius` from `KHR_lights_punctual` directional lights.
- `sky.sunSizeRadians / 2` from `world.json` sky exports.

The cascade shader searches 16 taps plus the centre texel for blockers, with receiver-plane slope bias on the uphill side. It sets the penumbra to `tan(radius) * gap` (clamped to 48 texels) and filters with 24 taps. The shadow stays sharp at contact and widens with the distance between blocker and receiver.

**IES profiles.** `ies` on a spot or area light is one of two things:

- A bundled name: `wide-flood`, `downlight`, `narrow-spot` or `batwing`. They were made for Crucible as cosine powers.
- `{ angles, candela }`. Angles are degrees from the axis, 2 to 32 rising points, every entry filled. Candela must be above zero somewhere from 0 to 90 degrees, since that is the range it is sampled over.

The profile is stored as 16 values from 0 to 90 degrees divided by the axis value, so `intensity` stays the candela head on. A spot light multiplies its cone by it, and an area light multiplies its Lambert emission by it. `parseIesPhotometry(text)` from `crucible/addons/light-shapes` turns an LM-63 file with `TILT=NONE` into that shape, averaging the horizontal planes.

The raster and the CPU path tracer read the same samples. The GPU path tracer and the light bake ignore profiles. Point lights and bundled catalog file IDs for `.ies` files are not supported yet.

Frame time on an RTX 3060 at 480x270 with 4 samples (`node bench/lighting/soft-lights.mjs`, median of 3 runs of 60 frames, shared machine):

| Case | Median (range) |
| --- | --- |
| Hard sun | 0.94 ms (0.73 to 0.99) |
| Soft sun | 0.92 ms (0.79 to 0.99) |
| Unshadowed area light | 0.88 ms (0.71 to 0.93) |
| Shadowed area light | 0.97 ms (0.82 to 1.08) |
| Spot | 0.79 ms (0.63 to 1.17) |
| Spot with an IES profile | 0.71 ms (0.60 to 0.96) |

The scene is tiny and the machine was loaded, so the differences are inside the spread. The soft paths cost under a tenth of a millisecond here, and cost more as more of the frame is penumbra. Render tests: `tests/light-shapes.test.js` (state, shader inputs, tracer agreement) and the stills the bench writes.

## Default sun shadow view

When `shadowBounds` sets neither `target` nor `extent`, a `world: true` renderer fits the sun's shadow box to the parts that cast shadows. The floor and parts with `castShadow: false` do not count. A 6 m room gets a box about 11 m across instead of the fixed 130 m one. The shadow bias falls from about 22 cm to about 2 cm, and the sun no longer leaks through walls 0.2 m thick (issue #1695).

Scenes as large as the fixed box keep the fixed box. So do scenes with skinned, morphed or crowd casters. Other `shadowBounds` fields such as `eye` or `near` still apply on top of the fitted box.

A renderer outside world mode keeps the studio view, 3.5 m round the origin. A set a few metres from the origin casts no shadows. When every shadow caster lies outside that view, `renderer.diagnostics` carries one `shadow-view-misses-casters` warning that names `renderer.shadowBounds`. Pass `{ target, extent }` round the set to fix it. A scene with a skinned, morphed or crowd caster gets no warning, since those have no fixed box.

Take a scene that writes no `shadowBounds` target or extent. It reaches past that view while some caster is still inside it. It gets a view fitted to the box of all its parts (`fitStudioShadowView` in `src/studio-shadow-fit.js`). Skinned, morphed and crowd parts are boxed where they rest. This matters because a receiver outside the sun map reads as lit. A 13 m classroom had a hard-edged patch of sun on a wall that the 7 m view did not reach.

A scene that fits inside the default view keeps it unchanged. One as large as the fixed world view keeps the default. The 2048 map then spreads over the room, so a texel is about 9 mm in a 13 m room.

## Cascaded sun shadows

The directional light uses one 2048 x 2048 map over the box that `shadowBounds` gives. When that box is more than 1000 m either side (`extent` above 1000, for example a mountain valley), it uses a 4096 x 4096 map (64 MiB). A texel there stays near a metre instead of 2.25 m, so the edge of a shadow on a slope has no visible steps.

In a scene as long as a street, that box is 100 m or more across. A texel is 6 to 8 cm, and a lamp post near the camera is two texels wide. Cascades cut the camera's view into up to four slices by depth and fit one map to each. The slice near the camera has texels of about 1 cm.

```js
import { CrucibleRenderer } from '@codepawlhq/crucible';
import { createCascadedShadows } from '@codepawlhq/crucible/addons/cascaded-shadows';

const renderer = new CrucibleRenderer(canvas, parts, {
  world: true,
  shadowBounds, // still gives the light direction (eye minus target)
  shadowCascades: createCascadedShadows({ count: 3 }),
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `count` | 3 | Number of slices, 1 to 4. |
| `resolution` | 2048 | Map size, 256 to 4096. |
| `maximumDistance` | 150 m | The near slices split the view up to it. A value nearer than the camera near plane acts as the near plane. |
| `splitLambda` | 0.7 | 0 is uniform, 1 is logarithmic. |
| `casterReach` | 200 m | How far toward the light a caster may stand. |

When the camera sees farther inside the scene's shadow bounds, one more far slice covers 150 m out to the far end of the bounds. The bounds are the ones the scene wrote in `shadowBounds`. A scene that is not a world and wrote none uses the box around its parts. A room wider than the default view is then shadowed to its far wall. The far slice lets a far slope get the shadow of a peak. A request for 4 slices keeps 3 near ones.

The far slice is one layer and 16 MiB more depth array, at about 1.5 m a texel for a 3 km view. Its casters reach the whole scene radius toward the sun.

Each slice is a bounding sphere, so turning the camera does not change its size. Its centre snaps to whole texels, so edges do not crawl. The last tenth of a slice blends into the next.

The slice maps are drawn again when the camera, the light or a caster moves. A still camera pays the depth passes once, and a moving one pays `count` passes per frame. The measured cost is in `bench/reference/README.md`. Three slices of 2048 x 2048 are a 48 MiB depth array.

The single map shrinks to one texel while cascades are on, because the main shader and the underwater lookup read the cascades. It is allocated and drawn at 2048 x 2048 again only on a frame with volume fog, or when a material has `subsurface`. A cascaded scene at 960 x 540 holds 77.66 MiB of render targets, or 93.66 MiB with the single map. A scene without cascades compiles none of this code.

Recipes reach it through `environment.shadowCascades`, an integer from 1 to 4, or 0 for the single map. Without the field, a scene gets three cascades when `shadow.extent` is above 40. The single map then covers more than 80 m, and a texel is 4 cm or wider (`extent / 1024` metres). A scene with the default extent of 3.5, and any scene at or below 40, draws exactly as before.

The rule reads only recipe numbers, so a recipe always resolves the same way. Set `shadowCascades: 0` to keep the single map on a wide scene. The preview loads the cascade code only for a scene that gets cascades, and rebuilds its renderer when the count changes.

An active low sun has an elevation above 0 and at most 15 degrees. Suppose it lights a scene whose shadow-casting bounds span more than 40 m, with fewer than 4 cascades (including the default 3). Then raster findings (`scene_look`, `scene_review`, raster `scene_render_submit`) and `scene_inspect` emit a `low-sun-shadow-cascades` warning. It names the measured sun elevation and scene extent, and recommends `environment.shadowCascades: 4` or `castShadow: false` on distant scenery. Path-traced jobs do not emit this warning.

### View transform and look

`environment.viewTransform` picks the display curve.

| Value | When to pick it |
| --- | --- |
| `aces` | Default, contrasty. |
| `agx` | Keeps bright saturated colour without clipping. Pick it for a lit scene, or to compare with a reference render that uses AgX. |
| `neutral` | Khronos PBR Neutral. Base colours show as authored. Pick it for product shots and brand colours. |
| `standard` | The sRGB curve with no tone mapping, so a channel above 1 clips. Pick it to match a Cycles render that uses Standard, such as the explosion reference. Keep emission within 1 where you can. |
| `filmic` | The Filmic transform at its base contrast, since 0.27.0. It has a soft shoulder and a lower mid grey than `agx`. Pick it for scenes and references graded under Filmic. |

Filmic follows the reference Filmic transform within 0.0004 on a ramp of greys and saturated colours whose largest channel is up to 12. A single channel far above 16 is not desaturated toward white as the reference does. That covers a lamp or a sun disc against a dark colour. It is 0.03 off at 20 and 0.21 off at 50.

`environment.look` adds a graded look after the curve: `warm`, `cool`, `contrast` or `faded`. In code, `new CrucibleRenderer(canvas, parts, { viewTransform: 'agx', look })` takes a look from `parseCube(text)`. That is a 3D `.cube` file, up to size 65, from `@codepawlhq/crucible/addons/view-transform`. Recipes and MCP never take a file path.

The curves and the look live in `@codepawlhq/crucible/addons/view-transform-shader`, which a recipe loads through `loadAgentSceneModules`. The default curve costs nothing extra. The path tracer takes the same `viewTransform` and `look` options, so a still and its path-traced image match. The look is not applied to Gaussian splats.

## Light linking

You can limit a light to some parts, as the Cycles receiver collection does. Give a light an `affects` list of part names, and give the sun `environment.keyAffects`. Then pass the parts through `applyLightLinks`:

```js
import { applyLightLinks } from '@codepawlhq/crucible/addons/light-linking';

const environment = { pointLights: [{ position: [-1.8, 2.4, 1.2], intensity: 14, affects: ['sphere-left'] }], keyAffects: ['floor'] };
const renderer = new CrucibleRenderer(canvas, applyLightLinks(parts, environment), { environment });
```

A part gets a bit mask in `material.lightMask`, with bits in list order. Bit 0 is the sun. Bits 1 to 16 are the point lights, 17 to 24 the spot lights and 25 to 31 the area lights. The shader skips a light whose bit is clear. Parts with different masks are different batches.

Linking changes what a light adds, not what it shadows. A part that a light does not reach still blocks that light for the others. The path tracer ignores linking and says so in `report.ignored`. The light bake honours it. A lamp linked to some parts bakes no light onto the others, not even as a bounce off a part it lights.

Recipes reach it through `affects` (a list of node IDs) on a point, spot or area light, and `environment.keyAffects` for the sun. A light without the list lights every node. Rules for the lists:

- A name that is not a node with a geometry is refused. The error names the list you set (for example `environment.spotLights[2].affects`) and the names to check (`scene_inspect`).
- A group or placed-asset node is not accepted, since it draws no part of its own. List the geometry nodes inside it.
- Removing a node that a list names is refused until the list changes.

`set-environment` carries the lists, and `scene_export_recipe` keeps them. The code loads on demand only for a recipe that names them. A scene without links compiles none of this code. The reference scene `light-linking` is the measured case.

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

Run `node --test tests/lighting.test.js` for retained-state checks. Run `node scripts/smoke-lighting.mjs` with the development server running for linear HDR pixel checks, native GPU timing and before/after laboratory images.

## Sky trace of a closed room

The recipe path's trace covers every surface of a closed room, not only the floor. The ceiling, walls and props get the sky they can see. A sealed room renders near black like the path tracer, and a room with a window keeps the light that comes through it (#1334, `bench/reference/interior-exposure.mjs`).

A closed room also gets the sky light its surfaces bounce on to each other (`interiorSkyFill` in `src/floor-sky-visibility.js`, `report.interiorFill`). The fill raises the traced visibility of every point that sees the room from inside. It adds `4 * albedo * open / (1 - albedo * (1 - open))`, at most 0.5. Only points where at most a quarter of the rays escape take it. Here `open` is one minus the closed-room ray share, and `albedo` is the mean diffuse albedo of the traced points.

A sealed room has `open` 0 and gets nothing. Open scenes are not traced this way.

Two details shape the fill:

- A point with a surface within 15 percent of the room's span gets up to 40 percent less (`interiorCornerWeight`). Corners stay darker than a wall's middle.
- `interiorFillTint` tints it through the vertex colour: the mean albedo over the daylight hue, at the same luminance. A room of plaster and wood bounces warm light where the sky term alone is blue-grey. A point the sun reaches directly keeps its colour.

A set open on one side (three walls and a ceiling, as in a TV-style set) is traced the same way (#3389). The closed-room ray test passes it. Walls on at least 70 percent of the level rays (`OPEN_SIDED_ROOM_WALL_SHARE`, against 80 percent for a room walled all round) tell it from a roof on columns. Its ceiling and walls hide the sky they cover instead of taking the whole sky.

Its walls, ceiling and floor are cut twice as fine as a closed room's. Its fill is not reduced in corners (`interiorCornerWeight`). The fill fades out between a quarter and a half of escaping rays (`interiorWeight`). It does not cut at a quarter, so no scalloped line shows along the rounded edges.

The trace keeps its cost down in these ways:

- A prop is cut at twice a closed room's edge. It is a part whose largest face is under `PROP_MAXIMUM_FACE_AREA` (4 m2), such as a lamp, a stool or a bench. A wall is never a prop, however low, and neither is a wall panel. `report.reducedParts` lists them.
- A ground slab wider than 10 m is traced on its top face only.
- A prop or a ground slab gets 32 rays per point instead of 64. The walls, ceiling and floor keep 64.

The demo room's trace costs 1.4 million rays and 66 thousand texels instead of 4.9 million and 109 thousand. It stays well under the 20 s time limit on a slow machine.

A trace that would pass the ray limit (6 million, `FLOOR_SKY_MAXIMUM_RAYS`) is cut coarser instead of skipped (#3433). The edge grows by the square root of the overshoot plus 10 percent, up to five times. `report.edgeScale` says by how much, and is 1 when the first cut fitted. A bare set of five thin slabs over 8 by 10 m cost 17.4 million rays at the fine cut. It now costs 4.0 million.

A trace that still passes the limit after five coarser cuts leaves the parts as they were. A trace that stops at the time limit does the same and adds a sentence to `report.warnings`. Both show the `sky-trace-stopped` diagnostic. Its severity is warning, and its `fix` names joining thin parts, removing parts, `maxSeconds`, `maximumTexels` and `environment.floorSkyTrace`. A recipe scene shows it in `scene_inspect` until a build traces in time. A scene file prints it as a console warning.

`report.branch` says which branch ran:

- `closed room, every surface traced`
- `open-sided room, every surface traced`
- `roof without walls, floors traced`
- `<reason>, skipped`, for example `open scene, skipped`

A scene file logs it as `Sky trace: <branch>.`

On the window probe at exposure 3.6, the raster mean goes from 0.0388 to 0.0722 linear. The path tracer gives 0.1014. That is 2.6 times darker before and 1.40 times after. The whole-frame RMSE against the tracer is 26.62. The back wall's red over blue is 1.36 against 1.40 from the tracer.

The gain 4, the daylight hue and the falloff are fitted on that one room. They are a calibration, not a measurement of every room. The halls `temple-hall` and `dark-shaft` get fills of 0.13 and 0.09, and their mean moves by 2 percent.

A recipe that leaves `shadow` out gets a sun shadow view fitted to its bounds. The bounds must be wider than the default 7 m view and narrower than 130 m, with three automatic cascades past 40 m. The sun then no longer reaches past thin walls: the sealed probe room reads 0.0007 linear against 0.0006 from the path tracer (#1359). A recipe that sets `shadow` to anything but the defaults keeps exactly what it set. One that writes the default values out is read as having left it out.

A flat horizontal slab is left out of the fit when other parts exist. It must be wider than 10 m and under 15 percent as thick as it is wide, counted with the bounds padding. That is a ground plane. A 1 m object on a 50 m plane keeps the default view and its sharp shadow instead of getting a 40 m one.
