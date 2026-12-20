# Agent motion

Release `0.7.0` adds procedural motion to agent recipes, preview seeks and snapshot render jobs.
The `agent-scene` addon and packaged MCP server share this contract.
The installed package version determines availability.

## Check the keyframe budget

1. Call `scene_create` with the recipe and `estimateOnly: true` before creating a session.
2. Check `exceeded`, `keyframeBudget.complete`, `remaining`, `firstOverflow` and `duplicate`.
3. Fix any duplicate time at the reported path. Keep one final sample and preserve impact times.
4. After editing tracks, measure the anchors on every output frame with [contact checks](https://crucible.codepawl.com/agent-scene.md#check-contact-during-motion).

With 1,818 keys in ten tracks, the default budget leaves 230 keys.
A final track with 249 keys produces this `firstOverflow` record.

```json
{ "path": "motion.tracks[10].keyframes", "count": 249, "available": 230, "excess": 19 }
```

The estimate counts IK targets, poles, weights and generated facial tracks.
For facial animation with placed assets, `complete: false` marks a partial count until the renderer reads the morph names.
The estimate checks budgets and repeated times. Creation still validates targets, values and constraints.
Neither step removes samples.

## Scene and MCP usage

```js
import { createAgentScene } from 'crucible/addons/agent-scene';

const scene = createAgentScene(recipe);
scene.apply([{ type: 'set-motion', motion }], { expectedRevision: scene.revision });
scene.sampleMotion(1);
renderer.updateParts(scene.parts);
renderer.render(scene.camera);
scene.sampleMotion(null); // Restore the authored base pose.
```

The example assumes a valid recipe, a motion record and a renderer bound to `scene.parts`.
Creation, successful edits and checkpoint restore sample time zero when the recipe contains motion.
`sampleMotion(time)` accepts absolute seconds or `null` to restore base transforms, materials and camera.
It preserves part, matrix, material handle and geometry identities.
It does not regenerate geometry or advance revisions.

MCP `scene_look` accepts optional `motionTime` with the same seconds and `null` semantics.
Omitting `motionTime` preserves the current preview pose.
`scene_inspect` reports authored motion duration, loop, track count and transient time.
Its bounds remain in `authored-base-world` space, independent of the sampled pose.

`set-motion` requires a complete motion record or explicit `null` to clear it.
To drop only some tracks, give `removeTracks` instead of `motion`: selectors such as `{ kind: 'camera' }` or `{ kind: 'node', id: 'cube', property: 'translation' }`, where a field left out matches any track.
The other tracks and fields stay. A selector that matches nothing throws an error that lists the tracks there are. Giving both `motion` and `removeTracks` is refused.
The final batch must resolve every track reference, including after node or material removal.
Failed edits or seeks preserve the previous recipe, rendered pose and revisions.

Snapshot jobs select motion with `settings.motion: { start: 0 }`.
Frames use `start + elapsed` independently of imported clips and renderer shader time.
Omitting this setting holds the initial motion pose.
Nonlooping job samples must fit the authored duration.
Looping samples wrap, with an absolute maximum of 3600 seconds.
Completion and cancellation preserve the source preview time, revision and checkpoints.

## Authored data

A motion contains one duration, an optional loop flag, and typed keyframe tracks.
Node tracks address final recipe node IDs, including nodes without geometry.
Their values represent absolute local translation, XYZW quaternion rotation, or positive scale.
In a `schemaVersion` 2 scene a node `rotation` keyframe may instead be 3 numbers, Euler degrees in the same order as a node `rotation` (X, then Y, then Z), such as `[0, 90, 0]`. The keyframe is stored as the quaternion it equals, so a recipe export writes quaternions, and a 4-wide quaternion track is unchanged. Euler keyframes work with `LINEAR`, `STEP` and `SMOOTH`; `CUBICSPLINE` needs quaternion keyframes and tangents. A value that is neither 3 nor 4 numbers is refused with both forms named.
Material tracks address material IDs and affect every node that shares that material.
Camera tracks omit an ID and address eye, target, vertical FOV, or roll.
Roll uses radians, and FOV uses degrees.

```js
const motion = {
  duration: 2,
  loop: false,
  tracks: [{
    kind: 'node',
    id: 'hinge',
    property: 'rotation',
    interpolation: 'SMOOTH',
    keyframes: [
      { time: 0, value: [0, 0, 0, 1] },
      { time: 2, value: [0, 0, 0.70710678, 0.70710678] },
    ],
  }],
};
```

Node properties are `translation`, `rotation`, `scale`, `visible` and `opacity`. An `opacity` track runs from 0 (clear) to 1 (opaque) and multiplies the material opacity of the node and of the nodes under it; it eases like any track, and a value outside 0 to 1 is refused with that range. A node with an opacity track draws blended even at 1 (an opaque material gets a private blended view, so the nodes that share the material keep it; an `add` or `blend` material is used as it is). At 0 the part draws nothing.
Material properties are `color`, `emissiveColor`, `emission`, `metallic`, and `roughness`.
A material track names a recipe material, or the `id` of an `asset.materials[]` override on a placed asset (docs/agent-scene.md), which is how an imported part heats and cools.
Camera properties are `eye`, `target`, `fov`, and `roll`.
Untracked properties retain authored base values.
Clipping planes retain authored values. Roll rotates the authored camera up direction in radians (`scene_inspect` warns when a roll value exceeds ±pi radians in case degrees were passed).

Tracks support `LINEAR`, `STEP`, `SMOOTH`, and `CUBICSPLINE` interpolation.
Cubic keys require both `inTangent` and `outTangent`, with the same dimensions as the value.
Tangents use change per second.
Quaternion values normalize through the existing animation core.
Quaternion tangents retain their authored values.
Other interpolation modes reject tangents.
A `visible` track takes `STEP` only, since it is 1 or 0 and cannot blend, and both `scene_create` and `set-motion` accept `visible` tracks and up to 256 keyframes per track.

### Depth modes

Where a light crosses a glass panel, the part behind the panel takes its tint and the part in front stays bright. Set `environment.resolveCoplanar` to `"realtime"` for a preview or `"accurate"` for an export. Both modes run on WebGPU and WebGL2, handle stacks deeper than 16 faces and keep a separate order at each pixel. Existing scenes keep the default `"offset"`. Set the field to `false` to opt out.

- **Realtime** chooses a pass budget from frame size, sample count and scene complexity. There is no fixed 64-layer ceiling. When the budget runs out, intersecting layers in the remaining foreground are approximated. It sorts the remaining films and reuses the last resolved background for glass. A layer-limit warning means more layers were possible. For raw parts use `coplanarMode('realtime', { exactLayers: true })` to finish the transparent stack or report a failure. Other realtime limits still apply. This can slow playback. The search shares 32,768 triangles, 49,152 deformed vertices and 512 contact draws across the frame. Look for `unchecked` in the diagnostics.
- **Accurate** continues past 256 transparent depths. Its contact search allows 262,144 triangles, 786,432 deformed vertices and 65,536 contact draws. It stops on incomplete searches, cyclic ordering or exhausted storage or draw budgets. Reduce the overlap or frame size before retrying. GPU readback can stall playback.

Glass reads the layers already behind it. Thick glass follows the refracted ray to its exit and through the depth image. Rough glass samples a blurred copy. When a ray misses the depth image, both backends search the scene for an off-screen hit. Secondary rays use triangle UVs, a base colour texture, direct light, hard directional shadows, ambient light and emission. Metallic surfaces can reflect the ray again. Realtime budgets two off-screen hits and accurate budgets five. Rays can cross up to six additional glass interfaces. A stack of refractive indices handles nested closed shells with consistent winding. Thin panes tint the ray. Total internal reflection keeps it in its current medium. The shared texture cache holds up to 1,048,576 texels. It uses nearest sampling with repeat wrapping and falls back to the material colour for unavailable or oversized images. In scenes of up to 1,024 unclipped triangles with emissive surfaces, diffuse receivers accumulate one bounce of light from emissive triangles in world space. Realtime collects up to 16 samples per triangle and accurate up to 64. Lighting settles as the scene stays still. Moving geometry or changing the material resets this history. This estimate omits further diffuse bounces and detailed material effects. A miss keeps the screen estimate. An additive light with `throughGlass: true` stays bright. Overlays with `depthTest: false` draw last.

WebGPU keeps a separate depth list for each MSAA sample. When memory permits, its A-buffer collects 8, 16 or 32 distinct depths per pass and replays them from back to front. Otherwise it searches one depth at a time. Projected rectangles give an upper bound, so a complex scene can cost more passes than its visible layers suggest. The automatic preview can use WebGL2 if the work or storage estimate is too large. A raw WebGPU call reports the reason. Native refraction needs HDR and four samples. The depth modes support skinning, morphs, sampled crowds and the base colour, normal, metallic-roughness, occlusion and emissive maps on glass. Use `setCrowdFlushSampler` to supply the actor's world-space positions. Both modes apply clip planes to glass. For a baked crowd, `installCrowdShader({ joint: 0, stride: 1, velocity: [0, 0, 0], spacing: [0, 0, 0] })` generates a WebGL2 vertex transform and a WebGPU compute transform. Each actor reads matrix `joint + stride * actorIndex` from the palette. Its translation adds velocity times seconds and spacing times actor index. Both offsets and both indices default to zero. Supply a matrix for every referenced index. Rebuild the renderer after changing the transform or palette length. The contact search mirrors the pose on the CPU. For a custom GLSL crowd with a baked palette and no sampler, a separate WebGL2 context can capture the pose for WebGPU. This synchronous readback needs OffscreenCanvas, and the transform must compile with the supplied position, packed weights, matrix, actor index, palette and time. Prefer a sampler for playback. Blended water still needs WebGL2.

Camera moves reuse contact ranks while parts stay still. A changed transform or a live mesh triggers a fresh check.
An unmodified sphere or unbevelled box needs at most one transparency layer per visible side.
The engine checks positions and indices before using this shortcut. Other meshes retain the general layer search.

### Glass boundaries

A stretched or sheared glass sphere keeps a smooth refracted image. Both modes solve the intersections in the original sphere's coordinates and transform its normals back into the scene. A single round sphere keeps its shorter path. With sharp glass, an environment map and up to 1,024 opaque triangles, this shortcut can find objects hidden from the camera.

For custom shapes, use a closed mesh with consistent winding and place the camera outside it. Both sides of a UV seam must have identical positions. Rays test shared edges in the same coordinate system and interpolate the normals at the hit. For skinning and morphs, the engine recalculates normals from the pose. With fixed topology it updates the bounding boxes without sorting triangles again.

Give each nested solid positive thickness and its own `ior`. The nearest visible surface starts one ray. At each crossing it uses the ratio of the two refractive indices. Absorption uses the distance in each medium. Total internal reflection keeps the ray in the same medium.

When solids overlap, the raw renderer material with the highest `dielectricPriority` wins. Set a finite number on each material. The default is zero. Ties favor the smaller bounding box, then a stable key that includes the part name and optical properties. Give touching glass and liquid distinct priorities to control the interface.

Crossings at the same distance count as one event. Within a mesh the engine ignores duplicate triangles and treats a nonzero signed crossing count as interior. Overlapping shells with matching orientation form a union. Reversing the inner shell makes a cavity.

For an open mesh, set `glassBoundary` on the raw renderer material. These options affect ray intersections and leave the visible mesh unchanged.

| Value | Treatment |
| --- | --- |
| `auto` (default) | Treat a flat sheet with matching normals as thin glass and try to cap simple holes on other meshes. |
| `thin` | Use the given thickness for absorption through a sheet with parallel faces. |
| `repair` | Cap planar convex boundary loops on a nonflat mesh. |
| `solidify` | Offset a second surface by the thickness in local units and close the rim. Inspect tight bends for overlap. |
| `solid` | Require a closed mesh for direct tracing. |

Rays search a tree of bodies and share one triangle tree per mesh. Realtime processes 24 crossings per batch and accurate processes 64. The batch count grows with scene geometry.

Dense groups can continue across WebGPU compute passes or alternating WebGL2 textures. The fragment shader finishes pending rays and handles large regions or low memory. A ray still trapped when the scene budget runs out contributes no transmitted light. Inspect `depthReport.layers.volumeInfo` for body, mesh and batch counts and `volumePasses` for the number of continuation passes.

Use single-sided glass and allow memory for the trees and depth buffer. The ray budget covers 32,768 triangles in realtime and 262,144 in accurate. Large groups share geometry for transmission and omit glass from secondary reflection tests. Only the visible surface gets full material shading. Unresolved openings, clipping, normal maps, mixed transparent layers, masks and nested base maps use layered rendering.

For large rigid assemblies, the engine compares part bounds before checking individual triangles.
When every part has at most 32 triangles, realtime can check up to 65,536 triangles within its usual comparison budget.
The first frame still pays for the search. A moving part can trigger it again.

WebGL2 reuses the two layer textures and depth buffer until the target size or glass storage changes.
At 3840 by 2160, these three full-size buffers occupy about 95 MiB.

Run `node bench/runtime/depth-modes.mjs` in the repository root with Chrome installed to measure both modes on both backends.
It writes stills and frame timings to `artifacts/depth-bench` for four reference scenes at 1080p, 1440p and 2160p.
Set `SCENES` to `megacity-dusk` to measure the larger city separately.
Use `SCENES=glass,glass-stretched,glass-nested,glass-mesh` and `WIDTHS=3840` to compare a round sphere, a sheared ellipsoid, a tinted core inside glass and a warped 48-triangle mesh.
Set `BASELINE` to a second checkout with dependencies installed to alternate the two versions for each case.
Both versions use the same sample count by default. For very slow older builds, set `SHORT_BASELINE=1` to cap the WebGPU accurate glass baseline at two warmups and five measured frames.
Each measurement includes the wait for GPU completion. The timings describe frame latency and include synchronization overhead.

For deep stacks, the engine tests the camera-space depth ranges of rigid flat sheets. When the ranges do not overlap, it draws them in order without a full-frame depth search. For deeper intersections WebGL2 can collect the nearest and farthest remaining depth together when floating-point blending and storage allow it. Glass keeps its back-to-front order. When memory is tight, films, lights and glass can reuse depth storage across horizontal strips. Glass resolves the background once per layer, so refraction can cross strip boundaries. The engine can find a shell's exit by tracing its triangles instead of storing back faces for every body. Faceted exits can differ from the screen estimate near edges. The output and a resolved background still have to fit. Replaying strips increases draw work.

WebGL2 checks coverage every eight passes in accurate mode and stops when the check finds no remaining layers. It tests one depth per pixel and treats multisample depths within two floating-point steps as tied to allow for rounding at edges. A crowd sampler avoids GPU readback when the host knows the pose. Both backends group independent regions and draw the highest ranks of deep opaque stacks first with a bounded depth offset.

For raw parts, `createGlazeRenderer` and `WebGPUGlazeRenderer.create` load the requested mode when `environment.resolveCoplanar` is `realtime` or `accurate`. An explicit renderer option takes precedence. For a synchronous renderer, import `coplanarMode` from `@codepawlhq/crucible/addons/coplanar-overlap` and pass `resolveCoplanar: coplanarMode('accurate')`. Read `renderer.depthReport` after drawing for the ranked part count and remaining warnings. For transparent draws, `layers.bound` is a conservative estimate, `layers.limit` is the pass budget and `layers.block` is the number of depths collected together. A block of zero and an `ordered` count indicate a direct draw for sorted sheets or closed glass.

`volumeSteps` gives the ray step budget when the engine traces closed volumes. The optional `rows` field gives the strip height. `dual` marks two-sided depth peeling and `rayExits` marks exits computed from rays, including the smooth sphere.

### Default face ordering

To swap two versions of a panel, key one visible and the other hidden at the same time. A panel that moves or disappears leaves the face behind it whole. With [coplanar resolution](agent-look.md) active, visible faces on nodes with translation, rotation, scale or visibility tracks, their children and nodes hidden by a shot are ranked at the sampled pose. They never cut the underlying surface. A finer opaque mesh that covers every triangle of a panel on exactly the same plane can leave a one-pixel rim at the outline. The renderer skips the covered panel for that pose and restores it when the cover moves. Morph targets and skinning are applied before the contact check. The renderer still draws the original animated mesh. A seek with the same rigid pose reuses the draw order. A changed order can cause the renderer to regroup parts.

Particles and billboards use their sampled geometry. On WebGL2, a live sea or cloth keeps its own vertex and index buffers. WebGPU also updates the buffers for opaque water and applies the same ranks to its colour and object ID passes. The renderer checks the current triangles at draw time, including the sway of foliage and grass, water swell and the expansion of fire and smoke. It budgets 512 draw runs across the frame. Neighbouring instances without contacts can share one run, so a single contact in a group of 600 blades can take just three draws. A skinned or morphed panel touching a live surface is checked in its drawn pose. A blended film on the same plane as a solid face stays visible over it. WebGL2 keeps each instance's own contacts when sorting a transparent batch back to front. Intersecting translucent layers still use the renderer's normal blend order.

When moving meshes together exceed the triangle budget, the search checks blocks near other surfaces first. An `unchecked` warning counts the faces whose internal overlaps could be missed. For a custom WebGL2 crowd shader, call `setCrowdFlushSampler(crowd, (part, frame) => positions)` from `@codepawlhq/crucible/addons/coplanar-overlap` in the host app. Use the same crowd object as the part. Return a Float32Array of final world XYZ values in vertex order for this frame. Return null when the pose is unavailable, or pass null as the sampler to unregister it. Without that pose the engine leaves the crowd unchecked.

For a small detail on a large surface the search checks blocks of 64 triangles near the contact. This preserves the original triangle numbers. On a moving mesh too large to check in full, faces away from the contact can still overlap one another. The extra search checks up to 16,384 nearby triangles, 32,768 overlapping pairs and 65,536 candidate pairs per pose. It measures up to 49,152 deformed vertices. A `coplanar-overlap` warning with reason `unchecked` means the search reached a limit or the volume-preserving skin used a joint with scale or shear that could not be measured as a rigid transform. A stack of up to 16 identical opaque live meshes can exceed that budget. When the scene contains only those copies, the renderer ranks each copy in one draw and reports the unchecked interior of the source mesh. Explicit depth layers still take precedence.

A track takes `muted: true` (a boolean, or left out). A muted track keeps its keys and still counts toward the clip length, but it is never sampled: the part, material or camera holds its base value in playback, scrubbing, previews and renders, and a GLB export leaves the track out and lists it among the motion tracks it did not write. Set `muted` back to false, or leave it out, to play the track again. A bake-motion on a part with a muted track is refused and names the track: unmute it first.

A motion is checked when it is set: every track is sampled at 33 evenly spaced times across the clip, so interpolation,
`modifiers` and `extrapolation` that leave a property's range (a `generator` pushing `roughness` past 1, linear extrapolation
taking `metallic` or camera `fov` out of range, a cubic dipping a scale below zero) are refused with the time they first fail,
not in the middle of a render. A spike between two samples can still pass; the check is bounded, not exhaustive.

