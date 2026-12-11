# Sculpt with brush data

Available from version `0.4.0`. The optional addon does not add Three.js to the core renderer.

![A sphere pushed out at the top and dented at the front by three brush strokes](https://crucible.codepawl.com/docs-media/sculpt-strokes.webp)

The sphere is the result of the three strokes in the example: an inflate, a displace and a smooth.

```js
import { sphere } from '@codepawlhq/crucible';
import { sculptGeometry } from '@codepawlhq/crucible/addons/sculpt';

const geometry = sculptGeometry(sphere(64, 40), [
  { type: 'inflate', center: [0, 0.7, 0.7], radius: 0.7, strength: 0.35 },
  { type: 'displace', center: [0, 0, 1], radius: 0.45, strength: -0.3, direction: [0, 0, 1] },
  { type: 'smooth', center: [0, 0, 1], radius: 0.5, strength: 0.15 },
]);
```

Assign the result to a part before creating `CrucibleRenderer`. It copies positions, normals, triangle indices, UVs and RGB colors. The source remains unchanged. Replaying the same strokes produces the same geometry. Each stroke reads positions produced by previous strokes.

## Brushes and units

All centers, radii and displacements use geometry-local units.

| Type | Behavior | Strength |
| --- | --- | --- |
| `inflate` | Move along the original mesh normals, averaged at exact coincident positions. | Signed distance; negative values deflate. |
| `displace` | Move along the supplied nonzero `direction`, normalized by the addon. | Signed distance. |
| `smooth` | Move toward the mean of connected triangle neighbors. One Jacobi step reads a fixed position snapshot. | Blend from 0 to 1. |

A stroke takes only `type`, `center`, `radius`, `strength` and, for `displace`, `direction`. Any other field, or a `direction` on `inflate` or `smooth`, throws.

For normalized distance `t = distance / radius`, the radial influence is `1 - 10t³ + 15t⁴ - 6t⁵` inside the brush and zero outside. Its first and second derivatives vanish at the center and boundary, avoiding an abrupt ridge where the brush ends. Inflate uses the input normals throughout one call, so a long sequence does not repeatedly rebuild normals. Separate calls allow later inflation to follow newly sculpted normals.

Laplacian smoothing can shrink volume and soften boundaries. It does not preserve volume or guarantee collision-free topology.

## Radial symmetry: one stroke repeated around an axis

A vase, a wheel or a flower wants one stroke repeated around an axis. The `sculpt` mesh edit (and `sculptMesh`) takes a `radial` field next to `symmetry`:

```json
{ "op": "sculpt", "strokes": [{ "type": "inflate", "center": [0.7, 0.7, 0], "radius": 0.4, "strength": 0.25 }], "radial": { "axis": "y", "count": 8 } }
```

On a sphere this gives eight equal bumps in a ring around the pole. The still came from this edit, seen from along the axis.

- `axis` is `x`, `y` or `z`. `count` is a whole number from 2 to 64. `center` is an optional point on the axis and defaults to the origin, the same point the mirror planes pass through.
- Each dab is copied at equal angles around the axis. A `delta` (grab and the drag brushes) and a `direction` turn with their dab.
- Order with `symmetry`: mirror planes first, then each mirrored dab is repeated around the axis. A dab on the axis is applied once, and so is any copy that lands on another copy of the same stroke (for example a mirrored dab that equals a turned one), so nothing is doubled. That also holds for a dab on a mirror plane while `radial` is set.
- A wrong `axis`, a `count` outside 2 to 64 or a `center` that is not three numbers throws an error that says what to pass. `radial` cannot sit in the same edit as a whole-mesh filter entry. The vertex budget counts the copies.
- Strokes run in order, copies of one stroke in a fixed order, so the same input gives the same bytes. Without `radial` nothing changes. With it the optional Rust or WASM accelerator is skipped.
- Cost: one stroke on a 100k vertex grid took about 90 ms with count 1 and about 140 ms with count 8 (measured on the development Mac, a single dab with a small radius).
- The `mesh_edit` tool schema lists the fields of a `sculpt` edit and rejects unknown ones, so agents reach `radial` through the library and recipes, not through `mesh_edit`, until that schema grows the field. In Studio sculpt mode the Stroke section of the Object tab has a Radial control: Off, or an axis X, Y or Z with a repeat count from 2 to 64 (default 8, shown once an axis is chosen). Strokes preview with every copy, a long drag that commits in segments keeps the setting in each, and a brush preset stores it (a preset saved before this turns it off). Dyntopo does not refine the copies yet, so it is skipped while Radial is on.

## Clay thumb, boundary and color brushes

Three more strokes for the `sculpt` mesh edit (and `sculptMesh`). A clay thumb drags material across a bump and presses it flat, a boundary stroke curls or stretches the open rim of a sheet, and a color stroke paints. Each takes `center`, `radius`, `strength`, an optional `falloff`, and obeys the mask, `select`, `symmetry` and `radial`.

```json
{ "op": "sculpt", "strokes": [
  { "type": "clayThumb", "center": [0, 0, 0.1], "radius": 0.32, "strength": 0.9, "delta": [0.16, 0, 0] },
  { "type": "boundary", "center": [0.5, 0, 0], "radius": 0.4, "strength": 0.3, "mode": "bend" },
  { "type": "color", "center": [-0.1, 0, 0], "radius": 0.38, "strength": 1, "color": [0.9, 0.15, 0.1] }
] }
```

| Type | Extra field | What it does | Strength |
| --- | --- | --- | --- |
| `clayThumb` | `delta`, the drag, not zero | Slides vertices along the part of `delta` that lies in the brush plane and pulls them onto that plane, so a bump smears into a flat ridge. The plane is the falloff-weighted average point and normal under the brush. | 0 to 1: how far the drag is followed and how much is flattened. |
| `boundary` | `mode`: `bend` (default) or `expand` | Finds vertices on an open border (an edge with one face) inside the radius. `bend` lifts them along their normal. `expand` pushes them outward in the surface, away from their faces. Vertices up to 3 edges in from the border follow, with the move fading by 1/4 per edge. A closed mesh, or a brush with no border under it, changes nothing. | -1 to 1 distance: negative bends the other way or pulls the rim in. |
| `color` | `color`, `[r, g, b]` from 0 to 1 | Mixes the corner colors of every vertex under the brush toward `color` by `strength` times the falloff. It reads and writes the same `color` corner attribute as the `vertex_color` edit, starting from white, so it renders (multiplied into the material) and exports as `COLOR_0` the same way. | 0 to 1: share of `color` at the center. |

- Errors name the field and what to pass: a missing or zero `delta`, a `mode` other than `bend` or `expand`, a `color` outside 0 to 1, a strength outside the range above.
- These strokes cannot share a sculpt edit with a whole-mesh filter entry, and the optional Rust or WASM accelerator is skipped for them.
- The same input gives the same bytes. The code loads on demand, so a bundle that never uses these strokes does not carry it.
- Reach: the library, recipes, `scene_create` geometries and the `mesh_edit` tool take them, and Studio's brush picker lists them: Clay Thumb and Boundary under Deform, Color in a Paint group. Boundary shows a Border choice (Bend or Expand) and Color shows a colour picker; a colour stroke writes the vertex colour attribute, so the colour shows in Solid, Material and Rendered shading once the stroke ends. Clay Thumb is dragged like Thumb, and Boundary only moves the open border of a mesh, so it does nothing on a closed shape.

## Seams and normals

Vertices with exactly equal input Float32 positions move together. This preserves duplicated UV seams. Nearly coincident positions are not welded, and separate shells at the same position are treated as one group. Cancelling normals at coincident positions throw rather than choosing an arbitrary direction.

Normals are rebuilt from area-weighted triangle cross products using double-precision accumulators before conversion to Float32. This avoids overflow or underflow of normal accumulation on small or large finite meshes. Vertices with identical original positions and normals share the recomputed direction. Different original normals retain authored hard-edge splits.

Unreferenced vertices retain their original normals. Cancelling normals at referenced vertices throw. UV coordinates, colors and topology are preserved, so stretching the surface also stretches an existing texture.

## Bounds and unsupported operations

`sculptGeometry(geometry, strokes, options)` accepts static indexed geometry with Float32 positions and unit normals, plus Uint32 triangle indices. Skin and morph channels are rejected. Empty or zero-strength stroke lists return an independent copy.

Defaults are `maxVertices: 250000`, `maxTriangles: 500000`, `maxStrokes: 256`, and `maxVertexVisits: 20000000`. Each limit is checked before copying geometry. `maxVertexVisits` bounds vertex count multiplied by stroke count. Smoothing also visits bounded triangle adjacency. These limits bound inputs and work, not total browser memory. Exact-position maps, neighbor sets and normal reconstruction require additional temporary memory.

Nonfinite data and newly collapsed triangles throw. Strong strokes can still fold or intersect surfaces. Sculpting does not detect those intersections, perform Boolean operations or update rig weights. It does not remesh the whole model while you stroke; the `remesh` edit and the Refine chip rebuild or split edges as separate steps. The addon itself has no viewport brush editor; Studio Sculpt mode is the editor that records these strokes. The table above describes three of the 28 stroke types the addon and the `sculpt` mesh edit of a recipe both take.

Renderer geometry buffers remain static. Rebuilding this mesh every animation frame causes CPU work and new GPU uploads. Compatible relative targets can instead be constructed once and animated through [morph poses](./morph-targets.md).

The brush model follows the normal displacement and neighborhood smoothing described in the [Blender sculpting manual](https://docs.blender.org/manual/en/latest/sculpt_paint/sculpting/index.html). This API is a bounded code tool, not Blender feature parity.

## Whole-mesh filters: smooth, inflate, relax and sharpen

One call evens out, puffs up or crisps a whole polygon mesh instead of a brush patch. A filter is an entry in the same `strokes` list of a `sculpt` mesh edit, so it runs in order with the brush strokes and a replay gives the same bytes:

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
| `filter` | `smooth`, `inflate`, `relax`, `sharpen` | required |
| `strength` | 0 to 1 (`inflate`: -1 to 1) | 0.5 |
| `iterations` | whole number, 1 to 64 | 1 |
| `useMask` | `true` holds masked vertices back | `true` |

- `smooth` moves each vertex toward the mean of its neighbours (the same uniform step as the `smooth` brush). A vertex on an open border moves only along the border, and a border corner stays.
- `inflate` moves each vertex along its normal by `strength` times the mean edge length, so it grows the same way on a small and a large mesh. Negative strength deflates. On a closed mesh the mean radius grows by almost exactly `strength` times the mean edge length per iteration.
- `relax` slides vertices along the surface to even out triangles or quads and projects them back onto it, so the shape stays. It is the `relax` mesh edit's step (borders held, edges sharper than 30 degrees keep their line); a vertex stays within about the size of one triangle's sag of the surface.
- `sharpen` is the opposite of `smooth` on detail: each vertex moves away from its neighbour mean, then the moves are averaged once with the neighbours' moves so no single vertex spikes. A vertex moves at most 0.1 times the mean edge length per iteration, so 64 iterations at strength 1 stay finite and within 6.4 mean edge lengths of where they began.

A vertex with mask 1 does not move, a vertex with mask 0.5 moves half as far, and a vertex outside the edit's `select` does not move. Meshes have no separate hidden flag; `select` (or a tag) is how a region is kept still. Vertices at the same position (a UV seam) move together, and isolated vertices and collapsed faces are left alone, so the result is always finite. The brush `symmetry` setting does not mirror a filter: filters act on the whole mesh, and a mirror-symmetric mesh stays symmetric (to 1e-6 for `smooth`, `inflate` and `sharpen`; `relax` projects onto triangulated quads, so it matches only to about 5e-3).

Limits: at most 64 iterations per filter, and the filters of one edit may visit at most 5,000,000 vertices in total (vertices times iterations); `relax` takes up to 100,000 vertices. Over a limit the edit is refused with the numbers.

Who can reach it: library code through `sculptFilterMesh`, and agents through the `sculpt` edit of a `scene_create` recipe, `mesh_edit` or `scene_apply`. The mesh code that agents load on demand also loads the filters, so a recipe with `{ "filter": "relax", "iterations": 8 }` in its `strokes` list builds like any brush stroke. `tests/agent-sculpt-reach.test.js` runs every stroke type and filter through a clean agent path.

## Mask operations and hiding faces

One edit can now grow, shrink or sharpen a mask and keep some faces out of the strokes that follow. Each is an entry in the same `strokes` list as the brushes and filters, so it runs in order and a replay gives the same bytes. They work in a recipe, `scene_create`, `mesh_edit` and `sculptMesh`, with no new tool.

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
| `sharpen_mask` | `strength` above 0 to 1 (default 0.5), `iterations` 1 to 32 | Moves each value toward 0 (below 0.5) or 1 (above 0.5) by `strength` of the gap. 0.5 stays; strength 1 makes the mask all 0 or 1. |
| `hide` | `faceSets`: ids, `maskAbove`: above 0 to 1 (at least one) | Hides the faces in those face sets (id 0 is the faces in no set) and every face with a corner whose mask is at or above `maskAbove`. Hides stack. |
| `show_all` | none | Shows every face again. |

Hidden vertices receive no stroke displacement: a vertex that sits only on hidden faces keeps the position it had when the `hide` ran (to the byte), and a vertex shared with a visible face still moves. Strokes before the `hide` still move them. Hiding lasts for that edit only and the mesh gets no hidden attribute. Studio's Hide masked works the same way, per session, so the two agree. A `hide` that would hide every face is refused, and a face set id the mesh does not have is refused with the ids it has. `select` still decides which vertices an edit may move.

Mask operations write the mask of the vertices the edit selects; grow and shrink also read the masks of neighbours outside the selection. Like a whole-mesh filter, a mask operation or a `hide` cannot sit in the same edit as `radial`. Vertices at the same position (a UV seam) share one mask value, the largest of their copies. The mask is stored when the edit has a mask stroke or the mesh already has a mask; `invert_mask` is a stroke, and it works through `mesh_edit` like the other strokes. `tests/agent-sculpt-reach.test.js` runs each entry through a clean agent path.

## Dynamic detail: add triangles where you sculpt, remove them where they crowd

A `detail` entry makes a mesh finer near a spot and, if you ask, coarser again where triangles crowd. Long edges split in two, and short edges collapse into one of their two ends, so a sphere can take fine detail on one cheek and stay light everywhere else. It is an entry in the `strokes` list, so it runs in order with the brushes, and it works in a recipe, `scene_create`, `mesh_edit` and `sculptMesh`, with no new tool.

```json
{ "op": "sculpt", "strokes": [
  { "filter": "detail", "center": [0, 0, 1], "radius": 0.5, "size": 0.1, "collapse": true },
  { "type": "inflate", "center": [0, 0, 1], "radius": 0.4, "strength": 0.3 }
] }
```

| Field | Meaning |
| --- | --- |
| `center`, `radius` | Only edges whose midpoint is inside this sphere change. |
| `size` | The edge length you want, above 0. An edge longer than 4/3 of it splits at its midpoint; with `collapse`, an edge shorter than 4/5 of it collapses. |
| `collapse` | `true` also collapses short edges (default `false`, which only splits). |

In Studio, the **Refine** row in the Topology section of the Object tab turns a click or a drag on the model into these entries, centred where you point with the current brush size. **Edge length** is the `size` to aim for (it starts at half the mean edge length of the mesh, between 0.005 and 2) and **Collapse short edges** adds `collapse: true`. A drag writes one entry about every three quarters of the brush size, up to 24, and the mesh changes when you let go. A click or a drag is one undo step and one `sculpt` edit, the same one an agent would write. If an entry hits a cap, Studio shows the message and the mesh and the undo history stay as they were. Mirror symmetry (X, Y, Z) applies and mirrors each spot. Radial symmetry does not apply, and the status line says so. With faces hidden (Hide Masked) Refine does nothing and asks you to show all faces first, because it would change the hidden faces. A locked part is still refined by a person, since locks only stop the agent. Esc during a drag leaves Sculpt mode and drops the drag without writing an edit. The click runs on the page, so Studio is blocked while it computes: on a sphere of about 36,000 triangles one click took 304 to 991 ms (five runs, measured with the machine under heavy load, load average about 16, so a quiet machine should be at the low end or better). Most of it is rebuilding the mesh, which costs about the same wherever you click.

Library code calls `dynamicDetailMesh(mesh, entry)` from `src/sculpt-detail.js`; it returns the new mesh and the counts `splitEdges`, `collapsedEdges`, `refusedCollapses` and `limited`.

What stays safe:

- Collapse runs first, then up to four rounds of splits, longest edge first, ties broken by vertex numbers, so the same input gives the same bytes. Nothing split in a call is collapsed in the same call, so the two steps do not undo each other.
- A collapse merges one end of the edge into the other, and the survivor stays exactly where it was, so a curved surface is never pulled in by a midpoint. When both ends are free the one that leaves the better faces survives (ties go to the lower vertex number); a vertex on a border or under a mask always survives and the other end merges into it.
- After every collapse each face around the survivor must keep: an area above 1e-4 of the size squared; a triangle quality (twice the area over the longest edge squared) of at least 0.1, so no edge-on sliver is left; a normal within about 66 degrees (dot above 0.4) of the input surface normal at each of its corners; and no fold against a neighbouring face sharper than about 100 degrees. The input surface normals are taken once, welded by position, and travel with the vertices (a split point blends its parents, a collapse keeps the survivor's), so many small collapses cannot add up to a drift that no single one shows.
- A collapse is also refused (and counted in `refusedCollapses`) when both ends are held, when the two faces of the edge are not their only shared neighbours, when an edge would grow longer than the split length, or when the survivor would end with more faces than the larger of 12 and what either end had, so a pole (many faces on one point) is never made worse. The two sides of a UV seam share a position; their border vertices take no part in a collapse, neither as the one that merges nor as the one that survives, so the sides never drift apart.
- A split never cuts a seam edge (the two sides would crack) and never moves a vertex.
- Point, corner and edge attributes follow: a new point blends its two parents (mask, colours and UVs blend; integer values take the first parent), and face attributes such as `face_set` stay on both halves.
- Polygon faces are cut into triangles (a fan from the first corner) when the entry changes the mesh. A mesh the entry does not touch comes back as the same object.

Limits: at most 40,000 faces in the mesh and at most 4,096 splits and collapses per entry, whichever comes first. Over the face cap the mesh is refused with what to pass instead, like every other sculpt budget. An entry that stops at either cap throws a `RangeError` from a sculpt edit (a recipe, `mesh_edit`, `sculptMesh`) that says to pass a larger `size` or a smaller `radius`, so a half-finished mesh is never returned silently; `dynamicDetailMesh` itself returns what it did with `limited: true`. `size` and `radius` must be numbers above 0, and the error names the value as it was given (`NaN` stays `NaN`).

A detail entry changes the faces, so it cannot sit in the same edit as `select`, `radial`, `hide` or `show_all`; put it in its own `sculpt` edit. `symmetry` mirrors its centre. Strokes before and after it run on the mesh as it is at that point. `tests/sculpt-detail.test.js` checks the counts by hand on small meshes, then collapses a sphere (with and without a duplicated seam, at the poles), a torus, a cube, an open plane and a masked sphere at several sizes and holds every face against the true surface normal and a quality floor; and `tests/agent-sculpt-reach.test.js` sends the entry through a clean agent path.

## Face sets: work on one region at a time

A face set is a named group of faces, such as an arm, a panel or everything facing up. Make the sets from what the mesh already knows, grow or shrink them, then limit a filter to one set or hide the others:

```js
import { faceSetsFromNormals, expandFaceSet, withFaceSetMask, sculptFilterMesh, visibleFacesFromFaceSets } from '@codepawlhq/crucible/addons/mesh';

const { mesh: sets, summary } = faceSetsFromNormals(mesh, { angle: 30 });   // summary.sets: [{ id: 1, name: null, faces: 24 }, ...]
const wider = expandFaceSet(sets, 2, 1).mesh;                                // set 2 plus the faces that touch it
const smoothed = sculptFilterMesh(withFaceSetMask(wider, 2), { filter: 'smooth', iterations: 4 }).mesh; // only set 2 moves
const { visibleFaces } = visibleFacesFromFaceSets(wider, { hide: [1] });     // every face outside set 1
```

A `faceSet` stroke with a face rule in `select` (such as `{ "faces": [44, 45, 54] }`) sets exactly the selected faces. Before #3901 it also set every face that touched a vertex of the selection, so a recipe written for that spill now sets fewer faces.

A set is one whole number per face in the face attribute `face_set` (0 means no set). It is the attribute the Studio face set brush paints and the `{ "faceSet": 3 }` selection rule reads. Names sit in a plain `{ id: name }` record that you pass in as `names` and get back; a mesh attribute holds only numbers, so names are not saved with the mesh. Every function returns `{ mesh, names, summary }` with `summary` as `{ setCount, sets: [{ id, name, faces }], unassigned }`, and never changes the mesh you gave it.

| Make sets | Result |
| --- | --- |
| `faceSetsFromLooseParts(mesh)` | one set per connected part |
| `faceSetsFromMaterials(mesh)` | one set per material slot, named `material slot N` |
| `faceSetsFromSeams(mesh)` | regions cut by marked `seam` edges or by breaks in the corner UVs; needs one of the two |
| `faceSetsFromNormals(mesh, { angle })` | a flood fill that joins neighbouring faces while their normals differ by at most `angle` degrees (0 to 180, default 30) |
| `faceSetsFromSharpEdges(mesh, { angle })` | regions cut by marked `sharp` edges, and by `angle` if you pass it |
| `faceSetFromSelection(mesh, rule, { id, name })` | the faces of any selection rule; faces leave their old set |

The ids count up from the lowest face index of each region, so one mesh always gives the same ids. If you reorder the faces, the same faces still go together, but the ids follow the new order. The `faceSetsFrom...` generators replace every set the mesh had; only `faceSetFromSelection` adds one and leaves the others. Names may repeat, and there is no cap on the number of sets (only on faces).

`expandFaceSet(mesh, id, steps)` adds the faces that share an edge with the set, `steps` times (1 to 64); it takes them from other sets and stops at open borders. Its summary adds `takenFromOtherSets` (how many faces left another set) and `emptiedSets` (ids of sets that lost their last face); pass `onlyUnassigned: true` to grow only into faces that are in no set. `shrinkFaceSet` removes the faces that touch a face outside the set or an open border, so on an inner region it undoes an expand; faces the expand took from another set stay unassigned, they do not go back. `mergeFaceSets`, `clearFaceSets` and `renameFaceSet` do what they say.

To use a set: `maskFromFaceSet(mesh, id, { invert, feather })` returns the per-vertex mask the filters take (0 lets a vertex move, 1 holds it), so by default only the vertices of the set move, and a vertex on the set's border counts as in the set and moves with it. `invert` protects the set instead, border vertices included (they stay held) and `feather` (0 to 16) softens the edge. `withFaceSetMask` stores that mask on the mesh so a filter with `useMask` obeys it. `visibleFacesFromFaceSets(mesh, { hide: [ids] })` or `{ show: [ids] }` returns a byte per face and the visible face indices, and `faceSetBoundaryEdges(mesh, { id })` lists the edges between sets for drawing an outline.

Edits that keep the sets: `subdivide` (each child face keeps its parent's set), `sculpt` and the filters, `join`, `mirror`, `array`, `solidify`, the extrude and inset edits, `flip_normals`, `merge_by_distance` and `delete` (the other faces keep theirs). `decimate` drops them, so make the sets after you decimate.

Limits: at most 1,000,000 faces, 64 steps, 16 feather rounds and 64 characters in a name. Every error says what failed and what to pass, and an unknown id is listed with the ids that exist.

Who can reach it: library code only. No mesh edit or agent tool takes these functions; the `faceSet` selection rule and the sculpt `faceSet` brush already read and write the same attribute.
