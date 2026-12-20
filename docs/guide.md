# Crucible guide

Build a scene once. Make it interactive. Export the frame or film.

Crucible is an open, optimized 3D engine that you run in your own pages, with shared geometry, deterministic animation and a bounded media pipeline.

## Simulate a free surface with FLIP

Import `createWebGpuFlip` from `@codepawlhq/crucible/addons/glaze-webgpu`. Markers carry positions and velocities between steps. Each step rebuilds the wet cells and transfers momentum to grid faces. The solver applies gravity, solves for pressure and transfers velocity changes back to the markers.

```js
const water = createWebGpuFlip(device, {
  size: [32, 32, 32], origin: [0, 0, 0], cellSize: 0.01,
  solid: new Uint32Array(32 ** 3), particles, frequency: 120,
  iterations: 24, blend: 0.96,
});
water.advance(5);
// Draw water.count instances from water.particles.
water.reset();
water.dispose();
```

Store eight floats per marker in a Float32Array. Use position in metres, age in seconds, velocity in metres per second and a final slot for the magnitude of the velocity change. Index the solid mask with `x + width * (y + height * z)`. Nonzero cells and the outer wall block motion. Start all markers inside open cells.

The blend ranges from PIC at zero to FLIP at one. The optional source uses the same marker layout. Set particlesPerSecond to recycle markers in rotation through that source. Pass false as the second argument to advance to pause recycling. This keeps the marker count constant.

Occupied volume can drift with marker spacing and grid resolution. The solver uses voxel collisions and caps speed at 5 metres per second by default.

## Refine pressure along a static triangle mesh

Pass `meshPressure: true` to `createTriangleBins` and `refinePressure: true` to `createWebGpuFlip`. The solver splits each interior cell that intersects a triangle and has an open face into eight children. A 9 mm grid gives 4.5 mm children. The mesh determines the layout once. Water occupancy determines which parents participate at each step.

The local solve samples each shared child face with four triangle sweeps. It holds the coarse flux fixed at the outer edges of the refined region. After 16 weighted Jacobi iterations, the solver transfers a velocity correction to the particles. The coarse pressure remains unchanged during this step.

`volume.refinement` is null when no cells qualify. Otherwise, `count` includes dry children. The first three floats in each four-float `openings` record give the open fractions on the positive X, Y and Z faces. The GPU buffer `residual` holds two floats per child for flux imbalance before and after projection. The four floats in `field` hold the velocity correction and the local pressure in pascals.

With `adaptive` and `strands` enabled, the surface pass searches along the falling trajectory for particles moving in the same direction. It extends the surface toward their center and stops at the first mesh contact.

### Follow moving water near the mesh

Set `movingPressure: true` alongside `refinePressure: true` to let moving water trigger a second split. Each step checks local speed, wall intersections and differences in face flux. Where the flow warrants another split, eight grandchildren share the child boundary flux. The solver samples their twelve internal links against the mesh and transfers the resulting pressure gradient to the particles.

A 9 mm grid now reaches 2.25 mm near the wall. The solver reserves space for the static mesh region and reuses it when the water moves.

The first level keeps its original buffer layout. After those records, each child has three more four-float records. The first contains the open link mask, squared flux errors before and after projection, and speed. A zero mask means the second split is inactive. The other two records hold the eight pressure corrections in velocity units. Read them only for active splits.

### Refine the entire stream

Pass `wetCellBudget` with both pressure options enabled. The GPU maps occupied interior cells after each coarse projection, including water away from the mesh. A 9 mm grid with this setting uses 4.5 mm cells throughout the stream. Local motion and flux differences determine which cells split again to 2.25 mm.

The budget counts coarse cells and cannot exceed the smaller of the grid size and 262144. The GPU buffer `volume.refinement.wetCount` holds the number requested in the last step as one unsigned integer. If demand exceeds the budget, the remaining cells keep their coarse solution. Increase the budget if this happens, since assignment order can vary between steps.

The surface pass bends narrow strands along the flow and checks the path to each density sample against the rock triangles. It also rejects surface quads whose edges or shared diagonal cross the mesh.

## Resolve pressure and narrow streams near rock