### Easing

A keyframe on a `LINEAR` or `SMOOTH` track takes `easing` for the segment that starts there, so a hit, a settle or an overshoot needs two keyframes instead of several:

```json
{ "kind": "node", "id": "lid", "property": "translation", "keyframes": [
  { "time": 0, "value": [0, 0.2, 0], "easing": "easeOutBack" },
  { "time": 1, "value": [0, 1.2, 0] }
] }
```

Values: `linear`, `cubic-bezier(x1, y1, x2, y2)` (x from 0 to 1, y from -4 to 5), or `ease` + `In`, `Out` or `InOut` + `Sine`, `Quad`, `Cubic`, `Quart`, `Quint`, `Expo`, `Circ`, `Back`, `Bounce` or `Elastic`.
`easeOutBack` is the overshoot and `easeOutBounce` the drop; they match Blender's easings of the same family.
`easeOutBack(overshoot)` takes 0 to 10 (default 1.70158). `easeOutElastic(amplitude, period)` takes an amplitude of 1 to 10 times the change (default 1) and a period of 0.05 to 2 of the segment (default 0.3, or 0.45 for `easeInOutElastic`); either argument can be left out from the right. Other easings take no arguments.
An unknown name, a parameter on the wrong family, or easing on `STEP` or `CUBICSPLINE` is an error that says what to use instead.
Camera and material tracks take the same fields. GLB export bakes an eased track to linear samples.

## Inverse kinematics

`motion.ik` computes node rotations from a goal, so a recipe can say where a hand should be without any quaternions. It
works on procedural recipes and imported assets, and runs after the tracks and any selected clip at every sample, in list order. `tracks` can be empty when a
motion has `ik`.

```json
{ "duration": 2, "tracks": [], "ik": [
  { "type": "two-bone", "root": "shoulder", "middle": "elbow", "end": "wrist", "target": { "node": "ball" }, "pole": [0, 3, -1] },
  { "type": "aim", "joint": "lamp", "target": { "node": "ball" }, "maxAngle": 120 }
] }
```

A `two-bone` solver takes `root`, `middle` and `end` node IDs, each a descendant of the one before. `pole` is the world
point the middle node bends toward; give one, because a straight limb has no bend direction of its own. `keepEndRotation`
defaults to `true`, so a gripper or foot keeps its world rotation.

A `chain` solver (alias `ik`) takes `chain` (2 to 16 node IDs from base to end) or `root` and `end`, `target`, optional `pole`, `poleAngle` (-180 to 180 degrees), `stretch` (boolean or 0 to 1), `iterations` (1 to 64, default 16), `limits` (joint node ID to `{ x, y, z }` degree ranges), `keepEndRotation` and `weight`.

A `spline` solver (alias `spline_ik`) takes `chain` (or `root` and `end`), `curve` (2 to 64 `[x, y, z]` points or `{ "nodes": [ids] }` whose world positions define the Catmull-Rom spline), optional `stretch` (boolean or 0 to 1, default `true`) and `weight`. Instead of `curve`, `curveId` names a node that draws a `curve` geometry: the chain follows that curve (its points, through the node's transform and its parents'), and editing the curve moves the chain on the next build. A closed curve returns to its first point. `curveId` with `curve` is an error.

