# Sculpt with brush data

The optional sculpt addon does not add Three.js to the core renderer.

![A sphere with a bulge on top, a dent at front left and a bump at front right](https://crucible.codepawl.com/docs-media/sculpt-strokes.webp)

The sphere is the result of the three strokes in the example. The inflate makes the bulge. The two displace strokes make the dent (negative strength) and the bump (positive strength).

```js
import { sphere } from '@codepawlhq/crucible';
import { sculptGeometry } from '@codepawlhq/crucible/addons/sculpt';

const geometry = sculptGeometry(sphere(96, 64), [
  { type: 'inflate', center: [0.1, 0.95, 0.3], radius: 0.55, strength: 0.3 },
  { type: 'displace', center: [-0.5, 0.3, 0.81], radius: 0.4, strength: -0.28, direction: [-0.5, 0.3, 0.81] },
  { type: 'displace', center: [0.55, -0.25, 0.8], radius: 0.35, strength: 0.25, direction: [0.55, -0.25, 0.8] },
]);
```

Assign the result to a part before creating `CrucibleRenderer`. The call copies positions, normals, triangle indices, UVs and RGB colors, and the source stays unchanged. Each stroke reads the positions the previous strokes produced. Replaying the same strokes gives the same geometry.

## Brushes and units

All centers, radii and displacements use geometry-local units.

| Type | Behavior | Strength |
| --- | --- | --- |
| `inflate` | Moves along the original mesh normals, averaged at coincident positions. | Signed distance. Negative deflates. |
| `displace` | Moves along the supplied nonzero `direction`. | Signed distance. |
| `smooth` | Moves toward the mean of connected triangle neighbors. | Blend from 0 to 1. |

A stroke takes only `type`, `center`, `radius`, `strength` and, for `displace`, `direction`. Any other field throws, including a `direction` on `inflate` or `smooth`.

The brush influence is smooth from the center to the radius and zero outside, so the brush leaves no ridge at its edge. Inflate uses the input normals throughout one call. Separate calls let later inflation follow newly sculpted normals.

Smoothing can shrink volume and soften boundaries. It does not preserve volume.

## Radial symmetry: one stroke repeated around an axis

A vase, a wheel or a flower wants one stroke repeated around an axis. The `sculpt` mesh edit (and `sculptMesh`) takes a `radial` field next to `symmetry`:

```json
{ "op": "sculpt", "strokes": [{ "type": "inflate", "center": [0.7, 0.7, 0], "radius": 0.4, "strength": 0.25 }], "radial": { "axis": "y", "count": 8 } }
```

On a sphere this gives eight equal bumps in a ring around the pole.

| Field | Meaning |
| --- | --- |
| `axis` | `x`, `y` or `z`. |
| `count` | Whole number from 2 to 64. |
| `center` | Optional point on the axis. Defaults to the origin. |

- Each dab is copied at equal angles around the axis. A `delta` and a `direction` turn with their dab.
- With `symmetry`, mirror planes apply first, then each mirrored dab repeats around the axis. A dab that lands on another copy is applied once.
- A wrong `axis`, `count` or `center` throws an error that says what to pass.
- `radial` cannot sit in the same edit as a whole-mesh filter entry. The vertex budget counts the copies.
- The same input gives the same bytes. With `radial`, the optional Rust or WASM accelerator is skipped.
- The `mesh_edit` tool schema does not list `radial` yet. Agents reach it through the library and recipes.
- In Studio sculpt mode, the Stroke section of the Object tab has a Radial control.
- Choose Off, or an axis X, Y or Z with a repeat count from 2 to 64 (default 8).
- Brush presets store it. Dyntopo is skipped while Radial is on.

## Symmetry about a part's own axes

A part that sits off-centre or turned wants its mirror planes and radial axis on its own axes, not the world's. Give the `sculpt` mesh edit (and `sculptMesh`) a `frame` next to `symmetry` or `radial`, and a stroke repeats about that frame. The result equals moving the mesh into the frame, running the world rule, and moving it back, to 1e-6.

```js
import { applyMeshEdits } from 'crucible/addons/mesh';

// A bump on a part turned 90 degrees about y and centred at x = 2: mirror it across the part's own x plane.
const frame = { origin: [2, 0, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] };
const strokes = [{ type: 'inflate', center: [2, 0, -0.5], radius: 0.4, strength: 0.2 }];
const { mesh: sculpted } = applyMeshEdits(mesh, [{ op: 'sculpt', strokes, symmetry: ['x'], frame }]);
```

| Field | Meaning |
| --- | --- |
| `origin` | Optional point the mirror planes and the radial axis pass through. Defaults to the world origin. |
| `rotation` | A unit quaternion `[x, y, z, w]` for the frame's orientation. |
| `axes` | Instead of `rotation`: the frame's x, y and z as three unit vectors at right angles, right-handed. |

- Pass exactly one of `rotation` or `axes`. A quaternion that is not unit length, axes that are not orthonormal or are left-handed, a non-finite `origin` or an unknown field throws an error that says what to pass.
- `radial.axis` and `radial.center` are read in the frame, so `center` is measured from `origin` along the frame's axes.
- With no `frame` the output is byte-identical to before. A `frame` with neither `symmetry` nor `radial` changes nothing.
- A `frame` cannot sit in the same edit as a filter or detail entry. The optional Rust or WASM accelerator is skipped.
- The `mesh_edit` tool schema does not list `frame` yet, so agents reach it through the library and recipes. Studio has no control for it.

## Clay thumb, boundary and color brushes

Three more strokes for the `sculpt` mesh edit (and `sculptMesh`). A clay thumb drags material across a bump and presses it flat. A boundary stroke curls or stretches the open rim of a sheet. A color stroke paints. Each takes `center`, `radius`, `strength` and an optional `falloff`, and obeys the mask, `select`, `symmetry` and `radial`.

```json
{ "op": "sculpt", "strokes": [
  { "type": "clayThumb", "center": [0, 0, 0.1], "radius": 0.32, "strength": 0.9, "delta": [0.16, 0, 0] },
  { "type": "boundary", "center": [0.5, 0, 0], "radius": 0.4, "strength": 0.3, "mode": "bend" },
  { "type": "color", "center": [-0.1, 0, 0], "radius": 0.38, "strength": 1, "color": [0.9, 0.15, 0.1] }
] }
```

| Type | Extra field | What it does | Strength |
| --- | --- | --- | --- |
| `clayThumb` | `delta`, the drag, not zero | Slides vertices along the part of `delta` in the brush plane and pulls them onto that plane, so a bump smears into a flat ridge. | 0 to 1: how far the drag is followed and how much is flattened. |
| `boundary` | `mode`: `bend` (default) or `expand` | Acts on vertices on an open border (an edge with one face) inside the radius. `bend` lifts them along their normal. `expand` pushes them outward in the surface. Vertices up to 3 edges in follow, fading by 1/4 per edge. | -1 to 1 distance. Negative bends the other way or pulls the rim in. |
| `color` | `color`, `[r, g, b]` from 0 to 1 | Mixes the corner colors of every vertex under the brush toward `color`. It writes the same `color` attribute as the `vertex_color` edit, so it renders and exports as `COLOR_0`. | 0 to 1: share of `color` at the center. |

- A closed mesh, or a brush with no border under it, changes nothing for `boundary`.
- Errors name the field and what to pass. Examples: a zero `delta`, a bad `mode`, a `color` outside 0 to 1.
- These strokes cannot share a sculpt edit with a whole-mesh filter entry. The optional Rust or WASM accelerator is skipped for them.
- The library, recipes, `scene_create` geometries and the `mesh_edit` tool take them.
- Studio's brush picker lists Clay Thumb and Boundary under Deform and Color in a Paint group. Boundary shows a Border choice (Bend or Expand) and Color shows a color picker.

## Seams and normals

Vertices with exactly equal Float32 positions move together, which preserves duplicated UV seams. Nearly coincident positions are not welded. Cancelling normals at coincident positions throw.

Normals are rebuilt from area-weighted triangle cross products. Vertices with identical original positions and normals share the recomputed direction. Different original normals keep their authored hard-edge splits. Unreferenced vertices keep their original normals.

UV coordinates, colors and topology are preserved, so stretching the surface also stretches an existing texture.

## Bounds and unsupported operations

`sculptGeometry(geometry, strokes, options)` accepts static indexed geometry with Float32 positions and unit normals, plus Uint32 triangle indices. Skin and morph channels are rejected. An empty or zero-strength stroke list returns an independent copy.

| Option | Default | Caps |
| --- | ---: | --- |
| `maxVertices` | 250,000 | Vertices of the input. |
| `maxTriangles` | 500,000 | Triangles of the input. |
| `maxStrokes` | 256 | Strokes in one call. |
| `maxVertexVisits` | 20,000,000 | Vertex count times stroke count. |

Each limit is checked before copying geometry. They bound inputs and work, not total browser memory.

- Nonfinite data and newly collapsed triangles throw.
- Strong strokes can still fold or intersect surfaces. Sculpting does not detect that, perform Boolean operations or update rig weights.
- Sculpting does not remesh the model while you stroke. The `remesh` edit and the Refine chip do that as separate steps.
- The addon has no viewport brush editor. Studio Sculpt mode records these strokes.
- The addon and the `sculpt` mesh edit both take 28 stroke types.
- Renderer geometry buffers are static. Rebuilding this mesh every animation frame costs CPU work and GPU uploads. For animation, build compatible relative targets once and use [morph poses](./morph-targets.md).

## Whole-mesh filters: smooth, inflate, relax and sharpen

One call evens out, puffs up or crisps a whole polygon mesh instead of a brush patch. A filter is an entry in the `strokes` list of a `sculpt` mesh edit, so it runs in order with the brush strokes:

```js
import { applyMeshEdits, sculptFilterMesh } from '@codepawlhq/crucible/addons/mesh';

const smoothed = sculptFilterMesh(mesh, { filter: 'smooth', strength: 0.5, iterations: 4 }).mesh;

const edited = applyMeshEdits(mesh, [{
  op: 'sculpt',
  strokes: [
    { type: 'inflate', center: [0, 0, 1], radius: 0.7, strength: 0.1 },
    { filter: 'relax', iterations: 8 },
    { type: 'smooth', center: [1, 0, 0], radius: 0.5, strength: 0.3 },
  ],
}]).mesh;
```

| Field | Values | Default |
| --- | --- | --- |
| `filter` | `smooth`, `inflate`, `relax`, `sharpen`, `enhance` | required |
| `strength` | 0 to 1 (`inflate`: -1 to 1) | 0.5 |
| `iterations` | whole number, 1 to 64 | 1 |
| `useMask` | `true` holds masked vertices back | `true` |

| Filter | What it does |
| --- | --- |
| `smooth` | Moves each vertex toward the mean of its neighbours. A vertex on an open border moves only along the border, and a border corner stays. |
| `inflate` | Moves each vertex along its normal by `strength` times the mean edge length. Negative strength deflates. |
| `relax` | Slides vertices along the surface to even out triangles or quads and projects them back, so the shape stays. Borders are held, and edges sharper than 30 degrees keep their line. |
| `sharpen` | Moves each vertex away from its neighbour mean, then averages the moves. A vertex moves at most 0.1 times the mean edge length per iteration. |
| `enhance` | Brings out small detail, the inverse of `smooth`: a bump gets taller and a dent deeper while a closed shape keeps its size. The detail is `p - base`, where `base` is the mesh smoothed twice, and each vertex moves to `p + gain * (p - base)` with `gain = strength * n / (n + 1)` for `n` iterations, so the gain stays under `strength` however many iterations run. On a closed mesh the slow, shape-wide outward push is subtracted, so a sphere does not swell. A vertex on an open border slides along the border and a border corner stays. |

- A vertex with mask 1 does not move, and mask 0.5 moves half as far. A vertex outside the edit's `select` does not move.
- Vertices at the same position (a UV seam) move together.
- Brush `symmetry` does not mirror a filter. A filter acts on the whole mesh, so a mirror-symmetric mesh stays symmetric.
- Limits: at most 64 iterations per filter. The filters of one edit may visit at most 5,000,000 vertices in total (vertices times iterations). `relax` takes up to 100,000 vertices. Over a limit the edit is refused with the numbers.

### Colour filter

`sculptFilterMesh` also recolours the `color` corner attribute that the `color` brush and the `vertex_color` edit write, over the whole mesh. The positions stay as they are. A mesh with no corner colours is refused, and the error says to paint first. The colours must have 3 components (red, green, blue); a 4-component `color` is refused with a pointer to repaint it.

```js
import { sculptFilterMesh } from '@codepawlhq/crucible/addons/mesh';

const warmer = sculptFilterMesh(paintedMesh, { filter: 'colour', op: 'hue', amount: 0.05 }).mesh;
const flat = sculptFilterMesh(paintedMesh, { filter: 'colour', op: 'smooth', iterations: 4 }).mesh;
```

| `op` | Extra field | What it does |
| --- | --- | --- |
| `fill` | `color`: [red, green, blue], each 0 to 1 | Mixes every colour toward `color`. |
| `hue` | `amount`: -1 to 1 | Turns the hue by `amount` of a full turn. |
| `saturation` | `amount`: -1 to 1 | Saturation times `1 + amount`. |
| `value` | `amount`: -1 to 1 | The largest channel times `1 + amount`. |
| `brightness` | `amount`: -1 to 1 | Adds `amount` to each channel. |
| `contrast` | `amount`: -1 to 1 | `(channel - 0.5) * (1 + amount) + 0.5`. |
| `smooth` | `iterations`: 1 to 64 | Mixes each vertex colour toward the mean of its neighbouring vertices' mean colours. The vertex's own colour is not in that mean, and every corner of a vertex gets the same target. |

`strength` (0 to 1, default 1) is how far each corner moves to the result, results are clamped to 0 to 1, and `useMask` works as for the shape filters: mask 1 keeps the colour, mask 0.5 moves half as far. The colour filter is library only: a `colour` entry inside a `sculpt` edit is refused with a pointer to `sculptFilterMesh`.

### Cloth filter

The unmasked surface acts as cloth for a few steps: it sags under gravity, puffs up, swells outward or pulls together, while its edges stay close to their starting length. Pin the part that must hold with the mask, and the rest drapes from it.

```js
import { sculptFilterMesh } from '@codepawlhq/crucible/addons/mesh';

// Mask the border of a flat sheet, then let the inside sag.
const draped = sculptFilterMesh(maskedSheet, { filter: 'cloth', mode: 'gravity', strength: 0.5, iterations: 32 }).mesh;
```

| Field | Values | Default |
| --- | --- | --- |
| `mode` | `gravity`, `inflate`, `expand`, `pinch` | required |
| `strength` | 0 to 1 | 0.5 |
| `iterations` | whole number, 1 to 64 (steps of the cloth) | 8 |
| `axis` | three numbers, the direction of `gravity` only | `[0, -1, 0]` |
| `useMask` | `true` holds masked vertices back | `true` |

- `gravity` pushes every free vertex along `axis`. `inflate` pushes along the vertex normal, `expand` away from the centre of the mesh, and `pinch` toward the mean of the neighbours.
- Each step pushes a vertex `strength` times 0.1 of the mean edge length. Then the filter sweeps over the edges, in the same order every time, and pulls any edge outside 95 to 105 percent of its starting length back to that range. It repeats the sweep until no edge needs it or 32 sweeps have run, then takes the next step. Vertices with mask 1 and vertices of hidden faces never move.
- Where the 32 sweeps are enough the edges end inside the range. Where they are not (the push fights the pins), an edge can end past it. The worst edge over `strength` 0.25, 0.5 and 1 and `iterations` 1, 8 and 64, measured on a 32 by 32 sheet and on a sphere and an open hemisphere of 512 and 256 triangles, is in this table, and `tests/sculpt-cloth-filter.test.js` pins each case:

| Case | Longest edge, share of its starting length | Shortest edge |
| --- | --- | --- |
| `gravity`, sheet with the border pinned | 1.094 (mean edge 1.065 at strength 1 and 64 iterations) | 1.000 |
| `gravity`, sheet pinned at two corners only | 1.170 | 1.000 |
| `inflate`, sphere | 1.057 | 1.004 |
| `expand`, sphere | 1.057 | 1.006 |
| `inflate`, open hemisphere | 1.069 | 1.002 |
| `expand`, open hemisphere | 1.067 | 1.005 |
| `pinch`, sphere | 1.052 | 0.948 |

  So every case except the two-corner pin stays under 1.10 of its starting length, the two-corner pin stays under 1.18 because two pins cannot hold a sheet against its own sag in 32 sweeps, and no edge ends shorter than 0.94 of its starting length (`pinch` is the mode that shortens edges). A mesh with a different pin pattern or a finer grid can end further out, because a finer grid needs more sweeps to carry a correction across it.
- Every mode moves a vertex at most `iterations` times its push, and the solver adds at most 3 percent to that: the farthest vertex moved 1.03 times `iterations` times `strength` times 0.1 of the mean edge length over the matrix above. At `strength` 1 and 64 iterations that is 6.6 mean edge lengths, which is 0.13 of the bounding box diagonal for the border-pinned sheet and 0.05 for the open hemisphere under `expand` (its mean distance from the origin goes from 1.00 to 1.10). A closed sphere cannot grow past its edge range, so `expand` there moves it by 0.02 of the diagonal.
- A vertex with mask 1 stays exactly where it is and mask 0.5 moves half as far. Inside a `sculpt` edit, vertices of hidden faces stay too (see below). The result has no random numbers and the same input gives the same bytes.
- Limits: the work is counted as the edges times `iterations` times 32 sweeps, plus one normal pass over the corners per step for `inflate`. The edges are counted for real, so a mesh of loose triangles counts all three edges of each. Over 40,000,000 the filter is refused before it runs, with the numbers. That is a pinned sheet of about 9,800 vertices at 64 iterations (98 by 98 cells for `gravity`, `expand` and `pinch`; 95 by 95 for `inflate`) or 50,000 vertices at 12 iterations.
- Time at the largest accepted size, a 95 by 95 sheet with the border pinned at `strength` 1 and 64 iterations, measured with a load average of 27 on 10 cores: `gravity` 3.3 s, `inflate` 3.1 s, `expand` 3.9 s, `pinch` 0.3 s. The solver stops early when the edges are in range, so a sheet with nothing pinned is much faster.
- A `cloth` entry works in the `strokes` list of a `sculpt` edit like the other filters, and no tool schema changed for it. `scene_capabilities` does not list its fields yet, so an agent learns them from the error text when it passes a wrong value.

Library code reaches the filters through `sculptFilterMesh`. Agents reach them through the `sculpt` edit of a `scene_create` recipe, `mesh_edit` or `scene_apply`. A recipe with `{ "filter": "relax", "iterations": 8 }` in its `strokes` builds like any brush stroke.

## Mask operations and hiding faces

An edit can grow, shrink or sharpen a mask and keep some faces out of the strokes that follow. Each is an entry in the `strokes` list. They work in a recipe, `scene_create`, `mesh_edit` and `sculptMesh`.

```json
{ "op": "sculpt", "strokes": [
  { "type": "mask", "center": [0, 0, 1], "radius": 0.4, "strength": 1 },
  { "filter": "grow_mask", "iterations": 2 },
  { "filter": "hide", "faceSets": [3] },
  { "type": "inflate", "center": [0, 0, 0], "radius": 3, "strength": 0.2, "falloff": "constant" },
  { "filter": "show_all" }
] }
```

| Entry | Fields | What it does |
| --- | --- | --- |
| `grow_mask` | `iterations` 1 to 32 (default 1) | Each vertex takes the largest mask among itself and its edge neighbours. |
| `shrink_mask` | `iterations` 1 to 32 | Each vertex takes the smallest mask among itself and its edge neighbours. |
| `sharpen_mask` | `strength` above 0 to 1 (default 0.5), `iterations` 1 to 32 | Moves each value toward 0 (below 0.5) or 1 (above 0.5). Strength 1 makes the mask all 0 or 1. |
| `hide` | `faceSets`: ids, `maskAbove`: above 0 to 1 (at least one) | Hides the faces in those face sets (id 0 is the faces in no set) and every face with a corner whose mask is at or above `maskAbove`. Hides stack. |
| `show_all` | none | Shows every face again. |

- Hidden vertices receive no stroke displacement. A vertex shared with a visible face still moves.
- Hiding lasts for that edit only, and the mesh gets no hidden attribute. Studio's Hide masked works the same way, per session.
- A `hide` that would hide every face is refused. So is a face set id the mesh does not have, with the ids it has.
- Mask operations write the mask of the vertices the edit selects. Grow and shrink also read neighbours outside the selection.
- A mask operation or a `hide` cannot sit in the same edit as `radial`.
- Vertices at the same position share one mask value, the largest of their copies.
- `invert_mask` is a stroke, and it works through `mesh_edit` like the others.

## Make a mask from distance, shape or colour, then cut along it

These functions build the vertex mask for you and cut a mesh along it. The mask is the point attribute `mask`, the one the strokes and filters above already read (1 holds a vertex still). They are library code: no mesh edit, recipe field or MCP tool takes them, and `scene_capabilities` does not list them. An agent reaches the same ground through the `grow_mask`, `shrink_mask` and `sharpen_mask` entries above or a `mask` stroke.

```js
import { expandMask, maskByCavity, maskByColor, extractMask, sliceMask } from '@codepawlhq/crucible/addons/mesh';

const { mesh: nearCentre } = expandMask(mesh, { seeds: [12], distance: 1.5, falloff: 0.5 });
const { mesh: dents } = maskByCavity(mesh, { factor: 3 });
const { mesh: reds } = maskByColor(mesh, { color: [1, 0, 0], threshold: 0.2 });
const { mesh: patch } = extractMask(nearCentre, { thickness: 0.1 });   // the masked faces as their own mesh, given depth
const { masked, rest } = sliceMask(nearCentre);                        // two meshes, cut left open
```

| Function | Options | Result |
| --- | --- | --- |
| `expandMask(mesh, { seeds, steps \| distance, falloff })` | `seeds`: 1 to 4096 vertex indices. Exactly one of `steps` (1 to 256 whole edges) or `distance` (a length along the edges). `falloff`: a band past the reach where the mask eases from 1 to 0, in extra edges with `steps` (0 to 64) or extra length with `distance`. | On a 5x5 unit grid, 1 step or distance 1.5 from the centre masks 5 vertices, 2 steps or distance 2.5 masks 13. Distance follows edge length, so a grid with 0.5 spacing and distance 1.5 masks 21. Vertices at one position (a UV seam) count as one. |
| `maskByCavity(mesh, { factor, invert })` | `factor` above 0 to 1000 (default 1), `invert` (default `false`). | A vertex below the average of its neighbours along its normal gets `depth * factor`, capped at 1, where depth is that gap in mean edge lengths, so scaling the whole mesh up or down leaves the mask unchanged. Flat and bulging vertices get 0. A vertex on an open border sees its neighbours on one side only, so a rim can read as a dent or a bulge it does not have. `invert` masks the bulges instead. |
| `maskByColor(mesh, { color, threshold, falloff })` | `color`: red, green, blue from 0 to 1. `threshold` 0 to 1.732 (default 0.1), `falloff` 0 to 1.732 (default 0). | Mask 1 where the mean corner `color` of a vertex lies within `threshold` of `color` (straight RGB distance), easing to 0 over `falloff`. The stored values are compared as they are, with no colour space conversion, and alpha is ignored. Throws when the mesh has no corner `color`; a `color` stroke or a `vertex_color` edit makes one. |
| `extractMask(mesh, { threshold, thickness, offset })` | `threshold` above 0 to 1 (default 0.5). `thickness` above 0 calls `solidifyMesh`, with its `offset` from -1 to 1 (default -1). | A new mesh from the faces whose every vertex has mask at or above `threshold`. Unused vertices are dropped and attributes follow their faces. |
| `sliceMask(mesh, { threshold })` | Same `threshold`. | `{ masked, rest, summary }`: the faces `extractMask` would take, and every other face. Their face counts add up to the source. The cut is left open, nothing fills the hole. |

- The first three return `{ mesh, mask, summary: { masked } }`: the mesh carries the new mask (an older mask is replaced) and `mask` is the same `Float32Array`.
- A face that has some masked and some unmasked vertices goes to `rest` in `sliceMask` and is left out by `extractMask`.
- Every function leaves the mesh you pass in alone and gives the same bytes for the same input. Bad input throws an error that names the value and what to pass.

## Dynamic detail: add triangles where you sculpt, remove them where they crowd

A `detail` entry makes a mesh finer near a spot and, if you ask, coarser again where triangles crowd. Long edges split in two and short edges collapse into one of their ends. It works in a recipe, `scene_create`, `mesh_edit` and `sculptMesh`.

```json
{ "op": "sculpt", "strokes": [
  { "filter": "detail", "center": [0, 0, 1], "radius": 0.5, "size": 0.1, "collapse": true },
  { "type": "inflate", "center": [0, 0, 1], "radius": 0.4, "strength": 0.3 }
] }
```

| Field | Meaning |
| --- | --- |
| `center`, `radius` | Only edges whose midpoint is inside this sphere change. |
| `size` | The edge length you want, above 0. An edge longer than 4/3 of it splits at its midpoint. With `collapse`, an edge shorter than 4/5 of it collapses. |
| `collapse` | `true` also collapses short edges. Default `false`, which only splits. |

In Studio, the **Refine** row in the Topology section of the Object tab turns a click or drag on the model into these entries. They are centered where you point, at the current brush size.

- **Edge length** is the `size` to aim for. It starts at half the mean edge length of the mesh, between 0.005 and 2.
- **Collapse short edges** adds `collapse: true`.
- A drag writes one entry about every three quarters of the brush size, up to 24. The mesh changes when you let go.
- A click or a drag is one undo step and one `sculpt` edit, the same one an agent would write.
- Mirror symmetry (X, Y, Z) applies. Radial symmetry does not, and the status line says so.
- With faces hidden, Refine does nothing and asks you to show all faces first.
- Esc during a drag leaves Sculpt mode and writes no edit.

Library code calls `dynamicDetailMesh(mesh, entry)` from `src/sculpt-detail.js`. It returns the new mesh and the counts `splitEdges`, `collapsedEdges`, `refusedCollapses` and `limited`.

What stays safe:

- Collapse runs first, then up to four rounds of splits, longest edge first. The same input gives the same bytes. Nothing split in a call is collapsed in the same call.
- A collapse merges one end of the edge into the other, and the survivor stays where it was. A vertex on a border or under a mask always survives.
- Each face around the survivor must keep a minimum area and triangle quality.
- Its normal must stay within about 66 degrees of the input surface, with no fold sharper than about 100 degrees.
- A collapse is refused when both ends are held or the edge would outgrow the split length. `refusedCollapses` counts these.
- It is also refused when it would leave a pole with many more faces.
- The two sides of a UV seam share a position. Their border vertices take no part in a collapse, and a split never cuts a seam edge.
- Point, corner and edge attributes follow. A new point blends its two parents, and integer values take the first parent. Face attributes such as `face_set` stay on both halves.
- Polygon faces are cut into triangles when the entry changes the mesh. A mesh the entry does not touch comes back as the same object.

Limits: at most 40,000 faces in the mesh and at most 4,096 splits and collapses per entry. A sculpt edit that stops at either cap throws a `RangeError` that says to pass a larger `size` or a smaller `radius`. `dynamicDetailMesh` itself returns what it did with `limited: true`. `size` and `radius` must be numbers above 0.

A detail entry changes the faces, so it cannot sit in the same edit as `select`, `radial`, `hide` or `show_all`. Put it in its own `sculpt` edit. `symmetry` mirrors its center.

## Face sets: work on one region at a time

A face set is a named group of faces, such as an arm, a panel or everything facing up. Make sets from what the mesh already knows, grow or shrink them, then limit a filter to one set or hide the others:

```js
import { faceSetsFromNormals, expandFaceSet, withFaceSetMask, sculptFilterMesh, visibleFacesFromFaceSets } from '@codepawlhq/crucible/addons/mesh';

const { mesh: sets, summary } = faceSetsFromNormals(mesh, { angle: 30 });   // summary.sets: [{ id: 1, name: null, faces: 24 }, ...]
const wider = expandFaceSet(sets, 2, 1).mesh;                                // set 2 plus the faces that touch it
const smoothed = sculptFilterMesh(withFaceSetMask(wider, 2), { filter: 'smooth', iterations: 4 }).mesh; // only set 2 moves
const { visibleFaces } = visibleFacesFromFaceSets(wider, { hide: [1] });     // every face outside set 1
```

A set is one whole number per face in the face attribute `face_set` (0 means no set). The Studio face set brush paints it, and the `{ "faceSet": 3 }` selection rule reads it. A `faceSet` stroke with a face rule in `select` (such as `{ "faces": [44, 45, 54] }`) sets exactly the selected faces.

Names sit in a plain `{ id: name }` record that you pass in as `names` and get back. Names are not saved with the mesh. Every function returns `{ mesh, names, summary }` and never changes the mesh you gave it. `summary` is `{ setCount, sets: [{ id, name, faces }], unassigned }`.

| Make sets | Result |
| --- | --- |
| `faceSetsFromLooseParts(mesh)` | One set per connected part. |
| `faceSetsFromMaterials(mesh)` | One set per material slot, named `material slot N`. |
| `faceSetsFromSeams(mesh)` | Regions cut by marked `seam` edges or by breaks in the corner UVs. Needs one of the two. |
| `faceSetsFromNormals(mesh, { angle })` | A flood fill that joins neighbouring faces while their normals differ by at most `angle` degrees (0 to 180, default 30). |
| `faceSetsFromSharpEdges(mesh, { angle })` | Regions cut by marked `sharp` edges, and by `angle` if you pass it. |
| `faceSetFromSelection(mesh, rule, { id, name })` | The faces of any selection rule. Faces leave their old set. |

- Ids count up from the lowest face index of each region, so one mesh always gives the same ids.
- The `faceSetsFrom...` generators replace every set the mesh had. Only `faceSetFromSelection` adds one and leaves the others.
- `expandFaceSet(mesh, id, steps)` adds the faces that share an edge with the set, `steps` times (1 to 64). It takes them from other sets and stops at open borders. Its summary adds `takenFromOtherSets` and `emptiedSets`. Pass `onlyUnassigned: true` to grow only into faces in no set.
- `shrinkFaceSet` removes the faces that touch a face outside the set or an open border.
- `mergeFaceSets`, `clearFaceSets` and `renameFaceSet` do what they say.

To use a set:

- `maskFromFaceSet(mesh, id, { invert, feather })` returns the per-vertex mask the filters take (0 lets a vertex move, 1 holds it). By default only the vertices of the set move, border vertices included.
- `invert` protects the set instead, and `feather` (0 to 16) softens the edge.
- `withFaceSetMask` stores that mask on the mesh so a filter with `useMask` obeys it.
- `visibleFacesFromFaceSets(mesh, { hide: [ids] })` or `{ show: [ids] }` returns a byte per face and the visible face indices.
- `faceSetBoundaryEdges(mesh, { id })` lists the edges between sets for drawing an outline.

The sets survive `subdivide` (each child keeps its parent's set), `sculpt` and the filters, `join`, `mirror`, `array`, `solidify`, the extrude and inset edits, `flip_normals`, `merge_by_distance` and `delete`. `decimate` drops them, so make the sets after you decimate.

Limits: at most 1,000,000 faces, 64 steps, 16 feather rounds and 64 characters in a name. An unknown id is listed with the ids that exist.

These functions are library code only. No mesh edit or agent tool takes them.

## Bake a sculpt to a low mesh in one call

A sculpt becomes a light mesh plus its normal, ambient occlusion and curvature maps in one function call. The low mesh is your own, or the sculpt reduced to the number of triangles you ask for and unwrapped.

```js
import { sphere } from 'crucible';
import { sculptGeometry } from 'crucible/addons/sculpt';
import { loadSculptBake } from 'crucible/addons/mesh';

const strokes = [{ type: 'inflate', center: [0.1, 0.95, 0.3], radius: 0.55, strength: 0.3 }];
const high = sculptGeometry(sphere(96, 64), strokes);
const { bakeSculptToLowMesh } = await loadSculptBake();
const { mesh, maps, report } = bakeSculptToLowMesh(high, { targetFaces: 1500, resolution: 1024 });
// mesh is { positions, normals, indices, uvs }; maps.normal, maps.ao and maps.curvature are { width, height, data } RGBA bytes
// report is { faces: { high, low }, resolution, coveredTexels, missShare, maxDistance, flippedGreen }
```

- The high mesh is geometry with Float32 `positions` and Uint32 triangle `indices`, 4 to 100,000 triangles. A NaN or Infinity position is refused by name.
- The low mesh is `options.low` (the same shape; add `uvs`, or leave them out and they are unwrapped), or the high mesh decimated to `options.targetFaces` triangles (4 to 10,000, default a quarter of the high mesh) and unwrapped. Pass one of the two. Decimation stops early on a mesh with many boundaries or sharp features: a noised cube asked for 500 triangles came back with 1,323. Read `report.faces.low`, and pass a smaller `targetFaces` if it is too high. The result's `mesh` is a copy when you pass `options.low`.
- `resolution` is 8 to 1024 (default 512). `cage`, `rayDistance` and `bleed` work as in `bakeHighToLowNormalMap`; `rays` (1 to 64) and `seed` set the occlusion rays.
- The normal map is tangent space and comes from the high mesh. The ambient occlusion and curvature maps come from the low mesh itself, so they describe the shape you export, not the sculpt's fine detail.
- `missShare` is the share of covered texels whose ray met no high surface. `maxDistance` is the largest distance in metres between the low surface and the high surface along the low face normal, taken at the texel samples, so it can miss a spike between samples.
- A low mesh whose UV triangles are all mirrored (the built-in `sphere` is one) gets its green channel inverted so the map reads right in the path tracer, and `report.flippedGreen` is `true`. A low mesh with some mirrored and some not, or with UVs that are not finite or have zero area, is refused; unwrap it again.
- The same input gives the same bytes, and the high and low inputs are not changed. A value out of range throws an error that says what to pass.

### How long it takes, and the limits

The call estimates its work from the high triangles (0.025 ms each), the low triangles (0.06 ms each), the covered texels (0.012 ms each, taken as half the map for an unwrapped mesh and all of it for UVs you pass) and the rays (0.0018 ms per covered texel and ray). It refuses a call whose estimate passes 10 seconds before any work starts, with the values and what to lower. Measured on a busy 10 core laptop, best of two runs, and in brackets the same call on an idle one:

| High to low triangles | Resolution | Rays | Time |
| --- | --- | --- | --- |
| 10,000 to 1,000 | 256 | 16 | 1.6 s (0.5 s) |
| 50,000 to 5,000 | 512 | 16 | 6.8 s (2.2 s) |
| 100,000 to 10,000 | 512 | 16 | 8.6 s (3.7 s) |

On the largest of these, decimating takes about 2 s, the unwrap 0.6 s, the normal map 0.9 s, the occlusion map 5 s (16 rays) and the curvature map 0.4 s. Occlusion rays are what a high resolution costs most, so 1,024 by 1,024 with the default 16 rays is refused on a big sculpt, while 1,024 with 1 ray is allowed on a smaller one.

No mesh edit, recipe node or agent tool reaches this function yet, and `scene_capabilities` does not list it.