Set `meshPressure: true` in `createTriangleBins` to estimate the open fraction of each link between neighbouring pressure cells.
The sampler projects faces onto eight by eight points per link and counts overlapping triangles once.
Pass these bins to `createWebGpuFlip` as `triangles`.
The velocity divergence and pressure iterations use the same weights, and a fully blocked face has zero normal speed.
Pressure still has one unknown per fluid cell, so disconnected pockets inside one cell share a pressure.

Set both `adaptive` and `strands` to true in `createWebGpuFlipMesh` to connect narrow streams.
The shader checks the direction of nearby markers ahead and behind each marker.
It extends the density kernel along coherent flow in sparse areas.
The existing triangle sweep limits that extension at walls.

## Slide liquid over a triangle mesh

Use `createTriangleBins({ size, origin, cellSize, meshes })` to index static triangles in world coordinates.
Each mesh supplies `positions` in metres and `indices` in groups of three.
Pass the returned object as `triangles` to `createWebGpuFlip`.
Use its mask to exclude seeds at the wall.
Keep the mask out of `solid` so markers can enter the open portion of each boundary cell.
Keep separate solid cells for the container and any filled interior.

The solver uses the grid for pressure and to find nearby faces.
It tests each marker segment against those faces from both sides.
A hit removes inward velocity and retains most tangential velocity.
The solver allows four contacts per substep and offsets the centre by four micrometres to reduce repeated hits.
This models point markers against static triangles.

Pass the same volume to the mesh and splash passes.
The mesh limits streak length along the velocity axis at a face hit.
Secondary spray ends on contact.
The counter in `volume.contacts` includes repeated contacts and resets with the volume.

## Track thin water films and solid boundaries

Build a mask with `createSolidShell({size, origin, cellSize, meshes})`.
It marks cells that intersect indexed triangles, including vertical faces.
Merge the mask into the FLIP solid grid before seeding markers.
Pass the resulting `volume` to `createWebGpuFlipMesh` so the density samples respect those same boundaries.
Keep the volume alive while using the mesh. This is a shell, so enclosed interiors need separate filling when seeding.

Call `createSurfaceFilm({positions, indices, capacity})` on each moving surface.
Use world coordinates in metres and update the positions in place before advancing.
The solver keeps the original triangle areas and welds coincident texture seams.
Use it for rigid motion and small deformations.

Call `deposit(point, amount, radius)` with cubic metres of water and a footprint radius in metres.
The return value is the excess volume to keep in the bead.
Call `advance(seconds)` and read `depth` in metres per vertex.

The CPU solver transfers water along edges under gravity and capillary pressure.
The flux depends on thickness cubed and inversely on viscosity.
Capacity limits the film depth, and evaporation removes a specified depth per second.
Call `reset()` before replay.

## Set viscosity and surface tension

Pass `viscosity: 0.001` in pascal seconds and `surfaceTension: 0.072` in newtons per metre to both `createWebGpuFlip` and `createSurfaceRunoff`.
Both default to zero. The solver assumes a density of 1000 kilograms per cubic metre.
Set `markersPerCell` to the particle count in a full cell. The default is eight.

The optional GPU passes smooth the particle count and compute interface normals and curvature.
The solver diffuses face velocities and applies the surface force before pressure projection.
Increase `frequency` if the explicit stability check rejects a material.
Features smaller than a cell rely on the bead model.

For runoff, return a number from zero to one from `wetting(drop)` to control adhesion and viscous drag.
The bead model uses a damped quadrupole oscillation and estimates rim release from capillary and viscous times.
An explicit `rimDelay` overrides this estimate.
Use `1 - drop.deformation` as the vertical scale with a positive lower bound and compensate both horizontal axes to preserve volume.
This approximation omits thin films and contact line breakup.

## Follow water across moving surfaces

Use `createSurfaceRunoff({ tree, level, onLand })` with the packed splash hierarchy and the pool height in metres.
Call `deposit(hit)` to leave a bead at a contact point.
Before calling `advance(seconds)`, refit the tree and move attached beads with their supporting object.
Read `drops` to draw the beads and call `reset()` when rewinding.

The CPU solver samples upper faces below each bead and integrates gravity and drag in steps of at most 1/192 second.
It merges touching beads on the same surface and follows free flight across gaps.
It cannot track a bead around an underside.
The optional `acceleration(drop)` supplies extra horizontal acceleration in metres per second squared.
Use `rimDelay(drop)` to pause a bead for a few hundredths of a second before release.