An `aim` solver takes `joint`, or `joints` from the base of a chain to the aiming node, which then share the turn.
`worldForward` is the world direction the character faces at rest, which is the one to use on imported rigs because their
bone axes vary. Otherwise `forward` is the aiming node's local axis (default `[0, 0, 1]`). `maxAngle` limits the whole
turn in degrees.

`target` and `pole` are each `[x, y, z]` in world metres, `{ "node": id }` to follow a node, or
`{ "keyframes": [{ "time", "value" }], "interpolation" }`. `weight` is 0 to 1 (default 1), or keyframes to fade a solve in
or out. Keyframes count toward the motion's limit of 2048. A motion holds at most 16 solvers.

A node with IK nodes below it needs uniform scale and no scale track, because a non-uniform parent would shear the chain.
Put sizes on a child node with the geometry, or on the last node of the chain, whose own scale does not matter.

`scene_inspect` returns `motionIk`, one `{ type, reached, worstError, atTime }` per solver, from 33 samples across the
clip. `worstError` is metres for two-bone and radians for aim, so a target out of reach shows up without looking at every
frame. A limb that cannot reach stretches toward the target.

On an imported asset, joints are its `node-N` IDs from `scene_inspect` with `kind: "hierarchy"`, and they must be editable.
Each sample stages the clip and overrides, reads the local pose, solves, and stages again, so the rest of the body stays on
the selected clip and skins and rigid parts all follow. Targets are in world space, under the asset's `root`, which needs a
uniform scale. Some rigs have no chain to the foot: if the foot is not a descendant of the lower leg, two-bone IK refuses it.

### Clip layers on an asset

`motion.layers` plays the file's own clips at motion time, so a character can walk and wave at once. Up to 8 layers, in order,
each blending over the pose so far, before tracks and IK:

| Field | Meaning |
| --- | --- |
| `clip` | The `id` of an entry in `scene_inspect` `animations` |
| `mask` | `{ joints, descendants = true, exclude }`, up to 32 node IDs or names each; `exclude` may not cover every joint. The layer moves only these joints and what hangs below them; mesh parts follow their bone, and morph weights follow the bone that owns the mesh |
| `weight` | 0 to 1, default 1 |
| `speed`, `offset` | Layer time is `time * speed + offset`. `speed` 0.05 to 8, `offset` within 30 seconds |
| `loop` | Default `true`: the clip repeats. `false` holds its last key |
| `additive`, `reference` | Add the clip's change from `reference` seconds instead of replacing the pose |
| `bones` | Retarget by name: `{ "UpperArmR": "node-20" }` makes the clip's track for `UpperArmR` move that node of this asset. Up to 64 entries; the clip must have the track |
| `morph` | `false` leaves morph weights alone. Default: the clip's morph tracks play |
| `strip` | Places the clip on the timeline in place of `speed`, `offset` and `loop`: `{ start, scale, repeat, end, blendIn, blendOut, extend, blend }`. `{ "repeat": 3 }` plays three cycles; an overlapping strip with `blendIn` crossfades. See [clip strips](https://crucible.codepawl.com/animation-mixer.md#clip-strips) |

```json
"motion": { "duration": 2, "loop": true, "layers": [
  { "clip": 10 },
  { "clip": 12, "mask": { "joints": ["node-37"] }, "morph": false }
] }
```

`tracks` can be left out when there are layers. Layers need an imported asset: a procedural recipe refuses them. Everything is
checked against the asset (clip indexes, node IDs and names, track names) and bounded before anything is built, and the
pose is rebuilt from the rest pose for each time, so a seek equals playing. `bones` renames tracks inside one asset.

[Skeleton pose layers](skeleton-pose.md) have the same layers in code.

### A clip from another catalog asset

A layer takes `from: { "asset": "<catalog ID>", "clip": 0 }` instead of `clip`: the clip of another file in the catalog, moved
onto this asset with `retargetClip` and the humanoid bone map. Both skeletons must map the required bones (hips, spine, head,
arms and legs) or the call fails and lists what is missing. `scale` (0.1 to 10) and `rootMotion` (boolean) are the
`retargetClip` options of the same names. `from` replaces `clip` and `bones`, and morph tracks of the source are not carried.
The runtime reads the other asset by its catalog ID (at most 4 at once); a session made without a catalog cannot use it.
The source can be a skeleton-only file (`meshes: 0` in `scene_asset_catalog`, such as the 100STYLE clips): only its clips and joints are read. `scene_create_asset` on such a file fails, since it has nothing to draw.
A `.bvh` motion capture file in the catalog is such a source: it is listed as a skeleton-only GLB with one clip, so `from` takes its ID
with `clip: 0` ([BVH motion capture](https://crucible.codepawl.com/retarget.md#bvh-motion-capture)).
`scene_inspect` `kind: "hierarchy"` returns `retargets`: per `from` layer, `source` and `target` with `mapped` (bones
matched), `unmapped` (joints no bone claimed, up to 24, with `unmappedCount`) and `missing`.

```json
"motion": { "duration": 1, "loop": true, "layers": [{ "from": { "asset": "<id of the walking file>", "clip": 0 }, "scale": 1.1 }] }
```

### Foot lock

`motion.footLock` (opt-in, needs `layers`) plants the feet. The layers are sampled at 30 frames per second once, and a foot
counts as planted while its ankle is within `contactHeight` of its lowest point in the clip and its horizontal speed is under
`contactSpeed`, for at least three frames. During each planted phase the leg is solved with two-bone IK to where the ankle
touched down, faded in and out over `blend` seconds. The leg bones must map to the humanoid bones, and the root needs a
uniform scale. `true` takes the defaults:

| Field | Default | Meaning |
| --- | --- | --- |
| `contactHeight` | 0.05 | Metres above the lowest ankle height (0.001 to 1) |
| `contactSpeed` | 0.35 | Metres per second (0.01 to 5). A retargeted foot that slides may need a higher value to be found |
| `blend` | 0.1 | Seconds to fade the pin in and out (0.01 to 1) |
| `ground` | none | `{ height = 0, normal = [0, 1, 0] }` in world space: the planted ankle is put on that plane and the sole is turned to the normal. The normal must lean less than 60 degrees from +Y |

The lock reads the layers only: tracks and `ik` are applied after it. `scene_inspect` returns `footLock.feet` with the
planted phases per foot. The hips do not move, so a ground far from the character's floor can be out of reach.

### Light, sun, sky and exposure tracks

On a scene recipe (not an imported asset) four more kinds animate the look, with the keyframes, interpolations and `easing` of
any other track. `light` takes an `id` of `point:N`, `spot:N` or `area:N` (the index in `environment.pointLights` and so on) and
the properties `position`, `color`, `intensity`, plus `direction` on spot and area lights. `sun` (no ID) takes `direction`,
`color` and `intensity`, which set `lightDirection`, `keyColor` and `keyIntensity` under any sky (the physical sky, an HDRI or none), so a sun that sweeps over an HDRI is a `sun` `direction` track; `environment.lightDirection`, `environment.keyIntensity` and `environment.keyColor` are not track fields: the key light is the `sun` kind, so dim or warm it with a `sun` `intensity` or `color` track (a track on the `environment` kind with those names is refused with this hint). `environment` takes `skyTop`, `skyBottom`,
`fogColor`, `fogDensity`, `volumeFogDensity`, `ambientIntensity`, `fillIntensity`, `environmentIntensity` and
`environmentRotation` (radians; these dim and turn the sky map shown when `environment.world` is true). `effects` takes `exposure`
and `focusDistance`, which needs `effects.depthOfField.blur` above 0 (a camera with an `fStop` focuses on its target, so move the
camera `target` track for a rack focus). Values keep the range of the environment field (`volumeFogDensity` runs `0` to `10`, like `environment.volumeFog.density`), and an unknown light, property or kind
fails with the valid ones. Untracked values keep their authored value, and a scene with no such track renders as before.

After `scene.sampleMotion(time)`, `scene.environment` and `scene.effects` return the sampled values (the exported recipe keeps
the authored ones), so a renderer that reads them per frame follows the tracks without a rebuild. Baked light (`bake`) is computed
once and does not follow a moving light.

```js
// A sunset: the sun drops to the horizon, the sky map turns and dims, the exposure rises to compensate.
const sunset = {
  duration: 4,
  tracks: [
    { kind: 'sun', property: 'direction', keyframes: [{ time: 0, value: [-1, 4, 1] }, { time: 4, value: [-4, 0.3, 1] }] },
    { kind: 'sun', property: 'color', keyframes: [{ time: 0, value: [3, 2.8, 2.5] }, { time: 4, value: [3.4, 1.4, 0.6] }] },
    { kind: 'environment', property: 'environmentIntensity', keyframes: [{ time: 0, value: 1 }, { time: 4, value: 0.4 }] },
    { kind: 'light', id: 'point:0', property: 'intensity', keyframes: [{ time: 0, value: 0 }, { time: 4, value: 3 }] },
    { kind: 'effects', property: 'exposure', keyframes: [{ time: 0, value: 1 }, { time: 4, value: 1.4 }] },
  ],
};
```

### Morph weight tracks

A track `{ "kind": "morph", "id": "eyeBlinkLeft", "property": "weight", "keyframes": [...] }` keys the weight (0 to 1) of every
morph target of that name, with the interpolations and `easing` of any other track. It replaces what a layer or the file
gives that target; targets without a track keep theirs. Names come from the file (`extras.targetNames`, the glTF convention
that Blender and face rigs with ARKit names such as `eyeBlinkLeft` and `jawOpen` export); `scene_inspect` returns them as
`morphTargetNames`, and an unknown name fails with the first ones. Tracks address the morph targets of an imported asset and the `shapeKeys` of a recipe mesh.

### Facial animation

`motion.face` writes the morph tracks of a talking head for you: blinks, named expressions and lip sync from a timed phoneme list. It works on any character whose shape keys (or imported morph targets) include the keys it needs, and the stored motion holds the resulting tracks, so seeking, render jobs and GLB export use the path above. The same `face` and `seed` give the same keyframes.

```json
{ "duration": 4, "face": {
  "blink": { "interval": 3.5, "jitter": 0.3, "seed": 7 },
  "expressions": [{ "time": 0, "name": "smile", "weight": 0.4, "blend": 0.3 }],
  "visemes": { "blend": 0.05, "coarticulation": 0.5, "phonemes": [
    { "time": 0.3, "phoneme": "HH" }, { "time": 0.44, "phoneme": "AH" }, { "time": 0.58, "phoneme": "L" }, { "time": 0.72, "phoneme": "OW" }, { "time": 0.9, "phoneme": "sil" }
  ] }
} }
```

- `blink` takes `interval` (0.5 to 30 s, default 3.5), `jitter` (0 to 1, the fraction an interval may vary, default 0.3), `seed` (a whole number, default 1), `start` (first blink, default half an interval) and `keys` to name the lid keys. Without `keys` it looks for `eyeBlinkLeft` and `eyeBlinkRight`, then `blinkLeft` and `blinkRight`, `eyesClosed` and `blink`. The closure is the curve the film path uses for its blinks.
- `expressions` is up to 64 `{ time, name, weight, blend }` entries. An expression fades in over `blend` seconds (default 0.2) and fades out as the next one arrives; the last holds to the end. Built-in names are `neutral`, `smile`, `frown`, `sad`, `angry` and `surprised` (ARKit keys); `definitions` adds or replaces names with `{ "smirk": { "mouthSmileRight": 0.7 } }`.
- `visemes.phonemes` is up to 4096 `{ time, phoneme }` entries in time order. A phoneme lasts until the next one (0.12 s for the last). Phonemes are ARPAbet (`AA`, `HH`, `SH`, ...) or the Oculus visemes (`sil`, `PP`, `FF`, `TH`, `DD`, `kk`, `CH`, `SS`, `nn`, `RR`, `aa`, `E`, `I`, `O`, `U`); `sil` closes the mouth. Each shape ramps in and out over `blend` seconds (default 0.06) and a phoneme shorter than twice that peaks lower instead of overshooting. `coarticulation` (0 to 1, default 0.5) starts each shape early and ends it late by that fraction of `blend`, so neighbours overlap and the mouth glides instead of snapping; overlapping shapes on one key take the larger weight.
- `rig` is `auto` (default), `oculus` or `arkit`. An Oculus head (keys such as `viseme_PP`, as in Ready Player Me) gets one key per viseme; an ARKit head (`jawOpen`, `mouthFunnel`, ...) gets a mix of ARKit keys per viseme. `visemes.map` overrides a viseme with `{ "aa": { "MouthOpen": 1 } }` for any other rig.

Key names match without case, separators or the `viseme_` prefix, and a `_L` or `_R` ending reads as Left or Right, so `eyeBlink_L` (the three.js face cap) and `eyeBlinkLeft` are one key. When a key is missing the error names it and lists the keys the character has. `face` plus an authored track on the same key is refused: merge them into one track. The tracks count toward the 2048 keyframes of a motion and 256 per track.

### Ocean time tracks

A track `{ "kind": "geometry", "id": "sea", "property": "oceanTime", "keyframes": [...] }` drives the `time` (seconds, -1e6 to 1e6)
of every `ocean` node in the `stack` of the mesh geometry `sea`, so one video job or timeline renders moving waves without
a still per frame. Two keyframes `0 -> 0` and `4 -> 4` run the sea in real time; steeper keyframes run it faster. The track
replaces the `time` written in the stack. Each frame rebuilds the geometry from the cached edits and the stack nodes before the
ocean, then runs the ocean and the nodes after it, so the vertices of a frame equal those of a still with that `time` written
into the node, and seeking in any order gives the same bytes. The ocean work limit (50 million wave evaluations) and `maxVertices`
apply to every frame; the per-frame cost grows with vertices times waves, so keep a sea that moves to about 30,000 vertices.
The ID must name a mesh geometry whose stack has an `ocean` node (an `ocean` in `edits` is baked and cannot move). Only
`oceanTime` is a geometry property; other numeric stack fields are not drivable.

### Joint limits and sanity warnings

A two-bone solver takes `limits: { "root": { "x": [min, max], "y": [...], "z": [...] }, "middle": {...} }` in degrees. Each
range bounds how far that joint turns away from its rest rotation, per axis of the joint's own frame, as Euler XYZ (the
order Blender uses). A limited joint is clamped after the solve and the end rotation is restored, so a clamped knee leaves
the foot short of its target and `reached` turns false. `motionIk[n].limited` lists each joint and axis a limit changed:
`{ joint, axis, requested, applied, atTime }`, degrees, first time it happens.

`motionIk[n].warnings` lists `{ code, message, atTime }` once per code:

| Code | When |
| --- | --- |
| `hyperextended` | The middle joint is within 5 degrees of straight: the target is at or past the limb's reach |
| `wrong-bend` | The middle joint bends opposite to its natural side, which a pole on the wrong side produces while the foot still arrives |
| `target-at-root` | A two-bone target is within 0.1 percent of the limb's length from the root joint. The limb folds along the way it already points; move the target at least that far off the root. Unequal bones cannot fold fully, so `reached` stays false |

The natural side is `bendToward` (a world direction, such as `[0, 0, 1]` for a knee on a character that faces +z) or, when
that is absent, the way the limb is bent in its rest pose. A limb that rests perfectly straight and has no `bendToward` is
never checked for the wrong bend, so give legs and arms one.

## Constraints

`motion.constraints` is a list of Blender-style node constraints, at most 32. Each names the constrained `node` (a recipe
node, or an editable asset node), a `type`, a `target` node where the type needs one, and an `influence`: 0 to 1 (default 1)
or an expression. Influence blends the node's matrix before and after the constraint, location, rotation and scale
separately, as Blender does. Euler angles are XYZ in degrees. `space` is `world` (default) or `local`, local being the node's
own transform under its parent. Two more spaces, `local_with_parent` and `custom`, work in code, see [Constraint spaces](#constraint-spaces).

| Type | Fields | Meaning |
| --- | --- | --- |
| `copy_location` | `target`, `axes`, `invert`, `offset`, `space`, `headTail`, `boneLength` | The chosen axes take the target's location; `offset` adds it to the node's own |
| `copy_rotation` | `target`, `axes`, `invert`, `mix` (`replace` default, `add`, `before`, `after`), `order` (`XYZ` default, `XZY`, `YXZ`, `YZX`, `ZXY`, `ZYX`), `space` | `replace` and `add`: the chosen Euler axes, split in `order`, take or add the target's. `before` and `after` multiply the whole rotation, see below |
| `copy_scale` | `target`, `axes`, `offset`, `space` | The chosen axes take the target's scale; `offset` multiplies |
| `limit_location` | `x`, `y`, `z` as `[min, max]`, `space` | Clamp the location per axis |
| `limit_rotation` | `x`, `y`, `z` as `[min, max]` degrees, `space` | Clamp the Euler angles per axis |
| `track_to` | `target`, `trackAxis` (default `-z`), `upAxis` (default `y`), `worldUp` (default `[0, 1, 0]`) | Turn the node so its track axis points at the target and its up axis leans toward `worldUp`. Blender's up is Z, so its numbers match with `worldUp: [0, 0, 1]` |
| `child_of` | `target`, `inverse` (`rest` or `none`) | The node follows the target: its world matrix becomes target * inverse * its own. `rest` uses the inverse of the target's rest matrix, so the node stays put until the target moves; Blender's default is `none` |
| `floor` | `target`, `axis` (default `+y`), `offset`, `useRotation` | Keep the node on the positive side of the plane through the target, along `axis` (rotated by the target when `useRotation` is true), plus `offset` |

| `copy_transforms` | `target`, `mix` (`replace`, `before`, `after`) | The node's world matrix becomes or multiplies with the target's |
| `limit_distance` | `target`, `distance`, `mode` (`inside` default, `outside`, `surface`), `headTail`, `boneLength` | Keep the node's world position inside, outside or on the sphere of that radius around the target |
| `limit_scale` | `x`, `y`, `z` as `[min, max]` above 0, `space` | Clamp the scale per axis |
| `stretch_to` | `target`, `restLength` (default: the rest distance), `volume` (`xz` default, `x`, `z`, `none`), `bulge` (0 to 4, default 1), `worldUp`, `headTail`, `boneLength` | Aim +y at the target, scale y by distance over `restLength` and x and z by that ratio to the power of minus `bulge` (its square root for `xz`). Z leans toward `worldUp` |
| `locked_track` | `target`, `trackAxis` (default `+y`), `lockAxis` (default `z`), `headTail`, `boneLength` | Turn only about the node's own lock axis so the track axis points toward the target |
| `transformation` | `target`, `source`, `destination` (`translation`, `rotation` or `scale`), `map` (the source axis for each destination x, y, z), `fromMin`, `fromMax` (per source axis), `toMin`, `toMax` (per destination axis), `mix` (`replace`, `add`, `multiply`), `space` | The target's channel, clamped to its range, sets, adds to or multiplies the node's channel over its range. Rotation is Euler degrees |
| `action` | `target`, `source`, `axis`, `min`, `max`, `destination`, `keys` (2 to 16 of `{ at, value }`, `at` 0 to 1 rising), `space` | Read the curve where the target's channel sits between `min` and `max`; its value sets the node's channel |
| `maintain_volume` | `freeAxis` (default `y`), `volume` (default `1`), `space` | Scale the two non-free axes by `sqrt(volume / freeScale)` to preserve volume |
| `damped_track` | `target`, `trackAxis` (default `+y`), `headTail`, `boneLength` | Rotate the node by the shortest arc that aligns `trackAxis` with the vector to the target |
| `pivot` | `target` (optional), `offset` (default `[0, 0, 0]`) | Orbit the node's translation around `target + offset` (or rest position + `offset`) by its rotation |
| `follow_path` | `points` (2 to 64 `[x, y, z]`), `closed`, `followCurve`, `forwardAxis` (default `-z`), `upAxis` (default `y`), `offset`, `duration` (default `1`) | Move the node along the Catmull-Rom curve over `duration`, optionally orienting `forwardAxis` along the tangent. `curveId` (a node that draws a `curve` geometry) replaces `points` and `closed`: the path is that curve's points in world space and its closed flag, and editing the curve moves the node. Giving `curveId` with `points` or `closed` is an error |
| `clamp_to` | `points` (2 to 64 `[x, y, z]`), `mainAxis` (`auto`, `x`, `y`, `z`), `cyclic` | Place the node along the curve where its coordinate on `mainAxis` sits within the curve's span |
| `shrinkwrap` | `target`, `mode` (`nearest`, `project`, `surface`), `projectAxis` (default `-y`), `distance` (default `0`) | Snap the node onto the target's bounding surface or along `projectAxis` at `distance` |
| `armature` | `targets` (1 to 8 of `{ target, weight }`) | Blend `child_of` transforms from multiple target nodes by their weights |
| `geometry_attribute` | `target` (a node with a mesh), `domain` (`point` default, `face`), `index` (whole number, default `0`), `apply` (distinct channels from `position` default, `rotation`, `scale`), `attribute` (point domain only), `mix` (`replace` default, `before`, `after`), `space` | Place the node at one element of the target's mesh, as described below |

`geometry_attribute` reads the mesh as it is drawn: a `point` is a render vertex and a `face` a render triangle, in the order of the mesh's positions and indices, so a box with hard edges has 24 points and 12 faces. `position` is the point, the named `attribute` (a vector attribute of the mesh such as the ocean's `spray`) or the centre of the face. `rotation` makes +z the element normal and +x the first triangle edge (a stable tangent for a point). `scale` is uniform: the square root of the face area, 1 for a point, times the cube root of the target's world volume scale. In `world` space the element goes through the target's world matrix; in `local` space it stays in the target's own frame under the node's parent. `replace` sets only the channels in `apply`; `before` and `after` multiply the element, with identity for the other channels, before or after the node's matrix as in `copy_transforms`. An index outside the mesh, a target without a mesh or an unknown attribute is an error that names the valid range or the vectors the mesh has.

### Copy rotation modes

`copy_rotation` has four mixes. `replace` and `add` work per Euler axis: both rotations are split into three angles in `order`
(the first letter turns first, so `XYZ`, the default, means Rz * Ry * Rx), the chosen `axes` take the target's angle
(`invert` flips its sign) or add it, and the angles are put back together in the same order. Take a 90 degree turn about Y
after a 30 degree turn about X: `XYZ` gives `[30, 90, 0]` and `YXZ` gives `[0, 90, -30]`, the same orientation in different
numbers. So `replace` on all three axes gives the same orientation in every `order`; the order shows when you copy only some
axes or use `add`. At gimbal lock the last angle in the order is 0.

`before` and `after` are quaternion products with no Euler angles, so they never flip. `before` makes the node's rotation
`node * target` (the target turns first, then the node's own turn) and `after` makes it `target * node`, matching `copy_transforms`.
With a quarter turn about X on the node and a quarter turn about Y on the target, `before` gives `(0.5, 0.5, 0.5, 0.5)` and
`after` gives `(0.5, 0.5, -0.5, 0.5)` (x, y, z, w). `axes`, `invert` and `order` do not apply to these two mixes, and giving one
is an error that says so.

### Bone sub-targets: `headTail`

Where a constraint reads the target's position (`copy_location`, `track_to`, `damped_track`, `locked_track`, `stretch_to`,
`limit_distance`), `headTail` from 0 to 1 moves that point from the target's origin (the bone head, 0 and the default) toward
its tail (1). The tail is `boneLength` metres along the target's own +y or, without `boneLength`, the mean of the origins of the
target's child nodes, so a bone in a chain ends at its child. A target with no child and no `boneLength` is an error. `boneLength` wins when the target has both, and it is measured in the target's own units, so a target or parent scaled by 3 puts the tail 3 times further. `headTail`
reads the target in world space and is refused with `space: "local"`. `stretch_to` uses the same point for its rest length.

```js
// The hand follows the point halfway along a 2 m forearm: 1 m along the forearm's +y from its head.
{ type: 'copy_location', node: 'hand', target: 'forearm', headTail: 0.5, boneLength: 2 }
```

### Constraint spaces

A constraint can read and write its node, and read its target, in four spaces. `space` sets both; `ownerSpace` and `targetSpace` set
them apart (`targetSpace` only on types with a `target`). The two new spaces work on every type that takes a `space`.

| Space | The matrix the constraint sees |
| --- | --- |
| `world` | The world matrix. The default. |
| `local` | The node's own transform under its parent, rest included. |
| `local_with_parent` | The pose channels measured along the parent's axes: `Rrot * P * inverse(Rrot)`, where `R` is the node's rest local matrix, `Rrot` its rotation part and `P = inverse(R) * local` the pose. It is the identity at rest, and equals `local` for a node whose rest is the identity. |
| `custom` | The node in the frame of another node or bone: `inverse(world of the space object) * world of the node`. Written `{ type: 'custom', node: 'id' }` or `{ type: 'custom', id: 'armature', bone: 'name' }`. |

The constraint edits that matrix and the result is converted back to world, so converting in and out is the identity. A
`custom` space object cannot be the constrained node or sit under it, because its world matrix would follow the constraint; it
is an error that asks for another node. `headTail` needs the target in `world` space. In `local_with_parent` a node whose rest is
rotated 90 degrees about z and copies a target's x rotation turns about the parent's x; in `local` it turns about its own x.

```js
// The lamp slides along the rail's own x axis, wherever the rail points: limit its x in the rail's frame.
{ type: 'limit_location', node: 'lamp', x: [0, 2], space: { type: 'custom', node: 'rail' } }
```

A constraint reads a custom space object's world matrix where its own entry sits in the constraint list: constraints listed earlier have already run, later ones have not. Two constraints that use each other's owner as the space object have no order that works, so they are not refused and run in list order.

Over MCP, `scene_create` refuses `ownerSpace`, `targetSpace` and the two new `space` values on `copy_location`, `copy_rotation`, `copy_scale`, `limit_location` and `limit_rotation`, whose schemas list only `local` and `world`. The other constraint types in `scene_create` (for example `limit_scale`, `maintain_volume` and `transformation`) and `scene_apply` `set-motion` pass these fields through to the backend, which runs them, but they are undeclared: neither the tool schema nor `scene_capabilities` lists them. A constraint with no target (for example `limit_scale`, `maintain_volume`, `limit_location` or `limit_rotation`) refuses `targetSpace` on every path.

Over MCP, `copy_location`, `copy_rotation` and `track_to` have strict schemas that list their fields, so `order`, the mixes
`before` and `after`, and `headTail` on those three are refused over MCP today and work in code only. `damped_track`,
`locked_track`, `stretch_to` and `limit_distance` take their fields flat or in `args`, so an agent can pass `headTail` and
`boneLength` on those four. `scene_capabilities` does not list the new fields yet.

Over MCP, `scene_create` and `scene_apply` take the fifteen newest types (`copy_transforms` to `geometry_attribute`) with their fields flat beside
`node` and `type`, or inside `args`, an object holding every other field above (`target`, `influence` and the type's own); the
validator names the allowed fields when one is wrong. Giving the same key both ways is an error.

Not covered yet: `use_*` switches on `child_of` and `damped_track`, and on `geometry_attribute` the corner and instance domains, scalar attributes, and rotation or scale read from a named attribute.

## Drivers

`motion.drivers` sets one node component or material property from a bounded expression, at most 32. A target is
`{ "kind": "node", "id", "property": "translation" | "rotation" | "scale", "component": "x" | "y" | "z" }` (rotation is Euler
XYZ in degrees) or `{ "kind": "material", "id", "property" }` for `emission`, `metallic` and `roughness`, or with a
`component` for `color` and `emissiveColor` (`x`, `y`, `z` for red, green, blue). Two more targets set a look value:
`{ "kind": "light", "id": "point:0", "property": "intensity" }` (or `color` with a `component`, where the other components keep the
recipe colour) and `{ "kind": "morph", "id": "<shape key>", "property": "weight" }`. A driven property cannot also have a track.
The camera is a target too: `{ "kind": "camera", "property": "eye" | "target", "component": "x" | "y" | "z" }` or `{ "kind": "camera", "property": "fov" | "roll" }` (fov in degrees, roll in radians, as in the camera tracks). A camera target has no `id`. Drivers apply after the camera tracks: the driver value replaces that eye or target component, fov or roll, and the other fields keep their track or recipe value. A camera property with a track cannot also have a driver, and a camera with a `focalLength` takes no fov driver. With no camera track, the recipe camera is the base.

An expression is JSON data and is never run as code. It is the motion context of the one expression language described in
[field expressions](mesh.md#field-expressions): the same operators with the same results, the same syntax, and limits of 64
parts and 8 levels. Where a field reads mesh attributes, a driver reads `"time"` (seconds) or a node
`{ "node", "property", "component", "space" }`, for example `{ "mul": ["time", 2] }`; vectors, attributes and noise are field
inputs and are rejected here with a message that says so. `sin` and `cos` take radians. One difference remains: `div` by zero
gives 0 in a field but is a non-finite result in a driver, which is an error, so a mistaken driver is reported.

### Driver targets

A driver can pose a named bone or fade a constraint. These forms work through the library and recipes; the MCP `scene_create` and `scene_apply` schemas list only the first five kinds below, so an agent cannot pass `bone` yet, and `scene_capabilities` does not list it. A node's visibility is not a driver target; animate it with a `visible` track.

| Target | Form | Value |
| --- | --- | --- |
| node | `{ "kind": "node", "id", "property": "translation" \| "rotation" \| "scale", "component" }` | metres, degrees (Euler XYZ), scale above 0 |
| bone | `{ "kind": "bone", "id": "<armature id>", "bone": "<name>", "property", "component" }` | as a node; the bone is the node `<prefix><name>` |
| material | `{ "kind": "material", "id", "property" }` | as listed above |
| light, morph | `{ "kind": "light" \| "morph", "id", "property" }` | intensity 0 to 100000, weight 0 to 1 |
| camera | `{ "kind": "camera", "property" }` | eye, target, fov, roll |
| constraint influence | the constraint's own `influence` field takes an expression | clamped to 0 to 1 |

```js
// An arm bone turns 10 degrees for each metre the node "lead" is moved.
const motion = {
  duration: 2,
  tracks: [{ kind: 'node', id: 'lead', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [4, 0, 0] }] }],
  drivers: [
    { target: { kind: 'bone', id: 'rig', bone: 'arm', property: 'rotation', component: 'z' }, expression: { mul: [{ node: 'lead', property: 'translation', component: 'x' }, 10] } },
  ],
};
```

A bone driver sets the pose of the bone node in step 3 of the evaluation order below, so constraints that read the bone see the driven value and skinning draws it. An unknown armature, bone or node is refused with the names the recipe has. A driven property cannot also have a track.

Left out on purpose. Modifier and mesh-stack parameters: the scene rebuilds a mesh at a new time only for the ocean time, through a track, so any other parameter would need a new rebuild path in the scene. A driver cycle cannot happen: every driver reads the pose from before drivers, so two drivers that read each other each see the base pose and give the same result at any time.

### Variables and custom properties

Besides `"time"` and a node read (a transform channel), an expression reads three more variables:

- `{ "custom": { "node", "name", "component" } }`: a custom property. `component` (`x`, `y`, `z`) is required for a vector or colour and
  not allowed for a number.
- `{ "distance": { "from", "to" } }`: the world distance between two nodes, in metres.
- `{ "rotationDifference": { "from", "to" } }`: the angle between their world rotations, 0 to 180 degrees.

`motion.properties` declares custom properties on nodes and bones (any node ID of the recipe or of an imported rig), at most 32:
`{ "node", "name", "kind": "number" | "vector" | "color", "value", "min", "max", "keys" }`. A number defaults to 0 within
-1e6 to 1e6, a colour to 0 to 1. Give either a constant `value` or up to 16 `keys` of `{ "time", "value" }` with rising times: the
property is linear between them and holds the first and last value outside. Every value must lie inside `min` and `max`. One
property can drive several parts:

```json
{ "duration": 2, "tracks": [],
  "properties": [{ "node": "lid", "name": "open", "min": 0, "max": 1, "keys": [{ "time": 0, "value": 0 }, { "time": 2, "value": 1 }] }],
  "drivers": [
    { "target": { "kind": "node", "id": "lid", "property": "rotation", "component": "x" }, "expression": { "mul": [{ "custom": { "node": "lid", "name": "open" } }, 90] } },
    { "target": { "kind": "light", "id": "point:0", "property": "intensity" }, "expression": { "sub": [1, { "custom": { "node": "lid", "name": "open" } }] } }
  ] }
```

Driver expressions and constraint `influence` expressions both read properties, so one property can fade a constraint in and out:
`{ "type": "copy_location", "node": "follower", "target": "lead", "influence": { "custom": { "node": "lead", "name": "fade" } } }`.
An influence is clamped to 0 to 1. A property is a pure function of the time, so seeking gives the same value as playing to it.

### Evaluation order

For any time, the pose is built in this order and keeps no state between samples, so seeking gives the same pose as playing
to that time:

1. For an asset, the selected clip, then `motion.layers`, then tracks.
2. IK, in list order.
3. Drivers. They read the pose from steps 1 and 2, so one driver never sees another's result. Camera drivers replace fields of the pose the camera tracks sampled at the same time.
4. Constraints, in list order. Each reads the pose the ones before it left. Expressions in `influence` read the pose from
   step 2.

Because each constraint sees only the ones before it, a list in the wrong order is refused. A constraint that reads a node
(its `target`, an armature `targets` entry or a custom space object) that a later constraint moves, or moves an ancestor
of, would use that node from before the move. A constraint whose owner sits under a node that a later constraint moves
would be carried away by its parent. The error names both constraints and which one to list first, such as
`Motion constraint 0 (copy_location on a) reads b, which motion constraint 1 (copy_location on b) moves later in the list`.
Constraints on the same owner are a stack and keep their order. A group where every order fails, such as two constraints
that read each other's owners, is not refused and runs in list order.

IK targets that follow a node see that node before drivers and constraints move it. Material drivers on an imported asset
read node values from the tracks and rest pose, not the clip.

## Authored rigs

A recipe `armatures` list holds skeletons. Each bone has a `name`, a `parent` (a bone name or `null`), a rest `head` in the
armature's own space and an optional `tail`; without one the tail is the mean of the children's heads. Instead of
`bones`, give `preset: "humanoid"` or `"quadruped"` and `fit: { node }` (a mesh node whose bounds size the rig) or
`fit: { bounds: { min, max } }`. `fit.landmarks` moves a bone head by name, or its tail as `<name>Tail`. Presets are
resolved to explicit bones when the recipe is read, so a stored recipe does not change when the mesh does. A humanoid
faces +Z with Y up and uses the `HUMANOID_BONES` names, so `retargetClip` maps it without overrides. Its knees sit a little
forward of the leg line and its elbows a little behind, so a two-bone solve without a pole folds them the right way.
A quadruped lies along Z and names its legs `leftFrontUpperLeg`, `rightHindFoot` and so on.

Every bone becomes a recipe node (ID is `prefix` plus the name; the armature root is a node with the armature's ID), parented
like the bones and carrying the `armature` field. Those nodes are regenerated from `armatures` each time the recipe is read, so edit
bones with `set-armatures`, not `set-node`. Node rotation tracks and `motion.ik` address bones like any node; rotation is local
to the bone head, and at rest it is the identity. Positive X rotation swings a hanging limb backward, so a thigh swings from
negative to positive and a shin folds with positive values.

A mesh node binds with `skin: { armature, maxInfluences, maxDistance, preserveVolume }`. To keep a twisted limb from narrowing, set `preserveVolume: true` for dual quaternion skinning. It defaults to false. Weights are the distance from each vertex to each bone
segment, `((nearest + softness) / (distance + softness))^4`, with the nearest four kept and normalised. Bone heat diffusion
is smoother where two limbs pass close but needs a sparse solve per bone; it exists as the opt-in library function `computeHeatSkinWeights` (docs/skinning.md), not wired to `skin`. This method depends only on
position, so vertices split at a hard edge get identical weights and seams never open. A vertex farther than `maxDistance`
(default a quarter of the rig's size) from every bone still binds to its nearest bones and is reported as unweighted.

To set weights by hand, give the mesh a `vertex_group` edit named after a bone. The weight is the share of each vertex that
bone takes, exactly, and what the painted bones leave goes to the automatic weights of the other bones: 0 keeps a vertex automatic, 1 makes it follow only
that bone, and shares above 1 in total are scaled down. To take a bone off a vertex, paint the bone that should hold it.
`scene_inspect` lists the bones set this way as `paintedBones` on the skinned node.
`scene_inspect` returns `rig` per armature with `skinned` (vertices and `unweightedVertices` per node), `bonesWithNoVertices`
and `jointAxisProblems` (`zero-length`, `straight-chain`, `knee-bends-backward`, `elbow-bends-forward`).

`scene_export_glb` writes the bones at rest, the skins and a clip named `motion` baked at 30 frames a second from tracks and
IK (bone nodes, and the node translation, rotation and scale tracks of other parts, as their world transform). In code, `scene.rigExport()` returns the `nodes` and `clips` options for `exportGlb`. Skinned parts render and export their
bone-driven shape; the node transform of a skinned mesh does not move it, move the armature instead. The `rigged-walker`
task in `bench/agent-modeling` builds and walks a character this way.

### Armature edit functions

Six library functions edit an armature without rewriting its bone list by hand. Each takes an armature and returns a new
one (the input is never changed), and every result is a valid `armatures` entry. They are library code, loaded on first use with
`const edits = await loadArmatureEdits()` from `crucible/addons/mesh`. They are not MCP tools: an agent still sets armatures through
the whole-list `set-armatures` operation, and you pass the result into it. `scene_capabilities` does not list them.

```js
const { extrudeBone, symmetrizeBones } = await loadArmatureEdits();
const withForearm = extrudeBone(armature, 'upperArm.L', { offset: [0, -1, 0], name: 'forearm.L' });
const both = symmetrizeBones(withForearm); // creates forearm.R and the rest of the right side
scene.apply([{ type: 'set-armatures', armatures: [both] }], { expectedRevision: scene.revision });
```

- `extrudeBone(armature, bone, { offset | length, name })`: a child that starts at the tail of `bone`. `offset` is the vector from its head to its tail; `length` follows the parent's direction.
- `duplicateBones(armature, bones, { suffix, offset })`: copies with unique names (`.copy` by default, then `.001`), moved by `offset`. A copy of a bone whose parent is also copied hangs from that copy.
- `subdivideBone(armature, bone, { cuts })`: `cuts` from 1 to 64 makes `cuts + 1` equal chained bones. The first keeps the name, the others are `name.001`, `name.002`, and the children of the old bone move to the last one.
- `fillBones(armature, from, to, { name })`: a child of `from` that runs from its tail to the head of `to`. `to` keeps its parent.
- `symmetrizeBones(armature, { axis: 'x', direction: 'positive' })`: copies the side-marked bones on one side of the plane through the armature origin to the other, creating or overwriting the opposite bone, with mirrored head, tail and parent links. A second call changes nothing.
- `renameBoneSides(armature, { bones })`: swaps the side marker of names (all marked bones, or the listed ones) and every parent link, and returns `{ armature, nameMap }`.

Side markers are `.L`/`.R`, `.l`/`.r`, `_L`/`_R`, `_l`/`_r`, `Left`/`Right` and a `left`/`right` prefix before a capital. Roll is carried only if you set it with the bone flag functions below, and nothing else is mirrored. A result gives every bone an explicit `tail`, so adding a child never moves the end of a bone that took it from its children. The bone limit
is 128 and every function names the value and what to pass when it refuses. Renaming does not touch meshes or motion: vertex groups
named after bones and node IDs in tracks, IK and constraints keep the old names, so use `nameMap` to rename them as well.

### Bone flag functions

Two pose frames exist, and the same numbers mean different poses in each. The rig (`createRigFromArmature`, `poseJointMatrices`, `applyPoseAsRest`, `motion` tracks and IK) gives every bone an identity rest rotation, so a pose rotation turns about armature-aligned axes. `boneRestMatrices` and `boneWorldMatrices` below put each bone's y axis along head to tail and read a pose in that frame. On a bone from (0, 1, 0) to (1, 1, 0) with a child, a 90 degree turn about x leaves the child's head at (1, 1, 0) in the rig and moves it to (0, 1, 1) in the bone frame. Convert with `bonePoseFromRigPose(armature, rigPose)` and `rigPoseFromBonePose(armature, bonePose)`: they conjugate each rotation by the bone's rest rotation (roll included) and turn the translation into the other frame, so both frames then give the same joint positions for bones with default inherit flags. A non-uniform scale cannot be written in a turned frame and is refused unless the bone's rest rotation is the identity; a rig translation on a connected bone is refused too. A positive roll is a right-handed turn about the bone's head to tail axis: with a bone along +y, a roll of 90 degrees puts the x axis at (0, 0, -1).

A bone can carry a roll, a connected pin, two inherit flags and a deform flag, and an armature can group bones into named collections. These are library functions: no recipe field, `set-armatures` key or MCP tool reaches them yet, `scene_capabilities` does not list them, and `normalizeArmatures` still refuses the new bone keys, so an agent cannot pass them over MCP today. Code that evaluates or exports an armature itself reads them. Load them on first use with `const flags = await loadArmatureBoneFlags()` from `crucible/addons/mesh`. Each edit takes an armature and returns a new one (the input is never changed), and a flag at its default is not written, so an armature that uses none is byte-identical to before.

```js
import { loadArmatureBoneFlags } from 'crucible/addons/mesh';

const flags = await loadArmatureBoneFlags();
let rig = flags.alignBoneRoll(armature, 'forearm.L', [0, 0, 1]); // z axis toward +z
rig = flags.setBoneInherit(rig, 'hand.L', { rotation: false });
rig = flags.setBoneConnected(rig, 'hand.L', true); // head moves to the forearm tail
const worlds = flags.boneWorldMatrices(rig, { 'forearm.L': { rotation: [0, 0, 0.7071068, 0.7071068] } });
```

- `setBoneRoll(armature, bone, radians)` and `alignBoneRoll(armature, bone, worldVector)`: roll turns the bone's x and z axes about its own y axis (head to tail); zero roll is the shortest turn from +y onto the bone. `alignBoneRoll` picks the roll that points the z axis as near the vector as it can, and refuses a vector along the bone. Heads and tails do not move, so every bone keeps its world rest position.
- `boneRestMatrices(armature)`: one 16-number column-major matrix per bone, origin at the head, carrying the roll.
- `setBoneConnected(armature, bone, connected)`: `true` moves the head onto the parent's tail and pins it; the bone keeps its tail, so its length changes, and every bone gets an explicit tail so nothing else moves. Unpinning (`false`) adds no tails. A pose translation on a connected bone is ignored by `boneWorldMatrices`. `connectedBoneProblems` lists connected bones whose head has drifted off the parent tail.
- `setBoneInherit(armature, bone, { rotation, scale })`: `rotation: false` makes the bone ignore the turn of its parent's pose, `scale: 'none'` its scale (`'full'` is the default). The head still rides the parent. A parent's scale is read from the lengths of its pose change axes, which is exact for scale along the axes the parent turned with.
- `boneWorldMatrices(armature, pose)`: a pose is an object of bone name to `{ translation, rotation, scale }`, each field optional, acting in the bone's own rest frame. An empty pose gives the rest matrices. Parents must come before children.
- `setBoneDeform(armature, bone, deform)`, `nonDeformingBones(armature)`, `computeDeformSkinWeights(armature, options)` and `dropNonDeformingInfluences(armature, geometry)`: a bone marked `deform: false` gets no weight when binding (the options are those of the automatic binding in `rig.js`, with one segment per bone), `dropNonDeformingInfluences(armature, geometry, { onOrphan })` strips and renormalises existing skin weights; a vertex whose only weight was on a non-deforming bone is bound fully to the nearest deforming bone by distance to its head to tail segment (a tie goes to the lower bone index), or with `onOrphan: "error"` it throws naming the first such vertex and the count, so no changed vertex ends with a weight sum of 0 (the summary reports `changedVertices` and `reboundVertices`), and the list lets an exporter drop those bones. glTF export and the skinning shader are unchanged and ignore the flag.
- `stripBoneFlags(armature)`: the armature without roll, connected, inherit, deform and envelope keys and without collections, so it passes `normalizeArmatures` and can go into a recipe `set-armatures` edit. Connecting has already moved heads; stripping keeps them where they are.
- Collections: `addBoneCollection(armature, name, { visible })`, `removeBoneCollection`, `setBoneCollectionVisible`, `assignBonesToCollection`, `unassignBonesFromCollection` and `visibleBones(armature)`. A bone may be in several collections. A bone shows when it is in no collection or in at least one visible one. At most 32 collections, names of 1 to 64 characters, and each holds only bones of the armature.

Not built: bendy bones.

### Bone envelope weights

Each bone can carry an envelope, and `computeEnvelopeSkinWeights` turns the envelopes into skin weights for a mesh. A vertex inside the capsule around a bone's head to tail segment gets full weight from that bone, the weight falls smoothly to zero over the envelope distance beyond it, and the weights of the bones that reach a vertex are scaled to sum to 1 (4 bones at most, the heaviest kept). The result has the layout the skinning functions take, joint = bone index, so it goes straight into them. Library only: no recipe field, `set-armatures` key or MCP tool reaches it, `scene_capabilities` does not list it, and `normalizeArmatures` refuses the envelope keys (`stripBoneFlags` removes them). Load it on first use with `loadArmatureEnvelopes()` from `crucible/addons/mesh`.

```js
import { loadArmatureEnvelopes } from 'crucible/addons/mesh';

const { setBoneEnvelope, computeEnvelopeSkinWeights } = await loadArmatureEnvelopes();
let rig = setBoneEnvelope(armature, 'upper_arm.L', { headRadius: 0.06, tailRadius: 0.05, distance: 0.04 });
rig = setBoneEnvelope(rig, 'forearm.L', { headRadius: 0.05, tailRadius: 0.04, distance: 0.04, weight: 1.5 });
const { skinIndices, skinWeights, unreached } = computeEnvelopeSkinWeights(rig, mesh.positions, { onUnreached: 'nearest' });
const skinned = { ...mesh, skinIndices, skinWeights };
```

- `setBoneEnvelope(armature, bone, { headRadius, tailRadius, distance, weight })` returns a new armature. The tail radius defaults to the head radius, the distance to 0 (a hard edge) and the weight multiplier to 1 (not written). Radii and distance are finite numbers from 0 to 1,000,000 and the multiplier from 0 to 100. `bonesWithEnvelope(armature)` lists the bones that have one.
- The capsule radius runs linearly from the head radius to the tail radius, measured at the nearest point of the segment. A zero-length bone is a sphere of its head radius. Where a vertex is `d` from the segment and the radius there is `r`, the weight is 1 when `d <= r`, 0 when `d >= r + distance`, and in between `s * s * (3 - 2 * s)` with `s = (r + distance - d) / distance`. With `r = 0.5` and a distance of 1, a vertex 1.0 away has `s = 0.5` and weight 0.5.
- The multiplier scales a bone's weight against the other bones that reach the same vertex: a vertex that only one bone reaches is bound fully to it whatever the multiplier, and 0 takes the bone out. A bone with no envelope or with `deform: false` gives no weight. A vertex inside one capsule and in the falloff band of another shares weight with it, so keep envelopes of neighbouring bones from overlapping where a part must move rigidly.
- `onUnreached` says what a vertex that no envelope reaches gets: `'nearest'` (default) binds it fully to the nearest deforming bone by distance to its segment (a tie goes to the lower bone index), `'zero'` leaves its four weights at 0, `'error'` throws naming the first such vertex and the count. `unreached` lists those vertices in every case.
- At most 20,000,000 vertex and bone pairs per call (100,000 vertices with 200 bones; an armature holds at most 128 bones, so 156,250 vertices). 100,000 vertices against 128 bones take about 0.45 s locally; a larger call is refused with the vertex count to pass instead.

### Pose functions

Library functions keep a pose three ways: make it the new rest, store it as a named record that you blend or mirror, and copy it onto later keys of the motion tracks. They take plain data and return new data (the inputs are never changed). Load them on first use with `const poses = await loadPoseLibrary()` from `crucible/addons/mesh`. They are not MCP tools and `scene_capabilities` does not list them, so an agent cannot call them over MCP today. The results go into operations an agent already has: `set-armatures` for a new rest and `set-motion` for tracks.

A pose is an object of bone name to `{ rotation, translation, scale }`, every field optional. `rotation` is a unit quaternion `[x, y, z, w]`, `translation` is added to the bone's rest offset from its parent head, and `scale` multiplies. A bone left out is at rest.

```js
import { loadPoseLibrary } from 'crucible/addons/mesh';

const { applyPoseAsRest, capturePose, applyPoseRecord, flipPoseRecord, propagatePose } = await loadPoseLibrary();
const bend = { 'forearm.L': { rotation: [0, 0, 0.7071068, 0.7071068] } }; // 90 degrees about z

// The pose becomes the rest: heads and tails move, and the skinned vertices move with them.
const { armature: bent, meshes } = applyPoseAsRest(armature, bend, { meshes: [{ positions, skinIndices, skinWeights }] });

// Store a pose, mirror it onto the right arm and blend it in at half strength.
const record = capturePose(armature, bend, { name: 'raise' });
const rightHalf = applyPoseRecord({}, flipPoseRecord(record), { weight: 0.5 });

// Copy the value at 1 s onto every later key of the forearm tracks, then hand both results to the scene.
const tracks = propagatePose(motion.tracks, { bone: 'forearm.L', fromTime: 1, mode: 'allKeys' });
scene.apply([
  { type: 'set-armatures', armatures: [bent] },
  { type: 'set-motion', motion: { ...motion, tracks } },
], { expectedRevision: scene.revision });
```

- `applyPoseAsRest(armature, pose, { meshes, preserveVolume })`: `preserveVolume: true` (default false) blends the joints as dual quaternions so a twisted limb keeps its width, see [volume preserving skinning](https://crucible.codepawl.com/skinning.md#volume-preserving-skinning-for-baked-poses). Returns `{ armature, meshes }`. Each head and tail goes where the pose puts the bone (a tail is its rest tail carried through the posed bone matrix, so a scale stretches it). A mesh is `{ positions, skinIndices, skinWeights }` in armature space, 4 influences per vertex, with bone indices of this armature. Its positions come back as a `Float32Array` deformed by the pose and its weights are unchanged. The skinning is the engine's own linear blend: each vertex takes the weight-normalized sum of its joint matrices, `pose world * inverse(rest world)`, computed by `skinnedWorldPositions` of `src/skinning-pose.js`. The identity pose on the result shows the vertices the old rest showed with the pose. `poseJointMatrices(armature, pose)` returns that palette, one 4 x 4 per bone. A bone stores a head and a tail only, so the new rest keeps no twist about the bone and no scale: both stay in the deformed mesh, and a later pose still turns about the armature axes. `applyPoseRecord` does not know the armature, so a record bone the armature lacks passes into the pose and is refused only when that pose is used.
- `capturePose(armature, pose, { name, bones })`: `{ name, bones }` where `bones` maps a bone name to `{ rotation, translation, scale }`, plain JSON, for the listed bones or all of them.
- `applyPoseRecord(pose, record, { weight, bones })`: returns a new pose. `weight` is 0 to 1 (default 1). Rotation takes the shortest quaternion slerp, so half way from rest to 90 degrees about z is `[0, 0, 0.3826834, 0.9238795]`. Translation and scale blend linearly, and bones the record does not name keep their values.
- `flipPoseRecord(record)`: mirrors across x and swaps the side of the names (`arm.L` to `arm.R`, `_l`/`_r`, `Left`/`Right`, the rules of `renameBoneSides`). A rotation `[x, y, z, w]` becomes `[x, -y, -z, w]`, so `arm.L` at +30 degrees about z gives `arm.R` at -30 degrees about z, and translation x flips. Bones without a side keep their name.
- `propagatePose(keys, { bone | bones, fromTime, mode, toTime })`: `keys` is the list of motion tracks and `bone` or `bones` are node IDs, the way a track's `id` names them. It copies the value the translation, rotation and scale tracks of those nodes have at `fromTime` (a key's own value, or a linear blend of its neighbours: slerp for rotation, held for `STEP`) onto later keys. `mode` `nextKey` (default) changes the first later key of each track, `allKeys` every later key, `toTime` the later keys up to and including `toTime`. Times stay, the tangents of a changed key become zero so the copied pose holds, other tracks come back unchanged, and a node with no such track is refused with the node IDs that have one.

Limits are the existing ones: at most 128 bones, 128 tracks and 256 keys per track. Every function names the value and what to pass when it refuses.

### Key handle and copy and paste functions

Library functions set how a keyed curve leaves and enters each key, and copy keys from one set of channels into another. They take plain motion tracks and return new tracks (the inputs are never changed). Load them on first use with `const keys = await loadKeyHandles()` from `crucible/addons/mesh`. They are not MCP tools and `scene_capabilities` does not list them, so an agent cannot call them over MCP today. The results go into `set-motion`.

A handle is the slope (value change per second) a `CUBICSPLINE` key leaves with (`outTangent`) and arrives with (`inTangent`). A key can also hold a `handleType`, which `set-motion` does not accept yet: pass the tracks through `stripKeyHandleTypes` first. The sampler never reads the field, so a track without it samples exactly as before.

| Type | What the handles do |
| --- | --- |
| `free` | Stay as they are; each side moves alone. |
| `aligned` | Share one slope, so they stay on one line when one moves. |
| `vector` | Point at the neighbouring keys, so a segment between two vector keys is a straight line. |
| `auto` | Take the slope that runs through the two neighbours; flat at the first and last key. |
| `auto_clamped` | Like `auto`, but flat at a peak or dip and limited to three times the smaller neighbouring chord slope, so the curve stays between its two key values. |

```js
import { loadKeyHandles } from 'crucible/addons/mesh';

const { setKeyHandleTypes, moveKeyHandle, copyKeys, pasteKeys } = await loadKeyHandles();

const track = {
  kind: 'node',
  id: 'lamp',
  property: 'translation',
  interpolation: 'LINEAR',
  keyframes: [
    { time: 0, value: [0, 0, 0] },
    { time: 1, value: [0, 2, 0] },
    { time: 2, value: [0, 1, 0] },
  ],
};

// Smooth the curve without overshoot, then pull one handle (the key becomes aligned).
const smooth = setKeyHandleTypes(track, { type: 'auto_clamped' });
const pulled = moveKeyHandle(smooth, { time: 1, side: 'out', slope: [0, 4, 0] });

// Copy 0 to 2 s of the left arm and paste it 3 s later onto the right arm, mirrored.
const tracks = [{
  kind: 'node',
  id: 'arm.L',
  property: 'rotation',
  interpolation: 'LINEAR',
  keyframes: [
    { time: 0, value: [0, 0, 0, 1] },
    { time: 2, value: [0, 0.7071, 0, 0.7071] },
  ],
}];
const record = copyKeys(tracks, { channels: [{ id: 'arm.L', property: 'rotation' }], fromTime: 0, toTime: 2 });
const mirrored = pasteKeys(tracks, record, { offset: 3, flip: true, mode: 'replace_range' });
```

- `setKeyHandleTypes(track, { type, times })`: sets the type of the keys at `times` (every key when left out) and recomputes their handles; the track becomes `CUBICSPLINE` and needs two keys and no per-key `easing`. Other keys keep their handles.
- `refreshKeyHandles(track)`: recomputes every `auto`, `auto_clamped` and `vector` key, for use after a value moved.
- `moveKeyHandle(track, { time, side, slope })`: `side` is `in` or `out`, `slope` a number or one number per value component. A `free` key changes one side, an `aligned` key both; a `vector` key becomes `free` and an `auto` key becomes `aligned`.
- `copyKeys(tracks, { channels, fromTime, toTime })`: keys between the two times (inclusive) of the listed `{ id, property }` channels (all tracks by default) as one JSON record. A range with no key is refused.
- `pasteKeys(tracks, record, { offset, mode, flip, into })`: adds `offset` seconds to each key time and puts the keys in `into` (one `{ id, property }` per copied channel, the source channel by default; a missing track is created). `mix` (default) keeps existing keys and replaces one at an identical time; `replace_range` first clears every key from the first to the last pasted time. `flip` pastes onto the opposite side with `oppositeSideName` (`arm.L` to `arm.R`) and mirrors rotation and translation across x. Keys stay sorted, the handles of automatic keys are recomputed, and a channel with another number of values per key is refused with the size to pass.

Things to know:

- On a rotation (quaternion) track the handle types apply to each component alone and the sampler normalises afterwards, so `auto_clamped` does not promise that a rotation component stays between its two key values.
- A key counts as at the same time as another within 1e-9 s; that is the tolerance for replacing a key on paste. A track with two keys that close is refused by `setKeyHandleTypes`, `refreshKeyHandles` and `moveKeyHandle`, with both key indices.
- Pasting linear or step keys into a spline track turns them into `auto` keys. Pasting spline keys into a linear or step track drops the handles.
- A `vector` key straightens a segment only when the key at the other end is `vector` too.
- `auto` uses the slope between the two neighbour keys and flat handles at the first and last key.
- A `camera`, `sun`, `environment` or `effects` track has no `id`, as in a motion recipe: name its channel as `{ kind: 'camera', property: 'eye' }`. The other kinds need an `id`.
- `setKeyHandleTypes` refuses a `visible` track, which steps between shown and hidden and cannot be a spline. Converting a `LINEAR` rotation track flips a quaternion to the sign of the key before it when the two point away from each other, which is the same rotation, so the spline does not pass through the zero quaternion. Pasted keys that land on one time after the offset and the clamp at 0 are refused.
- Converting a `LINEAR` track to a spline gives every key both handles. A key you did not pick gets the slopes toward its neighbours, so a segment between two such keys keeps the shape it had. A spline also needs two keys, and `moveKeyHandle` refuses a track whose key carries an `easing`, as `setKeyHandleTypes` does.
- Pasting into a spline track that would end with one key is refused. A new track takes the kind of the copied channel unless `into` names one, and its keys must have the value size of the property (3 for `translation`, 4 for `rotation`). A visibility track without `interpolation` is copied as `STEP`.
- `pasteKeys` refuses a record whose `size` is not a whole number matching each key value, whose key times do not rise strictly, or whose values or tangents hold a number that is not finite. The error names the channel and key index.

Limits are the existing ones: at most 128 tracks and 256 keys per track.

### In-between functions for keys

Four library functions make the keys between two poses. Load them with `const inbetweens = await loadKeyInbetweens()` from `crucible/addons/mesh`. Like the handle functions above they take plain motion tracks, return new data and never change their input, and no MCP tool or `scene_capabilities` entry reaches them yet. Each returns `{ tracks, report }`.

| Function | What it does | `factor` |
| --- | --- | --- |
| `breakdownKeys(tracks, { time, factor, selection })` | Adds a key at `time` (or replaces the value of the key already there) between the previous and the next key. | -0.5 to 1.5, default 0.5: 0 is the previous value, 1 the next, a little past either end overshoots |
| `pushKeys(tracks, { selection, factor })` | Moves each key away from the straight line between its two neighbours: line + (value - line) * (1 + factor). | 0 to 4 |
| `relaxKeys(tracks, { selection, factor })` | Moves each key toward that line: line + (value - line) * (1 - factor). | 0 to 1, where 1 lands on the line |
| `blendToNeighbourKeys(tracks, { selection, factor })` | Moves each key toward a neighbour: -1 gives the previous key's value, 1 the next key's, 0 changes nothing. | -1 to 1 |

```js
import { loadKeyInbetweens } from 'crucible/addons/mesh';

const { breakdownKeys, pushKeys, relaxKeys } = await loadKeyInbetweens();

const track = {
  id: 'ball',
  property: 'translation',
  interpolation: 'LINEAR',
  keyframes: [
    { time: 0, value: [0, 0, 0] },
    { time: 1, value: [0, 10, 0] },
    { time: 2, value: [0, 0, 0] },
  ],
};

// Keys (0, 0), (1, 10), (2, 0) on the height: breakdown at 1.5 gives 5, push by 1 gives 20, relax by 0.5 gives 5.
const { tracks, report } = breakdownKeys([track], { time: 1.5 });
const higher = pushKeys([track], { factor: 1 });
const softer = relaxKeys([track], { factor: 0.5, selection: [{ id: 'ball', property: 'translation', times: [1] }] });
console.log(tracks[0].keyframes[2].value, report.insertedKeys, higher.report.skippedEndKeys, softer.tracks.length);
```

- `selection` is a list of `{ id, property, kind?, times? }`. `times` lists key times; left out it means every key of that channel. With no `selection` every key of every track is chosen. `breakdownKeys` takes whole channels, so `times` there is refused.
- The line in push and relax is the straight line between the two neighbours as it stands at the key's time, so uneven spacing counts: neighbours (0, 0) and (3, 12) put the line at 4 for a key at 1. A key at (1, 10) there goes to 16 with push 1, to 7 with relax 0.5 and to 4 with relax 1.
- Neighbours are the keys of the input track, so a run of chosen keys does not feed into itself. The first and last key of a track have no two neighbours: push and relax leave them alone and count them in `report.skippedEndKeys` (blend skips only the end that lacks the neighbour it needs). `report.changedKeys` counts keys whose value changed.
- A rotation track (property `rotation`, four values) works on quaternions. Breakdown and blend use the shortest-arc slerp, so a breakdown at 0.5 between identity and a quarter turn about y is an eighth of a turn about y. Push and relax take the slerp of the neighbours as the line, write the key's rotation relative to that line, multiply its angle by 1 + factor (push) or 1 - factor (relax) and apply it on the line again; results are unit length.
- On a spline track a breakdown inserts the straight-line value between the two neighbouring keys, not the value on the curve. An option the tool does not know, such as `foo`, is refused with the list of valid ones.
- A changed track has its keys sorted and the handles of its `auto`, `auto_clamped` and `vector` keys recomputed with `refreshKeyHandles`; `free` and `aligned` handles are left as they are. A new breakdown key on a spline track gets an `auto` handle (remove `handleType` with `stripKeyHandleTypes` before `set-motion`). Key times never change except the one inserted by `breakdownKeys`; tracks that are not chosen come back as copies with identical bytes.
- A `time` at or before the first key, or at or after the last key, of a chosen track is refused with the span to pass. A factor outside its range, a `times` value that is not a key time and a track at 256 keys are refused with what to pass.

## Internal sampling helpers

`normalizeAgentMotion(input, recipe)` returns canonical plain JSON, or `null` for absent motion.
It copies values, sorts keyframes, and rejects duplicate times, unknown fields, missing references, and duplicate target properties.
References must exist in the final recipe after the entire edit batch.

`compileAgentMotion(motion, recipe)` returns a retained sampler, or `null` for absent motion.
The sampler copies its inputs and reuses the existing animation core and camera path implementation.
Its `sample(time)` method returns `{nodes, materials, camera}`.
The node and material maps contain patches keyed by recipe IDs.
Vector patches use retained `Float64Array` values, while scalar patches use numbers.

Camera vectors use retained `Float32Array` values to validate rounded poses.
The camera output is `null` when no camera tracks exist.

Outputs are borrowed staging buffers.
Callers must copy them before retaining a pose and must not mutate the returned maps, patches, or arrays.
A failed sample leaves previously published sampler outputs unchanged.
The caller must validate composed hierarchy transforms, geometry bounds, and renderer constraints before publishing the rendered pose.
This helper does not regenerate geometry or bind directly to renderer parts.

## Sampling and state

Sampling uses absolute time and does not depend on previous seeks.
Nonlooping clips clamp to the duration, while looping clips wrap modulo the duration.
Sample times must be finite and within zero and 3600 seconds.
Cubic scale and material overshoot fails validation rather than silently clamping.

Material samples retain the agent material domain, including roughness zero.
Combined emission and emissive color must remain within Float32 radiance limits.
Unlit materials also obey the HDR radiance ceiling.

Camera samples reject coincident eye and target positions, invalid up directions, and invalid lenses.

Authoring changes belong in revisioned recipe transactions.
Transient sampling must preserve the canonical recipe, source revision, topology revision, and checkpoint contents.
Checkpoint restore must reconstruct bindings from the restored recipe.
Job snapshots must retain authored motion independently of imported animation and renderer shader time.
Release `0.8.0` reuses this motion contract for [imported character joints](agent-character-motion.md).
The helper does not implement mixer controls, facial morph tracks or live playback clocks.

## Physics beside motion

A recipe can also carry a `physics` section (see "Recipe physics" in `docs/physics.md`). It is recorded once with Rapier and played back through the same `sampleMotion(time)` and MCP `motionTime`, so one seek moves tracks, IK and bodies together.
A body node takes its pose from the recording. A node cannot have a body and a motion translation or rotation track, and a scene may have physics without any motion tracks.

## Bounds and checks

The controller accepts durations between 0.1 and 30 seconds.
A motion requires at least one track or driver (or an IK solver, constraint, layer, spring or drive); `tracks` can be left out of a motion made of drivers alone. An empty `tracks` array is refused. A placed `asset.clip` does not need a motion: it plays on scene time when a render job sets `settings.motion` (see agent-render-jobs).
It can contain at most 128 tracks, 256 keys per track, and 2048 keys in total.
Values and tangents must remain finite at Float32 precision.
The scene integration must also enforce its total recipe byte budget.

1. Run `node --test tests/agent-motion.test.js tests/motion-bake.test.js`.

The CPU tests cover curves, looping, references, bounds, backward seeks, retained buffers, and failed sample publication.
Native rendering and published MCP verification belong to the integration layer.
