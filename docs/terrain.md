# Terrain and splat ground

`crucible/addons/terrain` and `crucible/addons/texture-set` replace a flat ground with a chunked heightfield and a four-layer ground material made from scanned textures.

![Rolling grass hills with rocky peaks, drawn from createTerrain with a grass layer and a rock layer on steep slopes](https://crucible.codepawl.com/docs-media/terrain-splat.webp)

The picture uses two layers: grass first with no rule, and rock on slopes from 31 degrees.

```js
import { CrucibleRenderer } from 'crucible';
import { loadHdri } from 'crucible/addons/hdri';
import { createTerrain } from 'crucible/addons/terrain';
import { loadTextureSet } from 'crucible/addons/texture-set';
import { scatterVegetation } from 'crucible/addons/vegetation';

const terrain = createTerrain({ size: 600, chunks: 10, resolution: 32, levels: 4, seed: 11 });
const [grass, forest, mud, rock] = await Promise.all(
  ['leafy_grass', 'forest_ground_04', 'brown_mud_leaves_01', 'aerial_rocks_02'].map(name => loadTextureSet(`/textures/${name}`)),
);
const material = {
  color: [1, 1, 1], metallic: 0, roughness: 1,
  layers: [
    { ...grass, scale: 3.2, tint: [0.58, 0.88, 0.38] },
    { ...forest, scale: 3.5 },
    { ...mud, scale: 2.6 },
    { ...rock, scale: 6, triplanar: true },
  ],
  splat: {
    rules: [undefined, { height: [-9, -2] }, { mask: 'r' }, { slope: [31, 90] }],
    maskMap: pathWeights, maskBounds: [-300, -300, 300, 300],
  },
};
for (const part of terrain.parts) part.material = material;

const trees = scatterVegetation({ area, terrainHeight: terrain.heightAt, slopeLimit: 24, leaves: 'cards' });
const renderer = new CrucibleRenderer(canvas, [...terrain.parts, ...treeParts], { world: true, ground: false, hdr: true, environment: { map: await loadHdri('/hdri/sky.hdr') } });
```

Each frame, `if (terrain.update(eye).length) renderer.replaceParts(sceneParts)` swaps the chunks whose level of detail changed.
To add and remove textured parts such as leaf cards in `replaceParts`, import `@codepawlhq/crucible/addons/replace-textured-parts`. Their textures are freed once no part uses them.

## loadTextureSet

`loadTextureSet(baseUrl, { channels, extension = 'webp', colorSpaces, fetchBlob, decodeBlob })` fetches `<baseUrl>/color.webp`, `normal.webp`, `roughness.webp` and `height.webp`. It returns `{ color, normal, roughness, height }` texture descriptors (`{ image, colorSpace }`).

- `color` is `srgb`. `normal`, `roughness` and `height` are `linear`. Normal maps use the OpenGL convention (green up).
- Without `channels`, every channel that exists loads and a missing file is skipped. With `channels: [...]`, a missing file throws.
- In Node, pass `fetchBlob` and `decodeBlob`. The splat code also accepts `{ width, height, data }` pixel objects.
- The result spreads into a layer: `{ ...set, scale: 4 }`.

## Splat material

A material with `layers` (1 to 4) draws as splat ground. It needs a standard PBR tag (not `terrain`, `floor` and the like) and no `map`, `normalMap`, `metallicRoughnessMap` or `occlusionMap`. `color` multiplies the result.

| Layer field | Meaning |
| --- | --- |
| `color`, `normal`, `roughness`, `height` | Descriptors from `loadTextureSet`. Missing ones fall back to mid grey, a flat normal, roughness 1 and height 0.5. |
| `scale` | Metres per texture tile (default 4). |
| `tint` | RGB multiplier on color. |
| `normalStrength` | Scales the normal map tilt (default 1). |
| `triplanar` | Projects from the sides on steep slopes, so cliffs do not stretch. |

`material.splat` holds `rules`, one entry per layer (or `undefined`):

- `slope: [minimum, maximum]` in degrees from horizontal, with `slopeSoftness` (default 4) as the half-width of the fade.
- `height: [minimum, maximum]` in world metres, with `heightSoftness` (default 1.5).
- `mask: 'r' | 'g' | 'b' | 'a'` multiplies by a weight channel. `invertMask: true` flips it.
- Weights come from vertex colors (`r`, `g`, `b` only), or from a linear texture in `splat.maskMap` stretched over `splat.maskBounds = [minimumX, minimumZ, maximumX, maximumZ]`. The first image row is `minimumZ`.
- A layer with no rule takes what the other layers leave, so put grass first with no rule.

| `splat` option | Default | What it does |
| --- | ---: | --- |
| `heightBlend` | 0.22 | How strongly height maps decide who wins at layer edges. |
| `heightInfluence` | 1 | Strength of that height effect. |
| `triplanarStart`, `triplanarEnd` | 38, 52 | Degrees where side projection fades in. A low start does not stretch gentle slopes. |
| `antiTiling` | 1 | 0 to 1. Mixes a rotated second sample so repetition is hidden from afar. |
| `cavity` | 0.55 | 0 to 1. Darkens low parts of the height map. |
| `textureSize` | largest source | Caps the common layer size. |
| `variation` | 1 | 0 to 2. Drifts brightness and hue at about 120 m, 20 m and 3 m, with dry and lush patches. |
| `edgeNoise` | 1 | 0 to 2. Jitters the slope and height the rules see by up to 9 degrees and 1.6 m, so borders look ragged. |
| `parallax` | 0.03 | 0 to 0.15 m. Near ground relief from each layer's height map. It reads best from above. |

Set `variation`, `edgeNoise` or `parallax` to 0 to turn it off.

Materials batch together only when they share the same `layers` array and `splat` object. Build them once and assign them to every chunk.

Memory: the layers use three `TEXTURE_2D_ARRAY`s, resized to the largest source (at most `MAX_TEXTURE_SIZE`). The renderer counts them in `memoryBudgetMiB` and reports them as `renderer.splatBytes`. Four 1K layers take 64 MiB, and `textureSize: 512` quarters that.

## createTerrain

`createTerrain({ size = 512, resolution = 32, chunks = 8, levels = 4, height, seed = 1, material, lodDistance, eye })` returns `{ parts, heightAt, normalAt, bounds, update, triangleCount, chunkSize, chunkLevels }`.

- The ground spans x and z from `-size / 2` to `size / 2`. It has `chunks` per side, each with `resolution` cells at level 0. Level `n` uses `resolution / 2 ** n` cells.
- `resolution` must divide by `2 ** (levels - 1)`. `chunks` is at most 64 and `chunks * resolution` at most 4096 cells per side. Larger values throw a RangeError.
- `height` is a function `(x, z) => metres`, a square array or typed array of metres stretched over the ground, or noise options. `heightmapFromImageData(imageData, amplitude)` builds an array from an image.
- `heightAt(x, z)` matches the level 0 mesh. Coordinates outside the ground clamp to its edge. `normalAt` interpolates smooth grid normals.
- `update(eye)` picks a level per chunk from its distance and returns the parts whose geometry changed. `lodDistance` is a positive number of metres, default 1.6 chunk sizes, doubling per level. Edges next to a coarser neighbour snap to it, so there are no cracks or skirts.
- UVs are world metres `(x, z)`. Vertex normals are smooth across chunk borders.
- The same `seed` always gives the same ground.

Noise options for `height`:

| Option | Default | What it does |
| --- | ---: | --- |
| `amplitude` | 14 | Hill height. |
| `mountainAmplitude` | 46 | Ridged mountain height. |
| `featureSize` | 160 m | Width of one hill. |
| `octaves`, `gain`, `lacunarity` | | Noise layers and their falloff. |
| `warp` | | Domain warp in metres. |
| `baseHeight` | | Ground level offset. |
| `mountainMask(x, z)` | | 0 to 1, where ridged mountains replace hills. |

## Holes

`createTerrain({ holes: [{ center: [x, z], radius }] })` takes up to 64 circles, with radius in metres. A cell whose center falls inside a circle has no surface, so a cave mouth or a shaft opens through the ground.

- `terrain.isHole(x, z)` tells whether a point is inside one. `heightAt` and `normalAt` ignore holes, so check `isHole` before standing something there.
- A coarser level cuts a coarser hole. Give a hole a radius of a few finest cells at least.
- A hole that covers a whole chunk gives that chunk empty geometry.

In a recipe, the same ground is the `terrain` geometry, see [Recipe terrain](#recipe-terrain) and [agent-scene](agent-scene.md). Holes that remove every cell are refused with an error on `geometries[i].holes`. A hole that removes no cell returns a `terrain-hole-removes-no-cell` warning with the cell size and the smallest radius that removes one. `scene_export_glb` names the node whose mesh has no triangles.

## Paths

`paths` carves roads, trails and riverbeds into the ground and gives each one a mask. It works in `createTerrain({ paths })` and in the recipe `terrain` geometry. Up to 16 paths of 2 to 256 points `[x, z]` in metres each.

| Field | Meaning | Range (default) |
| --- | --- | --- |
| `points` | The center line. A curve through the points, or straight segments with `smooth: false`. | 2 to 256 points |
| `width` | Metres across the carved bed. | 0.1 to 200 (3) |
| `depth` | Metres the bed sits below the ground at the center line. | 0 to 20 (0.2) |
| `falloff` | Metres on each side where the bed blends back into the hills. | 0 to 200 (`width`) |
| `ruts` | Depth in metres of two wheel grooves. | 0 to 2 (0) |
| `crown` | Metres the middle of the bed rises above its sides. | 0 to 2 (0) |
| `shoulder` | Metres of a lip raised beside the road. | 0 to 2 (0) |
| `smooth` | `true` runs a Catmull-Rom curve through the points. `false` keeps straight segments. | true or false (true) |
| `name` | Name of the mask. No two alike. | 1 to 64 characters (`path0`, `path1`, ...) |

- The bed is level across its width at the height under the nearest point of the center line, minus `depth`. A road across a slope is cut into the hillside. Paths apply in order after the noise.
- The carve changes the height grid, so the mesh, `heightAt`, `normalAt` and vegetation all see the road.
- `terrain.pathMasks` is `null` without paths. Otherwise it has `names`, `at(name, x, z)` and `image(name, resolution = 256)`.
- `at` gives 0 to 1: 1 across the width, fading to 0 over half the falloff. Without a name it gives the strongest of all paths.
- `image` gives `{ width, height, data, bounds }` RGBA pixels with the mask in red. Use it as a splat `maskMap` with `maskBounds: [-size / 2, -size / 2, size / 2, size / 2]`. Use `{ mask: 'r', invertMask: true }` on grass and `{ mask: 'r' }` on dirt.
- Recipe terrain `material` reads path names in its rules, such as `{ "layer": "dirt", "mask": "road" }`. See [Recipe terrain materials](#recipe-terrain-materials).
- For a cut bench, try `depth` 0.7 to 1, `falloff` 1 to 1.5 and `shoulder` 0.3.
- Give the road layer `triplanar: true` and set `splat.triplanarStart` near 12.
- To see two clear ruts, use ground cells of 0.1 m or less.

## Terrain near water

A terrain near water needs nothing set. When `applyWaterReflection` finds a water surface, each terrain part builds up to two extra coarse meshes per chunk that only the water reflection draws. Call it during setup, because the first build takes about 0.1 s and 22 MB on a 900 m terrain. A scene without water builds nothing extra.

- `attachWaterReflection` takes `scale` (0.05 to 1 of the canvas, default 0.75) and `updateEvery` (0 to 1000 lit frames). Other values are refused.
- `mirrorLevels` sets the count yourself. `mirrorLevels: 0` keeps the plain terrain even next to water.

## Heightfield from rasters

`crucible/addons/heightfield` builds a mesh from georeferenced rasters (heights, a mask, a photo) when `createTerrain` does not fit, such as a shoreline cut from a sea mask. A raster is `{ values, width, height, box: { x_min, x_max, y_min, y_max } }`, with pixel centers on the box and row 0 at the north edge.

- `sampleRasterGrid(raster, { columns, rows, eastAt, northAt, cellSize, samplesPerSide, scale })` returns a `Float64Array` with the mean of the raster over a square cell around each vertex. `cellSize` 0 with one sample reads the raster at the vertex.
- `createHeightfieldGeometry({ columns, rows, eastAt, northAt, heights, uvBox, keepCell })` returns `{ positions, normals, uvs, indices }`. `keepCell(column, row)` drops cells a finer tier covers.

Combine the sampled arrays into `heights` in your own loop, then build the geometry. To move a per-vertex mask sampler over, replace the closure with two grid passes. The values and the mesh stay the same:

```js
// before: 16 bilinear reads and a closure call for every vertex
const heightAt = (east, north) => groundHeight(bilinear(heights, east, north), cellAverage(mask, east, north, spacing));
const geometry = gridGeometry({ columns, rows, eastAt, northAt, heightAt, uvBox });
// after: the whole grid at once, then the mesh
const lines = { columns, rows, eastAt, northAt };
const share = sampleRasterGrid(mask, { ...lines, cellSize: spacing, samplesPerSide: 4 }), raw = sampleRasterGrid(heights, lines);
const geometry = createHeightfieldGeometry({ ...lines, heights: Float32Array.from(raw, (value, vertex) => groundHeight(value, share[vertex])), uvBox });
```

Load images as `createImageBitmap(await (await fetch(url)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })` and pass the bitmap as a texture `image`. It decodes off the main thread and uploads faster than an `Image`.

## Navigation

`addons/navmesh` finds walking routes over any triangle ground, so a character can go around holes, steep slopes and obstacles. It is pure JavaScript and gives the same path for the same input.

```js
import { createTerrain } from 'crucible/addons/terrain';
import { createNavmesh } from 'crucible/addons/navmesh';
// One chunk covers the whole ground, so its geometry is the walkable surface. A terrain of many chunks has one geometry per chunk.
const walkable = createTerrain({ size: 40, chunks: 1, resolution: 64, levels: 1, seed: 11 });
const { positions, indices } = walkable.parts[0].geometry; // world space, Y up
const navmesh = createNavmesh({ positions, indices, agentRadius: 0.3, maxSlopeDegrees: 40, obstacles: [{ min: [4, 4], max: [6, 6] }] });
const { points, length, searchNodes } = navmesh.findPath([-15, -15], [15, 15], { spacing: 1.5 });
```

- Grid: one cell per `cellSize` metres (default the agent radius, at least 0.05 m). A cell with no triangle (a hole) or inside an `obstacles` footprint is blocked. Blocked cells also block the cells within `agentRadius`. A step that climbs faster than `maxSlopeDegrees` is not allowed.
- Features thinner than a cell can be missed, so keep `cellSize` under the thinnest wall that matters.
- Search: A* over eight neighbours, then line-of-sight string pulling. `points` are `[x, y, z]`, resampled every `spacing` metres. At most 200 points are returned, so split a route with more than 200 corners into legs.
- Budgets: `maxCells` (250,000) and `maxSearchNodes` (200,000) throw a `RangeError` that says what to raise.
- A start or goal in a hole, outside the ground or near an obstacle throws with the reason. So does a goal cut off by holes.
- Routes come from a grid. There are no stairs or bridges over one another, and no moving obstacles.

In an agent scene, `scene_inspect` takes `path: { ground, from: [x, z], to: [x, z], avoid, radius, maxSlope, cellSize, seconds, speed, lift, spacing }`. It returns keyframes for a node translation track (`LINEAR`) and changes nothing. `ground` is a node ID, and `avoid` lists node IDs whose box footprints block. Details are in `scene_capabilities` under `navigation`.

## Recipe terrain

The `terrain` geometry of a recipe calls `createTerrain` with these fields. A field you leave out keeps its default, so an older recipe draws the same heights.

| Field | Meaning | Range (default) |
| --- | --- | --- |
| `size`, `seed`, `amplitude` | Ground width in metres, noise seed, hill height. | 1 to 2000 (40), whole 0 to 2147483647 (1), 0 to 200 (1) |
| `featureSize` | Width of one hill in metres. | 0.01 to 10000 (`size / 4`) |
| `octaves` | Noise layers. Fewer is smoother. | whole 1 to 8 (6) |
| `warp` | Metres a slow noise pushes the ground sideways, which bends valleys. A warp near `featureSize` gives steep, jagged slopes. | 0 to 1000 (0) |
| `ridged` | `true` grows ridged mountains in the patches the library picks. | true or false (false) |
| `mountainMask` | One share of ridged mountains over the whole ground. Not together with `ridged`. | 0 to 1 (0) |
| `mountainAmplitude` | Height of the ridged mountains in metres. | 0 to 500 (46) |
| `chunks`, `levels` | Chunks per side, levels of detail. | whole 1 to 64 (1), whole 1 to 6 (1) |
| `resolution` | Cells per chunk (the whole ground when `chunks` is 1). | whole 2 to 499 (64) |

- A scene allows 250000 vertices by default and every chunk is its own mesh, so `chunks * chunks * (resolution + 1) ** 2` must stay under it. 499 cells is the largest single ground.
- `resolution` must divide by `2 ** (levels - 1)`, and `chunks * resolution` is at most 4096 cells per side.
- A record with `chunks` or `levels` above 1 is built at its finest level.
- The scene swaps in each chunk's level for the camera at every frame of a render job and every camera track time.
- `heightAt`, vegetation and navigation read the finest grid, so heights do not depend on `chunks` or `levels`.
- `holes` cut cells of the whole ground (`chunks * resolution` across).
- `paths` carve roads, see [Paths](#paths).
- `material` paints the ground with up to four scanned texture layers, see [Recipe terrain materials](#recipe-terrain-materials). Without it, terrain uses the node's own material.

### Recipe terrain materials

Add `material` to a recipe `terrain` geometry to shade ground with up to four scanned texture sets (`colorMap`, `normalMap`, `roughnessMap`, `heightMap`, or catalog `textureSet` in MCP recipes) on the splat ground shader.

```json
{
  "id": "hillside",
  "type": "terrain",
  "size": 120,
  "resolution": 224,
  "amplitude": 12,
  "ridged": true,
  "mountainAmplitude": 28,
  "paths": [{ "name": "road", "points": [[-48, 26], [2, 2], [46, -26]], "width": 4.2, "depth": 0.65 }],
  "material": {
    "layers": [
      { "name": "grass", "textureSet": "leafy_grass", "tiling": 3.2, "tint": [0.5, 0.8, 0.36] },
      { "name": "dirt", "textureSet": "brown_mud_leaves_01", "tiling": 2.6 },
      { "name": "gravel", "textureSet": "forest_ground_04", "tiling": 3.2 },
      { "name": "rock", "textureSet": "aerial_rocks_02", "tiling": 5.0, "triplanar": true }
    ],
    "rules": [
      { "layer": "dirt", "mask": "road" },
      { "layer": "gravel", "slope": [12, 26], "slopeSoftness": 4 },
      { "layer": "rock", "slope": [24, 90], "slopeSoftness": 5 }
    ],
    "heightBlend": 0.22,
    "antiTiling": 1,
    "variation": 1,
    "edgeNoise": 1,
    "parallax": 0.03
  }
}
```

| Field | Meaning | Default |
| --- | --- | --- |
| `layers` | 1 to 4 layers with `colorMap`, `normalMap`, `roughnessMap`, `heightMap` (or `textureSet` in MCP), plus optional `name`, `tiling` (or `scale`, metres per tile), `tint`, `normalStrength`, `normalConvention`, `triplanar`. | required (`tiling` 4, `normalStrength` 1) |
| `rules` | Rules targeting a layer index (`0` to `layers.length - 1`) or `name`: `slope` (`[min, max]` deg, `slopeSoftness`), `height` (`[min, max]` m, `heightSoftness`), `mask` (terrain path mask name), `invertMask`. | `[]` (layers without rules take uncovered ground) |
| `heightBlend`, `heightInfluence` | Transition sharpness and height dominance where layers meet. | `0.22`, `1` |
| `antiTiling`, `variation`, `edgeNoise` | Rotated second tap (`true`/`false` or `0` to `1`), macro brightness variation (`0` to `2`), slope and height rule jitter (`0` to `2`). | `1`, `1`, `1` |
| `parallax` | Near-field relief (`true`/`false` or `0` to `0.15` m). | `0.03` |
| `triplanar`, `triplanarStart`, `triplanarEnd` | Default side projection for layers, and the slope blend degrees (`0` to `90`). | `false`, `38`, `52` |
| `cavity`, `textureSize`, `maskResolution`, `color` | Crevice darkening (`0` to `1`), shared layer size cap (`4` to `4096`), packed path mask size (`2` to `2048`), RGB tint. | `0.55`, largest source, `256`, `[1, 1, 1]` |

## Voxel terrain

`createVoxelTerrain` turns a grid of cells, each with an occupancy and a material, into smooth land and water meshes. It suits terrain that arrives as voxels and keeps caves, overhangs and arches that a heightfield cannot hold.

```js
import { createVoxelTerrain } from 'crucible/addons/terrain';

const { parts, bounds } = createVoxelTerrain({
  grid: [256, 64, 256],   // cells along x, y (up) and z
  cellSize: 4,            // metres per cell
  occupancy,              // 256 * 64 * 256 numbers from 0 (empty) to 1 (full), x fastest, then y, then z
  materials,              // one palette index per cell, in the same order
  palette: ['grass', 'rock', 'sand', 'water'], // the default
});
renderer.replaceParts([...parts, ...otherParts]);
```

- Surface: `smoothing` passes (0 to 4, default 1) blur the occupancy before meshing, so a slope is not a staircase.
- Features thinner than two cells fade at `smoothing: 1`. Use `0` to keep them.
- Looks: each vertex blends the color of the materials around it. The built-in names are `grass`, `rock`, `sand`, `dirt`, `snow` and `water`. `looks: { moss: { color: [0.1, 0.25, 0.08], variation: 0.2 } }` adds more (linear RGB, `variation` 0 to 1). `materialIds` holds the strongest material of each land vertex.
- Water: cells with the `water` material become a second part, `Voxel water`, with the `water` tag.
- The surface sits a tenth of a cell under the land, so the shoreline is where they cross.
- Edges: `edges: 'open'` (default) cuts the landscape cleanly at the grid bounds. `'closed'` adds side walls and a base like a diorama, in one flat earth color. `stats.wallTriangles` counts the wall triangles, which are listed last in `indices`.
- Output: `{ parts, materialIds, palette, bounds, stats }`. `parts` are plain parts in world space, with the grid minimum corner at `origin` (default `[0, 0, 0]`). The same input gives the same bytes.
- Bounds: each axis is 2 to 512 cells and the grid at most 16,777,216 cells. Split a bigger landscape into tiles. A bad field or a grid with no surface throws an error that names the field and what to pass.

Meshing a 256 x 64 x 256 landscape with a lake takes about 2 to 4 seconds on one CPU thread (`node scripts/measure-voxel-terrain.mjs`). `node scripts/capture-voxel-terrain.mjs <folder>` writes portrait stills of a small landscape.

## Limits

- Up to four layers, and one splat material per draw. Chunks share one.
- `createTerrain` is a heightfield and holds no overhangs. [Voxel terrain](#voxel-terrain) does.
- Changing `layers` or `splat` after the renderer exists needs a new renderer.
- The weight texture follows its descriptor's filtering. At 1024 square over 600 m it gives 0.6 m texels.
- Normal-map tilt adds to the geometric normal in world space. It is not a full tangent-space blend.