Use `onDetach(drop)` and `onTransfer(drop, nextSurface)` to track changes of support.
In `onLand(drop)`, call `splash.ripple(drop.x, drop.z, strength)` before the next splash update.
Strength ranges from zero to four.
The wave grid rejects points outside its interior and clears queued impulses on reset.

## Catch spray on moving objects

Pass an optional obstacles storage buffer to createWebGpuFlipSplash. Use the same preorder triangle hierarchy as traceWaterScene. Store a nonnegative surface identifier in the fourth component of each triangle's first vertex. Update the hierarchy whenever a surface moves.

Each step tests the droplet path against triangle faces with a radius offset. The nearest face before the pool absorbs the droplet. This approximation excludes separate edge and corner tests. Geometry stays fixed between hierarchy updates.

Await splash.readContacts() after submitting work. The result contains position, normal, radius, velocity, marker and surface for each hit in marker order. Read before more than 512 contacts accumulate. The caller retains ownership of the obstacle buffer.

Use createSplashFloat(radius, frequency, damping) for a floating object. Pass horizontal offsets in metres and a downward velocity change to strike(x, z, impulse). Call advance(seconds) to obtain height in metres and pitch and roll in radians. Apply that motion around the support centre to the object and its passengers. Reset both the float and the splash solver on rewind.

## Scatter spray and waves from FLIP contacts

Set adaptive to true on createWebGpuFlipMesh to shorten sparse marker footprints. This adds a local population pass before surface extraction. The default is false.

Use createWebGpuFlipSplash from the WebGPU addon to detect downward crossings of a horizontal pool. The origin gives the lower x and z bounds in metres. Level sets the contact height. Fraction controls how often an impact launches a droplet. Threshold sets the minimum falling speed in metres per second.

```js
const splash = createWebGpuFlipSplash(device, {
  volume: water, origin: [0, 0], width: 0.32, level: 0.08,
  size: 256, fraction: 0.15, threshold: 0.5,
});
water.advance(4, true, splash.update);
splash.draw(pass);
```

The update callback runs after every solver step. Bind a six vertex instanced pipeline before drawing. Each instance holds position and radius followed by velocity and a variation seed in two float32x4 attributes. The waves buffer stores height, vertical motion per step, foam and local impact strength. Ballistic spray returns energy to the wave grid. These visual droplets do not remove mass from the solver. Scene collisions require an obstacle buffer.

On rewind, call water.reset() and submit splash.reset(encoder) before advancing again. Call splash.dispose() to release its buffers.

## Trace rays through moving water

Import `webGpuFlipRefraction` from `@codepawlhq/crucible/addons/glaze-webgpu` and include the WGSL string in your shader. Bind mesh.grid at group 0 binding 10 and mesh.density as read only storage at binding 11. Run mesh.update before tracing. Set the optional mesh rounding parameter between zero and one to shorten and round elongated marker tips. Zero preserves the original kernel.

Call `traceFlipRefraction(point, incident, outward, 1.333)` at the visible surface with unit vectors in world coordinates. Orient the normal against the incoming ray. The shader samples the density field in half cell steps and refines the exit by bisection. The original function allows one internal reflection and up to 48 steps per segment. Use traceFlipBounces with a fifth unsigned argument for up to six total internal reflections. The reflections field records the actual count. Use the path length for absorption and supply a scattering colour when escaped is false.

Call `traceWaterScene(origin, direction, light, limit)` with the outgoing ray, a unit light vector and a distance limit. Bind a preorder bounding volume hierarchy at binding 5 as read only storage. Each node starts with two float32x4 vectors for the minimum and maximum corners. Their fourth components hold the absolute escape index in vectors and the triangle count. Each leaf stores three world positions per triangle with linear red, green and blue in the fourth components. The function visits up to 384 nodes and returns shaded RGB with hit distance in the fourth component, or zero on a miss.

## Build an indexed FLIP mesh for multiple views

Import `createWebGpuFlipMesh` from `@codepawlhq/crucible/addons/glaze-webgpu`. The compute passes accumulate density around each moving marker and extract a surface net in world coordinates. The grid covers the region from origin through origin plus (size minus one) times cellSize. Its outer samples stay empty.

