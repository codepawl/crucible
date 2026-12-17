# Agent scene authoring

This addon is included in npm release `0.5.0` and later.

The optional `agent-scene` addon creates bounded CPU scenes from JSON recipes and applies atomic editing commands.
It returns retained renderer parts with shared geometry and material resources.
It does not execute JavaScript, access the DOM, or provide an MCP transport.
Recipes also retain [lighting, fog, effects and directional shadow coverage](agent-look.md).
Their patches and checkpoints share the same atomic revision contract as model edits.

To see what changed, including changes not yet released, read `https://crucible.codepawl.com/changelog.json`.

Release `0.7.0` adds optional [procedural motion](agent-motion.md) and transient `sampleMotion(time)` seeks.
Recipe edits retain authored keyframes. Sampling preserves revisions and geometry while updating rendered transforms, materials and camera.

```js
import { CrucibleRenderer } from 'crucible';
import { createAgentScene, loadAgentSceneModules, AGENT_SCENE_CAPABILITIES } from 'crucible/addons/agent-scene';

const recipe = {
  format: 'crucible.scene',
  schemaVersion: 2,
  materials: [{ id: 'blue', color: [0.1, 0.3, 0.8] }],
  nodes: [
    { id: 'group', label: 'Assembly' },
    { id: 'mesh', parent: 'group', geo: { type: 'box', width: 1, height: 1, depth: 1, bevel: 0 }, material: 'blue' },
  ],
};
await loadAgentSceneModules(recipe);
const scene = createAgentScene(recipe);

const renderer = new CrucibleRenderer(canvas, scene.parts, { ground: false });
const checkpoint = scene.checkpoint();
scene.apply([
  { type: 'set-node', id: 'group', translation: [1, 0, 0] },
  { type: 'set-material', id: 'blue', roughness: 0.3 },
], { expectedRevision: scene.revision });
renderer.updateParts(scene.parts);
renderer.render(scene.camera);
scene.restore(checkpoint, { expectedRevision: scene.revision });
renderer.updateParts(scene.parts);
renderer.render(scene.camera);
scene.releaseCheckpoint(checkpoint);
```

`AGENT_SCENE_CAPABILITIES` and `scene.capabilities` describe the same frozen capability object.
The renderer owns GPU allocation and disposal.
The authoring session does not allocate GPU resources.
The normal frame loop can render retained parts without calling inspection or exporting the recipe.

### Lights on parts

A point, spot or area light may name a `parent`: a node ID, or the label of a placed asset part (a glTF mesh node name). Its `position` and `direction` are then in that node's space (`position` defaults to the node's origin), and the light follows the node's world transform on every frame, through motion tracks, physics and glTF clips. `scene.environment` returns the lights in world space at the pose last sampled, so the rasterizer, both path tracers and the light bake read the same list. A bake traces the rest pose.

```json
{ "environment": {
  "pointLights": [ { "parent": "lantern", "position": [0, 0.3, 0], "intensity": 6 } ],
  "spotLights": [ { "parent": "lantern", "direction": [0, -1, 0], "angle": 0.6 } ],
  "areaLights": [ { "parent": "screen", "face": "+z", "intensity": 5 } ]
} }
```

An area light with `face` (`+x`, `-x`, `+y`, `-y`, `+z` or `-z`) is a surface light: the rectangle of that face of the parent's bounding box, sized by the part's scale and shining outward, `faceOffset` metres (0.002) in front of it so it does not light its own face from inside. Leave out `position`, `direction`, `up`, `width` and `height`. A parent that matches no node, or the label of several parts, is rejected with the IDs to choose from. Light counts are the same as for lights without a parent.

### On-demand code

Mesh editing, `lathe`, `extrude`, `tube` and `curve` geometry, `text` geometry with its font, `terrain` and `floorPlan` geometry, material `pattern`, `motion` and node `relations` load on demand, so a recipe of
primitives pays about half the bytes. `createAgentScene` and `apply` stay synchronous. When a recipe uses one of them,
load its code first; a missing module throws an error that names this call.

```js
import { createAgentScene, loadAgentSceneModules } from 'crucible/addons/agent-scene';

await loadAgentSceneModules(recipe);
const scene = createAgentScene(recipe);
```

`loadAllAgentSceneModules()` loads everything, for a host that runs any recipe an agent writes (the MCP preview does).
Call `loadAgentSceneModules(operations)` before `apply` when the operations add such features.

The default stages that need a lazy module (flush-face ranking, the floor sky trace) run for a scene when the host called `loadAllAgentSceneModules()` or the scene's own recipe or operations name them. A module that another scene loaded earlier in the process does not turn them on, so one recipe builds the same parts in any order.

An edit of a scene that holds 100,000 or more triangles to rank (a large scan) does not wait for the near-coplanar search of those default stages: `apply` returns with the new parts unranked, `scene.flushPending` is `true`, and the search runs after it, then publishes the ranked parts as a topology change (`topologyRevision` goes up, so a renderer regroups). The search runs in slices of about 8 ms across turns of the event loop, so no single task of the page is long; no part has a rank until the last slice. It is the same search a synchronous edit runs, so the ranks are identical. `scene.settleFlush()` runs it at once and returns whether it had to; `inspect` and the MCP preview frame call it first, so a look or a render never shows a scan unranked. A new scene ranks inside `createAgentScene` by default (unless `options.deferInitialFlush` is `true`), and any scene under the limit ranks inside the call. A scene whose parts move (particles, a moving sea) defers the search of its still parts the same way: the moving parts are never ranked, and the rest parts and the posed parts of the edit wait for the one search.

## Recipe contract

The recipe must contain `format`, `schemaVersion` (`2` by default; `1` stays supported for existing scenes), `nodes`, and for `schemaVersion: 1` also `geometries` and `materials` (`schemaVersion: 2` makes `geometries` and `materials` optional and prefers inline `node.geo`). Scene files use the `.cru` extension by default (`.json` and `.scene.json` stay supported).
The optional `camera` object supplies a perspective camera, or an orthographic one with `projection: 'orthographic'` and `orthoScale` (view height in metres, default 4). The lens is `fov` (vertical degrees) or `focalLength` in millimetres with `sensorWidth` (default 36); giving both is an error. `shift: [x, y]` moves the frame by a fraction of its width and height, positive right and up. `fStop` (0.7 to 64) turns on depth of field focused on `target` (1.4 or lower is full blur); `focusDistance` (metres along the view axis, positive, needs `fStop`) puts the focus plane there instead, so the subject can stay sharp without moving `target`, in the rasterizer and the path tracer alike (it is not the `effects.depthOfField.focusDistance` of the blur effect, nor a motion track: the lens keeps it while camera tracks move the camera) and cannot be combined with `effects.depthOfField.blur`. In a `set-camera` operation `fStop: null` turns depth of field off and clears `focusDistance` with it, and `focusDistance: null` clears only the focus plane (back to the target); `fStop: null` with a numeric `focusDistance` is an error. The other optional lens fields clear the same way in `set-camera` (`projection: null` also drops `orthoScale`, `focalLength: null` also drops `sensorWidth`, `shift: null`); `eye`, `target`, `up`, `fov`, `near` and `far` always have a value, so null on them fails with the default to pass. A recipe `camera` takes none of them as null: leave the field out. The path tracer draws perspective cameras without shift.
All objects reject unknown keys.
Inputs must contain plain, finite, acyclic JSON data without accessors, sparse arrays, or executable values.
JSON nesting has a fixed maximum of 64 levels.

Each resource and node has a unique `id` within its collection.
IDs contain 1 to 128 characters and must contain a non-space character.
Node labels contain at most 256 characters.
Labels can repeat and change without changing identity.
Renderer `part.name` contains the stable node ID.

Geometry records contain `id`, `type`, and the flat fields below.
Omitted parameters use the existing generator defaults.
The generators also enforce their existing numeric and modeling constraints.

