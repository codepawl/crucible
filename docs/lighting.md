# Local lighting

Available from version `0.4.0`.

`CrucibleRenderer` takes lighting in its `environment` option. `frame.environment` overrides selected fields for each frame. Lights use world-space positions and linear RGB colors. Use meters for a physically scaled scene.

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

With `world: true` the default `environment.fogDensity` is 0.006 per unit. That hazes a model 100 to 600 units wide, so set a lower `fogDensity` for a large scene.

## Light controls

| Option | Default | What it does |
| --- | --- | --- |
| `keyIntensity` | 1 | Scales the shadowed directional light. Range 0 to 100. |
| `keyColor` | unset | Replaces the linear RGB color of that light. Components 0 to 1,000. |
| `fillIntensity` | 1 | Scales the two fill and rim lights. Range 0 to 100. |
| `ambientIntensity` | 1 | Scales procedural reflection and hemisphere fill. Range 0 to 100. |

Set all three intensities to zero to isolate local lights on standard PBR surfaces. The controls do not turn off the sky, emission, fog or the procedural floor, fire and smoke shading. They also scale foliage transmission, water reflection and the directional water glint. To light from a loaded HDR, see [Environment maps (IBL)](#environment-maps-ibl).

## Environment maps (IBL)

An equirectangular HDR image can replace the procedural studio reflection and the fixed ambient term. Poly Haven CC0 HDRIs at 1k or 2k work well. Larger files only cost load time.

```js
import { CrucibleRenderer } from 'crucible';
import { loadHdri } from 'crucible/addons/hdri';

const map = await loadHdri('/studio_small_09_1k.hdr', { intensity: 1, rotation: 0.6 });
const renderer = new CrucibleRenderer(canvas, parts, { hdr: true, environment: { map } });
```

`loadHdri(url, options)` fetches a Radiance `.hdr` and returns the map. It ignores an `EXPOSURE=` header line, so scale with `intensity` instead. To build a map from your own data, call `createEnvironmentMap({ width, height, data, intensity, rotation, showBackground, backgroundBlur })`. Here `data` is a `Float32Array` of linear RGB or RGBA, top row first.

| Field | Range | What it does |
| --- | --- | --- |
| `rotation` | 0 to 1,000,000 radians | Turns the map about +Y, clockwise seen from above. |
| `intensity` | 0 to 1000 | Scales the map. |
| `showBackground` | false | Draws the map behind the scene in studio and world mode. Skipped on transparent canvases. |
| `backgroundBlur` | 0 to 1 | Blurs the background. |

At `rotation` 0 the file's column 0.25 faces -Z and the centre column faces +X, as in three.js and Cycles. `loadHdri`, `registerCatalogEnvironment` and `environment.hdri` turn the rows a quarter of the width as they load. A map from `createEnvironmentMap` is not turned, so its image centre faces -Z. A scene made before 0.21.0 gets its old look back with `environmentRotation` plus `Math.PI / 2`.

### Sun from a map

`sunFromEnvironmentMap(map)` finds the sun in an outdoor map. It returns `{ lightDirection, keyColor, keyIntensity }` with `rotation` applied. It returns `null` for an overcast map whose peak is under 20 times the mean luminance.

`keyLightFromHdri(map, { min, max })` wraps it for a scene box. Each corner is three finite numbers. It returns `{ environment, shadowBounds }`, so you get sun shadows with no hand-tuned numbers:

```js
const lit = keyLightFromHdri(map, { min, max });
new CrucibleRenderer(canvas, parts, { environment: { map, ...lit.environment }, shadowBounds: lit.shadowBounds });
```

`keyIntensity` is an estimate. Tune it by eye.

### Use a map

Set `environment.map` in the constructor or in `frame.environment`. Maps spread from one created map, such as `{ ...map, rotation: time }`, reuse its GPU textures, so rotation animates for free. A different map is prefiltered on first use. `map: null` returns to studio lighting.

With a map set:

- Standard PBR surfaces take specular reflection by roughness and diffuse ambient from the map. `ambientIntensity` and occlusion maps still scale it.
- Liquid reflections sample the same map.
- Key, fill and point lights still add direct light. Set `keyIntensity` and `fillIntensity` to zero to light a scene from the map alone.
- The procedural floor, water tag, fire and smoke keep their own shading.

### Cost and memory

Prefiltering runs once when a map is first used, not per frame. Maps need `EXT_color_buffer_float`. Without it the constructor throws.

| Item | Size or time |
| --- | --- |
| Prefilter, 512x256 map | about 30 ms, plus about 0.6 s of first-use shader compile |
| Reflection chain (at most 1024 wide) | about 8 MB for 1024x512, 1.4 MB for 512x256 |
| 2048x1024 source while loading | about 11 MB GPU, 32 MB CPU |

The renderer counts the chain in the memory budget and frees the source upload after prefiltering.

### Limits

- A very small intense sun gives soft diffuse light and no shadow, so use the key light for sun shadows.
- Reflections have no parallax or occlusion.
- The procedural water tag does not use the map.

## Point lights

At most 16 lights are supported per frame. Each light supplies `position`, within ±1,000,000 scene units. All numbers must be finite.

| Field | Default | What it does |
| --- | --- | --- |
| `color` | white | Linear RGB, each channel 0 to 1. |
| `intensity` | 1 | Candela, 0 to 100,000. |
| `radius` | 0.05 | Limits near-source attenuation, 0.001 to 1,000,000. |
| `range` | 0 (unlimited) | Fades the light to zero, 0 or 0.001 to 1,000,000. |
| `castShadow` | false | Draws a local shadow, see [Local shadows](#local-shadows). |
| `softFalloff` | false | Point and spot lights. Stored light falloff flag on point and spot records. |

Glaze draws the light as a sphere.

The light uses inverse-square falloff outside its radius. Doubling distance gives a quarter of the light. The radius stops the near-source singularity and does not make an area emitter or soften shadows. A positive `range` fades the light with `(max(1 - (distance / range)^4, 0))^2`. A shadow casting light draws its shadow out to its range, but never less than 0.1 m.

A point light casts a shadow only with `castShadow: true`. Without it the light can illuminate through opaque walls. [Volume fog](https://crucible.codepawl.com/volumetric.md) receives directional scattering and shadows but not point-light scattering.

## Spot lights

`environment.spotLights` holds at most eight lights. Each has `position` and `direction` (any nonzero length). The other fields use the point light defaults and limits.

| Field | Default | What it does |
| --- | --- | --- |
| `angle` | pi/4 | Outer half angle in radians, 0.01 to just under pi/2. |
| `penumbra` | 0.15 | Soft edge, 0 to 1. |
| `color`, `intensity`, `radius`, `range` | as point | Same as a point light. |
| `castShadow`, `softFalloff` | false | Same as a point light. |

A spot and a point light of the same candela give the same light inside the cone. The cone edge is a smoothstep that matches the Cycles spot blend, with `spot_size = 2 * angle` and `spot_blend = penumbra`.

## Area lights

`environment.areaLights` holds at most seven rectangles. WebGPU draws them like WebGL2. An area light with `castShadow` or an `ies` profile still goes to WebGL2 (#4362).

| Field | What it does |
| --- | --- |
| `position` | The center. |
| `direction` | The side it emits to. |
| `width`, `height` | Size in scene units. |
| `up` | Optional. The width axis is `up x direction`, so a downward panel with `up: [0, 0, 1]` has its width along X. |
| `color`, `intensity` | Optional. `intensity` is the candela of the whole rectangle seen head on. |

The light has Lambert emission, so it fades with the cosine to the side. A rectangle seen from behind gives no light. An area light casts a shadow only with `castShadow: true` (see [Soft area shadows, soft sun and IES profiles](#soft-area-shadows-soft-sun-and-ies-profiles)).

A Cycles area light of W watts matches `W / pi` candela. The highlight is a point highlight, so a large panel gives no stretched reflection.

## A light's own bounce limit

A point, spot or area light takes `maxBounces`, and the sun takes `environment.sunMaxBounces`. The value is a whole number from 0 to 254. It stops the light after that many bounces, like the `max_bounces` of a Cycles light.

A light with limit 2 adds direct light at the camera hit and the first two bounces. The scene's own bounces still apply on top. Leave the field out for no limit. A value that is not a whole number in range stops the build with the range to pass.

No renderer reads these limits. The recipe keeps and validates the value so older recipes still load.

## Light counts and frame cost

A frame takes at most 16 point lights, 8 spot lights and 7 area lights. `agent-look`, the scene capabilities (`maxPointLights`, `maxSpotLights`, `maxAreaLights`) and the light bake use the same numbers. A list over its limit throws an error that names the limit and the ways around it:

- Merge lights into a wider or brighter one.
- Light the room with an HDRI or emissive parts.
- Render with `backend: native`, which takes 256 lights and ignores the light linking mask.

Every light is added in a loop in the fragment shader. A frame costs about the same for each light, whether or not it reaches a pixel. A `range` lets the loop skip a light that is out of reach. The renderer does not cull lights by tile.

Median frame time on an RTX 3060 at 960x540 with 4 samples, in a hall of 49 boxes:

| Lights | Median frame time |
| --- | --- |
| none | 1.07 ms |
| 8 point | 1.42 ms |
| 16 point | 1.81 ms |
| 7 area | 1.32 ms |
| 12 point and 7 area | 1.88 ms |

A point light costs about 0.04 to 0.05 ms and an area light about 0.04 ms at this size.

## Bounced light in a lamp-lit room

A closed room lit by point, spot or area lights gets the light its walls bounce, with no bake and no cost per frame. Call `groundBounceEnvironment(parts, environment)` from `crucible/addons/ground-bounce`, the same call that adds the floor's bounce. It finds the room and measures the faces that look at the middle of the scene. Then it sets `bounce` on the environment map from their mean albedo. Red walls bounce red light.

The bounce is one average color for the whole room. It has no brighter corner beside a lamp and no color bleeding next to a wall. A bake gives those. `scene_inspect` reports `closed-room-without-bake` for a closed room lit by lamps only.

The bounce is left out when:

- The scene has a bake, because its light map holds the bounce.
- The scene has a sun (`keyColor` above zero or unset). A sun-lit room gets the light of its sunlit patches instead.
- The scene has no map.
- `environment.roomBounce` is `false`.

## Sunlit patches bounce light into a closed room

A closed room that a sun lights gets the light its sunlit patches send on. The floor, walls and pillars around a patch are lit, and the far end of the room is not. `withSunBounce(parts, environment)` finds the patches once when the scene is prepared. Each patch, at most 6 in all, becomes an unshadowed point light just above it. A red carpet bounces red and a warm sun gives warm light.

The lights add to the scene's own point lights (16 in all, never more) and cost one more point light each in every frame. Open scenes, rooms with no sun, baked scenes and `sunBounce: 0` come back unchanged.

| Option | Default | What it does |
| --- | --- | --- |
| `environment.sunBounce` | 1 | A number of 0 to 100000. 0 is off. Above 1 is stronger. |
| `largeScenes` | `'skip'` | A room past 200,000 triangles gets no patches, and `report.reason` says `'too many triangles'`. |
| `largeScenes: 'proxy'` | | Samples the boundary faces of the occupancy grid, so the same room gives the same patches at any mesh density. File scenes use it. |
| `interiorFill` | unset | On a mostly interior shell (`interiorShare >= 0.5`), also attaches the room's multi-bounce radiance to `environment.map.bounce`. |

The patch search runs once, when the parts are prepared. It takes 0.07 to 0.24 s on the reference halls and nothing on open scenes.

Walls built from default-bevel boxes leak at their joins. Each box rounds its edge by 0.08, so the sun and sky shine through the groove. Touching boxes get sharp edges where they meet when at least four pairs touch. The boxes must also close the room on at least five of its six sides. A room open on one side (floor, three walls and a ceiling) counts.

Other sets keep the rounded boxes. `scene_inspect` reports `room-edge-leak` for a closed room with at least four touching beveled box pairs. Set `"bevel": 0` on the wall geometry to fix it.

## Sun shadows fill under a low sun

A scene with a sun that is not a closed room or a bake gets one more constant diffuse light under a low sun. Slopes, walls and roofs that face a low sun send its light back into the shadows. The fill costs nothing per frame. A high sun gives zero, so studio scenes are unchanged. `environment.outdoorFill: false` turns it off.

## Sky seen from the floor

`applyFloorSkyVisibility(parts, { strength, includeClosedRooms, onlyClosedRooms })` from `crucible/addons/floor-sky-visibility` is opt-in. It returns `{ parts, report }`. It shoots 64 rays from each floor texel and stores the share that escapes as the floor's `skyVisibility`. Sky light on a floor under a roof or between walls is scaled down, and open ground is not. Pass the returned parts to the renderer.

| Option | What it does |
| --- | --- |
| `strength` | 1 uses the traced share. 0.5 keeps half of what it hides. |
| `onlyClosedRooms: true` | Traces closed rooms only, at strength 0.2 unless you pass one, and leaves open scenes alone. Use it for a room that a sun lights through its openings. |
| `includeClosedRooms` | A closed room is left alone unless this is `true`. |
| `maxSeconds` | Default 20. |
| `largeScenes: 'proxy'` | Traces a scene that is too large through a coarse occupancy grid. It takes about 1 to 2 s. |
| `openScenes: 'proxy'` | Does the same for an open scene that `onlyClosedRooms` would skip, at strength 1. Opt-in. It can turn soffits and glazed interiors black, so check the result. |

A scene comes back unchanged with `report.reason` when it is over 200,000 triangles or 6 million rays, has no floor, or runs past `maxSeconds`. The trace takes 0.5 to 1.7 s.

The recipe path turns the trace on for closed rooms that a sun lights. Set `environment.floorSkyTrace` to `false` to opt out (see agent-look.md). On open ground the trace makes sunlit streets too dark, so leave it off there.

## Coloured and partial shadows

Blended parts (`alphaMode: 'blend'`) and transmissive parts (`transmission` above zero) cast a sun shadow that lets light through. The light that passes is the part's color times its opacity and base map. A red `transmission: 0.9` pane throws a red patch, a grey blended sheet throws a grey one, and a leaf card throws the leaf shape. A transmissive part also loses the light its faces reflect (from `ior`) and half the absorption of `attenuationColor` over `thickness` per face. A part with `attenuationDistance` throws a shadow tinted by its attenuation color. Clear glass keeps about 92 percent of the sun.

Tinted shadows also work when every caster is blended or transmissive. Removing the last opaque caster keeps the same sun view and shadow bias.

Light bent around the part (caustics) is not drawn. Opaque scenes and scenes with no such caster compile no tint code and draw the same pixels.

- Turn it off with `castShadow: false`. A blended decal (a part with `depthLayer`) casts only with `castShadow: true`. `add` parts cast only when asked, and then cast an opaque shadow.
- The single shadow map and the cascades read the tint alike. With `environment.sunAngularRadius` the tinted shadow gets a penumbra of `tan(sunAngularRadius)` times the gap between the pane and the wall.
- The tint map covers `shadow.extent`, so a large extent makes its texels large. It is 1024 x 1024 and 8 MiB, allocated on first use.
- Without `EXT_color_buffer_float`, blended parts that did not ask to cast cast nothing, and transmissive parts cast an opaque shadow.
- A part that a node `opacity` track fades casts a thinner shadow as it fades. Opacity 0 casts nothing.
- Point and spot light shadows have no tint. A blended part casts an opaque shadow there.
- Parts with three layer textures or splat layers receive no tint.
- Alpha masked parts keep their hard cut-out shadow.

## Local shadows

`castShadow: true` on a point or spot light draws that light's depth into one shared atlas. The atlas is 24 tiles of 512 x 512, a 24 MiB depth texture allocated on first use.

| Light | Tiles | View |
| --- | --- | --- |
| Spot | 1 | Perspective, `2 * angle + 4` degrees (170 at most). |
| Point | 6 | One per cube face, each 92 degrees wide. |
| Area | 1 | See [Soft area shadows](#soft-area-shadows-soft-sun-and-ies-profiles). |

Lights are given tiles in order: point, spot, then area. A request for more than 24 tiles throws `RangeError` and changes nothing. The message gives the tiles needed and the `castShadow` fields to turn off. No setting raises the 24. So the most is four shadowed point lights, or for example two point lights and eight spot lights. `scene_capabilities` topic `localShadows` lists the tile costs.

Shadows reach `range`, or 30 units when `range` is zero. Farther surfaces are lit. Edges are slightly hard, and a very thin wall can leak. The atlas is drawn again only when a light moves or a shadow-casting part changes. A scene with no shadow casting lights allocates nothing.

## Soft area shadows, soft sun and IES profiles

Three opt-in looks share the lazy module `crucible/addons/light-shapes`. A recipe that names them loads it through `loadAgentSceneModules`, and headless scene files load it automatically. A Renderer that a recipe does not feed must import the addon, or `castShadow` on an area light and `ies` are ignored.

**Area light shadows.** `castShadow: true` on an `areaLights` entry takes one tile of the local shadow atlas, after the point and spot tiles. It is drawn from the centre of the rectangle with a 170 degree view. The penumbra widens with the gap between blocker and receiver. A wide panel close to a wall can leak a hard edge at its border.

**Soft sun.** `environment.sunAngularRadius` is the radius of the sun disk in radians, from 0.0005 to 0.2. Half a degree is 0.0087. The shadow stays sharp at contact and widens with the distance between blocker and receiver. Naming the field gives at least one cascade slice, and `shadowCascades: 0` keeps the single hard map. File scenes also read these values:

- `extras.sunAngularRadius` from `KHR_lights_punctual` directional lights.
- `sky.sunSizeRadians / 2` from `world.json` sky exports.

**IES profiles.** `ies` on a spot or area light is one of two things:

- A bundled name: `wide-flood`, `downlight`, `narrow-spot` or `batwing`.
- `{ angles, candela }`. Angles are degrees from the axis, 2 to 32 rising points. Candela must be above zero somewhere from 0 to 90 degrees.

`intensity` stays the candela head on. A spot light multiplies its cone by the profile, and an area light multiplies its Lambert emission by it. `parseIesPhotometry(text)` from `crucible/addons/light-shapes` turns an LM-63 file with `TILT=NONE` into that shape. The raster reads profiles. The light bake ignores them. Point lights and bundled catalog `.ies` files are not supported yet.

These looks cost under a tenth of a millisecond in a small scene, and more as more of the frame is penumbra.

## Default sun shadow view

When `shadowBounds` sets neither `target` nor `extent`, a `world: true` renderer fits the sun's shadow box to the parts that cast shadows. The floor and parts with `castShadow: false` do not count. A 6 m room gets a box about 11 m across instead of the fixed 130 m one. The sun then no longer leaks through walls 0.2 m thick. Other `shadowBounds` fields such as `eye` or `near` still apply on top. Scenes as large as the fixed box, and scenes with skinned, morphed or crowd casters, keep the fixed box.

A renderer outside world mode keeps the studio view, 3.5 m round the origin. A scene that reaches past it while some caster is inside gets a view fitted to the box of all its parts. When every caster lies outside the view, `renderer.diagnostics` carries one `shadow-view-misses-casters` warning that names `renderer.shadowBounds`. Pass `{ target, extent }` round the set to fix it.

## Cascaded sun shadows

The directional light uses one 2048 x 2048 map over the box that `shadowBounds` gives. When `extent` is above 1000, for example a mountain valley, it uses a 4096 x 4096 map (64 MiB). In a scene as long as a street, a texel is 6 to 8 cm. A lamp post near the camera is two texels wide. Cascades cut the camera's view into up to four slices by depth and fit one map to each. The slice near the camera has texels of about 1 cm.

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
| `maximumDistance` | 150 m | The near slices split the view up to it. |
| `splitLambda` | 0.7 | 0 is uniform, 1 is logarithmic. |
| `casterReach` | 200 m | How far toward the light a caster may stand. |

When the camera sees farther inside the scene's shadow bounds, one more far slice covers 150 m out to the far end of the bounds. It adds 16 MiB of depth. A request for 4 slices keeps 3 near ones. Slice edges do not crawl when the camera turns, and the last tenth of a slice blends into the next.

The slice maps are drawn again when the camera, the light or a caster moves. A moving camera pays `count` depth passes per frame. Three slices of 2048 x 2048 are a 48 MiB depth array. The single map shrinks to one texel while cascades are on. It is drawn at 2048 x 2048 again only on a frame with volume fog, or when a material has `subsurface`. A scene without cascades compiles none of this code.

A hard cascade shadow reads nine taps around each point. Each tap compares against the depth the surface has at that tap, which follows the slope of the surface toward the sun, so a flat floor under a sun 20 degrees above the horizon draws no ring stripes. WebGL2 and WebGPU use the same bias.

Recipes use `environment.shadowCascades`, an integer from 1 to 4, or 0 for the single map. Without the field, a scene gets three cascades when `shadow.extent` is above 40. A scene at or below 40 draws as before.

A low sun has an elevation above 0 and at most 15 degrees. Suppose it lights a scene whose shadow-casting bounds span more than 40 m, with fewer than 4 cascades. Then `scene_look`, `scene_review`, raster `scene_render_submit` and `scene_inspect` emit a `low-sun-shadow-cascades` warning. It recommends `environment.shadowCascades: 4` or `castShadow: false` on distant scenery.

### View transform and look

`environment.viewTransform` picks the display curve.

| Value | When to pick it |
| --- | --- |
| `aces` | Default, contrasty. |
| `agx` | Keeps bright saturated colour without clipping. Pick it for a lit scene. |
| `neutral` | Khronos PBR Neutral. Base colours show as authored. Pick it for product shots and brand colours. |
| `standard` | The sRGB curve with no tone mapping, so a channel above 1 clips. Pick it to match a Cycles render that uses Standard. Keep emission within 1 where you can. |
| `filmic` | The Filmic transform at its base contrast, since 0.27.0. Pick it for scenes graded under Filmic. A single channel far above 16 is not desaturated toward white. |

`environment.look` adds a graded look after the curve: `warm`, `cool`, `contrast` or `faded`, the six AgX contrast looks (`agx-very-low-contrast`, `agx-low-contrast`, `agx-medium-low-contrast`, `agx-medium-high-contrast`, `agx-high-contrast`, `agx-very-high-contrast`, with plain `agx` as base contrast), or the six Filmic contrast looks (`filmic-very-low-contrast`, `filmic-low-contrast`, `filmic-medium-low-contrast`, `filmic-medium-high-contrast`, `filmic-high-contrast`, `filmic-very-high-contrast`, with plain `filmic` as medium contrast). In code, `new CrucibleRenderer(canvas, parts, { viewTransform: 'agx', look })` takes either a built-in look name or a parsed `.cube` look from `parseCube(text)`. That is a 3D `.cube` file, up to size 65, from `@codepawlhq/crucible/addons/view-transform`. Recipes and MCP never take a file path.

A recipe loads the curves through `loadAgentSceneModules`. The default curve costs nothing extra. The look is not applied to Gaussian splats.

## Light linking

You can limit a light to some parts, as the Cycles receiver collection does. Give a light an `affects` list of part names, and give the sun `environment.keyAffects`. Then pass the parts through `applyLightLinks`:

```js
import { applyLightLinks } from '@codepawlhq/crucible/addons/light-linking';

const environment = { pointLights: [{ position: [-1.8, 2.4, 1.2], intensity: 14, affects: ['sphere-left'] }], keyAffects: ['floor'] };
const renderer = new CrucibleRenderer(canvas, applyLightLinks(parts, environment), { environment });
```

Linking changes what a light adds, not what it shadows. A part that a light does not reach still blocks that light for the others. The light bake honours it.

The WebGPU renderer draws light linking for the sun and for point, spot and area lights the same way. Each part carries its mask in its own instance record, so parts of one batch can differ.

### Lights that ride a node

A point, spot or area light with `parent` (a node ID, or the label of a placed asset part) takes `position` and `direction` in that node's space and follows its animated world transform every frame, through parent nodes, motion tracks, constraints and physics. Spot lights scatter in `volumeFog` and cast shadows from the node's pose too. There is no separate `node` field. [Lights on parts](agent-scene.md#lights-on-parts) has the contract and the surface-light `face` form.

```json
{ "environment": { "spotLights": [ { "parent": "sub", "position": [2.1, -0.5, 0.5], "direction": [1, 0, 0], "angle": 0.4 } ] } }
```

Recipes use `affects` (a list of node IDs) on a point, spot or area light, and `environment.keyAffects` for the sun. A light without the list lights every node. Rules for the lists:

- A name that is not a node with a geometry is refused. The error names the list you set and the names to check (`scene_inspect`).
- A group or placed-asset node is not accepted. List the geometry nodes inside it.
- Removing a node that a list names is refused until the list changes.

`set-environment` carries the lists, and `scene_export_recipe` keeps them.

## Animation and resources

Pass the entire point-light list in `frame.environment.pointLights` to replace the constructor list. An empty list removes all local lights. Omitted fields keep the constructor defaults.

```js
renderer.render({
  eye: [0, 2, 5], target: [0, 1, 0], fov: 40,
  environment: {
    pointLights: [{ position: [Math.sin(time), 2, 0], intensity: 4 }],
  },
});
```

Light updates add no geometry, texture, framebuffer or draw pass. Shading cost grows with active lights and covered pixels. Brightness above 65,504 clips at the half-float HDR target before bloom and tone mapping. Validation runs before anything changes, so an invalid later light leaves the previous lighting intact.

## Sky trace of a closed room

The recipe path's trace covers every surface of a closed room, not only the floor. The ceiling, walls and props get the sky they can see. A sealed room renders near black, and a room with a window keeps the light that comes through it.

A closed room also gets the sky light its surfaces bounce on to each other, tinted by the room's mean albedo. A room of plaster and wood bounces warm light where the sky term alone is blue-grey. Corners stay darker than a wall's middle. A sealed room gets nothing. Open scenes are not traced this way. A set open on one side (three walls and a ceiling) is traced the same way as a closed room.

The trace keeps its cost down. Props under 4 m2 per face and ground slabs wider than 10 m are cut coarser or traced on their top face only. A trace that would pass the ray limit (6 million) is cut coarser instead of skipped, and `report.edgeScale` says by how much.

A trace that still passes the limit, or stops at the time limit, leaves the parts as they were. It shows the `sky-trace-stopped` warning, whose `fix` names joining thin parts, removing parts, `maxSeconds`, `maximumTexels` and `environment.floorSkyTrace`. A scene file prints it as a console warning.

`report.branch` says which branch ran:

- `closed room, every surface traced`
- `open-sided room, every surface traced`
- `roof without walls, floors traced`
- `<reason>, skipped`, for example `open scene, skipped`

A recipe that leaves `shadow` out gets a sun shadow view fitted to its bounds. The bounds must be wider than the default 7 m view and narrower than 130 m. The sun then no longer reaches past thin walls. A recipe that sets `shadow` to anything but the defaults keeps what it set. A flat slab counts as ground and is left out of the fit. It must be wider than 10 m and under 15 percent as thick as it is wide.