```js
const mesh = createWebGpuFlipMesh(device, {
  particles: water.particles, size: [96, 96, 96], origin: [0, 0, 0],
  cellSize: .003, radius: .006, level: .65, exposure: .005,
});
mesh.update(encoder);
// In each render pass, bind a triangle list pipeline before drawing.
mesh.draw(pass);
```

Update once per simulation frame before rendering any view. Use two float32x4 vertex attributes at byte offsets 0 and 16 with a stride of 32 bytes for position and normal. The mesh owns its GPU buffers. Call mesh.dispose() when finished. The caller retains the particle buffer.

Set radius in metres and exposure in seconds. Exposure stretches the density kernel along the velocity, up to seven radii. Raise level to separate streams or minimumSpeed to exclude slow markers. The default capacity is 524288 vertices. On overflow the draw count becomes zero and word six of the indirect buffer becomes one, using zero based indexing.

## Render a continuous FLIP surface

Import `webGpuFlipSurface` from `@codepawlhq/crucible/addons/glaze-webgpu` and include the WGSL string in your shader module. Draw six vertices per marker using the particle buffer as instance data. Call `flipFootprint` with the view projection matrix, camera position, marker position, velocity, aeration fraction, positive radius in metres, exposure in seconds and vertex index.

Return `flipMoments` from the fragment shader. Clear an rgba16float target to zero and use additive blending for both colour and alpha. Test against scene depth with depth writes disabled. In the next pass, call `flipSurface(textureLoad(moments, pixel, 0))` to obtain coverage, aeration and slope for shading. Overlapping streams can merge in the camera view even when separated in depth.

## Calculate launch speeds and project liquid velocity in 3D

Set `supplyHead` in metres above the scene datum and omit both shelf speeds. The terrain solver balances the wet area and flow rate against the available energy. The bed slope sets the downward launch speed. The dimensionless `loss` coefficient defaults to 0.25. The impact model retains a fraction of upstream kinetic head based on the drop and `retention` (default 0.4). These are modelling assumptions.

```js
import { solveWaterfallTerrain } from '@codepawlhq/crucible/addons/nature';
import { createWebGpuLiquidVolume, createWebGpuWaterfall } from '@codepawlhq/crucible/addons/glaze-webgpu';

const { jets, flowRate } = solveWaterfallTerrain({
  shelves, poolLevel: 0, supplyHead: .75, flowRate: .0012,
});
const volume = createWebGpuLiquidVolume(device, {
  size: [64, 64, 128], origin: [-.32, -.1, -.2], cellSize: .01,
  domain, frequency: 48, iterations: 40,
});
const falls = createWebGpuWaterfall(device, { jets, flowRate, volume });
falls.seek(seconds);
falls.draw(pass);
```

Provide a Float32Array with four values per cell, X fastest, then Y and Z. The first three values specify an inlet velocity in metres per second. The fourth value marks rock (-1), air (0), water (1) or inlet (2). Keep one boundary cell clear for the solid outer wall.

Each fixed step deposits the falling particles into the grid, advects velocity and applies gravity. The pressure solve blocks normal flow through rock and fixes air pressure at zero. It corrects all three velocity components and transfers the correction to the reconstructed sheet. Each vec4f in `volume.field` holds positive face velocities and cell gauge pressure in pascals.

The grid uses prescribed wet cells plus moving jet samples. It does not track a free boundary for every droplet. A backward seek resets and replays the grid. Use at most 4096 steps per seek. Dispose of the waterfall and volume separately.

## Find waterfall outlets from rock geometry

`solveWaterfallTerrain` in the nature addon scans each shelf in the direction of flow. It finds the first steep drop below the free flight path, a folded face or the end of the sampled bed. It solves a steady water level across this rim and groups adjacent wet samples into streams.