| Type | Fields | Defaults |
| --- | --- | --- |
| `box` | `bevel`, `subdivisions` | `0.08`, `6` (a closed room of touching boxes is drawn with sharp edges: see the paragraph after this table) |
| `cylinder` | `segments`, `bevel`, `bevelSegments` | `80`, `0.025`, `6` |
| `sphere` | `segments`, `rings` | `64`, `40` |
| `torus` | `tubeRadius`, `segments`, `sides`, `arc`, `start` | `0.08`, `96`, `24`, `2π`, `0` |
| `lathe` | `profile`, `segments`, `startAngle`, `sweep` | Required XY profile, `64`, `0`, `2π` |
| `extrude` | `contour`, `holes`, `depth`, `steps`, `bevel`, `bevelThickness`, `bevelSegments` | Required XY contour, `[]`, `1`, `1`, `0`, bevel, `3` |
| `tube` | `path`, `radius`, `segments`, `radialSegments`, `closed` | Required XYZ path, `0.1`, `64`, `12`, `false` |
| `curve` | `points` or `shape` or `splines`, `closed`, `kind`, `weights`, `trim`, `grow`, `radius`, `taper`, `profile`, `resolution`, `radialSegments` | One of points, shape or splines, `false`, `bezier`, 1, none, none, `0.05`, none, round, `12`, `8` |
| `text` | `text`, `size`, `depth`, `font`, `align`, `curveSegments` | Required string, `1`, `0.2`, `default`, `left`, `4` |
| `terrain` | `size`, `resolution`, `seed`, `amplitude`, `holes`, `featureSize`, `octaves`, `warp`, `ridged`, `mountainAmplitude`, `mountainMask`, `chunks`, `levels` | `40` m, `64` cells, `1`, `1` m, none, `size / 4` m, `6`, `0` m, off, `46` m, none, `1`, `1` |
| `floorPlan` | `walls`, `openings`, `stairs`, `height`, `thickness`, `part` | Required walls, none, none, `2.7` m, `0.2` m, `all`. `stairs` is JavaScript only for now: `scene_create` over MCP refuses it (see [floor-plan.md](https://crucible.codepawl.com/floor-plan.md)) |

`seed` is a whole number from 0 to 2147483647 (anything else is refused, not rounded or wrapped). `terrain` is one seeded ground mesh from `-size / 2` to `size / 2` on X and Z with hills about y = 0 and up to 16 round `holes` (`{ center: [x, z], radius }`) that leave no surface; it loads on demand. Shape, chunks and levels: [terrain](https://crucible.codepawl.com/terrain.md#recipe-terrain). Details are in `scene_capabilities` under `terrain`.

Boxes that meet in a room: the rounded edge of a default box leaves a groove where two boxes touch, and sun, sky and lamps shine through it. When at least four pairs of plain boxes (translation and scale only, no parent) touch and the joined boxes have a thin slab on each of the six sides, the engine draws those boxes with sharp edges, whatever their `bevel`. Props that only stand on a floor, rooms without a ceiling, rotated or parented boxes, and scenes with more than 1500 rounded boxes keep their rounded edges. The recipe is not changed, so `bevel` still reads as written.

`curve` and `text` are described in full by `scene_capabilities` under `curveText.details`; see [modeling.md](modeling.md).

Modeling point inputs have a maximum of 4096 points.
An extrusion has at most 128 holes and 4096 total contour points.
Shared resource IDs generate geometry once, regardless of the number of mesh nodes.

Materials contain `id`, `tag`, `color`, `metallic`, `roughness`, `emission`, optional `preset`, `emissiveColor`, `opacity`, `alphaMode`, `alphaCutoff`, `doubleSided`, `pattern` and `map`.
The defaults are `surface`, `[0.5, 0.5, 0.5]`, `0`, `0.5`, `0`, opacity `1`, `opaque` and `false`.
The tag can be `surface`, `unlit`, `liquid`, `foam`, `water`, `foliage` or `grass` (the last two sway in `environment.wind`) and remains fixed during editing.
`liquid` refracts and tints what lies behind it: its color is the light one metre lets through, so `[0.56, 0.84, 0.88]` is clear water. `foam` draws soft blended droplets.
`water` is a flat mirror sheet (a plane or thin box). The largest one sets the optics; every flat water sheet (up to the 8 widest) is a water volume with its own level, and only a surface inside a volume's footprint (the sheet's horizontal bounds) and below its level is tinted, so dry ground beside a pond keeps its own colour even when it lies lower than the water, and bodies at different levels each tint their own volume. A surface under water fades by `exp(-absorption * depth)` per colour channel (`absorption` is RGB per metre), and its shadows are lifted and softened with depth times `turbidity` (0 clear to 1 murky). `waterPreset` fills both: `lake` (default), `sea` or `river`. A water sheet casts no sun shadow of its own (set `castShadow: true` to change that), and a shadow on the surface is faint and never darkens the reflection; give the sheet an `opacity` below one when the bed should show. The sun's leg to a bed is bent at n = 1.33 and absorbed over `depth / cos(theta_t)`, so a clear lake keeps little shadow contrast on a bed 4 m down, and a murky river keeps about a quarter. On a sea mesh the `foam` group draws white lace on the crests; `foamEdge` `hard` draws it as a flat painted shape with a one pixel edge instead, and `foamWidth` (0.25 to 4, 1 default) widens or narrows it. `foamColor` (`[r, g, b]`, linear 0 to 1, white by default) tints the foam, for example `[0.8, 0.95, 1]` for pale cyan; contact foam keeps its own `color`. The tint scales the foam after lighting but before the tone curve, so it only shows where the foam is not clipped to white: under strong light (key 1.6 on the test sea) a pale tint washes out, and a dimmer key or exposure brings it back. All three need the water tag. How much of the sea foams is the `coverage` of the `ocean` edit ([mesh.md](mesh.md)). `contactFoam` (`{ width, hardness, noise, drift, rim, color }`) draws a white line where the water meets another surface, a hull, a rock or a shore, on any mesh and whether it moves or not: `width` is the line's width in screen pixels (1 to 64, 6 default, so it keeps one width at any distance), `hardness` runs from 0 (soft edge) to 1 (a one pixel edge, the default), `noise` (0 to 1, 0.3) breaks the edge up, `drift` (0 to 1, 0) turns the static rim into one that tears into segments and slides along the contact line with the water time (the same time gives the same frame), `rim` (true by default) set to false draws no contact line at all, so the water meets hulls and shores with no foam edge while the sea's own crest foam stays, and `color` is RGB (white by default). It reads the depth of what lies behind the water, which only water with `alphaMode` `blend` at any `opacity` including 1, does, and a sea whose waves rise more than 2% of its width sets no water level, so it draws no line. It is off unless given. Foam reaches where the scene behind the water is within half a metre of its surface and also wraps around emergent hulls and steep rocks at grazing angles via screen-space waterline checks, while open water, high overhangs, the horizon and far shores stay clear. Depth and above-water height are kept in 8 bits outside HDR, about 6 cm a step over 8 m, so a close camera sees the line's inner edge in steps; HDR scenes with blended water keep RGBA16F instead of compact colour so the alpha channel stays intact.
`caustics` on a water material (`{ scale, speed, intensity, depthFade }`, off unless given; `null` or `intensity: 0` switches it off) draws a moving net of bright lines on every opaque surface below the water level. Two rotated Voronoi nets, warped by a slow pan, are projected from the sun along the refracted ray onto the surface and added to the sun's light, so a shadow still blocks them and a surface turned from the sun gets none. `scale` is metres across one cell (0.05 to 50, default 1.2), `speed` how fast the net drifts (0 to 10, default 0.5), `intensity` the extra sun on a line at the surface (0 to 10, default 2) and `depthFade` the loss per metre of depth, `exp(-depthFade * depth)` (0 to 10, default 0.35). It follows the renderer time the water waves use (`rendererTime` of a render job), so a still at one time is a frozen net. Raster only: the path tracer draws no caustics. The level comes from the largest flat water part, as for absorption.
`waterRamp` (off by default) paints the sea in flat anime tones: `{ colors: [3 to 5 RGB, deep to bright], drivers: { height, facing, sun } (weights 0 to 1, default height 1), heightRange: [low, high] (world y, default -1 to 1), steps: hard (default) or soft, crestTint: { color, strength } }`. A weighted mix of the drivers picks the tone: `height` is world y across `heightRange`, `facing` rises toward the horizon, `sun` is how squarely a wave face meets the key light. The ramp owns the colour, so the sky reflection and the lit shading are not drawn; foam and the sun glint still add on top. `crestTint` colours the folded crests the `foam` group marks, wider than the foam itself. It needs the water tag; depth and a shallow and deep pair are not drivers yet.

Ramp colours are display colours. A stop given as `#rrggbb` shows on screen as that hex; three numbers show as the sRGB encoding of those linear values (`[0.04, 0.4, 0.5]` shows as `#38aabc`). The shader maps each stop back through the exposure and the view transform (ACES, AgX or Neutral), so the tone curve does not shift it, and the distance haze (`fogDensity`) stays off the ramp. Measured on 640x360 stills under the default view: `#19617c` and `#38aabc` measured exactly as requested; a bright stop `#95edf3` measured `#99eef4` on lit faces. Things that run after the shader still change the picture: bloom, grade, vignette, grain, a look and the volume fog step, and foam, the sun glint and the crest tint add on top by design.
Any `opacity` below one draws the material blended after opaque geometry, which suits glass, windows and visors. Blended instances of every material draw back to front together, by the view depth of the centre of their bounds, equal depth in scene order; past 48 interleaved runs a batch draws whole in its own order, and the batches go farthest first. `alphaMode` accepts `opaque`, `mask`, `blend` or `add` (additive light for sparks, trails and glow); the MCP tools accept the same four, and `scene_capabilities` topic `alphaModes` lists them. `mask` cuts a hard edge where the alpha of the material's `map` or `colorMap` times `opacity` is under `alphaCutoff` (0 to 1, default 0.5; only with `mask`, any other mode refuses it): use it for leaf cards, fences and chain link, where `blend` sorts badly and casts soft shadows. Shadows, depth and object-ID passes follow the cut, and the path tracer reads the same cutoff. A procedural `pattern` has no alpha, so a mask with no alpha-carrying map cuts nothing. A node with an `opacity` track cannot use `mask`. An additive part that lies farther from the camera than every transmissive shell (a material with `transmission`) draws before the shell, so the shell reads it in the picture it refracts and attenuates it by its own transmittance; "farther" compares the view depth of the centre of each bounds, as the blended order does. An additive part in front of or between shells, one with `depthTest: false`, and one with `throughGlass: true` (stays bright behind transmissive glass while still occluded by opaque geometry) draws after them. Changing `alphaMode` or `alphaCutoff` replaces the affected parts.
`ripples` on a water material (`{ strength, speed, windDirection }`, water tag only, off by default) controls the small wind ripples that tilt the surface and break the sun glint into facets. `strength` is their height from 0 (none) to 1 (1, the default look), `speed` scales how fast they travel from 0 (frozen) to 2 (1 default), and `windDirection` (degrees, the same angle as the `ocean` edit's `direction`) runs them downwind, within about 40 degrees of that direction, instead of in every direction. With the field absent the water renders exactly as before. Use it on a sea that is filmed: ripples 0.6 to 3 m long travel 4.5 to 12 rad/s and cross several pixels between two frames at 24 fps, so they read as strobing; `{ "strength": 0.3, "windDirection": 0 }` calms them. Scene file and library only, not an MCP tool field.
`foamVeins` on a water material (`{ amount, scale }`, water tag only, off by default) adds a net of thin foam veins that trails out behind each crest, thinning and breaking into patches as the foam weight falls, as in anime and ocean references. `amount` is 0 (off) to 1 (0.6 once the object is given), `scale` 0.25 to 4 (1; larger is finer). The veins grow from the `foam` group, so they need a sea with foam ([mesh.md](mesh.md)); the native path tracer does not draw them yet.
`doubleSided` draws and lights both faces of thin sheets.
Changing the tag, opacity, blending, sidedness or pattern replaces the affected parts in the renderer; color, metallic, roughness and emission edits keep them.
Set liquid optics with `environment.liquid`: `thickness`, `ior`, `refraction`, `scattering`, `foamOpacity` and `foamSoftness`.

Roblox-style lighting settings map onto the environment and the post steps ([agent-look](agent-look.md#environment) has every field): `Sky` is `environment.skybox` (six catalog image IDs), `ClockTime` and `GeographicLatitude` are `environment.sky.clockTime` (`hours`, `latitude`), `OutdoorAmbient` is `environment.ambientColor`, `EnvironmentDiffuseScale` is `environment.environmentDiffuseScale`, `ColorCorrection` is `effects.colorCorrection` (`brightness`, `contrast`, `saturation`, `tint`) and `SunRays` is `effects.sunRays` (`intensity`, `spread`). Each is absent by default and leaves the frame unchanged until named.
Colors use linear RGB.

Base color, metallic, and roughness range from zero to one.
Emission and independent emissive color must be nonnegative finite Float32 numbers.
Their component products must also remain finite at Float32 precision.
Unlit emissive radiance is capped at 65500 per component to fit the half-float HDR target.
Image textures come from catalog images (a colour map sequence, `environment.skybox`, `environment.puddles.mask`, and scanned texture sets under "Scanned texture sets" below); the other procedural material tags are outside this version.
`environment.wetness` (`0` to `1`) and `environment.puddles` (`{ coverage, from, mask }`, with `from` as `"height"`, `"cavity"`, or `"mask"`) add wet ground and mirrored puddles in the rasterizer ([agent-look](agent-look.md#environment)); `"cavity"` and `"mask"` load on demand via `loadAgentSceneModules`.


### Material presets

`preset` names a ready look for blocky scenes, such as parts exported from Roblox Studio that carry a material name and a colour: `smoothPlastic`, `wood`, `grass`, `neon`, `glass` or `brick`. The preset fills only the fields the material leaves out, so any field you set (`roughness`, `pattern`, `opacity`) wins.

```json
{ "id": "roof", "preset": "brick", "color": [0.75, 0.2, 0.15] }
```

| Preset | What it fills |
| --- | --- |
| `smoothPlastic` | roughness 0.28, no pattern |
| `wood` | dark-ringed `wood` pattern, 0.8 m per repeat, roughness 0.8 |
| `grass` | a `graph` pattern of sparse upright blades, bright at the core and dark at the rim, over a slow mottle, a repeat every 1.25 m across, so a part under 1.2 m shows none, roughness 1; reads as turf on any part colour, and the `grass` tag is for swaying blades |
| `neon` | glowing plain dielectric (`roughness` 0.5, `metallic` 0, `emission` 8, no pattern), glowing in `color` (or `emissiveColor` when set). Pair with `effects.bloom` `{ "strength": 0.5, "radius": 16, "keepHue": true }` (up to strength 1) at exposure 1 so faces stay saturated and halos keep the source hue ([Bloom that keeps the hue](agent-look.md#bloom-that-keeps-the-hue)) |
| `glass` | pale cyan tint, opacity 0.8, roughness 0.03, clear coat, no transmission, and a thin bright rim at the silhouette: `emission` 7 (every channel stays under 255) times the Fresnel of `ior` 1.01 (about 0 face on, rising within a few pixels of the edge), blended. Glaze drops emission on a material with `transmission` above 0 (#3279), and a blended transmissive material does not refract (`transmission-blended`), so the preset leaves transmission out; set it yourself for a bend and the rim goes away. Over bloom the rim glows: lower `emission` for a quieter edge. A coloured pane over a dark backdrop looks dark, since it tints what is behind it. Its tinted shadow is drawn only by the default shadow map: `environment.sunAngularRadius` (soft sun) drops it (#3259) |
| `brick` | `bricks` pattern, 1 m per repeat, roughness 0.9 |

`color` is the part colour and tints the base: the patterns are grey ramps, so a red `wood` part is red wood. Without `color`, each preset uses its own tint. Pattern `size` is in metres after node scale, so a 4 m part and a 40 m part show the same grain size. Shadow edges on a pane and on its neighbours come from the shadow map, not the preset: under a large backdrop with the default shadow coverage they show stair steps, and a tighter `shadow.extent` around the parts removes them. An unknown name fails with the list of valid ones. `scene_capabilities` topic `materialPresets` lists the values.
### Material patterns

`pattern` gives a `surface` material a procedural texture, baked once and shared by every material with the same definition:

```json
{ "id": "oak", "pattern": { "type": "wood", "size": 0.6, "axis": "z" }, "roughness": 1 }
```

| Field | Meaning |
| --- | --- |
| `type` | `noise`, `wood`, `planks`, `bricks`, `tiles`, `marble`, `stone`, `concrete`, `metal`, `rust` or `fabric`, or `graph` (with `graph`) |
| `colors` | Two linear RGB colours to mix, darker first. Only `bricks` accepts a third, for the mortar; any other type rejects three. Each type has defaults |
| `size` | Metres per repeat of the texture, from 0.01 to 100 |
| `count` | Features per repeat, from 1 to 64: planks, bricks or tiles across, wood rings, or noise cells |
| `bump` | Relief strength, from 0 (flat) to 4 |
| `seed` | Nonnegative whole number. The same definition always bakes the same pixels |
| `axis` | Object axis the grain runs along: `x`, `y` (default) or `z` |
| `resolution` | Texture size: 256, 512 (default) or 1024 |
| `mapping` | `box` (default) or `uv`: how the texture is placed. See Material graphs |

A pattern needs no UVs. The texture is projected along the object's three axes and blended by the surface normal, so it
works on every geometry type and after mesh edits. Coordinates are in metres on the object, after its node scale, so a
stretched box keeps the texture's real size and the pattern moves with the node. Corners between faces show where one
projection meets another; set `mapping: "uv"` to follow `uv_unwrap` results instead (see Material graphs).

`color` defaults to white and tints the pattern. `roughness` and `metallic` scale what the pattern stores, so use
`roughness: 1` for its own surface and `metallic: 1` for `metal` and `rust` (rust stores where it is no longer metal).

A scene holds at most 16 different patterns, and materials that differ only in `color`, `roughness` or `metallic`
share one. Each takes about 4 MiB of texture memory at 512. Measured in Node on a Ryzen 5 5600X, baking at 512 took
about 0.2 to 0.55 s per pattern, which happens when the scene first renders it. Changing a pattern rebuilds the
renderer.

### Material graphs

`pattern` with `type: "graph"` bakes your own node graph on the CPU into textures. A graph is plain JSON and never code:
it is read against a fixed table of operators, checked against its limits before any pixel is computed, and turned into
texture images, so no text from a recipe ever reaches the shader. The language shares the shape of the field expressions
(one operator per object, numbers are constants, `[r, g, b]` is a constant vector).

```json
{ "id": "brick", "pattern": { "type": "graph", "mapping": "uv", "bump": 1.5, "graph": {
  "color": { "ramp": { "value": { "noise": { "scale": 8, "seed": 3 } }, "stops": [[0, [0.15, 0.05, 0.03]], [1, [0.6, 0.25, 0.15]]] } },
  "roughness": 0.9,
  "height": { "noise": { "scale": 8, "seed": 3 } } } } }
```

| Graph output | Becomes |
| --- | --- |
| `color` | Base colour map, linear RGB (a number is grey). Without it the material `color` stands alone |
| `roughness`, `metallic` | The metallic-roughness map. A material that has either output defaults the matching factor to 1 |
| `emission` | The emissive map. The material `emission` defaults to 1 when the graph has it |
| `height` | A normal map, so it gives bump. `bump` (0 to 4, default 1) scales the relief |
| `opacity` | The alpha of the base colour map. The material blends unless `alphaMode` says otherwise. The path tracer cuts it out at 0.5 |
| `clearcoat` | A per-pixel mask of the clear coat (the red channel of `layerMaps.clearcoatTexture`). The material `clearcoat` defaults to 1. The rasterizer and the CPU path tracer read it |
| `transmission` | A per-pixel mask of transmission (`transmissionMap`). The material `transmission` defaults to 1. Only the CPU path tracer reads the mask; the rasterizer and GPU tracers use the factor |

Nodes: `uv` (`"u"`, `"v"` or `"both"`), `noise`, `voronoi` (`output`: `distance`, `edge`, `cell`, `f2`, `f2MinusF1` or `smoothF1`, see below),
`magic`, `gabor`, `texture`, `wave` (`sine`, `saw` or `triangle` along `u`, `v` or `diagonal`), `checker`, `gradient` (`u`, `v` or `radial`), `ramp`
(2 to 8 stops of numbers or colours), `vec`, and the maths nodes `add`, `sub`, `mul`, `div`, `min`, `max`, `pow`, `abs`, `floor`,
`fract`, `sqrt`, `invert`, `clamp`, `smoothstep` and `mix`. Mixing nodes: `layer` (`base`, `top`, `mask`, `edge` 0.5, `softness` 0.1) puts `top` over `base` where the mask passes the edge, so `{ "layer": { "base": [0.45, 0.18, 0.06], "top": [0.1, 0.35, 0.7], "mask": chipMask } }` is paint over rust; `hue` (`color`, `shift` in turns, `saturation`, `value`) and `curve` (`value`, 2 to 8 `points` `[x, y]` with rising x, straight segments). Maths nodes work on each component of a vector. Every texture
node takes `at`, a vector expression such as `{ "add": [{ "uv": "both" }, { "mul": [{ "vec": [0.1, 0, 0] }, 1] }] }`, to warp
it. Scales and counts are whole numbers (1 to 64, even for `checker`), so every texture node tiles; `noise` and `voronoi` scales go up to 1024 when the bake resolution is at least 4 times the scale (256 at 1024, for snow sparkle or fine aggregate). `noise` is Blender's Noise Texture
(2D, detail `octaves - 1`, roughness 0.5, lacunarity 2, normalized; `seed` moves the lattice by whole cells) with the lattice
wrapped so it repeats. `"tile": false` matches Blender's Noise Texture exactly, does not repeat.

`voronoi` has one feature point in each of `scale` by `scale` cells, and its `output` picks what to read from them (#2857), each from 0 to 1:

- `distance` (default) is F1, the distance to the nearest point: a dome in every cell.
- `edge` and `f2MinusF1` (the same value) are F2 minus F1, the gap between the nearest and second nearest point. It is 0 on the line between two cells, so it draws cracks, cobble joints, dry mud and leather.
- `f2` is the distance to the second nearest point: layered cells that overlap their neighbours.
- `smoothF1` is F1 with the hard minimum replaced by a smooth one over the 5 by 5 cells around the pixel, as Blender's Smooth F1: no crease between cells, so organic blobs and scales. `smoothness` (0 to 1, default 1) sets the blend and only applies to this output; 0 gives F1. It costs 23.75 work units, the other outputs 7.5.
- `cell` is one random value per cell.

`jitter` (0 to 1, default 1) is how far each point strays from the middle of its cell: 1 is the look the node always had, 0 puts every point at the centre so the cells form a regular grid. Every output tiles when `metric` and `w` are left out. When `metric` (`euclidean`, `manhattan`, `chebyshev` or `minkowski` with `exponent` 1 to 16) or `w` (a finite number or scalar expression for 4D cells) is set, `voronoi` evaluates the shared 3D/4D cellular search from `src/procedural-textures.js` (also available as `{ "texture": { "type": "cells", ... } }`).

`noise` also takes `kind` (or `fractal` alias), `lacunarity` and `gain` (#2856). `kind` is `fbm` (the default sum of octaves), `ridged` (each octave is one minus the absolute noise, squared, so sharp crests run where the noise crosses zero: rock, mountains, veins) or `billow` (the absolute noise: rounded hills, puffy clouds); the sums are divided by the amplitude sum, so every kind stays in 0 to 1. `lacunarity` (1 to 4, default 2) is how much the frequency grows each octave and `gain` (0 to 1, default 0.5) how much the amplitude is kept. Leave them out and the output is the same as before. A tiling noise snaps each octave to a whole number of cells, so a lacunarity such as 2.5 still tiles. Passing `fractal`, `multifractal`, `hybrid`, `hetero`, `roughness` (0 to 2), `offset` (0 to 4), `distortion` (0 to 10) or `w` (finite number or scalar expression for 4D noise) runs the shared 3D/4D fractal evaluator (`octaves` 1 to 8, `gain` 0 to 8), matching `{ "texture": { "type": "fractal", ... } }`.

Additional procedural texture nodes shared with field expressions (`src/procedural-textures.js`):

- `magic` (`scale` above 0 up to 1000, `seed`, `depth` 0 to 10, `distortion` 0 to 10, optional `w`, `at`, `warp`) evaluates iterated sine interference in 0 to 1.
- `gabor` (`scale` above 0 up to 1000, `seed`, `impulses` 1 to 4, `bandwidth` 0.25 to 4, `frequency` 0 to 8, `direction`, optional `w`, `at`, `warp`) evaluates sparse convolution kernels in 0 to 1.
- `texture` (`{ "texture": { "type": "fractal" | "cells" | "magic" | "gabor", ... } }`) accepts the field texture descriptor directly (plus `warp`), sampling `(positionU, positionV, 0)` or a 3D `at` vector so material graphs and geometry fields share the exact same maths.

Every texture node that takes `at` (all but `vertexGroup`) also takes `warp`: `{ "node": n, "strength": 1 }`, strength 0 to 4 tiles. It moves the lookup by `(n - 0.5) * strength`: a number moves `u` and `v` together (a diagonal push), a vector such as `{ "vec": [noiseA, noiseB, 0] }` moves `u` by its first part and `v` by its second, which flows the pattern in every direction. `warp` is applied after `at`, the warp node is read at the unwarped pixel so a periodic node keeps the texture tiling, and it costs the warp node plus 2. A marble is a `wave` warped by a `noise`: `{ "wave": { "frequency": 6, "direction": "diagonal", "warp": { "node": { "noise": { "scale": 3, "octaves": 5 } }, "strength": 1.5 } } }`.

Placement and pattern nodes:

- `brick` (`columns` 8, `rows` 8 and even, `mortar` 0.05 of a brick, `offset` 0.5 for every other row, `seed`, `output`: `mortar` is 1 in the joint, `edge` is 0 at a joint and 1 at the brick centre, `cell` is one random value per brick) lays a running bond and costs 4. Whole columns and even rows keep it tiling.
- `whiteNoise` (`scale` 16, `seed`, `output`: `value` or `color` for three independent values) is one random value per cell of a `scale` by `scale` grid. It tiles and is the same for the same seed.
- `image` (`asset`, the 64 hexadecimal characters of a catalog image ID from `scene_asset_catalog`; `output`: `color` is linear RGB decoded from sRGB; `alpha`, `r`, `g`, `b` and `luminance` (Rec. 709 weights of r, g and b) are numbers read as stored, 0 to 1 with no sRGB decoding, so a greyscale roughness, metallic or AO map from a scan set feeds `roughness`, `metallic` or `occlusion` directly; `at` as for the other textures) reads a catalog image with bilinear filtering and repeats it across the tile, and costs 4. The host decodes the image into the same pool as texture sequence frames, so it follows their limits (2048 pixels a side, 64 MiB decoded in all); remote URLs are not accepted. Row 0 of the image is the top of the tile, as with a baked graph. A graph that names an image the host did not load fails when the material is baked, naming the asset.
- `fresnel` (`ior` 1.5, from 1.01 to 3) is Schlick's Fresnel reflectance at the angle between the view and the surface: about 0.04 face on for glass, rising to 1 at grazing angles. It depends on the camera, so no baked texture can hold it, and it works only as a factor of `emission`, alone or in a `mul` with the rest: `"emission": { "mul": [[1, 0.5, 0.2], { "fresnel": { "ior": 1.5 } }] }`. The graph bakes the colour; the rasterizer and the CPU path tracer multiply it by the curve per pixel with the same formula. The factor reaches the renderers as the material field `emissionFresnel` (the IOR, 0 when the graph has no `fresnel`). The CPU, `gpu` and `webgpu` path tracers apply it; the native `cycles` kernel does not read it yet and draws the unscaled emission. Anywhere else, `fresnel` is an error.
- `coord` (`"generated"`, `"object"` or `"world"`) is a vector for `at`. `generated` is the unit tile, `object` and `world` are metres across the tile (texture u and v times the pattern `size`). A baked texture is projected onto the mesh, so it knows only the two axes of that projection and the third is 0; `object` and `world` are the same because box mapping reads the placed, scaled position.
- `mapping` (`vector`, default `{ "coord": "generated" }`; `scale` a number or `[x, y, z]`; `rotate` radians around Z; `offset` `[x, y, z]`) scales, turns and moves a vector, as Blender's Mapping node does. Feed it to `at`.

These make a material work on a mesh without UVs: box mapping (the default) projects the baked graph along the object axes, so a brick wall or a noise pattern needs no unwrap. `vertex_color` on a mesh already multiplies the baked colour. Not in graphs yet: ambient occlusion, bevel and curvature masks, and fresnel anywhere but as an emission factor (they need per-pixel data that a bake from `u` and `v` alone does not have).

`vertexGroup` (`{ "vertexGroup": { "name": "edge" } }`) is a number from 0 to 1: the weight of that vertex group of the mesh. The host draws each group the graph names into a map in UV space (every triangle filled at its UVs with the blend of its three vertex weights, spread a few texels past island edges) and bakes the graph with it, so the weight mixes with noise, ramps and `layer` like any other node: `"color": { "layer": { "base": [0.5, 0.5, 0.5], "top": [0.9, 0.6, 0.2], "mask": { "vertexGroup": { "name": "edge" } } } }`. The pattern needs `"mapping": "uv"` (box mapping has no `u` and `v` to match), and the mesh needs UVs and the group, or building the part fails and lists the groups it has. The result is an ordinary baked texture, so the rasterizer and the CPU and GPU path tracers read it the same way. A material used on two meshes bakes one set of textures for each mesh; one used on a single mesh bakes once. `material.wear` is separate: it needs no UVs and blends per pixel in the rasterizer only.

`meshMap` (`{ "meshMap": { "name": "curvature" } }`) is a number from 0 to 1 baked per texel from the mesh itself, so it is as fine as the texture and not as coarse as the vertices. `curvature` is 0.5 on a flat surface, up to 1 on a convex edge and down to 0 in a concave one: it measures in 3D how the face normal turns toward the other texels within `radius` metres (4 percent of the bounding box diagonal), so a bevel with a handful of vertices makes one band, also when a UV seam cuts it. `ao` is the share of 16 cosine-weighted rays above the surface that hit the mesh within a quarter of the bounding box diagonal (1 in a cavity, 0 in the open). `thickness` is the mean distance of 16 rays below the surface to the mesh behind it, as a share of the bounding box diagonal (0 thin, 1 thick). Like `vertexGroup` it needs `"mapping": "uv"` and a mesh with UVs, and it bakes once per mesh into an ordinary texture. Measured on a 20,000-triangle mesh at 512 by 512: curvature about 0.6 s (about 6 s at 2048 by 2048), `ao` about 3 s, `thickness` about 4 s on the CPU. The bake is bounded: the map is at most 2048 by 2048 and covered texels times rays may not pass 16,000,000, or building the part fails and says what to pass. The same module, `src/mesh-map-bake.js`, has `bakeMeshMap(geometry, name, options)` for rays, radius, gain, distance and seed, and `bakeHighToLowNormalMap(lowGeometry, highGeometry, { cage, rayDistance, bleed })`, which writes the tangent space normals of a second, high mesh onto the low mesh. `rayDistance` (metres, default the cage) is how far below the low surface a ray may reach: a high surface farther away than that counts as a miss and leaves the flat normal, so a far, unrelated surface behind the low mesh stops showing up in the map. `bleed` (0 to 64 texels, default 0) pads the island edges: a texel outside the UV islands within that many texels of one takes the colour of the nearest island texel, so filtering at an island border does not pull in the flat background. A recipe cannot name a high mesh yet, so the normal bake is a library call.

`surface` (`{ "surface": { "output": "slope", "space": "world" } }`) is a number from 0 to 1 read from the mesh surface at each texel, for snow on top faces, moss on one side and dirt in low places. It is baked into UV space like `vertexGroup`: the normal and position of each texel are the blend of the three corner values (the face normal when the mesh has none), so a cube keeps hard edges and a sphere stays smooth. Where a mesh splits vertices at a gentle crease (terrain, rocks), the normals at one position are first welded: each takes the angle-weighted average of the normals there that bend less than 90 degrees from its own, so the mask edge does not follow the crease lines as stair steps. Bends of 90 degrees or more (a right angle, as on the edges of a cube) stay hard, and shading keeps the split normals. The baked `slope` and `normalY` maps are then smoothed in texel space: each covered texel becomes a mean of its neighbours over a few texels at a 1024 map (three box passes of 5 texels along rows, then columns), which keeps a jump of more than 100 of 255 between neighbouring texels (a cliff top, a cube edge) hard and never crosses a gap in the UV layout. A texel on a face steeper than 72 degrees is never lightened by it, and the texels around such a face fade from kept to blurred, so steep rock gets no more snow than before and a mask edge on a coarse terrain no longer follows the triangle edges. The mesh and its triangle count are not touched, the bake costs about a third more, and the map is the same every time for the same mesh. In the browser the bake runs on a kernel worker, one mesh per task, so a terrain of many chunks no longer blocks the page; Node and MCP callers bake it inline with the same bytes. `height` is not smoothed. `slope` is the angle between the normal and straight up (+Y) as a share of a right angle: 0 on a flat surface facing up, 1 on a vertical wall and on everything facing down. `normalY` is the up part of the normal from -1 to 1 written as 0 to 1 (0.5 on a wall), for a threshold of your own. `height` is the up position, 0 at the bottom of the mesh and 1 at its top, or between `range` `[low, high]` metres when you pass one (`range` is only for `height`, and positions outside it clamp). `space` is `"world"` by default, so a rock turned on its side still has snow on top; `"object"` uses the mesh as modelled. World space places the mesh with the world matrix of the part when the scene is built, so the map is baked, not live: move or turn the part and build the scene again to update it. Like `vertexGroup`, it needs a pattern with `"mapping": "uv"` and a mesh with UVs, and every backend reads the baked texture. Use it as a `layer` mask or a `mix` factor, for example `{ "layer": { "base": [0.4, 0.34, 0.28], "top": [0.95, 0.96, 1], "mask": { "smoothstep": [0.1, 0.3, { "invert": { "surface": { "output": "slope" } } }] } } }` puts snow where the surface is flat.

`paint` (`{ "paint": { "strokes": [{ "points": [[0, 1, 0], [1, 1, 0]], "radius": 0.2, "strength": 1, "hardness": 0.5, "color": "#ff3300" }], "output": "mask", "space": "object" } }`) draws strokes onto the mesh and reads them at each texel: a number from 0 to 1 for `"output": "mask"` (the union of the strokes), or a colour for `"color"` (the strokes composited in order, blended in sRGB, black where nothing is painted). A stroke is 1 to 32 `points` (a polyline paints a capsule), a `radius` in metres, a `strength` from 0 to 1 (1), a `hardness` from 0 to 1 (0.5: full strength out to that share of the radius, then an eased fall to 0) and a hex `color` (white). Up to 64 strokes. `space` is `object` (the default) or `world`, which places the mesh with the part matrix first, as `surface` does. The strokes live in the node, so no mesh attribute is needed and a topology edit cannot break them. A texel is painted when its 3D position is within the radius, so a stroke also paints the far side of a thin part inside its radius, and there is no interactive brush, no 2D image painting and no clone or smear. It needs `"mapping": "uv"` and a mesh with UVs (add `uv_project` or `uv_unwrap`); box mapping is refused. Texels times strokes may not pass 64 million for all paint nodes of a pattern (a colour output counts three), and the same strokes give the same bytes. It works inside a node group. A graph without `paint` bakes the same bytes as before. A stroke may also carry `symmetry`, a list of axes of the part's own space (`["x"]`, `["x", "z"]`, up to all three) it is mirrored across when replayed (the mirror plane is 0, a stored stroke stays one stroke, and 1, 3 or 7 mirrored copies follow it), `blend`: `normal` (default), `multiply`, `screen`, `overlay`, `add`, `subtract`, `darken`, `lighten` or `erase`, and `projection`: `3d` (default), `surface` (front-facing 3D reach with smooth grazing fade, no bleed-through on thin parts) or `camera` (projected along the view ray onto front-facing surfaces), with a non-zero `direction: [x, y, z]` required for `surface` and `camera` (mirrored alongside `points` when `symmetry` is set). Both the `paint` node (with optional `base` hex colour) and `flattenPaintStrokes` draw all blend modes, symmetry copies and projections identically, and Studio's Paint tab exposes Blend, Mirror and Project controls for both texture paint and vertex colors. `flattenPaintStrokes(mesh, strokes, { width, height, base })` from `loadPaintFlatten()` (`crucible/addons/mesh`) draws the strokes into an RGBA image in UV space on the CPU, with no GPU and no canvas, and the same input gives the same bytes. `mesh` is `{ positions, uvs, indices? }`, `width` and `height` are the same whole number up to 4096, `base` is a hex colour or `[r, g, b, a]` (transparent by default), and texels times strokes (mirrored copies count) may not pass 64 million. Colour is sRGB with straight alpha. For a stroke of colour Cs and coverage `as` over a backdrop of colour Cb and alpha `ab`: `ar = as + ab (1 - as)` and `Cr = ((1 - as) ab Cb + as ((1 - ab) Cs + ab B(Cb, Cs))) / ar`, with B per channel: normal Cs, multiply Cb Cs, screen Cb + Cs - Cb Cs, overlay `2 Cb Cs` when Cb is at most 0.5 else `1 - 2 (1 - Cb)(1 - Cs)`, add `min(1, Cb + Cs)`, subtract `max(0, Cb - Cs)`, darken `min`, lighten `max`. `erase` keeps the colour and sets `ar = ab (1 - as)`. Coverage, reach and fall-off are the node's, so a normal stroke at full strength on an opaque base gives the same texels. The node keeps the unpainted texels black and passes the mask through the layer's edge, so a soft stroke edge differs. An unknown blend or axis is refused with the list.

`material.surfaceCover` (`{ "output": "slope", "edge": 0.33, "softness": 0.02, "noise": { "scale": 0.7 }, "color": [0.8, 0.88, 1], "roughness": 0.85 }`) is the per pixel twin of a `surface` mask that gates a layer. The `surface` node is baked into one UV texture per mesh (at most 1024 square), so on a mesh as large as a mountain one texel covers a lot of ground and the edge of the mask shows stair steps. A cover has no texture: the fragment shader works the mask out from the interpolated world normal and world position, so the edge is as sharp as the pixel at any distance. `output` is `slope` (the default; 1 on a surface facing up, 0 on a wall), `normalY` or `height`, which needs `range` [low, high] in world metres because the shader has no mesh bounds. The signal plus `noise.amount` (0.4) times the noise minus 0.5 goes through `smoothstep(edge - softness, edge + softness)`, and the covered pixels take `color` and `roughness` and lose metallic and clear coat. `noise` is two octaves of world space value noise (`scale` is cells per metre, `seed`; the second octave is 5.3 times finer, so the edge is ragged up close), a fixed cost. Each octave fades to its mean once its lattice cell is under about 2 pixels wide (full above 4 pixels), so it does not alias into speckles that shimmer, and a negative noise lobe stops pulling the layer down once the signal is 0.05 above the edge, so no isolated dark hole opens inside the layer. The edge never gets thinner than a pixel: its width follows `fwidth` of the signal, capped at 1.5 times `softness` so a crease in the mesh normals does not smear a band. To match a graph layer, remember the layer node gates its mask again: `smoothstep(0.2, 0.46, ...)` under the default layer edge 0.5 and softness 0.1 is `edge` 0.33 and `softness` 0.0174 (`surfaceCoverFromGraphMask` in `src/surface-cover.js`), not 0.13. It is explicit, world space only, for the `surface` tag, and drawn over the baked pattern, so the graph still bakes the base look and any other mask. Rasterizer only: the path tracers ignore it. A scene without it compiles the same shader program as before; a scene with it adds one block of code and three uniforms.

Limits, checked while the recipe is read: at most 64 nodes in all outputs, depth 12 (the field expression limits), at most 8 ramp
stops, `resolution` of 256, 512 or 1024, and a work budget of 60 million units (60,000,000). A unit is about 33 ns of baking one pixel in Node (measured per node kind, so the budget is about two seconds of baking): a plain node costs 0.1, a 2D `noise` octave 1.9,
a `voronoi` 7.5 (23.75 for `smoothF1`; 3D/4D `cells` costs 44 in 3D and 246 in 4D), `fractal` 5 per octave (+15 with `distortion`, 1.25x in 4D), `magic` 3.6 + 1.65 per `depth`, and `gabor` 7 + 6.7 per impulse, plus 2.5 per pixel and 2 for each colour node; a `height` output is charged twice, because the bump caches adjacent edges and reads it twice a pixel. Cost is per pixel, times the pixels of the texture. A graph of more than about 57.2 units a pixel is over it at 1024; use 512. A node that appears more than once with the same content, such as one snow mask that gates colour, roughness and bump, is read once: it counts once toward the 64 nodes and the work budget, and its value is worked out once for each pixel and shared by every output (bump reads the height twice a pixel, so a mask under `height` is still worked out for each of those). A graph that is over a
limit, holds an unknown operator or key, or holds any text other than the fixed names above is rejected with a message that
names the problem. Baking a graph of about 60 units a pixel at 1024 took 2 to 3 seconds in Node.

#### Baking more maps from high meshes

Besides the tangent space normal map, a low mesh can bake the object space normal, the height, the position, an ID map, packed ORM (`orm`, combining AO in R, roughness in G and metallic in B into one shared texture) and the material channels (`albedo`, `roughness`, `metallic`, `emission`, plus carried colour `color`) of one (`geometry`) or up to 64 (`geometries`) high meshes via `material.bakeFrom` in recipes and MCP (`scene_capabilities` topic `bakeFrom`), or directly from `crucible/addons/mesh`.

```js
import { loadMeshMapChannels } from 'crucible/addons/mesh';

const { bakeHighMeshMaps } = await loadMeshMapChannels();
const maps = bakeHighMeshMaps(lowGeometry, [rock, moss], ['height', 'id', 'albedo'], { resolution: 1024, cage: 0.05, bleed: 4 });
// maps.height, maps.id and maps.albedo are { width, height, data } RGBA bytes, row 0 at v = 0
```

It uses the same UV rasteriser, `cage`, `rayDistance` and `bleed` as `bakeHighToLowNormalMap`, and one ray per texel for all the maps, so asking for five maps costs the same rays as one. With several high meshes the nearest hit wins (the lower part number on a tie).

- `objectNormal` is the face normal of the hit triangle in the object space of the meshes, `0.5 + 0.5 * n`. A back face is flipped to face the low surface.
- `height` is how far the hit sits above (positive) or below the low surface along its normal, mapped from `heightRange` (metres, default minus `cage` to `cage`) to 0 to 1. A texel with no hit reads height 0.
- `position` is the hit point mapped on each axis from `positionBounds` (`{ min, max }`, default the bounding box of the low mesh) to 0 to 1. A texel with no hit holds the low surface point.
- `id` is one flat colour per high mesh, or per material slot with `idBy: "material"`. The colours come from a fixed palette (`idColor(index)`: golden ratio hues, so 64 meshes stay distinct), so the same list gives the same map.
- `albedo`, `roughness`, `metallic`, `emission` read the material of the hit triangle. A high mesh is `{ positions, indices?, colors?, material? }` with `material` `{ color: [r, g, b], roughness, metallic, emissionColor: [r, g, b] }` in linear 0 to 1 (defaults: grey 0.8, roughness 0.5, metallic 0, no emission). A mesh with several materials passes `materials` (a list) and `triangleMaterials` (a slot number for each triangle) instead. `colors` (linear rgb or rgba per vertex) multiplies the albedo and blends across the hit triangle. Albedo and emission are written sRGB encoded, roughness and metallic as a grey value. The picture of a high mesh is the `texture` map, below.

A texel outside the UV islands is the flat normal, height 0 and black (the low surface point for `position`) unless `bleed` fills it from the nearest island. Limits: at most 64 high meshes, a map of at most 2048 by 2048, and covered texels times high meshes may not pass 16,000,000 rays. A value out of range throws and says what to pass. The existing `bakeMeshMap` and `bakeHighToLowNormalMap` give the same bytes as before.

After a retopo the low mesh has new UVs and the colour picture of the high mesh has to follow. The `texture` map does that: for each texel of the low layout it finds the hit point on the high mesh with the same ray as the other maps, reads the high mesh's own UV there from its three corner UVs, and reads the picture at that UV with bilinear filtering.

```js
import { loadMeshMapChannels } from 'crucible/addons/mesh';

const { bakeHighMeshMap } = await loadMeshMapChannels();
const high = { positions, indices, uvs, texture: { width: 2048, height: 2048, data: rgbaBytes } };
const carried = bakeHighMeshMap(retopoLow, high, 'texture', { resolution: 1024, cage: 0.05, bleed: 4 });
// carried is { width: 1024, height: 1024, data } RGBA bytes laid out on the new UVs
```

`texture` is `{ width, height, data }` with `data` a Uint8Array or Uint8ClampedArray of `width * height * 4` rgba bytes, 1 to 4096 pixels a side, row 0 at v = 0 (the same orientation as every baked map). The high mesh passes its own `uvs` (u and v for each vertex). The picture repeats outside 0 to 1. A seam in the high UVs stays a seam: the vertices on its two sides are separate, so a triangle only blends its own corners and never pulls pixels from across the cut. The pixels are filtered as stored: an sRGB picture stays sRGB, and the alpha channel comes through straight. A texel with no hit is black and opaque (as for `albedo`) unless `bleed` fills it, and a high mesh in the list without a `texture` gives its `albedo` there. Asking for `texture` when no high mesh has one throws and says what to pass. Not done: no image decoding or URLs (pass the pixel bytes), no mip levels or anisotropic filtering (a texel reads one bilinear sample, so a picture much larger than the map aliases; bake at a resolution close to the picture), no tiled UDIM sets, and no recipe or MCP field yet.

#### Node groups

A graph can declare reusable pieces under `nodeGroups`, each with typed `inputs` (`number` or `vector`, optional `default`) and typed `outputs` (a `type` and the `node` that gives it). `{ "input": "name" }` reads a group input inside a body, and `{ "group": { "name", "inputs", "output" } }` instances a group anywhere a node can go (`output` may be left out when the group has one):

```json
{ "nodeGroups": { "chip": {
    "inputs": { "scale": { "type": "number", "default": 6 } },
    "outputs": { "mask": { "type": "number", "node": { "smoothstep": [0.3, 0.7, { "noise": { "scale": { "input": "scale" }, "seed": 4 } }] } } } } },
  "roughness": { "mix": [0.9, 0.3, { "group": { "name": "chip", "inputs": { "scale": 9 } } }] } }
```

Groups are expanded into the plain graph before it compiles, so a grouped graph has the same nodes, cost, and baked pixels as the one written out by hand, and equal copies are shared as usual. Limits: 16 groups, 64 nodes in one group, nesting 4 deep, 1024 nodes in all after expansion. A group that contains itself (directly or through another) is refused, and an unknown group, an unwired or unknown input, a wrong `output` name and a number wired to a vector socket (or the reverse) each fail with what to pass. Socket types are checked for literals, `vec`, inputs and group outputs; any other node is checked by the operator that reads it.

#### Mapping

`mapping` is `box` (default) or `uv`, and it applies to presets as well as graphs. `uv` samples the texture with the
geometry's UVs, so a mesh with a `uv_unwrap` stack node (or `geometry.uvs`) carries it without box projection seams; the
texture repeats outside 0 to 1 and tiles. `size` and `axis` only apply to `box`. A `uv` pattern on geometry without UVs
fails at render and at `scene_export_glb` with a message that names `uv_unwrap`. GLB export writes the baked graph textures
and the geometry UVs.

### Face images

`faceImages` on a node whose geometry is a `box` puts an image, a tiled texture or a per-frame image sequence on chosen faces of the part: a Roblox Decal (one image on one face) or Texture (an image tiled by a size in metres). Each entry is a `face` (`+x`, `-x`, `+y`, `-y`, `+z`, `-z`, seen upright from outside) and either `colorMap` (one catalog image asset ID) or `map: { "sequence": { "frames": [...], "fps": 30 } }`, plus any of:

- `tile: [u, v]`: metres one tile covers along the face (0.001 to 100000). The tiling stays the same size when the part is resized, so a 4 m wall at `[0.5, 0.25]` shows 8 by 8 tiles and a wall twice as wide shows 16 across. Leave it out and one image covers the whole face (1 Roblox stud is 0.28 m). `offset: [u, v]` (tiles) and `rotation` (degrees) move the tiles.
- `color` tints the image, `opacity` fades it, `alphaMode` is `blend` by default and takes the image's own alpha; `mask` with `alphaCutoff` gives a hard cutout.

```json
{ "id": "wall", "geometry": "block", "material": "brick", "scale": [4, 2, 0.5],
  "faceImages": [
    { "face": "+z", "colorMap": "<image id>", "tile": [0.5, 0.25] },
    { "face": "+x", "map": { "sequence": { "frames": ["<id>", "<id>", "<id>"], "fps": 30 } } }
  ] }
```

A sequence shows image `floor(time * fps)` of the list with no blending: set `fps` to the scene's frame rate to change the image on every frame (a character's face), or lower to hold each image longer; `loop: false` holds the last image. The same time drives `scene_look`, scene files and render jobs, so a frame range or a clip shows the same image for the same time. At most 6 entries a node and 5 stacked on one face; frames follow the [texture sequence](#image-sequence-maps) limits, local catalog images only.

Each entry becomes a child quad `<node>.face-<n>` with its own material of the same name, 0.5 mm outside the face with `decal: true`, so it follows the part and `set-node` and `set-material` edit it by those IDs. Set `faceImages` again to replace them all, or `null` to remove them. `worldScale: [u, v]` also works on a plain quad or mesh material with `colorMap` or a map sequence.

### Which geometries have UVs

An image map (`map.sequence`, `colorMap` and the other texture set maps) reads UV channel 0, and a geometry type either carries it or does not:

- UVs always: `sphere`, `grid`, `plane`, `circle`, `torus`, `line`, `lathe`, `extrude`, `tube`, `curve`, `sdf`, `text`, `terrain`, `cloud`, `floorPlan`.
- UVs when an image map is on them: `box`, `cylinder`, `cone`. Each box face shows the whole image, upright from outside. The cylinder and cone wall wraps it once around, and each cap shows it as a disc. One wrap is what Blender and three.js give their cylinder and cone, so the picture is stretched around the whole wall. To tile the picture instead, set `uvScale` or `worldScale` on the material. An untextured box, cylinder or cone has no UV buffer.
- No UVs: `icoSphere`, `mesh` (until a `uv_unwrap` node adds them), `fragment`, `dented`.

`meshMap`, `vertexGroup`, `uv_pack` and a pattern with `mapping: "uv"` still need a mesh with UVs, so on a box they refuse as before. `box()`, `cylinder()` and `cone()` called as library functions return no `uvs`.

### Image sequence maps

`map: { sequence: { frames, fps, loop } }` gives a `surface` material a colour map that plays a list of images, such as the output of a video or a simulation. It covers the colour map only (`map`; normal, roughness and emissive maps stay with `pattern`), needs geometry with UVs (see [Which geometries have UVs](#which-geometries-have-uvs)), and does not combine with `pattern`. `color` defaults to white and tints the frames.

```json
{ "id": "screen", "map": { "sequence": { "frames": ["<catalog image id>", "<catalog image id>"], "fps": 12 } } }
```

- `frames` lists 2 to 4096 IDs from `scene_asset_catalog`. The `--assets` folder takes PNG, JPEG and WebP files next to GLBs, with the same 64 MiB file budget, content-bound SHA-256 IDs and no links. An extension that does not match the file signature rejects the catalog. Entries report `kind: "image"` and `mimeType`; GLBs report `kind: "glb"`. No remote URLs are read.
- All frames share one size, at most 2048 pixels a side (16 MiB decoded), and a scene keeps at most 64 MiB of decoded frames at once. Frames are read without colour conversion and should be opaque. The catalog reads each image's header and skips one over these limits, or one whose header gives no readable size (a JPEG whose frame header cannot be found), so the page never decodes it.
- `fps` is above 0 and at most 60. The frame at scene time `t` is `floor(t * fps)`: wrapped around the list when `loop` is true (the default), held on the last frame when `loop` is false. Frame 0 shows before any motion time is set.
- The clock is `motionTime`, the one `scene_look`, `scene_review` and `motion` use. A seek is deterministic: the same time gives the same frame and the same PNG bytes. `scene_render_submit` reads it from `settings.motion.start` plus the elapsed time (or a timeline shot), so a still or video frame shows the frame that `scene_look` shows at that time. The same time is also the clock a post pass reads in both, so a pass anchored to a moving part stays on it in a look. A recipe with a sequence and no authored `motion` accepts `settings.motion`.
- The renderer uploads a frame with `updateTexture` only when the frame index changes. `scene_inspect` reports `textureSequences`: material, frame count, `fps`, `loop`, current `index` and its asset ID.
- A sequence of up to 64 frames loads whole with the scene. A longer one streams: the scene starts with its first frame, and the host reads and decodes the frame of each requested time from the catalog, keeping that frame and the one before it (two decoded frames per sequence, 32 MiB at 2048 pixels). A video job walks the frames in order and decodes each once, so the limit is per frame and for the frames kept at once, not for the list; the same frame gives the same pixels whole or streamed. The catalog takes up to 4096 image files besides its 64 other files. Streaming serves `scene_look` with `motionTime` and raster still and video jobs. `scene_review` (every shot in one call) and path traced or native jobs (`settings.renderer`, which a streamed sequence refuses with an error that says so) need a sequence of at most 64 frames; a frame that was not decoded is an error, never a silent stale frame.
- A folder of more than 256 consecutively numbered images (`frame_0001.png` to `frame_2700.png`, one prefix, one digit width, no gap) is not listed per frame. `scene_asset_catalog` lists it once under `sequences`: `{ kind: "sequence", name: "frame_####.png", first, last, frames, width, height }`. Write `map: { sequence: { catalog: "frame_####.png", fps } }` instead of `frames`; pass exactly one of the two. The server swaps in the frame IDs when the call arrives, so the scene, its checkpoints and its render jobs stay pinned to the hashes. The catalog reads only the first frame at startup and hashes the rest on the first recipe that names the sequence (or the first frame ID it does not know yet, such as one from an earlier run). An unknown pattern is refused with the nearest ones; a frame over the limits above is refused with its name. Shorter folders keep one entry per frame.
- `set-material` and `add-material` take `map`; the frames must be catalog images, which the host decodes before the edit.

### Scanned texture sets

A `surface` material takes the maps of a scanned set (Poly Haven, ambientCG) from catalog images. Put the files of one material in a sub-folder of `--assets`, with at least two standard map names, and `scene_asset_catalog` lists the folder once under `textureSets` (`kind: "textureSet"`, its `name` and the maps it found with asset ID, size and file name) instead of one image per file:

```json
{ "id": "rock", "textureSet": "rock_boulder_dry" }
```

- Names it knows (case does not matter, `_`, `-` and camel case separate words): colour is `color`, `albedo`, `diffuse` or `diff`; normal is `normal`, `nor`, `nrm` with `gl` or `dx` (`NormalGL`, `nor_dx`), and OpenGL wins when a folder holds both; `roughness` or `rough`; `metallic`, `metalness` or `metal`; `ao` or `occlusion`; `height`, `displacement` or `disp`. A folder with two files for one map is skipped and listed under `skipped`. PNG, JPEG and WebP only, at most 2048 pixels a side (a 1k set fits; a larger image is skipped with its reason), so a `.exr` displacement map is not found.
- `textureSet` fills `colorMap`, `normalMap`, `roughnessMap`, `metallicMap`, `occlusionMap` and `heightMap`. Each of those fields also takes one catalog image asset ID on its own and wins over the set. The server swaps `textureSet` for the IDs before the scene is built, so a saved recipe holds only the pinned IDs; a library caller passes the IDs. An ID that is not a catalog image, or a set name that does not exist, fails with the field, the IDs that would fit and the sets the catalog has.
- `normalConvention` is `opengl` (default) or `directx`. A DirectX normal map has its green channel flipped when it is loaded; a set whose only normal map is a DirectX file sets it for you.
- The roughness and metallic images are repacked into one glTF metallicRoughness texture: roughness in green, metallic in blue, the other channel 255, so `roughness` and `metallic` (default 1 when their map is set) still scale it. Their sizes must match.
- `uvScale` (one number or `[u, v]`, 0.001 to 10000 tiles), `uvOffset` (`[u, v]`, -10000 to 10000) and `uvRotation` (degrees, -360 to 360) move every map of the material together, the way glTF `KHR_texture_transform` does: scale, then rotate, then offset. `worldScale` (metres per tile, 0.001 to 100000, one number or `[u, v]` for a tile that is longer than it is wide, not together with `uvScale`) sets the tile size instead, so a 2 m scan repeats every 2 m on a 10 m plane and on a 400 m terrain alike (a chunked terrain too). The transform is baked into the mesh UVs, so the rasterizer, both path tracers and the exports read the same texture coordinates; `worldScale` measures the mesh at its rest size, scaled by its node. A material without these fields draws exactly as before, and the fields need a catalog map and a mesh with UVs.
- `colorMap` is the base colour, `color` tints it (white by default). It cannot be combined with `map` or `pattern`, nor can any other map field with `pattern`. The material needs UVs, which [some geometries have](#which-geometries-have-uvs).
- `occlusionMap` is drawn by the rasterizer (and by the CPU and WebGPU path tracers on indirect light); `heightMap` is drawn when `heightScale` (metres the map sinks below the surface, 0 to 0.5, off by default) is above 0. Without it `scene_inspect` and path traces report the map as ignored. In the rasterizer, a ray from the eye marches through the map (`heightSteps` 4 to 32, default 16) and the colour, roughness, occlusion, emission and normal maps all read at the shifted UV while the mesh outline stays flat; in path traces (`cpu`, `gpu`, `webgpu` and `native`), `buildTraceScene` deterministically subdivides the mesh (within bounded per-part and scene triangle caps) and displaces vertices along welded normals with recalculated displaced normals for real silhouette relief. Both fade smoothly to plain normal mapping between half of `heightFade` and `heightFade` metres from the eye (default 12). The raster march is the lazy `height-parallax-shader` addon: a recipe with a `heightScale` loads it with `loadAgentSceneModules`, and a renderer built straight from parts imports `@codepawlhq/crucible/addons/height-parallax-shader` first, or the shader build throws and names the import. A scene without a height map never loads it. It needs a standard PBR material with UVs: not with `boxMapScale`, a procedural tag, `unlit` or `alphaMode: "mask"`.
- `detailNormalMap` layers a tiled secondary tangent-space normal map (a 64-character catalog image asset ID, linear Y-up) onto a `surface` material with UVs (`detailUvScale` 0 to 1024 as one number or `[u, v]`, default `1`; `detailNormalScale` as `[scaleX, scaleY]` or one number, default `[1, 1]`; `detailRoughnessStrength` 0 to 1, default `0`). In the rasterizer it blends onto `normalMap` with Reoriented Normal Mapping (or perturbs the geometric normal when `normalMap` is absent), follows `heightMap` parallax shift, and adds micro-slope roughness variation when `detailRoughnessStrength > 0`. `detailNormalScale`, `detailUvScale` and `detailRoughnessStrength` require `detailNormalMap`; `loadAgentSceneModules` loads `detail-normal-shader` on demand, and path tracers ignore `detailNormalMap` and report it in `ignored`.

Nodes contain `id`, optional `label`, `parent`, `translation`, `rotation`, `scale`, `pivot`, and `properties`. `pivot` sets the local origin point `[x, y, z]` that `rotation` and `scale` turn and scale about cleanly without modifying geometry (so it works on groups, meshes with modifier stacks, placed assets, and animated nodes). `properties` attaches up to 32 flat custom properties (finite numbers, booleans, strings up to 256 characters, or numeric vectors up to 16 entries, cleared with `null` in `set-node`) that inspect and round-trip into glTF `node.extras.properties`.
Mesh nodes also require both `geometry` and `material` resource IDs.
Group nodes have neither resource reference.
The default parent is `null`.
The default transform is `[0, 0, 0]`, `[0, 0, 0, 1]`, and `[1, 1, 1]`.
Rotation uses an XYZW quaternion that the session normalizes.

Quaternions must be finite and nonzero.
Scales must remain positive at Float32 precision.
The scene graph rejects missing parents, cycles, excessive depth, singular transforms, and world transforms that overflow Float32.
Normal transforms must also remain finite.
Cached local geometry bounds provide a conservative world Float32 check from eight corners per mesh.
The check bounds the sum of absolute matrix products, so intermediate shader arithmetic cannot overflow before cancellation.

The camera contains `eye`, `target`, `up`, `fov`, `near`, and `far`, plus the optional `projection`, `orthoScale`, `focalLength`, `sensorWidth`, `shift`, `fStop` and `focusDistance` when the recipe sets them.
Its defaults are `[4, 3, 5]`, `[0, 0, 0]`, `[0, 1, 0]`, `45`, `0.1`, and `1000`.
FOV uses degrees and ranges between zero and 180.
The clipping range must satisfy `0 < near < far` at Float32 precision.
Eye and target must differ at Float32 precision.
The session normalizes the nonzero up vector and rejects collinear view directions.

View and projection matrices must remain finite and nonsingular at Float32 precision.
Projection validation uses aspect one because the renderer owns the actual target aspect.
An explicit top view can use `eye: [0, 3, 0]`, `target: [0, 0, 0]`, and `up: [0, 0, -1]`.

### Instances on points

A node with `instances` repeats its geometry and material at points. At `scene_create` it becomes a group node (the
node's id, with its transform and parent) and one child node per point (`<id>.0`, `<id>.1`, and so on), all sharing
the geometry and material, so the renderer draws them as one instanced batch. After that they are ordinary nodes.
`instances` is accepted in the recipe, not in an `add-node` operation.

```text
{ "id": "grass", "geometry": "blade", "material": "green", "parent": "ground",
  "instances": { "surface": { "geometry": "ground-shape", "count": 300 }, "seed": 3,
                 "where": { "gt": [{ "attr": "position", "component": "x" }, 0] },
                 "yaw": true, "scale": [0.7, 1.3] } }
```

Give exactly one point source. `grid` is `{ counts: [nx, ny, nz], spacing: [dx, dy, dz] }`, centred on the group; a spacing of 0 on an axis with more than one point is an error, because the points would coincide.
`scatter` is `{ count, min, max }`, seeded random points in a box. `surface` is `{ geometry, count }`, seeded points
on the triangles of a recipe geometry in proportion to their area; they are in that geometry's own space, so parent
the group to the node that carries it. `seed` (default 0) fixes the placement. `where` is a number
[field expression](mesh.md#field-expressions) over the points (position, normal, index): points where it is 0 are
dropped; a `where` that drops every point is an error that names the node, the candidate count and the fix, not an empty group. `curve` is `{ points, count, length, closed, fillet }`: `count` points at equal arc length along the polyline through `points` (2 to 256, the first and last on its ends unless `closed`), or `length` spacing in metres between samples (not both `count` and `length`), with `fillet` rounding every corner by that radius (reduced where it does not fit). `yaw` turns each instance randomly about up, `alignToNormal` (surface or curve) turns up to the surface normal or the direction of the curve, and `scale`
is a random uniform `[min, max]`. At most 2048 candidate points per node, and the scene's node limit still applies.
The group's own scale applies to the spacing and the points, because they are in its space.

`place` shapes the points once the source made them, and every choice is seeded and repeatable:

```text
"place": { "spacing": 1.4,
           "density": { "saturate": { "sub": [1.4, { "mul": [0.1, { "length": [{ "attr": "position" }] }] }] } },
           "variants": ["rockRound", "rockTall", { "geometry": "rockBlock", "material": "moss" }],
           "size": { "vec": [1, { "add": [0.6, { "mul": [0.5, { "fract": { "mul": [{ "attr": "index" }, 0.37] } }] }] }, 1] } }
```

- `spacing`: Poisson-disk minimum distance. Points are kept in order, so a point is dropped when a kept one is closer; give enough candidates (`count`) to fill the area. Runs after `where` and `density`.
- `density`: number field, the chance (0 to 1) that a point stays. Same seed, same points.
- `variants`: 1 to 16 geometry ids or `{ geometry, material }`. Each point takes one at random, or the one `variant` (a number field, rounded down and wrapped) names. The node needs only a material when it lists variants.
- `rotation`: vector field of extra Euler angles in radians, turned after `yaw` and `alignToNormal`. `size`: number or vector field, a scale per point, multiplied by the `scale` range and kept from 0.001 to 1000.
- `at`: with a `surface` source, `"vertices"` (welded by position) or `"faces"` (centres, normal of the face) place on the mesh itself; `count` is then the most points allowed, and more is an error.
- `realize` (on `instances` or `place`): when `true`, merges the placed instances into one realized mesh per material under the group node, bounded by `maxVertices`.

### Placed catalog assets

A node with an `asset` field places a GLB from the `--assets` catalog inside the recipe, so one scene holds terrain, lights, procedural meshes and imported models (`scene_create_asset` opens one asset alone). The node is a group: its transform places the asset, and its parts become generated child nodes named `<node>/<part index>` that `scene_inspect` and `scene_export_recipe` leave out.

```json
{ "id": "tree-1", "translation": [4, 0, -2], "asset": { "id": "<64 hex asset id>",
  "materials": [{ "name": "Leaves", "color": [0.2, 0.5, 0.1] }],
  "clip": { "index": 0, "start": 0.5, "speed": 1, "loop": true } } }
```

- `id` is an id from `scene_asset_catalog`. `materials` override source materials by glTF material name (`color`, `metallic`, `roughness`, `opacity`, `emission`, `emissiveColor`, and `tag`: `foliage` or `grass` makes the leaves of an imported tree sway in `environment.wind` and cast moving shadows, like grown ones); `scene_inspect` lists the names. Placements with the same overrides share one material. An override with an `id` (1 to 128 characters, one per placement, not an existing material id) gets a material of its own that a `motion` material track names: `{ "kind": "material", "id": "stool-heat", "property": "emission" }` (also `emissiveColor`, `color`, `metallic`, `roughness`) fades a heat glow without another `scene_create`; textures and shading stay.
- `flatten` flattens every material of the placement in one call, so an imported asset with many materials needs no override per name: `{ "unlit": true }` draws them without lighting, `{ "color": [0.8, 0.8, 0.8] }` paints them one linear colour, and both together give a flat unlit silhouette for a sketch-to-3D composite. It drops normal, metallic-roughness, occlusion and emissive maps and any glow; `color` also drops the base map, and `unlit` alone keeps it. Other placements in the scene are unchanged, and a named override in `materials` still wins over `flatten`. To flatten the whole scene, give each placement the same `flatten`.
- `pattern` puts a material graph on a placed scan, over its own textures: `asset.pattern` for every part, or `asset.materials[].pattern` for the parts of one named material (the named one wins). It takes `graph` (the outputs of a [material graph](#material-graphs)), `resolution` (256, 512 or 1024; 512 by default), `size` and `bump` like a recipe `pattern`, and always bakes in the scan's UV space, so the `surface` slope and height masks work on it. A `base` node reads the scan's own maps at the texel's UV: `{ "base": { "output": "color" } }` (the base colour map, linear), `roughness` and `metallic` (the green and blue of its metallic-roughness map) and `normal` (the tangent-space normal, each component from -1 to 1). An output the graph does not write keeps the scan's own texture, so a graph with only `color` leaves its roughness and normal maps as they were, and a `layer` whose mask is 0 shows the scan's colour unchanged. The material's colour and roughness factors still multiply the baked maps. Snow on the flat faces of a scan rock: `"pattern": { "resolution": 1024, "graph": { "color": { "layer": { "base": { "base": { "output": "color" } }, "top": [0.86, 0.9, 0.97], "mask": { "smoothstep": [0.3, 0.6, { "invert": { "surface": { "output": "slope", "space": "world" } } }] } } } } }`. Limits: the graph is checked at its resolution against the same work budget as any graph, a base map larger than the resolution is averaged down to it, and the part's UVs must lie inside 0 to 1. A placed asset refuses a `height` output (the scan keeps its normal map), `image` nodes, `mapping` other than `uv`, a `base` node for a map the material lacks, a map with a UV transform or TEXCOORD_1, a GPU-compressed map, and combining `pattern` with `flatten`, `crowd` or an override `id`; `base` outside a placed asset is refused. Each placement with a graph gets its own material, so its copies do not draw as one batch (#3202).
- `emissionMask` on an override (and on a recipe material) makes the glow follow a ramp along one axis: `{ "axis": "y", "from": 0.2, "to": 0.5 }` multiplies `emission` by a smooth step that is 0 at `from` and 1 at `to` (a `from` above `to` flips it), so a part glows only at the end that would cool last while its texture and shading stay. The axis and the numbers are metres in the part's own space (the coordinates its mesh stores, at the placement's scale), so read them from the bounds in `scene_inspect`. Without `emissionMask` nothing changes and the shader pays nothing. The rasterizer applies it; the path tracers and GLB export ignore it (the path tracer says so in its notes). Errors name the field and what to pass, such as `emissionMask.axis` needing `x`, `y` or `z`.
- Placements of the same asset share geometry and materials, so they draw as one instanced batch per material (`drawBatches` in the render status stays flat as copies are added). Skins and morphs keep working.
- `clip.index` is a clip number or `"all"`. A GLB that holds one animation per object plays only the object of the clip you name, so `"all"` plays every clip of the asset together on one timeline as long as the longest clip; a shorter clip holds its last frame. `scene_inspect` warns (`clip-leaves-other-animations`) when a number leaves out clips that move other nodes; a Blender export keeps one animation per object only with `export_animation_mode='ACTIVE_ACTIONS'`.
- `clip` plays that clip, held at its first frame until scene time `start`, then at `speed`, looping unless `loop` is false. Each placement that plays a clip gets a decoded copy of its own (its geometry is not shared), because a pose is state of one decoded asset. A seek gives the same frame as playing to that time. `set-motion` tracks still move the node itself, so a walking figure is a clip plus a motion track on the same node.
- Bounds: 512 placements, 32 different assets (and 64 MiB of asset files in all), 16 placements playing a clip, and `maxNodes` for the generated parts. Placed geometry does not count against `maxVertices`; each asset keeps the decoder limits of the catalog.
- `scene_inspect` adds `assets`: per placement the asset id, part count, world bounds, clips (index, name, duration), material names and the playing clip.
- `scene_apply` places a catalog asset with `add-node` even when the scene had none: the first `add-node` with an `asset` loads it, a second node with the same asset id shares its geometry. An id the catalog does not list fails with an error that names it and points at `scene_asset_catalog`, and the placement and asset bounds below still hold. A session made by `scene_create_asset` holds one imported asset and cannot place others. Render jobs draw placed assets and play their clips on scene time (`settings.motion.start`).

### Grass

A node with a `grass` field is a group that covers a terrain node with blade grass from the addon in [Grass](https://crucible.codepawl.com/grass.md): `{ "ground", "preset", "density", "height", "dryness", "seed", "area", "polygon", "exclude", "cullDistance" }`. Tiles and levels come from the recipe camera eye at each edit, the blades sway with `environment.wind`, and `scene_inspect` adds `grass`. Fields and limits are in [Recipes and MCP](https://crucible.codepawl.com/grass.md#recipes-and-mcp).

### Clutter

A node with a `clutter` field is a group that scatters pebbles, rocks, twigs and fallen leaves from the addon in [Ground clutter](https://crucible.codepawl.com/clutter.md): a list of one to four layers `{ "preset", "terrain" or "area", "density", "seed", "slopeLimit", "mask", "exclude", "cullDistance" }`. Its parts become generated child nodes like placed assets, and `scene_inspect` adds `clutter`. Fields, limits and an example are in [Recipes and MCP](https://crucible.codepawl.com/clutter.md#recipes-and-mcp).

### Vegetation

A node with a `vegetation` field is a group that grows trees from the addon in [Vegetation](https://crucible.codepawl.com/vegetation.md). Its parts become generated child nodes like placed assets (`<node>/<instance>/<bark|foliage>`), left out of `scene_inspect` nodes and `scene_export_recipe`.

```json
{ "id": "forest", "vegetation": { "mix": { "broadleaf": 3, "conifer": 2, "bush": 2 }, "seed": 11, "season": 0.4,
  "scatter": { "ground": "hills", "density": 0.014, "slopeLimit": 30, "exclude": [{ "center": [0, 0], "radius": 8 }, { "node": "cabin", "radius": 3 }] } } }
```

- One tree: `{ "species": "conifer", "seed": 2, "height": 9, "leaves": "cards" }` grows at the node transform. `{ "preset": "oak", "tree": { "branchAngle": 50 } }` grows a named tree (oak, ash, aspen, birch, pine, palm, bush) with growth overrides; `scene_capabilities` topic `treeGrowth` lists every parameter and range, and [Vegetation](https://crucible.codepawl.com/vegetation.md) describes them. `preset`, or `species` with `tree`, also works with a scatter; `tree` is refused with `mix`. A scatter takes `mix` (species weights, also `grass` and `flowers`) and `scatter`: `ground` (a node drawing a terrain geometry; give the group the same transform), `density` per square metre, `slopeLimit` degrees, `area` `{min,max}` in `[x,z]`, `exclude` (circles, boxes or a node and radius; terrain holes always stay clear), `variants` and `scale`.
- The same options give the same instances as `scatterVegetation` from `crucible/addons/vegetation`: the recipe path calls it with the terrain's `heightAt` and `isHole`.
- Levels of detail come from the recipe camera `eye` when the scene is built or edited (`distanceScale`, `cullDistance`), never from the frame being drawn, so a seek, a camera track or a shot cannot change them. Edit the camera with `set-camera` to regrow the levels for another viewpoint.
- `season` runs 0 summer, 0.35 gold, 0.6 orange, 0.85 brown; 0.9 and above drops the leaves of broadleaf, birch and bush, while conifer and palm stay green. A bare broadleaf grows two generations of fine twigs past its smallest branches, about a centimeter thick at the tips, so its winter crown forks like a real one; up close it draws every twig, at level 1 the first generation, and the far levels draw one branch level more than the tree in leaf. Cards recolour their leaf sprite and mesh leaves and grass blades recolour the material.
- Materials with tag `foliage` or `grass` sway. `environment.wind` is `{ "strength": 0.3, "direction": 0 }` (strength 0 to 4; direction in degrees, 0 toward +x and 90 toward +z, turning the sway and the grass gusts). The wind clock is the render time, so a render job or `scene_review` `rendererTime` gives the same frame at the same time.
- At most 1000 instances (a scatter whose area times density is above 4000 is refused first), and `maxNodes` for the generated parts. `scene_inspect` adds `vegetation`: per node the instances, culled count, triangles, and per species the instances and the count at each level.

### Crowds

An asset placement with a `crowd` field fills its group node with `count` (1 to 1000) copies of one catalog character playing one clip, each at its own time offset and rate, drawn as one batch per material. Options and measurements are in [Crowds](https://crucible.codepawl.com/retarget.md).

```json
{ "id": "people", "asset": { "id": "<catalog asset id>", "crowd": { "clip": 3, "count": 200, "seed": 7, "spacing": 2, "farDistance": 25, "farRate": 6 } } }
```

- `clip` is a clip index, `seed` is a whole number from -2147483648 to 2147483647, `layout` is `grid` or `scatter`, and the pose is a pure function of scene time, `seed` and the recipe camera, so a render at a time equals the frame reached by playing. People farther than `farDistance` from the recipe camera hold each pose for `1 / farRate` seconds. The distance is measured from each person's world position at that time, so it follows a parent group that moves or has a motion track.
- The crowd takes one decoded copy of the asset, the generated part nodes (count times materials) count against `maxNodes`, and `scene_inspect` lists it under `assets` with `kind: "crowd"`, `instances`, `batches`, `frames`, `paletteBytes` and `boundsRadius`.

### Seams between meshes

Three node fields fix what looks wrong where meshes meet; `add-node` and `set-node` take all of them. `blend: { "radius": 0.15 }` (metres, 0.005 to 2) softens the seam where a rock or trunk cuts into the ground and needs a preview with depth; see [mesh-blend.md](mesh-blend.md). `decal: true` and `depthLayer` (0 to 4) stop z-fighting on flush faces; see `depthBias` in `scene_capabilities`. For an image on a face, see [Face images](#face-images).

### Length unit

`output.units` names the length unit people work in: `m`, `cm`, `mm`, `ft` or `in`. Leave it out and the unit is metres. Every number in the recipe stays in metres whatever it says; `units` only records the unit people work in, for a tool that shows or writes lengths to read. Set it with `set-output`, alone as `{ "type": "set-output", "output": { "units": "mm" } }` (the picture is then 1920 by 1080) or with the picture size to keep another one, since `set-output` replaces the whole record, and it comes back from `exportRecipe`. Any other value is refused with the list of units. `scene_capabilities` topic `units` has the same rule.

### Collections {since 0.27.0}

A collection is a named set of nodes that show, hide or skip final renders together, like the outliner groups of a 3D editor. `{ "type": "set-collections", "collections": [{ "id": "clutter", "label": "Clutter", "visible": false, "render": false }] }` replaces the recipe's list (up to 32; `visible` and `render` default to true; `null` clears it). A node joins up to four collections with `"collections": ["clutter"]` on `add-node` or `set-node`, and `"collections": []` on the node leaves them all. Joining does not move the node, so a collection can cut across the parent tree. A node whose collection is hidden is hidden like `visible: false`: its children go with it, it casts no shadow, and its parts stay in their batches. A node whose collection has `render: false` is skipped in final renders, render jobs, the path tracer, Studio Rendered view and exports (GLB, OBJ, STL, PLY, 3MF and web packs) just like `properties.render: false`. A node that names a collection the recipe does not list is refused, and the error names `set-collections`. `scene_create` takes the same `collections` list. A collection can sit inside another: `{ "id": "props", "parent": "set" }` nests `props` in `set`, up to 8 levels deep; hiding `set` hides the members of `props` and every collection below it, and setting `render: false` on `set` excludes `props` and every collection below it from final renders and exports, while changing `props` leaves `set` alone. `parent` must name another collection in the same list; an unknown parent, a loop or a chain deeper than 8 is refused with the collection named. A list without `parent` behaves as before. A node in two collections is hidden if either of them or any ancestor is hidden, and skipped in final renders if either of them or any ancestor has `render: false`. `parent: null` clears a parent like leaving the key out, and a loop is reported as a loop however long it is. The Studio Collections panel displays the nested tree up to 8 levels deep with inherited visibility and per-collection render toggles (dimmed with tooltip naming the governing ancestor when inherited), plus menu actions to create child collections or change parent; deleting a collection there moves its children up to its own parent in the same step, while a `set-collections` that drops a parent still in use is refused and names the child. There are no collection instances (placing a whole collection again at another transform would need a new render path) and no linking across scenes.

### Reference images

A person who models from a drawing can pin it behind the model. `environment.referenceImages` is a list of up to 8 entries `{ id, image, view, opacity, size, offset }`: `image` is the 64 character ID of a catalog image (`scene_asset_catalog` lists them; URLs and file paths are refused), `view` is `front`, `side` or `top`, `opacity` runs from 0 to 1 (default 0.5), `size` is the height of the picture in metres, from 0.001 to 1000 (the width follows its aspect ratio), and `offset` moves it by `[x, y, z]` metres, each from -10000 to 10000. The picture is an unlit see-through plane that faces its view, past the far side of the model, centered on it.

`scene_look` and `scene_review` draw it, except in the `albedo` and `normal` views of `scene_look`. `scene_render_submit` and every export (GLB and mesh files, web builds, packs) never do: the plane is handed to the preview renderer next to the scene parts and is not one of them. Set the list with `scene_create` or `{ "type": "set-environment", "environment": { "referenceImages": [...] } }`; `null` or `[]` removes them. `scene_inspect` lists each one as id, view, opacity and size. The Studio viewport does not draw it yet.

A `top` drawing lies just above the floor at the foot of the model, so the floor does not hide it. The plane is drawn on both sides: at opacity 1 it hides the model when seen from behind, and from the back the picture reads mirrored. The picture is scaled to `size`, so a small image looks soft. `scene_export_recipe` keeps the list, so a saved scene keeps its drawings; renders (raster, path-traced, video), GLB export and the web build leave it out.

### Visibility and render flags

Five node fields change how a node renders; `add-node` and `set-node` take them, and `scene_capabilities` lists them as `renderFlags`.

- `visible: false` hides the node and every child: nothing is drawn and nothing casts a shadow, but the parts stay in their batches, so a film can cut between shots without parking parts out of view. Key it in a motion track with `{ "kind": "node", "id": "robot", "property": "visible", "keyframes": [{ "time": 0, "value": 1 }, { "time": 2, "value": 0 }] }`; values are 1 or 0 and the track steps by default.
- `castShadow: false` and `receiveShadow: false` (mesh nodes, and asset placements, where the flag applies to every part of the placed asset) stop a mesh casting or receiving shadows. Both default to true; glass casts none unless `castShadow` is set.
- `holdout: true` writes zero colour and zero alpha where the mesh covers, and still hides what is behind it and still casts its shadow. `shadowCatcher: true` draws only the shadow it receives, black with the shadow as premultiplied alpha, and casts none. Both are for compositing over footage and need a transparent canvas: `new CrucibleRenderer(canvas, parts, { transparent: true })`. A node is never both. The shadow catcher shows the sun shadow only.

- `shadowOnly: true` (mesh nodes) keeps the node in the shadow passes and leaves it out of the picture, the same as Blender's Ray Visibility > Camera off. Use it for a gobo, such as a window frame outside the shot that throws bars of sun onto a wall. It is also left out of depth, object ID and wireframe passes. It defaults to false, so no scene changes. A node cannot set `shadowOnly` together with `castShadow: false`, `holdout` or `shadowCatcher`. Every backend honours it: the raster renderer, and Cook on the cpu, gpu (WebGL2), webgpu and native backends (both native kernels). Cook leaves the node out of camera rays (the first hit of each path) and keeps it for shadow and bounce rays, so a mirror or glass can still show it. No backend lists it as an ignored feature.

- `rayVisibility` (mesh nodes, native path tracer only) hides a node from one ray kind: `'glass'` is the shorthand for `{ "shadow": false }`, so sun and sky are sampled through a window pane while it still shows and refracts; the object form takes booleans for `camera`, `diffuse`, `glossy`, `transmission`, `shadow` and `volumeScatter`. An emissive node cannot hide from diffuse, glossy or transmission rays, and `shadowOnly` needs shadow rays on. The raster renderer ignores it. See [path-tracer.md](https://github.com/codepawl/crucible/blob/main/docs/path-tracer.md).

Parts with different `castShadow`, `receiveShadow`, `holdout`, `shadowCatcher` or `shadowOnly` values batch apart; `visible` never splits a batch. `receiveShadow`, `holdout`, `shadowCatcher` and `shadowOnly` changes need `replaceParts`, not `updateParts`.

### Relations between parts

A mesh node can list `relations` that place it against other mesh nodes, so a resized body keeps its handle where it
belongs. They work on world bounds, are solved after the geometry exists, and are solved again on every `scene_apply`
(a `set-node` that moves or resizes the target, an `edit-mesh` that changes its faces), so one edit to the body moves
every part that sits against it.

```text
{ "id": "handle", "geometry": "grip", "material": "steel",
  "relations": [ { "kind": "attach", "to": "body", "side": "+x" } ] }
```

| `kind` | Fields | Decides |
| --- | --- | --- |
| `attach` | `side`, `offset` | Touches the target's face on `side` (`+x`, `-x`, `+y`, `-y`, `+z`, `-z`) and centres on the other two axes. |
| `gap` | `side`, `offset` | Only the touching axis: `offset` metres from the face, negative sinks into the target. |
| `flush` | `side`, `offset` | Puts its own face on `side` level with the same face of the target. |
| `align` | `axis`, `at`, `offset` | Puts its `min`, `center` or `max` on that axis at the target's. |
| `centered` | `axes` (default all three) | Centres on those axes. |
| `level` | `at` (`bottom`, `center`, `top`), `y` | Names no target and takes no `to`. Puts that face of the part at world height `y`, so a seat "with its upper surface at 0.5 m" is `{ "kind": "level", "at": "top", "y": 0.5 }` and the half-thickness is not summed by hand. Only Y is decided. |
| `connect` | `to`, `fromPort`, `toPort`, `offset`, `roll` | Orients `node.rotation` and translates `node.translation` so `node.ports[fromPort]` mates face-to-face (`normal` opposite) with `to.ports[toPort]`. Works on mesh or group nodes with declared `ports`. |

`level` reads the world bounds of the part, so a part turned by `rotation` rests on its rotated extent, and it is a relation like the others: it is stored, solved again after every edit (a thicker slab grows downward and keeps its top at `y`), and the exported recipe holds the solved translation. Recipes without it export unchanged. Bounds relations (`attach`, `gap`, `flush`, `align`, `centered`) take `to` (a mesh node ID) and an optional `region`, a mesh tag: only the faces of the target that carry that tag count as its bounds, so a part can sit on the tagged top of a tank and not on its tallest point. `connect` takes `to` (any mesh or group node ID declaring `ports`), `fromPort`, `toPort`, optional `offset` (metres along the target normal), and optional `roll` (degrees around the mating axis); ports declare `{ position, normal, up?, radius?, category? }`. A relation decides only its own axes and replaces the node's `translation` on them (and `rotation` for `connect`); the other axes keep the authored value.

Limits: at most 8 relations per node, 32 ports per node, and 4096 nodes with relations. Two relations
on one node cannot decide the same axis. Relations form a graph over parts and parents; a loop (a part waiting on its own
child included) is rejected with the loop spelled out. Solving is deterministic: the same recipe gives the same
translations, whatever the order of the nodes. A relation that cannot be satisfied, such as an unknown tag, rejects the
whole edit and names the relation. `relations: []` in `set-node` removes them and keeps the part where it is. The
exported recipe holds both the relations and the solved translations. Motion and physics move nodes after the solve and
know nothing of relations. Solving relations again on a scene that is already solved returns the same translations byte for byte: a part whose gap to its target is under about 5e-7 of the coordinates involved stays where it is, and a smaller move of the target is kept until it passes that step and then moves the part the whole way. The code loads on demand (`relations`, see On-demand code). The MCP schema only says `relations` is a list; the kinds and fields are in `scene_capabilities` under `relations`.

### Text panels and billboards

Signs, labels and name tags are text on a texture. `material.text` draws it on the CPU from the DejaVu Sans outlines that 3D text already bundles, so the same input gives the same bytes on every machine and in every backend (no canvas, no system font). Fields: `content` (1 to 512 characters, up to 32 lines, `\n` breaks a line, a character the font lacks draws as `?`), `width` and `height` (the metres the panel covers), `font` (`sans`, the only family bundled), `fontSize` (metres), `color`, `background` (leave it out for a transparent panel, which blends), `align`, `verticalAlign`, `wrap` (breaks at the width, and inside a word wider than a line), `padding` and `resolution` (pixels per metre, 256 by default). The texture is at most 1024 pixels on a side. The material takes the `surface` or `unlit` tag and no `pattern`, `map` or `colorMap`.

A sign on one face of a part is a `plane` node, a child of the part, sized by its scale and placed a millimetre off the face with `decal: true`. A name tag is the same node with `billboard`: `size` `[width, height]` in metres or `screenHeight` (the share of the frame height, at any distance), and `offset` in world metres from the node. Leave `offset` out and the tag stands above the top of the world bounding box of its parent node and everything below it, with a gap of 20 percent of the tag's own height, so it never covers a head or a hat; an explicit `offset`, even `[0, 0, 0]`, wins. A billboard node casts no shadow unless it sets `castShadow: true`, so a tag leaves no stray line on the ground. A part in front hides the tag, like a Roblox `BillboardGui`; `alwaysOnTop: true` draws it through parts and needs a material with `depthTest: false` and `alphaMode: "blend"`, a pair that is checked. Its sheet faces the camera at every sampled time, follows the node under a moving parent, and ignores the node's rotation and scale. It faces the recipe camera or the camera track, perspective or orthographic. Neither goes into a `crucible pack`, which refuses a recipe that uses them. The fields are in `scene_capabilities` under `textPanel` and `billboard`; the code loads on demand (`textPanel`, `textBillboard`).

```json
{ "materials": [{ "id": "sign", "tag": "unlit", "text": { "content": "OPEN\nCoffee 24h", "width": 2, "height": 0.8, "color": [1, 0.9, 0.6], "background": [0.1, 0.05, 0.02] } }],
  "nodes": [
    { "id": "shop", "geometry": "box", "material": "wall", "scale": [4, 3, 0.3] },
    { "id": "shop-sign", "parent": "shop", "geometry": "plane", "material": "sign", "translation": [0, 0.2, 0.502], "scale": [0.5, 0.267, 1], "decal": true },
    { "id": "tag", "parent": "walker", "geometry": "plane", "material": "name", "billboard": { "screenHeight": 0.03 } } ] }
```

## Scene schema v2

`schemaVersion: 2` builds scenes directly in metres with inline `node.geo` shapes, Euler degree rotations, semantic anchors and a 6-constraint placement DAG (`scene_capabilities` topics `sceneV2` and `constraints`), while `schemaVersion: 1` recipes keep the untouched v1 path.

```json
{
  "format": "crucible.scene",
  "schemaVersion": 2,
  "materials": [{ "id": "oak", "color": [0.45, 0.28, 0.14], "roughness": 0.7 }],
  "nodes": [
    { "id": "floor", "geo": { "type": "plane", "width": 6, "depth": 6 } },
    { "id": "table", "geo": { "type": "box", "size": [1.6, 0.06, 0.8], "bevel": 0.01 }, "material": "oak", "place": { "kind": "rest_on", "to": "floor", "offset": 0.72 } },
    { "id": "lamp", "geo": { "type": "capsule", "radius": 0.08, "height": 0.35 }, "rotation": [0, 30, 0], "place": [{ "kind": "rest_on", "to": "table" }, { "kind": "keep_inside", "to": "table", "margin": 0.1 }] }
  ]
}
```

### Inline `geo`, meter baking and new primitives

In `schemaVersion: 2`, a mesh node carries an inline `geo` object (mutually exclusive with a shared `geometry` ID) and optional `material` (defaults to `"default"`). Omit `geo`, `geometry` and `material` for a `group` node. Identical inline `geo` specs share one deduplicated geometry buffer, and `exportRecipe()` round-trips the authored `node.geo`.

All dimensions in `geo` are in metres and baked directly into vertex positions with isotropic bevels so nodes stay at `scale: [1, 1, 1]` without distorting bevels or UVs:

| Type | Key meter fields | Notes |
| --- | --- | --- |
| `box` | `size` (`[w, h, d]` or number) or `width`, `height`, `depth`, `bevel`, `subdivisions` | Isotropic meter bevel (`0 <= bevel < minDim / 2`). |
| `cylinder` | `radius`, `height`, `segments`, `bevel`, `bevelSegments` | Along Y; isotropic meter bevel (`bevel <= min(radius, height / 2)`). |
| `sphere` | `radius` or `size: [dx, dy, dz]`, `segments`, `rings` | Radius and size in metres. |
| `capsule` | `radius`, `height`, `segments`, `rings` | Closed manifold along Y (`height >= 2 * radius`; omits barrel when `height === 2 * radius`). |
| `plane` | `width`, `depth` or `size: [w, d]`, `segments` | Y-up sheet in XZ at `y = 0` facing `+Y` (`grid` stays XY facing `+Z`). |
| `cone` | `radiusTop`, `radiusBottom`, `height`, `segments` | Along Y in metres. |
| `icoSphere`, `torus`, `circle`, `line` | `radius`, `tubeRadius`, `innerRadius`, `from`, `to` | Meter-sized dimensions. |
| `sweep` | `points`, `profile`, `closed`, `kind` (`bezier` or `poly`), `radius`, `taper`, `twist` (deg), `resolution`, `radialSegments` | Sweeps a closed or open curve along points. |
| `csg` | `operation` (`union`, `difference`, `intersect`), `base`, `cutter`, `cutterTransform`, `name` | Closed-operand booleans (rejects open `plane`, `grid`, `circle`, `line`; max depth 4). |
| `array` | `item`, `count`, `offset`, `relativeOffset`, `grid`, `curve`, `seed`, `merge`, `realize` | Realizes merged instances by default, or expands child instance nodes when `realize: false`. |

Passthrough v1 types (`lathe`, `extrude`, `tube`, `curve`, `sdf`, `text`, `terrain`, `cloud`, `floorPlan`, `mesh`, `fragment`, `dented`) also work in `schemaVersion: 2`.

These three.js spellings are accepted and renamed to the fields above, because agents reach for them first: `torus` `tube` becomes `tubeRadius`, `cone` `radius` becomes `radiusBottom`, `cylinder` and `cone` `radialSegments` becomes `segments`, and a `cylinder` with `radiusTop` and `radiusBottom` becomes a `cylinder` of that `radius` when the two match, or the matching `cone` frustum when they differ. Passing both spellings of one field, or a `bevel` on a tapered cylinder, still fails with an error that names what to keep.

### Euler rotations, semantic anchors and `place` constraints

- **Rotation**: `node.rotation` accepts `[rx, ry, rz]` Euler angles in degrees (XYZ order) as well as `[x, y, z, w]` quaternions. Authored Euler angles round-trip on `exportRecipe()`.
- **Auto Semantic Anchors**: Every mesh or non-empty `group` node exposes deterministic world-space anchors: `center`, `origin`, 6 faces (`top`, `bottom`, `right`, `left`, `front`, `back`), 12 edges (`top_front`, `bottom_left`, `front_right`, ...), 8 corners (`top_front_left`, ...), tagged face sub-bounds (`tag:<name>`, `tag:<name>.<subAnchor>`), and custom `node.anchors.<name>` (`{ position, normal?, up? }`, up to 32 entries).
- **6-constraint `place` DAG**: `node.place` takes one constraint or an array of up to 8 constraints evaluated in topological dependency order (with parent-space inverse conversion and authored-pose idempotency across `apply()` calls):
  - `rest_on`: `{ kind: "rest_on", to?, anchor?, targetAnchor?, surface?, offset? }` — rests on `"ground"`, a target node (5-ray BVH surface cast by default or `"bounds"`), or the scene below (`to` omitted). Claims Y.
  - `attach`: `{ kind: "attach", to, from?, at?, offset?, alignNormals?, roll? }` — mates `from` anchor to `at` anchor, optionally aligning normals (with `roll` twist in degrees). Claims XYZ.
  - `align`: `{ kind: "align", to, axis, at?, targetAt?, offset? }` — aligns one or more axes (`"x"`, `"y"`, `"z"`) to a target node anchor/extent or numeric world coordinate. Claims listed axes.
  - `keep_inside`: `{ kind: "keep_inside", to, margin?, axes? }` — clamps bounds inside a container's interior; reports `CONFLICTING_CONSTRAINTS` if too large or if clamping conflicts with a locked equality axis.
  - `clear_of`: `{ kind: "clear_of", to, gap?, mode?, pushAxis? }` — separates bounds from one or more obstacle nodes (`"2d"` XZ or `"3d"` XYZ, up to 8 passes); reports `CONFLICTING_CONSTRAINTS` if no free axis can clear `gap`.
  - `offset` / `rotate`: `{ kind: "offset", by, space?, anchor? }` (`"world"`, `"local"`, `"anchor"`) and `{ kind: "rotate", by, space? }` (`"local"`, `"world"`, degrees) — applied after equality placement and before `keep_inside` / `clear_of`.
- **Diagnostics**: `node.lint_ignore` accepts a rule code or array of `{ code, peer? }` rules. Invalid refs, dependency loops, conflicting axis claims and bad parameters report `UNKNOWN_REF`, `CYCLIC_CONSTRAINT`, `CONFLICTING_CONSTRAINTS` and `INVALID_PARAM`.

## Visual prompting, Next-Best-View and look views

`scene_look` can frame recent edits or spatial defects on its own, hide occluded badges behind foreground parts, paint calibrated spatial overlays onto the PNG, and switch to geometry or ID diagnostic passes without changing `scene.camera` or `scene.revision`.

### Next-Best-View framing

Pass `camera: "auto"` or `camera: { "mode": "nbv", "focus": ["nodeA", "nodeB"] }` to `scene_look` to move the preview camera to an unobstructed viewpoint around the active edit or defect while leaving the authored scene camera untouched.

```json
{
  "sessionId": "<scene UUID>",
  "camera": { "mode": "nbv", "focus": ["prop", "sconce"] },
  "labels": true,
  "overlays": true
}
```

- **Focus order**: explicit `focus` node IDs (up to 16, validated against the scene) take priority. When omitted, the solver combines nodes added or changed by the last `scene_apply`, `mesh_edit` or `mesh_stack` (`lastApplyDiff`, cleared on `scene_restore` or branch switch) with nodes named in current linter findings (`PENETRATION`, `FLOATING`, `UNSTABLE_COM`, `CONFLICTING_CONSTRAINTS`). If neither is present, it falls back to all visible scene mesh nodes while excluding `'Automatic floor'` and oversized floor planes when subject meshes exist.
- **Room clamping and scoring**: the solver tests 24 deterministic viewpoints (8 azimuths across 3 elevations), clamps eye distance inside enclosing room shells (`floorPlan` or closed walls with a 0.25 m margin), and keeps the eye at least 0.12 m clear of solid geometry in local mesh space. Candidates are scored on unoccluded focus coverage (0.45), orthogonality to `PENETRATION` or `FLOATING` axes (0.30) so gaps stay broadside, and framing/horizon balance (0.25). If every candidate is blocked, it falls back cleanly to the scene camera with `reason: "fallback-no-valid-candidate"`.
- **Metadata and capabilities**: `scene_look` returns `nbv` (`camera`, `focusIds`, `axisVectors`, `candidatesEvaluated`, `validCandidates`, `score`, `reason`). Call `scene_capabilities` with `topic: "nbv"` for the live summary.

### Occlusion-tested labels and overlays

Passing `labels: true` draws part badges only on visible pixels of each part, and passing `overlays: true` (or a subset array) paints spatial guides onto the returned PNG without touching the WebGL canvas.

- **Occlusion-tested `labels`**: the preview reads back the `objectId` buffer (excluding `'Automatic floor'` and mapping imported asset parts back to `mesh-*` IDs) before drawing the main pass. Visible nodes place their badge at their visible pixel centroid or nearest visible pixel (`visible: true`, `visiblePixels`). Nodes completely hidden behind foreground parts are left off the PNG and report `visible: false`, `offscreen: false`, and `occluded_by` (up to 4 foreground node IDs sorted by covering pixels) in the JSON `labels` list. Offscreen nodes report `visible: false`, `offscreen: true`, and `occluded_by: []`.
- **Toggleable `overlays`**: accepts `true` (all four) or an array of `["grid", "axes", "penetration", "floating"]`:
  - `grid`: calibrated meter grid on the floor plane (1 m major and 0.5 m minor lines up to 16 m half-span, adaptive larger steps beyond) with border meter labels.
  - `axes`: 1 m RGB orientation triad (`+X`, `+Y`, `+Z`) at world `[0, 0, 0]`, or inset in the corner when the origin is off-screen.
  - `penetration`: dashed magenta overlap box, translucent pixel mask over overlapping `objectId` pixels, and `PENETRATION <depth>m (<node_id> / <peer_node_id>)` label for each `PENETRATION` finding.
  - `floating`: dashed amber vertical drop-line from the floating part's bottom center to its support height with a `<gap>m gap` pill for each `FLOATING` finding.
- **Metadata and capabilities**: `scene_capabilities` topic `overlays` lists the valid overlay names and label behavior. [Visual review](agent-review.md) supports the same `overlays` option and per-shot `shots[].nbv`.

### Extended `view` options

`scene_look` accepts `view` to inspect surface channels or geometry passes on the current frame (`beauty` is the default lit image).

| `view` | What it draws and reports |
| --- | --- |
| `beauty` | Default lit frame with reference images and exposure diagnostics |
| `albedo`, `normal`, `roughness`, `metallic`, `ao`, `lighting` | Individual material and lighting channels |
| `wireframe` | Polygon edges drawn lazily via the wireframe pass, returning `wireframe` edge and part counts |
| `depth` | Camera-distance depth pass with adaptive `depthRangeMetres` scaled to the scene world bounds |
| `objectId` | Flat 24-bit per-part ID colors, returning `objectNodes` (excluding `'Automatic floor'`) |

Non-beauty views skip `referenceImages` and omit exposure findings.

### MCP ablation flags and multi-provider benchmark

`crucible-mcp` exposes `--v2 on|off` and `--nbv on|off` (both `on` by default) alongside `--linter on|off` so controlled ablations can turn off individual features at startup (see [the MCP guide](mcp.md#launch-options)):

- `--v2 off`: restricts `scene_create` and `scene_apply` to `schemaVersion: 1`, rejects v2-only geometry types, inline `node.geo`, `place`, `anchors`, and `lint_ignore`, and removes `sceneV2` and `constraints` from `scene_capabilities`.
- `--nbv off`: disables Next-Best-View solving in `scene_look` (`camera: "auto"` or `{ mode: "nbv" }`) and `scene_review` (`shots[].nbv`), and removes `nbv` from `scene_capabilities`.

To measure model accuracy, physical plausibility, topology health, repair curves, and token cost across providers and ablations, run `bench/agent-modeling/provider-runner.mjs`:

```sh
node bench/agent-modeling/provider-runner.mjs --provider anthropic --linter on --v2 on --nbv on --suite v2 --runs 1
```

- **Providers and offline mocks**: `--provider` supports `anthropic`, `openai`, `gemini`, `openrouter`, `crucible`, and `mock` (with `--model <id>` and `--offline-mock <path>` for deterministic tool-loop tests with zero live API calls).
- **Suites and ablations**: `--suite v1|v2|all` selects the 33 v1 tasks, the v2 spatial tasks in `bench/agent-modeling/v2-tasks.mjs`, or both (`--tasks <csv>` filters by ID). `--linter`, `--v2`, and `--nbv` forward matching flags to `crucible-mcp`, and `bench/agent-modeling/run.mjs` and `bench/agent-modeling/bench.mjs` also accept `--v2 on|off` and `--nbv on|off`.
- **Scoring**: each attempt exports its final recipe and records task pass ratio, linter counts (`PENETRATION`, `FLOATING`, `UNSTABLE_COM`, compiler errors), mesh topology health, `fixRounds`, `nbvCalls`, `overlayCalls`, `viewPassesUsed`, `v2ConstraintCalls`, token usage, and wall time. Pass `--dry-run` to inspect resolved routes and MCP flags without running tasks.

## Transactions and ownership

`apply(operations, { expectedRevision })` requires the current revision and returns the new revision.
It rejects an empty command list.
Each successful application increments the revision once, including a command that retains existing values.
Stale revisions and invalid commands leave canonical state, published matrices, materials, and the revision unchanged.
Every command in a batch stages before any command publishes.
An edit that names no field to change (`set-camera` alone, `set-node` or `set-material` with only an `id`, `set-shadow` with `{}`) is refused with the fields the operation takes, so a dropped or misspelled field name does not pass as a success that spends a revision.

A batch of plain `set-node`, `set-material` and `set-camera` edits does not copy and check the whole recipe a second time, and part bounds are measured again only for parts whose matrix changed, so a pose edit at 961 parts takes about 9 ms instead of about 60 ms. Such a batch clones only the nodes it names, skips the validation compile of the scene graph when every geometry is already built (the compile that builds the graph runs once), and keeps the undo snapshot as a shared read-only recipe. A batch that only moves or shows nodes (`translation`, `rotation`, `scale`, `visible`) of a scene without relations, placed assets, armatures or motion also keeps the committed scene graph and moves the touched nodes in place instead of building the graph again, and nodes an earlier edit already checked are not checked again, so such an edit at 961 parts takes about 2 ms. A refused edit puts the graph back as it was. A scene with placed assets, armatures, relations or instances copies the whole recipe as before. The final recipe is still checked against `maxRecipeBytes`.

Commands run sequentially against a private candidate recipe.
Final resource references and hierarchy must be valid before publication.

| Operation | Fields |
| --- | --- |
| `set-node` | `id`, optional `translation`, `rotation`, `scale`, `pivot`, `parent`, `label`, `geometry`, `material` |
| `set-material` | `id`, optional `color`, `metallic`, `roughness`, `emission`, `emissiveColor`, `pattern`, `map` |
| `set-camera` | Optional `eye`, `target`, `up`, `fov`, `near`, `far`, `projection`, `orthoScale`, `focalLength`, `sensorWidth`, `shift`, `fStop`, `focusDistance` directly on the command; `focalLength` replaces `fov` and `fov` replaces `focalLength` |
| `add-geometry` | `geometry`, containing a complete geometry record |
| `remove-geometry` | `id` |
| `add-material` | `material`, containing a complete material record |
| `remove-material` | `id` |
| `add-node` | `node`, containing a complete node record |
| `remove-node` | `id`, optional boolean `recursive`, default `false` |
| `add-explosion` | `id`, `center`, `size`, optional `start`, `seed`, `fuel`, `debris`, `shake`, `ground`, `sparks`, `motionBlur` (see Explosions below) |

### Operators

One `operator` operation runs a named one-shot edit, so new ones arrive without a new operation or a larger tool schema. `{ "type": "operator", "name": "purge-unused" }` removes the materials and geometries that nothing names, and the answer lists them. `"preview": true` lists them and removes nothing.

Mesh modeling also exposes every engine-checked edit/stack option via `scene_capabilities` (`meshEdit.<op>` and `meshStack.<op>` `notes.engineFields` and `notes.optionNotes`), `lods: { levels: [0.5, 0.25] }` on `mesh` geometry (`meshLods`), `retopo` and wrap-as-retopo (`shrinkwrap` onto a target followed by `relax` or `retopo`, topic `meshRetopo`), batch topology ops (`flip_edge`, `extrude_verts`, `intersect`), pre-bake UV overlap checks (`mesh_inspect { uvOverlap: true }`), glTF `KHR_materials_variants` on export (`scene_export_glb` `variants` or `recipe.output.variants`), and the one-call `bake-sculpt-to-low` operator (`{ "type": "operator", "name": "bake-sculpt-to-low", "node": ... }`, wrapping `bakeSculptToLowMesh`).

Anything a node, an instance, a material graph, a modifier, a constraint, a motion track or an asset override names by ID is kept, and so is an entry whose ID merely appears as a string anywhere else in the recipe. An entry only another unused entry names goes with it. The environment is not an entry and stays. An operator applies fully or the whole batch is refused, and the batch is one undo step. A wrong name or field is refused with the list of operators or fields. `scene_capabilities` topic `operators` gives each operator's fields and what it does.

#### Draw a part as wire or bounds, and keep it from being picked

`{ "type": "operator", "name": "set-display", "parts": ["reference-car"], "display": "bounds" }` draws a reference object or a collision proxy as the twelve edges of its box, so it stops hiding the model; `"display": "wire"` draws its polygon edges. `{ ..., "parts": ["ground"], "selectable": false }` makes viewport clicks, box select and select all pass the part by, so a click lands on what is behind it. `"render": false` leaves the part out of every final picture. The three fields are separate:

- `display` (`solid` is the default) changes only how a viewport or a preview draws the part. A final render ignores `wire` and `bounds` and draws the part solid.
- `render` (`true` is the default, toggled in Object properties, the Scene list render column or a collection's render flag) leaves a part out of the Studio Rendered viewport, Studio shots, render jobs (the lit image, each pass and the path tracer), and exports (GLB, OBJ, STL, PLY, 3MF and web packs), together with its shadow and reflections. Exporting a scene where every part has `render: false` (directly or through an unrendered collection) throws a clear `RangeError` naming the fix. A render job builds the scene as if the part were deleted, so the floor, the automatic framing, the shadow fit and the reflection probes ignore it too, and the picture is byte for byte the one of the scene without it. The object ID pass numbers the parts that remain, as that scene does (a preview numbers all of them). The flag covers the node itself: its children, a point or spot light parented to it, and its motion tracks keep working. A job refuses up front, naming the node or unrendered collection, when something else needs the part's mesh: a relation that points at it or sits on it, a physics body, a particle or hair emitter or surface, or an area light on its face. Remove that reference, hide the node or collection with `visible: false`, or set `render` back to `true`. Interactive viewport modes (`solid`, `material`, `wire`, `bounds`) and the previews of `scene_look` and `scene_review` still draw it.
- `selectable` (`true` is the default) refuses picks, not edits. A part that is not selectable is still chosen from the Scene list and by an agent that names it.
- A lock refuses edits, not picks. A locked part can be picked; a part that is not selectable can be edited. The two do not imply each other.

The fields sit in the node's `properties` (`display`, `selectable`, `render`), and a default is stored as no key, so a recipe that never sets them keeps its bytes. They save, load and undo with the recipe. The operator takes 1 to 64 parts, refuses an unknown part, a bad value or a call with no field, applies fully or not at all, and is one undo step. A locked part refuses the change from an agent, as it refuses `visible`; a person can still set it with `setPartsDisplay(scene, { parts, display, selectable, render })` from `src/part-display.js`. `display` and `selectable` cover the node itself, not its children.

#### Align and distribute

`{ "type": "operator", "name": "align", "nodes": ["post-1", "post-2", "post-3"], "axis": "x", "mode": "min" }` lines the parts up so the lowest world x of each one's bounds lands on the same value, however each part is turned or sized. `{ "type": "operator", "name": "distribute", "nodes": ["post-1", "post-2", "post-3", "post-4"], "axis": "x", "mode": "gaps" }` spaces them so the empty space between neighbouring bounds is equal. The answer lists each moved node with its new world position (the first 8, then a count).

- `align` takes `nodes` (2 to 64 IDs), `axis` (`x`, `y`, `z` or a list such as `["x", "z"]`), `mode` (`min`, `center` or `max` of each part's world bounds) and an optional `to`: `selection` (the default, the bounds of all listed parts together), `first` or `last` (that listed part), the ID of any node with bounds (it does not move unless it is listed) or a number in world units. A node ID named `first`, `last` or `selection` cannot be a target.
- `distribute` takes `nodes` (3 to 64), `axis`, `mode` (`gaps`: equal empty space; `centers`: equal pitch between centres) and an optional `spacing` (0 or more, world units). Parts are ordered along the axis by the centre of their bounds, ties by their order in `nodes`. Without `spacing` the two outermost stay and the rest fit between them; with `spacing` the first stays and each next part follows at that gap (or pitch). Parts that are wider together than the span between the outermost are refused: pass `spacing` or move the outermost apart.

Only a part's translation changes, along the world axes you name, so its children move with it and keep their own transforms; a part under a scaled or turned parent still lands where asked. A part listed together with one of its own ancestors is refused by name, because it already moves with that ancestor: list one of them. Also refused, by name and with the fix: an ID that does not exist, an ID listed twice, a group or other node with no bounds of its own, a node a motion track, driver or constraint moves, and a node that has or sits under a relation. Every refusal leaves the scene unchanged, the call is one undo step, and the same input gives the same result. A part already in line (within a millionth of a unit) is not touched.

#### Take back one operation of a batch

`{ "type": "operator", "name": "revert-operation", "revision": 3, "index": 1 }` takes operation 1 of the batch that made revision 3 back and keeps every other operation, so a person who likes four of five operations does not have to undo the whole revision. The answer names the reverted operation and how many later operations were replayed on top. The result is one new revision, so it can be undone like any edit, and reverting then restoring the earlier revision returns identical bytes.

- `index` is the 0-based position of the operation in its batch. `revision` is the revision that batch produced and defaults to the latest.
- The scene keeps the operations of the last 4 batches, so `revision` must be one of them; the error lists the kept ones. A revision made by a restore or an undo holds no batch and cannot be split.
- The scene is rebuilt from the recipe before that batch, the batch is applied without the named operation, and every later batch is applied in order. If a later operation no longer applies because it needed the reverted one, the whole call is refused and names that operation and the revision to revert or undo first.
- Later steps are run again, and they may land differently without failing: if you moved a part and a later `align` lined three parts up with it, reverting the move runs the `align` again against the part's old place and the other two parts move. The answer lists the replayed operations (revision, position and type or operator name, up to 8, then a count) and `alsoChanged`, the IDs of nodes that differ from the scene before the revert apart from the ones the reverted operation itself changed (up to 8, then a count). Check `alsoChanged` before you keep the result; undo restores everything.
- A batch that holds a `revert-operation` cannot be replayed from the kept history, so reverting a revision from that point on is refused: restore the revision before it, or revert the newer batch first.
- Send it alone in its batch. It runs with the caller's actor, so an agent cannot use it to change a locked part (see Lock parts); a person can.

#### Split, share and bake object data

One call splits or shares the geometry and material between parts, or bakes a part's relations into its own transform. Each is an `operator` operation; the answer lists what changed.

- `make-single-user` takes `nodes` (1 to 64 IDs) and `what` (`geometry`, `material` or `both`, the default). A listed node whose geometry or material another node also uses gets its own copy, so editing one part no longer changes the others. Materials named in a mesh `slots` list count: the geometry is copied too, with the slot list pointing at the copied materials. Entries one node uses alone are left alone, so a second call changes nothing. Listed nodes are handled in order and a node that is the last user keeps the original, so no entry is orphaned. Animation follows the copies: every motion track and driver on the copied entry's own properties is duplicated for the copy, so each part moves exactly as before, and the answer says how many were copied. What other entries merely use from the original (a boolean cutter, a skin) keeps pointing at the original, and an entry named in any other section the operator cannot duplicate is refused with that section's name. The copy is named `<old id>-<node id>`; when that is taken or longer than 48 characters it is `<old id>-2`, `<old id>-3` and so on, the first free one; the ID is checked against every kind of record.
- `link-data` takes `from` (a node ID), `to` (1 to 64 node IDs) and `what` (as above). Each `to` node then names the geometry and/or material of `from`. Both sides must be mesh nodes, `from` may not be in `to`, and `from` must have what you ask for; each refusal names the node. A target whose old entry is named by a track, driver or another section is refused, because it would lose that. Entries nothing uses afterwards stay in the recipe, so run `purge-unused` to remove them.
- `apply-transform-visual` takes `nodes` (1 to 64 IDs). Relations place a part against another part's bounds when the scene is built; this writes the resulting translation and rotation into the node and removes its relations, so it stays where it is drawn. The parent is kept, as relations and `align` do, and a node with no relations is left as it is. A node a motion constraint fixes is refused, because constraints are solved only while playing.
- `bake-sim-keys` takes `node` (required ID of a `cloth.sheets` sheet or an emitter in `particles.systems`) and optional `start`, `end`, `framesPerSecond` (default 30), `tolerance` (default 0) and `angleTolerance`. On a cloth sheet it unshares/converts primitive geometry (`plane`, `grid`, etc.) into a `mesh` holding `bakedMorphs`, appends `LINEAR` `morph` `weight` tracks (plus a `STEP` rest-to-start track when `start > 0`) and removes that sheet. On an emitter particle system it checks upfront that `particles * 4 <= remainingTracks` (up to 128 total tracks), samples each parent and child (including `children`, `influence`, `instances` and `billboard` orientation), emits `<node>-p<i>` nodes with `translation`, `rotation`, `scale` (clamped at `1e-4`) and `STEP` `visible` tracks, and removes the live emitter system.

All three apply fully or the whole batch is refused with the recipe unchanged, and the batch is one undo step. Per-axis transform locks are not part of this.

#### Save a part with a stable id and insert it into another scene

A good part (a wheel, a chair) can be kept as one JSON object and put into any other scene. `{ "type": "operator", "name": "extract-part", "node": "wheel" }` returns the part at the end of the answer line (`part=<json>`). The scene content stays byte for byte the same, but the call still counts as one revision, like any other call of `scene_apply`. `{ "type": "operator", "name": "insert-part", "part": { ... }, "at": [2, 0, 0], "idPrefix": "left-" }` adds it as new nodes. Extract from scene A, insert into an empty scene B, extract again: the same id.

- A part holds the node and everything under it, with transforms relative to its root (the root sits at `[0, 0, 0]`, keeps its own rotation and scale, and loses its parent), and exactly the geometries and materials those nodes name, including a geometry another geometry names (a cutter) and the materials in a `slots` list. Nothing else of the scene comes along. The `id` is `part-` and 16 hex digits of the SHA-256 of the part's JSON with keys in sorted order, so the same part gets the same id on any machine; it ignores the `name` and the `size`. The id is made from a rounded copy: every number to 9 significant digits (a value under 1e-12 counts as 0) and every rotation scaled to unit length, so `[0, 0.5, 0, 0.9]` and `[0, 1, 0, 1.8]` share an id, and the last-digit drift of the scene's own rotation handling does not change it. Two parts that differ by less than that precision share an id; the part itself keeps its exact numbers. Extract, insert into an empty scene and extract again gives the same id for a second generation too, as long as no id is renamed (a prefix changes the node ids, which are part of the content). A part also has `name`, `version` (1), `size` (null in the operator answer; library callers pass `sourceGeometry` to `extractPart` to measure it), `counts` and the lists `nodes`, `geometries` and `materials`.
- extract-part takes `node` and an optional `partName`; the field is not `name`, because `name` already says which operator runs. A part over 32768 bytes of JSON is refused with that cap; the answer names the size, and `extractPart` from `src/part-library.js` in code has no cap. Limits of 256 operations in one call still apply, so a very long text or many nodes reach the cap through `scene_apply` too.
- A lock is not kept: `properties.locked` and `properties.lockedAxes` are left out, because a lock belongs to the scene where a person set it. Other custom properties stay.
- Refused, with the fix in the message: a node of the part that names a node outside it (a relation, for example); a skin or armature (the rig is generated outside the part); a motion track, physics body, particle system or any other scene section that names a node, geometry or material of the part (the part would silently lose that behaviour; remove it or keep the part in its scene); any URL in the part; a node that is a member of a collection (remove it from the collection first); an id of a node, geometry or material that is blank, over 128 characters, holds a control character, `/` or `\`, or is `.` or `..`; and a node label over 256 characters. Collections, camera, environment and effects belong to the scene and are left behind.
- What travels: a geometry edit that names another geometry (a boolean cutter such as `{ "geometry": "tool" }`) takes that geometry along; a relation between two nodes of the part is renamed with them; a node with `instances` travels as the nodes the scene placed, and the part builds the same meshes. A material's image or texture map travels as its catalog image id, so the scene that receives the part needs that image. Particles and hair are scene sections: a part whose node a particle system names is refused by name.
- insert-part takes `part`, the object from extract-part, `at` (the root's translation, default `[0, 0, 0]`) and `idPrefix` (up to 24 letters, digits, dots, dashes or underscores). Every id becomes `<idPrefix><id>`, or `<id>-2`, `-3` when any record of any kind already uses it; the first free one is taken. A geometry or material whose content equals one already in the scene is reused, not copied. A changed part is refused (its id no longer matches its content), and so is a part with a node whose parent is not in the part. Insertion only adds nodes at the top level of the scene, so it cannot touch a locked part or put anything under one; one undo step takes it back.

### Apply transforms, move the origin and set dimensions

`{ "type": "apply-transform", "node": "plank", "parts": ["scale"] }` folds the node's location, rotation and scale (all three when `parts` is left out) into its geometry: the node then reads 0, no turn and 1, and every vertex stays where it was in the world. The change is written into the node's mesh edit log (`transform_selection` and `translate`), so a basic shape becomes a mesh under its own ID and a geometry other nodes use is copied for this node only. `{ "type": "set-origin", "node": "plank", "to": "bottom" }` moves the point the node turns and scales about, in the object's own space: `geometry` is the middle of the bounds, `bottom` the middle of the lowest face, `point` takes `point: [x, y, z]`. The geometry shifts the other way and the node moves with it, so nothing moves; children keep their world position.

Both refuse, with the fix in the message, a node with children (apply only), a mesh with a modifier stack, text and other geometries that are not a mesh or basic shape, an imported or placed node, a node a motion track moves, a rotation-only apply on an unevenly scaled node (it would shear), and a mesh whose edit log already holds 64 entries. A scale factor of `transform_selection` may now be negative: it mirrors the selection and turns its faces back outward (not together with a falloff).

A part comes out exactly the size you ask for, in metres or in `cm`, `mm`, `ft` or `in`, without working out a scale by hand. `{ "type": "set-dimensions", "node": "plank", "size": [120, 80, 40], "unit": "mm" }` {since 0.28.0} makes the part measure exactly that size: width along its own x, height along y, depth along z, with its own rotation and every parent's scale counted, the same size `scene_inspect` `measure: { "kind": "size" }` reports. It solves the node's `scale`, so the part grows or shrinks about its own origin, its children scale with it, and the geometry stays as it is. Lengths are metres unless `unit` is `m`, `cm`, `mm`, `ft` or `in`. Give `width`, `height` or `depth` alone to size one axis; the others keep their size, or follow by the same factor with `keepProportions: true` (exactly one axis). The report line says the size it set. It is refused, with the field named, for a length that is zero, negative or not a number, an unknown unit, an axis that measures 0, a group (it has no size of its own), a node a motion track drives, a node that has or sits under a relation (remove it with `set-node` `relations: []`, size the part, then add it back, because a relation moves the part after the size is measured) and an imported or placed node, which has no recipe geometry to size; procedural scenes come first.

### Explosions

`add-explosion` writes a layered blast into ordinary recipe sections in one call, so an agent does not hand-build six systems (#1050).
`{ "type": "add-explosion", "id": "blast", "center": [0, 0, 0], "size": 6, "start": 0.5, "seed": 7, "fuel": "oily", "debris": { "node": "crate" }, "shake": 0.4 }`

| Field | Default | Meaning |
| --- | --- | --- |
| `id` | required | Letters, digits, `-` and `_`, up to 64. Every part of the blast gets an ID that starts with `id-` |
| `center`, `size` | required | Charge position and fireball diameter in metres, 0.5 to 100 |
| `start` | `0` | Scene time of the blast in seconds, 0 to 3600 |
| `seed` | `1` | The same seed writes the same recipe byte for byte |
| `fuel` | `dry` | `oily` bakes more dark smoke, thickens the volume and adds more sparks |
| `ground` | `center` y | Height of the ground for the dust, rubble landing and the scorch |
| `shake` | `0.4` | Camera shake 0 to 1 over about 1 s; skipped when the camera already has an eye track, refused when you ask for it |
| `sparks` | `"streaks"` | `"streaks"`: 700 spark streaks (900 for `oily`), the `sparks` particle system of the approved preview. `"specks"`: the plain glowing specks of the first release. `"none"`: no sparks and no `id-sparks` node or `id-spark-glow` material. An object `{ count, speed, lifetime }` means streaks with overrides (`count` 1 to 2000, `speed` and `lifetime` a number or `[min, max]`; 0 to 100 m/s and 0.05 to 5 s). `true` and `false` are aliases of `"streaks"` and `"specks"` |
| `motionBlur` | `true` | The fireball blurs along its simulated velocity under the scene's motion blur shutter: `effects.motionBlur.shutter` if the scene has one, else 0.0417 s (one frame at 24 frames a second), which is written into the recipe. `false` bakes no velocity and leaves `effects` alone |
| `debris` | none | `{ node }`: a convex mesh node broken into 12 loose pieces thrown outward by impulse events at `start`. Needs a `physics` section with a fixed floor body first; its `duration` grows to cover `start + 3` |

What it writes (read it back with `scene_export_recipe`, then tweak any part):

- `effects.flash` and an `effects.distortion` ring at the centre, which fade by their own decay and falloff on the scene clock.
- One gas-sim grid volume in `environment.localVolumes` for the fireball and the smoke: a baked simulation of a ground blast (`src/gas-sim.js` with `detail: 0.75` smoke upres in `src/explosion-grids.js`), lit by the physical blackbody of each voxel's flame, remapped to 1300 to 1900 K (cooler than the reference 1500 to 3000 K, which reads closer to the reference orange) (`flameTemperature`, `blackbodyIntensity`), so the smoke edge glows orange, with `castShadow` on so the smoke shades the floor and `lightsScene` on so the fire lights the set. It is the look of the gas-sim preview (#1735). `size` scales it: the box is 3.2 times `size` on a side, the density and emission shrink with the box so the blast keeps its optical depth, and it plays at 24 frames a second divided by the square root of `size / 2.5`, so a bigger fire rises slower. The grid is 32 cubed and 72 frames (3 s of simulation at the reference size), held on its last frame, baked once per fuel and seed in about 4 s. `oily` bakes more and darker smoke and thickens the volume.
- The grid files are named `explosion-<fuel>-<seed>-velocity_0000.67vg` to `_0071`, plus `explosion-empty-velocity.67vg` for the wait. With `motionBlur: false` the files carry no velocity and the names drop `-velocity` (`explosion-<fuel>-<seed>_0000.67vg`, `explosion-empty.67vg`); a velocity bake is twice the bytes (about 28 MB for the 72 frames) and bakes in about the same time. The empty file is for the wait before `start` (one empty frame per frame of playback, so `start` is at most about 18 s at size 2.5 and the error says the limit for the size you pass). No such files exist on disk: the MCP server bakes them from the name (about 4 s the first time for a fuel and seed, cached after) and sends them to the preview page with `scene_apply`, so the page spends no time on the bake, and so `scene_export_recipe`, `scene_create` and the render jobs work with the recipe as it is.
- `effects.bloom` is left as the scene has it (the default is strength 0.12), so the fireball is not glowier than the volume itself; raise it for a hazier look. The volume's own light replaces the old point light and its track.
- `effects.flash` and an `effects.distortion` ring at the centre, which fade by their own decay and falloff on the scene clock.
- Particle systems `id-sparks`, `id-dust` and `id-rubble`, delayed to `start` (the `delay` field of a particle system). The sparks are a `type: "sparks"` system (see `docs/physics.md`) with an unlit white `id-spark-glow` material, thrown from a small ball 0.2 `size` above the ground; their speed and size scale with the square root of `size / 2.5`, and their shutter stays the spark default (half a frame), as in the approved preview. Both options are on by default because Glaze at the early, peak and late frames of that preview matches its mean luminance within 3 percent, while a blast with both off is much dimmer.
- A dark `id-scorch` disc decal that appears at `start`, and a camera eye shake track.
- The motion duration becomes at least `start` plus the playing time of the blast plus 1 s.

It needs a scene with no grid volume yet (a scene draws one), a free local volume, 3 of the 4 particle systems, and a free flash and distortion slot, and fails naming the field otherwise.
Close up, the 32 cubed grid alone is a soft blob (a cell is 0.4 m at size 4), so the volume adds three octaves of noise, 80 noise cells across the box, in the rasterizer only (#2289; `noiseAmount`, `noiseScale` and `noiseOctaves` of the exported volume, which a trace ignores).

Gaps: the grid is 32 cubed, so the detail is coarser than the 64 cubed preview and the smoke holds its last frame after the simulation ends; the dust is an unlit warm-brown haze of about 600 large overlapping round puffs lifted slightly off the floor, each faded toward its silhouette by the material's `softEdge`, so it reads as a low cloud with no outlines; it is not a flat ring; there is no crater.

Timing: `node scripts/measure-explosion-render-time.mjs --runs 3` builds a blast over a floor disc through the MCP runtime, submits an 8 s 1080p video job and prints, per run, the seconds from `scene_create` to the encoded MP4 split into `scene_apply` (the grid bake and the first draw), drawing, frame capture and encoding. Each run starts a fresh server; with the default bake cache (#1876) only the first run on a machine bakes, and `--bake-cache off` forces a cold bake every run (or pass an absolute folder for a clean cache). Run it through `gpu-lock.sh`; it stops a run that passes `--max-seconds` (180).

Reparenting changes hierarchy while preserving each node's local transform.
Commands can add or remove nodes and resources.
Adding a duplicate ID or removing a missing ID fails.
Resource removal can precede rebinding or dependent node removal in the same batch.
The final recipe must contain every resource and parent referenced by surviving nodes.
Mesh nodes require both geometry and material IDs in the final recipe. A node in `scene_create` that names a geometry and leaves out the material gets the material `default` (grey, every field at its default), which is added to `materials` when missing, so the exported recipe names it. `geometries` and `materials` may be left out of a recipe and read as empty; `nodes` is required. A node that names a material without a geometry is rejected: name a geometry or drop the material.

Nonrecursive removal rejects a node that has children at that command's position in the batch.
Child removal or reparenting must precede nonrecursive parent removal.
Recursive removal explicitly removes that node and its entire current subtree.
Node removal leaves geometry and materials intact until explicit resource removal.
Changing a geometry definition or material tag requires removing and adding its resource record.
Direct `set-material` commands still reject tag changes.

The session copies input recipes and commands.
`exportRecipe()` and `camera` return detached JSON snapshots.
Published material objects are frozen and expose immutable arrays through retained getters.
Material reads do not allocate arrays or scan resource collections.

Surviving nodes retain their part and matrix identities when geometry and material bindings retain their resource identities.
Rebinding replaces the part and its matrix.
Removing and adding the same node ID also replaces its part.

Geometry identity survives when its ID and complete definition match an active or checkpoint resource.
Object key order does not affect that comparison.
Omitted parameters and explicit defaults remain distinct definitions.
A changed definition creates new immutable geometry and replaces parts bound to that resource.
Multiple nodes referencing the same resource ID share its geometry.

`parts` returns a frozen current list.
The list retains its identity while its ordered part identities remain unchanged.
Transform, material value, camera, and group-only edits can retain the list.
Removed parts leave the current list and are no longer renderer update targets.
Removed material handles remain readable with their last committed snapshot.

`parts` is a privileged renderer adapter surface.
Its geometry typed arrays follow the engine's immutable geometry contract and must never change or detach.
The session does not duplicate geometry buffers or regenerate unchanged geometry during transactions.
Writes to retained matrices cannot poison the private recipe or inspection transforms.

A successful transaction overwrites those matrices from canonical state.
Detached matrices reject publication before canonical state changes.
An agent adapter must expose JSON commands and snapshots rather than renderer typed arrays.

`topologyRevision` starts at zero and increments only when ordered part identities or membership change.
Restore follows the same rule.
Failed transactions leave both revisions unchanged.
Unused resource or group-only edits do not increment `topologyRevision`.
Renderer adapters can compare it to choose topology replacement or retained instance updates.
The session does not replace renderer GPU resources itself.

`checkpoint()` returns an opaque, frozen handle that belongs to its session.
Checkpoint snapshots are private and cannot change through the handle.
Checkpoints retain recipe snapshots and references to their geometry, material handles, and parts.
Restore reuses those resources without regenerating geometry.
Unchanged active parts take priority when their bindings still match.
Otherwise, restore can recover the checkpoint's original part and matrix identities.

`restore(handle, { expectedRevision })` applies the same atomic validation and increments the revision.
Released and foreign handles fail.
`restoreRecipe(recipe, { expectedRevision })` replaces the whole recipe in one transaction with the same validation, and needs no checkpoint.
Geometry, material handles and parts that both recipes hold stay the same objects, so a recipe one object away costs about as much as that edit.
Studio undo and redo use it for a step no list of operations expresses.
`releaseCheckpoint(handle)` frees its slot and does not change the scene revision.
Released geometry references leave session ownership unless the active scene or another checkpoint still needs them.
There is no separate unbounded geometry history cache.

## Lock parts

A person can lock parts of a scene. A call from an agent then cannot edit, move, re-parent, rename, re-material or delete a locked part, and it cannot set or clear a lock. The call fails whole with a message that names the part and says what to do instead, and the scene stays as it was.

```js
// A person's code: no `actor`, so nothing is restricted.
scene.apply([{ type: 'set-node', id: 'door', properties: { locked: true } }], { expectedRevision: scene.revision });
// Clear it by setting properties without `locked`.
```

In this repository, `setPartsLocked(scene, ['door'], true | false)` in `src/agent-locks.js` does the same for a list of nodes and keeps each node's other properties; Studio uses it.

The lock is `properties.locked: true` on a node of the recipe, so it is saved with the scene. It covers the node and all of its children. `scene_inspect` lists `locked: true` on each covered node, and `lockedBy` on a child, so an agent can plan around it. Nodes that nothing locks answer exactly as before.

What a lock holds:

- The node record: transform, parent, label, material, flags and every other field.
- Everything the node depends on: its geometry, the geometries that geometry cuts with, its materials (including the ones in its slots), and the armature it is skinned to together with the armature's root and bone nodes, followed all the way down. An entry that a locked node shares with an unlocked one counts as the locked node's, so editing it is refused and the message names the locked node and the shared entry. Free text such as a label or a name never counts as a reference.
- Motion tracks, physics bodies, constraints and light parents that name the node.
- Its place in the tree. Adding a node under a locked group, or moving one under it, is refused because it changes the locked part. Nodes anywhere else can still be added.
- Where it is and whether it shows. A locked part does not move or deform, so an agent call cannot pose anything it depends on: its parents, the nodes its own relations, constraints or drivers read, the armature root and the bones of its armature, and the parents of all of those. For each of those nodes the call may not change its translation, rotation, scale, pivot, parent, visibility or relations, delete it, or add or change a motion track, driver or constraint that writes to it. The message names the node, the locked part and how it depends on it (its parent, its armature, which it follows), and says to ask the person to unlock the part or to work on parts outside that group. The node's material, its name and an unlocked sibling added under it stay allowed, and an armature that no locked part uses can still be posed.

A locked or pose-protected node's translation, rotation and scale never change by even one byte in an agent call: a difference below about a millionth (solver rounding of a relation, for instance) is written back to the old value, and a larger one is refused.

What stays possible: a node outside the lock that follows a locked one, by a relation or a constraint whose target is the locked node, because it reads the locked part and does not change it. `scene_create` opens a separate scene and never touches the locked recipe; `scene_dispose` or the scene cap can close a scene, but they never change what a locked recipe holds.

Who is a person and who is an agent: the MCP tools (`scene_apply`, `mesh_edit`, `scene_restore`, branches) mark every scene edit they make with `actor: 'agent'`. A call from library or Studio code leaves the marker out and is not restricted, which is how a person sets and clears a lock. `scene.apply(operations, { expectedRevision, actor: 'agent' })` shows the same rule from the library. The check runs on the recipe the call would publish, so `purge-unused`, mesh edits, imports into a recipe and restores to a revision from before the lock all meet it with no per-operation list.

### Lock single axes

A person can also lock single axes of one node, so a part slides along one axis only or never turns, whoever edits it: the agent, an operator such as `align` or `distribute`, `apply-transform-visual`, or a relation. The setting is `properties.lockedAxes` on the node:

```js
// A person's code: a door that moves only along y and never rotates or scales.
scene.apply([{ type: 'set-node', id: 'door', properties: { lockedAxes: { translation: 'xz', rotation: 'xyz' } } }], { expectedRevision: scene.revision });
```

- `translation`, `rotation` and `scale` each take a string of the letters `x`, `y`, `z` in that order with no repeats, such as `"xz"`. A missing key or `""` leaves that channel free. Any other key or value is refused with the shape to pass.
- For translation and scale, a locked axis is that component of the node's local value. For rotation, a locked axis is the XYZ Euler component of the node's rotation (the angles of the quaternion in the order X, then Y, then Z), so locking `x` holds the X angle and a turn that changes only Y or Z passes. Near a quarter turn about Y, the X and Z angles are not separate, so a turn there can be refused on a locked X or Z.
- An agent call that would change a locked component fails whole. The message names the node, the channel and the axis, and says that a person can change `lockedAxes`. A difference below about a millionth (solver rounding) is written back to the old value, as for a locked part, so it never adds up across calls.
- The lock is on the node's local values. A parent that moves, or an agent reparenting the node, can still carry the part in world space. Lock the whole part (`locked: true`) to pin it in the world.
- Animation on a locked channel is refused: an agent call cannot add, change or remove a motion track, driver or constraint that writes a channel with any locked axis, even along a free axis of that channel. Animate another channel of the node instead. A track a person made stays, and a person can add one. Constraint types that are not tied to one channel count for all of them.
- An agent call cannot remove a node that has a locked axis, because removing it changes every locked component.
- An agent call cannot set, change or clear `lockedAxes`, like `locked`.
- A whole lock (`locked: true`) wins: it is checked first and holds every field of the part, whatever `lockedAxes` says.
- A person's call (no `actor`) is not restricted by `lockedAxes` in this version; the Studio gizmo does not stop at a locked axis yet.

Limits:

- A new scene made with `scene_create` from a recipe without the lock is a new scene; the lock belongs to the scene a person locked.
- Imported asset scenes cannot hold a lock: their recipe takes only transforms on the root and its overrides, so there is no `properties.locked` to set there.

## Budgets and inspection

The optional second constructor argument overrides the following positive integer limits.
`scene.limits` reports the resolved, frozen values.

| Limit | Default |
| --- | --- |
| `maxNodes` | `4096`, also the hard maximum |
| `maxDepth` | `256`, counting a root as depth one |
| `maxGeometries` | `256` |
| `maxMaterials` | `256` |
| `maxVertices` | `250000`, across unique active, checkpoint, and staged geometry allocations |
| `maxGeometryBytes` | `33554432` |
| `maxOperations` | `256`, per application |
| `maxCheckpoints` | `16` |
| `maxRecipeBytes` | `1048576`, also used for each command batch |

Preflight accounts for peak geometry ownership before generating any new resource.
It counts each unique active or checkpoint allocation once, using actual vertices and typed array bytes.
New resources contribute their conservative vertex and byte bounds.
Its byte bound uses 56 bytes per vertex for eight floats and at most six Uint32 indices.
Actual generated geometry bytes must also fit the budget.

Atomic replacement retains the old active geometry until the candidate commits, so both allocations count during preflight.
A single replacement can fail even when the final geometry fits alone.
Checkpoint sharing does not duplicate geometry bytes.
Unused active resources still count until explicitly removed.
Releasing checkpoints can free ownership for later additions.

Byte counts include position, normal, UV, and index typed arrays across unique owned geometry allocations.
They exclude JavaScript objects, temporary generator allocations, transaction matrices, checkpoint recipes, and renderer GPU memory.
External renderer adapters can retain removed arrays beyond the session's ownership accounting.
The JSON budget uses conservative UTF-8 traversal accounting and also checks serialized JSON size.
Normalization can increase serialized size, so normalized recipes also pass the JSON budget.
Each checkpoint stores at most one normalized recipe within that limit.

`inspect({ ids, limit, includeBounds })` returns JSON with both revisions, global counts, and selected node records.
Its default limit is 64, capped by `maxNodes`.
Requested IDs must exist.

`truncated` reports whether the result omitted selected nodes.
Global counts include nodes, render parts, unique geometries, materials, and unique geometry vertices.
`geometryBytes` reports actual unique typed array bytes.
`estimatedGeometryBytes` reports the conservative preflight bound.

Those fields describe active resources, including unused resources.
`residentGeometryBytes` and `residentGeometryVertices` include unique active and checkpoint allocations.
The scene's own `inspect` does not report GPU timing or renderer allocation; the MCP tool adds them on request, below.

### Cost profile

`scene_inspect` with `profile: true` adds `profile`, what the scene costs to draw as it stands:

```json
{ "profile": { "frames": 30, "millisecondsPerFrame": 4.1, "millisecondsMinimum": 3.8, "millisecondsMaximum": 6.2,
  "drawCalls": 41, "triangles": 182340, "textureBytes": 12582912, "splatBytes": 0, "width": 768, "height": 512,
  "heaviestNodes": [{ "id": "hull", "triangles": 90112, "parts": 1 }] } }
```

- It draws `profileFrames` frames (1 to 120, default 30, the same size as the preview) after one unmeasured frame. `millisecondsPerFrame` is the median; each frame includes the wait for the GPU. Other work on the machine moves it, so read it as a range.
- `drawCalls` and `triangles` are per frame and count every pass the frame draws, shadows and post effects included, the way `bench/runtime` counts them.
- `textureBytes` is the texture memory the renderer holds (material maps, skin and morph data, the sky map and splat layers); `splatBytes` is the splat share of it.
- `heaviestNodes` are the five nodes with the most triangles; parts that share a node add up.
- It needs the GPU preview, takes a GPU slot like `scene_look`, and without `profile` the answer is exactly what it was.

With `includeBounds: true`, each mesh record includes `{ min, max }` from every transformed geometry vertex.
Group bounds are `null`.
Bounds use published canonical world matrices, not externally modified renderer matrices.
They describe the authored mesh surface without shader effects or displacement.

## Design choice

| Design | Benefit | Cost |
| --- | --- | --- |
| Evaluate arbitrary JavaScript scene functions | Full access to existing engine functions | Execution authority, mutable ownership, and replay depend on external isolation |
| Validate JSON recipes and typed commands | Bounded inputs, private ownership, atomic batches, and reproducible snapshots | A deliberately limited geometry and editing vocabulary |

The addon uses validated JSON because ownership and atomic editing form its public contract.
The separate [source MCP adapter](mcp.md) translates tool calls into this API without placing transport logic inside the scene session.
This version does not claim Blender feature parity.

| Geometry ownership design | Benefit | Cost |
| --- | --- | --- |
| Regenerate the full scene after every command | Simple replacement ownership | Repeated geometry allocation and lost renderer identities |
| Retain immutable resource records in active state and bounded checkpoints | Shared geometry, replay, stable parts, and peak allocation preflight | Explicit staging and checkpoint ownership accounting |

The addon retains immutable resource records because topology editing must preserve unaffected geometry and renderer handles.