```js
import { solveWaterfallTerrain } from '@codepawlhq/crucible/addons/nature';
import { createWebGpuWaterfall } from '@codepawlhq/crucible/addons/glaze-webgpu';

const shelf = {
  columns: 2, rows: 1, speed: 1,
  positions: [
    0, .23, 0,   .05, .21, 0,   .1, .23, 0,
    0, .22, .1,  .05, .20, .1,  .1, .22, .1,
  ],
};
const { jets, flowRate } = solveWaterfallTerrain({
  shelves: [shelf], poolLevel: 0, flowRate: .0005,
});
const falls = createWebGpuWaterfall(device, { jets, flowRate });
```

Supply shelves from highest to lowest. Use metres, seconds and cubic metres per second. Each row holds `columns + 1` XYZ triples evenly spaced along X. Supply `rows + 1` rows along increasing Z with Y up. Include the start of the descending face when available.

Without a supply head, pass downstream speed and optional downward launch speed. The solver estimates lateral velocity from the rim direction. It splits discharge by wetted area and samples each stream edge at 25 points for WebGPU. The returned `layers` map jets to impact layers, with zero for the pool.

Call the solver again when flow or terrain changes. Rebuild the particle buffers and dispose of the old ones. The renderer accepts up to 16 streams, each 2 mm to 1 m wide. This steady model assumes each receiving shelf collects the full flow. It omits storage, arbitrary mesh collisions and pressure feedback.

## Fit the water level to a rock shelf

`solveWaterfallSection` in the nature addon takes evenly spaced bed elevations across one channel section. It returns the water level and the depth at each sample. Dry samples have zero depth. The steady model assumes a uniform downstream speed within each section.

```js
const { level, depths } = solveWaterfallSection({
  bed: [.32, .306, .302, .319], width: .18, speed: .84, flowRate: .0012,
});
```

Use metres, seconds and cubic metres per second. The caller sets the outlet positions and speeds. The solver does not predict where water detaches from rock.

For `createWebGpuWaveField`, each impact accepts an optional `aspect` multiplier for its horizontal radius. Set `foamDrift` to an array with one nominal downstream rate per layer, in cells per step from 0 to 1. Each numeric rate adds eddies. A null entry keeps the original uniform drift.

## Draw falling water with WebGPU particles

```js
import { createWebGpuWaterfall } from '@codepawlhq/crucible/addons/glaze-webgpu';

const falls = createWebGpuWaterfall(device, {
  flowRate: 0.0012,
  jets: [{ lip: [0, 0.4, 0], hit: [0, 0, 0.2], width: 0.04 }],
});
falls.seek(seconds);
falls.draw(pass);
```

The flow rate uses cubic metres per second. Each jet emits 25 lanes of ballistic particles. The second compute pass smooths nearby positions and disconnects stretched triangles. Each jet has its own surface. The model omits solid collisions and pressure between jets.

Call `seek` before submitting each frame. Set your pipeline before `draw`. Slot zero uses four consecutive float32x4 attributes with a 64-byte stride.

| Attribute | XYZ | W |
| --- | --- | --- |
| 0 | World position in metres | Sheet tag 14 |
| 1 | Normal | Relative density |
| 2 | Tangent offset for rendering droplets | Density-adjusted launch depth |
| 3 | Age in seconds, lateral fraction, flight time in seconds | Launch speed |

Use `particles`, `vertices` and `indices` for custom passes. Call `dispose()` to release the buffers.

## Simulate a pool in a WebGPU pass

```js
import { createWebGpuWaveField, webGpuWaterOptics } from '@codepawlhq/crucible/addons/glaze-webgpu';

const waves = createWebGpuWaveField(device, {
  size: 192, layers: 1, impacts: [{ u: 0.5, v: 0.3, radius: 5, layer: 0 }],
});
const current = waves.advance(5); // One frame at 24 fps
```

Use one square grid per basin. Impacts have UV centres and radii in cells. Advance at 120 steps per second. Bind the returned storage buffer again after each advance because the two buffers alternate. Each layer contains row-major vec4f values for height offset, vertical velocity per step, foam and impact strength. Call waves.reset() before replaying and waves.dispose() on teardown.

For a custom water pass, prepend webGpuWaterOptics to your WGSL. Call waterOptics with opaque colour and depth textures of the same size as the viewport, fragment position, world-to-clip matrix, world position, unit incident direction and normal, near/far pair, RGB absorption, tint and contact width. Use standard WebGPU perspective depth. The result contains refracted RGB and a contact mask in alpha. Only surfaces captured by the opaque pass are available for refraction.

## A waterfall that moves when you scrub

Use the WebGL2 renderer. Add the returned parts before creating the renderer. Each jet travels from its lip to its hit point in metres, with Y up. A pool adds ripples, spray and foam at the hits on its surface. Small bubble caps share the wave motion, and distant films fade as they shrink below a pixel.

```js
import { createWaterfall } from '@codepawlhq/crucible/addons/nature';

const falls = createWaterfall({
  jets: [{ lip: [0, .2, -.18], hit: [.04, 0, 0], width: .04 }],
  pool: { center: [0, 0, 0], width: .5, depth: .25 },
});
parts.push(...falls.parts);
// After creating the renderer, call both lines on every frame.
renderer.updateParts(falls.seek(seconds));
renderer.render({ ...camera, time: seconds });
```

Pass 1 to 16 jets. The optional downwardSpeed defaults to 0.15 m/s. The flight time follows gravity. The moving edges, waves and droplets are visual approximations. Leave space for the pool mesh above the rock. The material hooks need WebGL2 and the same clock as the geometry.

### Carry the same flow over several ledges

Set `flowRate` in cubic metres per second for a steady cascade. This example divides 1.2 litres per second between two lower outlets.

```js
const cascade = createWaterfall({
  flowRate: .0012,
  jets: [
    { lip: [0, .37, -.33], hit: [0, .2, -.17], width: .085 },
    { lip: [-.02, .2, -.17], hit: [-.07, 0, .06], width: .018 },
    { lip: [.02, .2, -.17], hit: [.05, 0, 0], width: .032 },
  ],
  pool: { center: [0, 0, 0], width: .5, depth: .25 },
});
console.table(cascade.flow.tiers);
const { width, depth, speed } = cascade.flow.jets[1].sample(.5);
```

Jets sharing a lip height form one tier. Each tier must land at the next lip height. All final outlets must land at the same height. Place the landing points over the receiving ledge and model the ledge surface in your scene.

The solver divides the incoming rate by the sum of outlet widths times launch speeds to get the shared sheet depth. Each jet carries its share through the fall. The product of width, depth and speed gives the rate at any fraction of flight time from 0 to 1. Tiers run from highest to lowest and the jet array keeps input order.

The model assumes a steady supply, instant mixing and no side losses or storage. The width contraction, transparency, spray and waves are visual approximations. Omit `flowRate` for independent jets.

## A pond with weathered rocks and intersecting ripples

Use the same world coordinates for the waterline on every rock. A ripple stays where the fish struck the water even after the fish moves on. These optional JavaScript helpers leave the scene and its materials under your control.

```js
import { createRockWeathering, createPondRipples } from '@codepawlhq/crucible/addons/nature';
import { createReflectionPacing, attachWaterReflection } from '@codepawlhq/crucible/addons/water-reflection';

const stone = createRockWeathering({ seed: 42, waterLevel: 0, scale: 0.25 });
const { wear, joint, wetness, moss } = stone(0.23, 0.03, -1, 0.85);
const waves = createPondRipples([
  { x: 0, z: 1, time: 0.1, amplitude: 0.002 },
  { x: 0.2, z: 1, time: 0.3, amplitude: 0.001 },
]);
const { height, slopeX, slopeZ } = waves(0.6).sample(0.1, 1);
```

- For each vertex pass world X, Y and Z in metres and the up component of its unit normal (defaults to 1). Subtract `wear` in metres along that normal, then rebuild mesh normals. Use the 0–1 masks to darken joints and wet edges and tint moss. `scale` is the approximate spacing in metres between cracks. Keep it small relative to the rock. `erosion`, `fracture` and `moss` range from 0 to 1 and default to 0.7, 0.6 and 0.5. Seed is an unsigned 32-bit integer. Wear estimates an aged surface at one water level.
- Pass up to 256 impacts. Give each a fixed origin and start time in seconds. Defaults are 0.002 m signed amplitude, 0.35 m/s speed, 0.12 m width and 2 s duration. For each time, sample the summed height in metres and use the normalized vector `[-slopeX, 1, -slopeZ]` as the surface normal. For GPU use, `waves(t).rings` lists active centres, radii, widths and attenuated amplitudes. The analytic waves cross freely and do not reflect off banks.

### Spend less time drawing live reflections

```js
const pacing = createReflectionPacing({ targetFps: 30, windowSize: 12 });
const detach = attachWaterReflection(renderer, surface, { pacing });
// At the start of a live frame, using the interval from the previous frame
pacing.sample(elapsedMilliseconds);
// Before a camera cut, a still or a sharp turn
pacing.reset();
```

Feed one elapsed time per live frame. Every complete window, an average above 105% of the budget switches to alternate frames. Below 80% it returns to every frame. A one-second pause resets the window. `targetFps` accepts 1–240 and `windowSize` accepts 2–240 whole frames. Pacing takes precedence over `updateEvery` and can leave the reflection one frame behind. With pacing enabled, renderers using `exactFrames` always refresh changed views. Leave pacing out to retain the fixed interval.

## Smooth a paused view on the GPU

Keep the moving view live. When the camera stops, draw four or eight slightly offset views at the same animation time. Show the running average after each step. A dedicated WebGL2 canvas combines opaque, display-space samples from the source canvas without a JavaScript pixel readback.

```js
import { createProgressiveAA } from '@codepawlhq/crucible/addons/camera-effects';

const pass = createProgressiveAA(outputCanvas, { samples: 8 });
let pending;
function settle(frame) {
  cancelAnimationFrame(pending);
  pass.reset();
  function step() {
    const done = pass.step(renderer.canvas, shift => {
      renderer.render({ ...frame, shift });
    }, frame.shift);
    if (!done) pending = requestAnimationFrame(step);
  }
  step();
}
```

Use an unused output canvas separate from the renderer. Cancel the pending callback and hide the output when the camera, geometry, lighting or clock changes. Call `settle` with the new frozen frame when ready. Use a fresh reflection on each draw. A source resize restarts accumulation. Call `pass.dispose()` when closing the viewer. A host with its own accumulator can use `progressiveShift(index, samples, width, height, base)` for the same camera pattern.

The resolve uses a WebGL2 texture array with four bytes per pixel per sample plus the output buffer. Eight 1080 × 1920 samples use about 63 MiB of texture storage. Stay under 16,777,216 pixels and the device texture limit. Use the live view if a second context or sufficient memory is unavailable. The extra scene draws and canvas transfers still cost time. This opt-in helper does not change render defaults, depth passes or the motion clock.

## Render a PNG from a script without MCP

A coding agent that has no MCP client can still produce an image from the installed package. This script writes the picture below to `box.png`.

![A rounded orange box on a dark floor, the PNG that the script writes](https://crucible.codepawl.com/docs-media/guide-script-box.webp "The output of the script below.")

The renderer needs a browser. The script serves one page over HTTP and reads the canvas back through `playwright-core`, which the package already depends on.

| Need | Detail |
| --- | --- |
| Browser | Installed Google Chrome. Use `executablePath` instead of `channel` for another Chromium. |
| Folder | Run the script from the folder that holds `node_modules`. |
| Import map | It assumes the alias install (`node_modules/crucible`). After a plain `npm install @codepawlhq/crucible`, use `node_modules/@codepawlhq/crucible` in the map. |

```js
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const page = `<!doctype html>
<script type="importmap">{ "imports": { "crucible": "/node_modules/crucible/build/crucible.module.js" } }</script>
<canvas width="512" height="512"></canvas>
<script type="module">
  import { CrucibleRenderer, box } from 'crucible';
  const parts = [{
    name: 'Box',
    geometry: box(),
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: { color: [0.8, 0.3, 0.2], metallic: 0, roughness: 0.35, emission: 0 },
  }];
  const canvas = document.querySelector('canvas');
  new CrucibleRenderer(canvas, parts, { samples: 4, memoryBudgetMiB: 256 }).render({ eye: [3, 2.5, 4], target: [0, 0, 0] });
  window.pngDataUrl = canvas.toDataURL('image/png');
</script>`;

const server = createServer(async (request, response) => {
  if (request.url === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
    return;
  }
  try {
    const file = await readFile(`.${request.url}`);
    response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(file);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

const browser = await chromium.launch({ channel: 'chrome' });
const tab = await browser.newPage();
await tab.goto(`http://127.0.0.1:${server.address().port}/`);
await tab.waitForFunction(() => window.pngDataUrl);
const dataUrl = await tab.evaluate(() => window.pngDataUrl);
await writeFile('box.png', Buffer.from(dataUrl.split(',')[1], 'base64'));
await browser.close();
server.close();
```

The canvas is read in the same task as the render, so no `preserveDrawingBuffer` option is needed. The `matrix` is a column-major 4x4 transform, and `box()` is a unit cube centred on the origin.

The frame clears to a dark grey behind the scene. These options and calls change that:

| Option or call | Effect |
| --- | --- |
| `background: [red, green, blue]` or `[red, green, blue, alpha]` | Renderer option, each value `0` to `1`. |
| `renderer.setBackground(color)` | Sets the color between frames. `setBackground(null)` restores the grey. |
| `transparent: true` | The canvas clears to nothing unless you give a `background`, whose alpha then shows the page behind the canvas. |

A scene sky or environment background still covers it. The scene recipe's background field does not reach this option yet.

The MCP server (`crucible-mcp`) is the route for scene recipes, review grids and video. `npm run render` in a source checkout exports video.

## Addons and limits

### Core exports

Core exports are available from `crucible`:

| Export | Purpose |
| --- | --- |
| VERSION | Build version from the package metadata |
| CrucibleRenderer | WebGL2 rendering and owned GPU resources |
| box, cylinder, sphere, torus | Shared primitive geometry |
| exportGlb | Geometry and basic material export |
| RENDER_PRESETS | Dimensions, MSAA, FPS and budgets for media |
| planRenderSize | Plan dimensions against the estimated allocation budget |
| estimateFrameBytes | Estimate targets and staging for a frame |
| assemblyOffset | Compute section and small-detail displacement |
| cameraView, fitOrthographicHeight | Axis cameras and fitted bounds |
| EFFECT_PRESETS, resolveEffects | Named looks and validated effect settings |
| createAnimationClip, sampleAnimationClip, createAnimationPlayer | Validate tracks, sample time and bind part animation |

### Memory budget

Without `memoryBudgetMiB` the renderer sizes its budget to the first scene. When a later `replaceParts` adds geometry or textures that no longer fit, the budget grows to hold them instead of throwing. The ceiling is 512 MiB, or 1024 MiB on a device that reports 8 GiB or more. A `memoryBudgetMiB` that you pass is never changed.

| Function | Input | Returns |
| --- | --- | --- |
| `planRenderSize` | width, height, pixelRatio, samples, memoryBudgetMiB, geometryBytes, textureBytes, hdr, bloom, shadowResolution, maximumSize | Actual dimensions, estimatedBytes and reduced status |
| `estimateFrameBytes` | `(width, height, samples, shadowResolution, { hdr, bloom })` | Estimated target storage |
| `estimateTextureBytes` | `(width, height)`, whole sizes from 1 to 65536 | Estimated texture bytes |

Neither estimate measures total VRAM.

### Addon imports

Addons are separate imports, so the core stays small.

| Import | Holds |
| --- | --- |
| `crucible/addons/model` | loadSampleModel, assembleSampleModel |
| `crucible/addons/nature` | createNatureWorld, createWaterfall |
| `crucible/addons/motion` | createMotionScene |
| `crucible/addons/canvas2d` | 2D recipes |
| `crucible/addons/gltf` | Optional asset decoding |

### Built-in addons

Every built-in addon ships inside `@codepawlhq/crucible/addons/*`, so you only pay the bundle cost of what you import.

```addons
```

Other people's addons follow the [addon contract](addons.md) and are published on npm. An addon has a peer dependency on Crucible, the `crucible-addon` keyword and a `crucible` manifest.

## Release and source availability

Crucible targets WebGL2. Check the installed package version and the release metadata before you use an API.

| Source | Says |
| --- | --- |
| [Release metadata](/release.json) | The published package and browser module. |
| `CHANGELOG.md` in the checkout | The released features. |
| Files in `changes/` | The notes of unreleased work. Source checkouts can hold changes beyond their package version. |
| [GLB snapshot contract](/export-glb.md) | Geometry, colors, UVs, HDR emission and current morph weights. |

Module contracts define their own resource limits and disposal requirements.
