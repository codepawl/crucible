# Polygon mesh core

`crucible/addons/mesh` is the polygon modeling core for agents, available since 0.11.0. It holds polygon topology, converts to and from renderer geometry, checks meshes and runs the editing operators (extrude, inset, booleans and so on) listed below.

```js
import { box } from 'crucible';
import { meshFromGeometry, editMesh, meshData, validateTopology, extractRender, lintMesh, facesWithTag } from 'crucible/addons/mesh';

const mesh = meshFromGeometry(box(0, 1));   // 8 vertices, 12 edges, 6 quads, tagged top/bottom/side/...
lintMesh(mesh).ok;                          // true: closed, consistently wound, no degenerate faces
facesWithTag(mesh, 'top');                  // [face index]

const edit = editMesh(mesh);                // half-edge topology for local edits
validateTopology(edit);                     // { vertices, edges, faces, loops, euler }
const back = meshData(edit);                // compact again

const { geometry } = extractRender(back);   // positions, normals, uvs, indices for CrucibleRenderer
```

## MeshData

`createMeshData({ positions, faceOffsets, cornerVertices, attributes })` returns a frozen mesh in the layout Blender
uses for evaluated meshes:

| Field | Type | Meaning |
| --- | --- | --- |
| `positions` | `Float32Array`, 3 per vertex | Vertex positions |
| `faceOffsets` | `Uint32Array`, faces + 1 | Face `f` owns corners `faceOffsets[f]` to `faceOffsets[f + 1]` |
| `cornerVertices` | `Uint32Array` | Vertex of each corner, in winding order |
| `edgeVertices` | `Uint32Array`, 2 per edge | Derived unique edges |
| `cornerEdges` | `Uint32Array` | Edge from each corner to the next corner of its face |
| `attributes` | `{ point, edge, face, corner }` | Named `{ data, size }` arrays per domain |

Faces are polygons with three or more corners; consecutive corners cannot repeat a vertex. Inputs are not copied.
`createMeshData()` with no object reports the missing `positions` array; `attributes: null` is rejected, but leaving
`attributes` out is allowed. Attribute arrays may be `Float32Array`, `Uint8Array`, `Uint16Array`, `Uint32Array` or
`Int32Array` with 1 to 16 components. Edge attributes need explicit `edgeVertices` and `cornerEdges`, because derived
edge order is internal.

Conventions used by the other functions:

- Corner `uv` (size 2) and `color` (size 3) are UV channel zero and vertex colour.
- Edge `sharp` (`Uint8Array`) marks hard edges.
- Face `tag:<name>` (`Uint8Array`, 0 or 1) marks a face as carrying a tag. `meshTags`, `facesWithTag` and
  `tagCounts` read them. A face can carry several tags.

Limits: 4,000,000 vertices and 16,000,000 corners per mesh.

## EditMesh

`editMesh(meshData)` builds a mutable half-edge mesh in BMesh's model, stored in typed arrays:

- Each edge has two endpoint slots; the slots around a vertex form its disk cycle.
- Each face corner is a loop with `next`/`prev` around its face and `radialNext`/`radialPrev` around its edge.
- Polygons of any size and non-manifold edges are representable.

Element indices start equal to the MeshData vertex, edge, face and corner indices. Methods:
`createVertex`, `createFace(vertices)` (creates missing edges), `ensureEdge`, `findEdge`, `removeFace`, `removeEdge`,
`removeVertex`, `vertexEdges`, `vertexDegree`, `edgeLoops`, `edgeFaceCount`, `faceLoops`, `faceVertices`,
`faceNeighbors`, `liveIndices(domain)`, and `ensureAttribute(domain, name, type, size)` for attributes that grow with
the mesh. Removed indices are reused. `meshData(edit)` compacts the result; wire edges are dropped and loose vertices
kept.

`validateTopology(edit)` checks every disk, radial and face cycle and throws a `RangeError` that names the first
broken element.

## Conversion and rendering

`meshFromGeometry(geometry, { weld, quads = true, tags = 'axis' })` converts renderer geometry (indexed triangles
with vertices split at seams):

- Vertices within `weld` merge; the default is 1e-6 of the bounds diagonal.
- UVs and colours become corner attributes, so seams survive welding.
- Edges where the input normals were split become `sharp`, so hard edges survive.
- With `quads`, flat triangle pairs that agree on every attribute join into convex quads, best-shaped first.
- With `tags: 'axis'`, faces whose normal is within 45 degrees of an axis get `top`, `bottom`, `right` (+X),
  `left` (-X), `front` (+Z) or `back` (-Z); the four horizontal ones also get `side`.

`extractRender(mesh, { sharpAngle })` returns `{ geometry, renderVertexSource, cornerRenderVertex, triangleFaces }`.
Corner normals are angle-weighted and smoothed across an edge unless it is `sharp`, a boundary, non-manifold,
inconsistently wound, or bends more than `sharpAngle`. Render vertices split at hard edges and at UV or colour
seams. Quads split along the shorter diagonal and larger polygons use ear clipping in their own plane (up to 4096
corners). After a deform-only change, `gatherRenderPositions(mesh, renderVertexSource)` re-gathers positions without
rebuilding the topology.

`faceNormals`, `cornerNormals`, `triangulateMesh`, `joinTriangles`, `tagFacesByAxis`, `weldVertices` and
`rebuildFromCorners` are exported for operators that need one step.

## Lint

`lintMesh(mesh, { geometry = false, topology = true })` returns `{ ok, counts, parts, valence, quadQuality, topologyScore, tags, bounds, problems }`. `topology: false` leaves out `valence`, `quadQuality` and `topologyScore` for callers that read only the problems:

- `valence` counts interior vertices by edge degree: `{ regular, poles3, poles5, poles6Plus }` (boundary vertices on open rims are left out).
- `quadQuality` summarizes quad faces: `{ meanAngleError, maxAngleError, maxAspect, maxWarp }` (angles in degrees from $90^\circ$ and across the quad diagonal).
- `topologyScore` is a normalized score in $[0, 1]$ (`0` when `ok` is `false`) combining quad share, interior regular/pole valence and quad angle/planarity health.

Each problem has `kind`, `severity`, `count`, up to eight sample indices and a suggested `fix`:

| Kind | Severity | Sample indices |
| --- | --- | --- |
| `non-manifold-edge` | error | edges used by three or more faces |
| `inconsistent-winding` | error | edges whose two faces wind the same way; `count` is edges, `sample` lists the faces to flip with `flip_normals`, at most 8, so lint again until clean |
| `inverted-part` | error | closed parts with negative volume |
| `degenerate-face` | error | faces with near-zero area |
| `boundary-edge` | warning | edges with one face (open surfaces) |
| `loose-vertex` | warning | vertices used by no face |
| `non-planar-quad` | warning (`geometry: true`) | quads folded by more than 45 degrees across their diagonal |
| `folded-face` | warning (`geometry: true`) | two neighbouring faces whose normals point opposite ways, so the surface doubles back on itself |
| `skewed-quad` | warning (`geometry: true`) | quads with a corner more than 60 degrees from a right angle (outside radial pole fans) |

`ok` is false when any error is present and ignores warnings. A `mesh_inspect` record with warnings carries `warningCount` and `warningCodes` (unique, sorted, at most 8) right after `ok`, such as `"ok": true, "warningCount": 1, "warningCodes": ["thin-wall"]`, so a reader of the top of the record sees a model that is approved but may not print. A record with none leaves both out. With `geometry: true`, spatial checks (`intersecting-parts`, `self-intersection`, `thin-wall`, `floating-part`, `asymmetric`) and quad distortion warnings are included.

### Fail a check on chosen warnings

`lintMesh(mesh, { geometry: true, failOn: ['thin-wall', 'floating-part'] })` turns those warnings into failures, so a print check can say no. `ok` becomes false and `failedOn` lists the named rules that were found. Without `failOn` nothing changes and the result has no `failedOn`. Names are any warning in the table above, an unknown name or a list longer than the warning count throws with the list of valid names, and a spatial rule needs `geometry: true`. `mesh_inspect` does not take it; its `print` block already reports `ok` and `fails` for printing.

| Rule | Default | With `failOn` |
| --- | --- | --- |
| `thin-wall` | warning, `ok` stays true | `ok` false, listed in `failedOn` |
| `self-intersection` | warning, `ok` stays true | `ok` false, listed in `failedOn` |
| `floating-part` | warning, `ok` stays true | `ok` false, listed in `failedOn` |

## Selection and edits

`selectFaces(mesh, rule)` turns a JSON rule into a face mask. `applyMeshEdits(mesh, edits)` runs an edit log and
returns `{ mesh, results }`. Both are what recipe `mesh` geometries and the `mesh_edit` tool use.

Selection rules:

| Rule | Selects |
| --- | --- |
| `{ "all": true }` | every face |
| `{ "tag": "top" }` | faces carrying a tag |
| `{ "normal": [0, 1, 0], "maxAngle": 10 }` | faces facing within `maxAngle` degrees (default 10) of a direction |
| `{ "inside": { "min": [x, y, z], "max": [x, y, z] } }` | faces whose centroid lies in a box |
| `{ "faces": [0, 4] }` | explicit face indices |
| `{ "and": [...] }`, `{ "or": [...] }`, `{ "not": rule }` | combinations |
| `{ "grow": rule, "steps": 1 }` | the selection plus faces sharing an edge, repeated |
| `{ "boundary": rule }` | selected faces that touch an unselected face or an open edge |
| `{ "sharp_edges": { "angle": 30, "includeMarked": true } }` | faces bordering a dihedral edge sharper than `angle` degrees (default 30) or a `sharp` edge attribute |
| `{ "similar": { "from": rule, "by": "normal", "threshold": 10 } }` | faces matching the `from` selection by `normal` (degrees, default 10), `area` (relative tolerance, default 0.1), `sides` (vertex count), or `tag` |
| `{ "field": expression }` | faces where a [field expression](#field-expressions) is not 0 |
| `{ "problem": "non-manifold-edge" }` | every face of a problem `mesh_inspect` reports ([select by problem](#select-by-problem)) |
| `{ "linked": rule }` | every face of each connected part that holds a selected face ([select by topology and pattern](#select-by-topology-and-pattern)) |
| `{ "shrink": rule, "steps": 1 }` | the selection minus faces touching an unselected face or an open edge, repeated (1 to 64) |
| `{ "mirror": rule, "axis": "x", "at": 0, "tolerance": 0.0001 }` | the faces whose centres mirror the selected faces' centres across the plane `axis = at` |
| `{ "linked": rule, "delimit": "seam" }` | the faces joined to a selected face through shared edges, stopping at `seam`, `sharp`, `material`, `uv` or `angle` borders ([up to a border](#select-the-side-and-linked-up-to-a-border)) |
| `{ "side": rule, "axis": "x", "mode": "greater" }` | the faces past (`greater`), before (`less`) or level with (`aligned`) the one active face along an axis |
| `{ "checker": rule, "every": 2, "offset": 0 }` | every Nth selected face in index order |
| `{ "random": rule, "ratio": 0.25, "seed": 1 }` | each selected face kept with probability `ratio`, decided by the seed |
| `{ "slot": 1 }` | faces assigned to material slot 1, the position in the geometry `slots` list ([select by slot and face set](#select-by-slot-and-face-set)) |
| `{ "faceSet": 3 }` | faces of sculpt face set 3 |

### Select by problem

`{ "problem": code }` picks every element of what `mesh_inspect` reports, not the 8 samples it lists, so one edit can act on all of them. It works in a face rule (`select`), an edge rule (`edges`) and a vertex rule (`verts`), and a code the mesh does not have selects nothing. The elements always come out in index order.

A problem is found on one kind of element, and the other kinds follow from it: the faces on a found edge, the edges and vertices of a found face, the two ends of a found edge. `non-manifold-edge`, `boundary-edge`, `inconsistent-winding` and `folded-face` are found on edges; `degenerate-face`, `non-planar-quad` and `skewed-quad` on faces; `inverted-part` on a part, which selects all its faces; `loose-vertex` on vertices and selects only vertices. For `inconsistent-winding` the faces are the ones to flip. The spatial checks `intersecting-parts`, `self-intersection`, `thin-wall`, `floating-part` and `asymmetric` keep only a bounded sample, so they cannot be selected, and asking for one says so. An unknown code fails with the list of codes.

```json
{ "op": "delete", "select": { "problem": "degenerate-face" } }
```

### Select by topology and pattern

Agents pick faces and edges by how they connect or where they sit in the order, so no index list is needed. Every rule wraps another rule, is deterministic (same mesh and rule, same result), and an inner rule that selects nothing gives an empty selection.

Face rules (`select`):

- `linked` joins faces through shared vertices, so two cubes that touch only at a corner count as one part.
- `shrink` is the opposite of `grow`: a face stays only when every face sharing an edge with it is selected and none of its edges is open. Growing an interior region by n and shrinking by n returns it.
- `mirror` picks, for each selected face, the face whose centre is its reflection across the plane `axis = at` (axis `x`, `y` or `z`, `at` default 0), within `tolerance` (default 0.0001, range 0.000001 to 1). A selected face with no partner is not selected; `selectFaces(mesh, rule, report)` fills `report.mirrorUnmatched` with how many there were. A face centred on the plane is its own partner.

Edge rules (`edges`), seeded by any edge rule such as `{ "edges": [[11, 12]] }`:

- `loop` walks from each seed edge through vertices with four edges to the edge straight across, in both directions. It stops at a pole, a boundary, a triangle or a larger polygon, and closes when it returns to the start.
- `ring` walks across the quads on both sides of each seed edge to the opposite edge, and stops at a boundary, a triangle or a larger polygon. A ring seed may lie on at most 256 different rings.

Either kind of rule can be thinned with `checker` (`every` 1 to 1000000, `offset` 0 to `every` minus 1; counts the selected elements in index order) or `random` (`ratio` 0 to 1, whole-number `seed`). Bad values are refused with the rule name, the value and the allowed range. Loops and rings are edge rules only; there is no face loop rule. Edge rules nest at most 16 deep, like face rules.

The rules load with the mesh module: edits through `scene_apply` and the `mesh` entry have them. A bundle that imports `selectFaces` or `selectEdges` from the source files directly adds one line, `import './mesh-select-rules.js'`, to use them; without it the rule throws an error that says so.

### Select the side and linked up to a border

Two face rules answer "everything on that side of this face" and "this part, up to its border".

- `side` takes the one face its inner rule selects as the active face, for example `{ "side": { "faces": [4] }, "axis": "x", "mode": "greater" }`. `axis` is `x`, `y` or `z` (default `x`) in the mesh's local space. `mode` `greater` picks the faces whose centre lies past the active centre by more than `threshold`, `less` the faces before it, `aligned` the faces within `threshold` of it, the active face included. `threshold` runs from 0 to 1000000, default 0.0001. An inner rule that selects no face or several is refused with the count, and so is a bad axis, mode or threshold, naming the valid values. On a unit cube, face 4 on the x = 0 side with `greater` gives faces 0, 1, 2, 3 and 5.
- `linked` with `delimit` grows the selection across shared edges and stops at a border: `seam` and `sharp` (edges carrying those marks), `material` (the slot changes), `uv` (the UV coordinates of the shared edge differ, an island border) or `angle` (the faces bend apart by more than `angle` degrees, default 30, only with `delimit: "angle"`). `delimit` takes one name or a list of at most five. Two faces that meet only at a corner are not linked here, unlike plain `linked`. A mesh with no seam or sharp marks, or no UVs, is refused for that border with what to do; a mesh with no material slots counts as one slot. With a seam on the four edges around a cube's top face, linked from a side face up to `seam` gives the five other faces, and the top face on its own gives itself.

### Edge and vertex rules, and the lasso

Edges and vertices take the same rules faces do, so "the edges past this one", "this part of the mesh" or "everything inside my selection" need no index list. An edge rule goes in `edges`, a vertex rule in `verts`; each wraps another rule of its own kind.

- `side` works like the face rule. The inner rule must select exactly one element, the active one. An edge is placed at its midpoint, a vertex at its position. `axis`, `mode` and `threshold` mean what they mean for faces. On a 4 by 4 grid of vertices, `{ "side": { "vertices": [5] }, "axis": "x" }` gives the two columns to the right of vertex 5.
- `linked` joins elements through shared vertices, so two parts that touch at no vertex stay apart. With `delimit` (`seam`, `sharp`, `material`, `uv`, `angle`, and `angle` degrees) the mesh is first cut into the same face parts the face rule uses. An edge or vertex belongs to every part that has a face touching it, so an element on a border belongs to both sides, and a seed on a border pulls in both. The seed itself is always kept.
- `grow` adds the edges that share a vertex (edge rule) or the vertices one edge away (vertex rule), `steps` 1 to 64. `shrink` is the opposite: an edge stays only when no edge at either end is unselected, a vertex stays only when all its neighbours are selected. Growing an interior region and shrinking by the same steps returns it.
- `mirror` picks the element whose midpoint or position is the reflection across `axis = at`, within `tolerance`, like the face rule. An element with no partner is not selected.
- Vertex rules take `checker` and `random` like edge rules do (`every`, `offset`, `ratio`, `seed`).
- Vertex rules also take `loop` and `ring`: the vertices of the edge loop or edge ring through a seed edge. The seed is the inner rule, which must select two vertices that share an edge, such as `{ "loop": { "vertices": [11, 12] } }` on a 4 by 4 grid of quads (the vertices 10 to 14 of that row). Every edge with both ends selected is a seed, so a rule that selects two vertices with no edge between them is refused. The walk is the one the edge rules use, so a loop stops at a pole, a triangle and a border vertex, and a ring crosses quads and stops at triangles and borders. `scene_capabilities` does not list these two vertex rules yet; the MCP tool schemas are unchanged.

`lasso` is one rule for faces, edges and vertices. It looks at the mesh from a camera and keeps the elements whose centre (face centroid, edge midpoint or vertex) lands inside a screen polygon:

```js
import { editMesh } from 'crucible/addons/mesh';

const viewProjection = [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 1, 0, -1, -1, 0, 1]; // column by column, from mesh space to clip space
const polygon = [[-1.1, -1.1], [0.2, -1.1], [-1.1, 0.2]]; // 3 to 256 points, screen space from -1 to 1, y up

const edit = { op: 'translate', verts: { lasso: polygon, matrix: viewProjection }, offset: [0, 0, 1] };
```

- `matrix` is the 16 numbers of the matrix that takes mesh space to clip space (the model, view and projection multiplied), column by column. A point behind the camera (clip `w` of 0 or less) is never inside.
- `frontFacing` (default false) keeps only elements of faces that wind counter-clockwise on screen. An edge or vertex counts when any face that uses it does, and a loose edge or vertex always counts. It is a winding test: a face hidden behind another face still counts.
- A bad polygon, matrix or field is refused with the value and what to pass.

Every rule is deterministic, bounded and leaves the mesh and the rule untouched. These rules pass through `mesh_edit` and `scene_apply` today because `select`, `edges` and `verts` are open records, but `scene_capabilities` does not list them yet.

### Select by slot and face set

`slot` and `faceSet` pick faces by what they were given earlier, so an edit can act on "the blade faces" or "the region I painted" with no index list. They sit inside `and`, `or` and `not` like any face rule.

- `slot` takes the whole number position of a slot in the geometry `slots` list (0 to 15). A mesh with no slots has every face in slot 0. A slot that no face uses is refused with the slots in use and their face counts. A material ID is refused too: a mesh edit sees slot positions, so pass the position of the ID in `slots`.
- `faceSet` takes a face set ID written by a sculpt `faceSet` stroke. An ID with no faces is refused with the IDs present (at most 16 listed, then a count).

`similar` also works on edges and vertices, seeded by any rule of the same kind through `from` (an empty seed selects nothing):

- Edges, `by` `length` (relative tolerance, default 0.1), `angle` (degrees between the two faces, default 10; boundary edges have no angle and never match), `sharp` (same marked or unmarked state as a seed, no threshold) or `crease` (absolute tolerance, default 0.01). `sharp` and `crease` need those marks on the mesh and say so when they are missing. On a 2 by 1 by 1 box, one long edge as the seed selects the 4 long edges.
- Vertices, `by` `valence` (same number of edges as a seed, no threshold) or `normal` (degrees between vertex normals, default 10; at most 256 seed vertices). A pole is found by seeding one vertex and matching its valence.

Bad values are refused with the rule name, the value and what to pass. The rules load with the mesh module, like the topology and pattern rules above.

Edits (names follow Blender's `bmesh.ops` where they match):

| Op | Fields | Creates tags |
| --- | --- | --- |
| `extrude_face_region` | `select`, `offset`, optional `direction` or `alongNormals`, `name` | `<name>.cap`, `<name>.side` |
| `extrude_individual` | same | same, per face |
| `inset_region` | `select`, `thickness`, optional `depth`, `boundary`, `relative`, `outset`, `edgeRail`, `even` (see [Inset, triangulate and tris to quads options](#inset-triangulate-and-tris-to-quads-options)), `name` | `<name>.cap`, `<name>.rim`. A thickness past the face limit (where the inner faces would collapse, flip or shrink below 0.001% of their area, folding the rim) is clamped to the largest one that holds, 3 significant digits; the result reports `thickness` and `clamped`. If no thickness holds, the edit throws and names the limit |
| `inset_individual` | same | same, per face |
| `delete` | `select` (required) | |
| `flip_normals` | `select` | |
| `translate` | one of `select`, `verts` or `edges` (below), `offset` [x, y, z], optional `falloff` `{ radius, curve, connected }` | |
| `transform_selection` | one of `select`, `verts` or `edges`, optional `pivot` [x, y, z] (default: mean of the selected vertices), `rotation` `{ axis, angle }` (angle in radians), `scale` (above 0, up to 1000; one number or [x, y, z]), the same `falloff` as `translate` | Needs `rotation` or `scale`. Scales, then rotates about the pivot. With `falloff`, a vertex follows by its curve weight: it turns by weight times the angle and scales by 1 + weight times (scale - 1). |
| `merge_by_distance` | `distance` (default 1e-4) | |
| `tag` | `select`, `name` (required) | `<name>` |
| `material_slot` | `select` (required), `slot` (0 to 15) | |
| `boolean` | `operation` (`union`, `difference`, `intersect`), `cutter`, optional `translation`, `rotation` (XYZW), `scale`, `name` | `<name>.cut` |

- `select` defaults to every face, except for `delete`, `tag` and `material_slot`.
- `translate` and `transform_selection` move vertices as well as faces. Give exactly one of `select` (the vertices of the
  faces), `verts` (a vertex rule: `{ "vertices": [0, 5] }`, `{ "all": true }`, `{ "valence": 4 }` or `{ "inside": { min, max } }`)
  or `edges` (an edge rule; both ends of each selected edge move). A vertex that belongs to several selected edges moves
  once, in the mesh's local space, and `falloff` works the same way as for faces. `{ "op": "translate", "verts": { "vertices": [3] },
  "offset": [0, 0.2, 0] }` lifts one corner; `{ "op": "translate", "edges": { "edges": [[3, 7]] }, "offset": [0, 0.2, 0] }`
  lifts one edge. The result reports `selectedVertices` instead of `selected`.
- Vertex indices, in `verts` and in edge pairs, are those of the base mesh just before that edit: after the earlier edits in
  the list, before the modifier stack. An earlier edit that adds or removes vertices (`subdivide`, `merge_by_distance`,
  `dissolve_*`, `delete`) changes the count and can renumber them, and a wrong but valid index moves another corner. After a
  `subdivide` of a box, 0 to 7 are still the corners and 8 and up are new midpoints, so `{ "vertices": [9] }` names a
  midpoint there and does not exist on the plain box. An index past the end throws and names the count: `Vertex 99 does
  not exist: this mesh has 8 vertices (0 to 7) at this edit.` Every edit result reports `after.vertices`. A vertex or a pair
  named twice (or a pair in both orders) counts once.
- An edge rule also takes `{ "edges": [[a, b], ...] }`: an edge named by the two vertices it joins, in either order, boundary
  edges too. It stands alone: another key beside it throws, so pass one form. Pairs are used rather than
  edge numbers because edge numbers change when an edit adds or removes faces, and a pair is what a person picking two
  corners, or an agent reading positions, already has. A pair that is not an edge throws and says so. Every op that takes an
  edge rule accepts it: `bevel`, `loop_cut`, `dissolve_edges`, `dissolve_limited`, `subdivide_edges`, `extrude_edges`,
  `split_edges`, `bridge_edge_loops`, `grid_fill`, `subdivide` `crease`, `uv_unwrap` `seams` and the two moves.
- A vertex or edge selection lists at most 4096 indices or pairs; use `inside`, `angle` or a tag for more.
- `name` defaults to `<op>-<index>`, for example `extrude-1`.
- With `alongNormals: true`, each vertex of the region moves along its own normal instead, so a ring of faces around
  a cylinder grows outward as one joined hoop (Blender's Extrude Faces Along Normals).
- Extrusions move each group of edge-connected faces along that group's own average normal. Faces in one group
  that face opposite ways (the four sides of a box) cancel out; use the `_individual` op or pass `direction`.
- Caps keep their earlier tags; side and rim faces start without tags.
- Falloff curves follow Blender's proportional editing: `smooth`, `sphere`, `root`, `sharp`, `linear`,
  `constant`, `inverseSquare`. With `connected`, distance is measured along edges.
- An edit that selects no faces, names an unknown tag, or grows the mesh past its limits throws an error naming
  the edit index and op. A log holds at most 64 edits.

Each result records `selected`, the `tags` created with their face counts, op-specific counts (`deletedFaces`,
`movedVertices`, `removedVertices`) and the mesh size `after` the edit.

### Booleans

Booleans run on [Manifold](https://github.com/elalish/manifold) (Apache-2.0), the library behind Blender 4.5's
Manifold solver, compiled to WebAssembly. In a recipe, `cutter` is a primitive or profile record like `base`
(`{ "type": "cylinder", "segments": 32 }`), placed by `scale`, then `rotation`, then `translation` in the mesh's local
space. Faces from the mesh keep their tags; faces the cutter contributes (the walls of a hole, the surface of a
union) get `<name>.cut`. Flat faces come back as polygons; faces with holes come back as triangles, joined into quads
where flat pairs allow.

A `cutter` can also be `{ "geometry": "<id>" }`, naming another geometry in the recipe's `geometries`: a `mesh` with its
own edits and stack, or any primitive record. Meshes then form a directed acyclic graph of cuts, and editing the
cutter rebuilds only the meshes that name it (its record joins their cache key). Put `translation`, `rotation` and
`scale` on the boolean edit; the reference takes no other field. The cutter geometry needs no node; it can stay unseen.
Limits: a chain of at most 4 cutter geometries, and at most 250,000 estimated vertices across the cutters a mesh names.
A self-reference, a cycle (`a -> b -> a`) or an unknown ID fails when the recipe is checked, with the chain and the IDs
that exist. Imported-part edits take inline records only. The same recipe always gives the same bytes.

Both inputs must be closed, consistently wound and outward facing. A boolean on an open or inside-out mesh fails with the lint counts and a fix (`fill_holes`, `flip_normals`).
A difference that leaves a hollow inside the mesh is valid; `lintMesh` reports it under `parts.cavities` instead of as
an inverted part.

Outside recipes, call `await loadMeshBooleans()` once, then `meshBoolean(mesh, cutter, operation, { cutTag })` or
`applyMeshEdits(mesh, edits, { resolveCutter })`. The library loads `manifold-3d` as an optional peer dependency,
like Rapier for physics: install `manifold-3d@4.0.0` next to `@codepawlhq/crucible` to use booleans, in the library and
in the MCP server alike. The MCP runtime serves Manifold's module and binary to its preview page from that
installation, on the page's own origin; the page policy adds only WebAssembly compilation (`'wasm-unsafe-eval'`).
Without the peer, a boolean edit fails with the install command and everything else keeps working. Keeping
Manifold out of the package holds the npm archive under its 1 MiB budget.

If the solver rejects the mesh or cutter with `Not manifold`, check the named input with `mesh_inspect`.
For a closed box, check that the MCP build matches the installed version of Manifold.
Manifold 4 returns a new welded mesh from `merge()`. Older builds that ignore this result send disconnected faces to the solver.
After updating the dependency in a source checkout, run `npm run build:lib` and restart the MCP server.

Measured on this machine (Node 24, one thread): engine load 26–45 ms; cube minus a 32-sided cylinder 25–30 ms;
a 32,768-face sphere minus a box about 0.6 s including conversion and lint.

### Mirror, array, solidify and boolean

These four (and `bevel`, below) work as edits and as stack nodes:

| Op | Fields | Creates tags |
| --- | --- | --- |
| `mirror` | `axis` (`x` default, `y`, `z`) or `axes` (one to three different axes), `bisect`, `flip`, `merge` (default 0.001), `center`, `translation`, `rotation`, `clipping`, `mirrorU`, `mirrorV`, `mirrorGroups`, `name` | `<name>.mirrored` |
| `array` | `count` (1 to 256, default 2), `offset` [x, y, z], `relativeOffset` [x, y, z] in bounding-box sizes (default [1, 0, 0] unless `offset` is given), `merge`, `name`, and the layouts below | `<name>.last` |
| `solidify` | `thickness`, `offset` (-1 inward by default, 1 outward, 0 centred), `evenThickness` (default true), `group`, `groupFactor`, `clamp`, `rim`, `rimOnly`, `materialOffset`, `rimMaterialOffset`, `name` | `<name>.inner`, `<name>.rim` |

- `mirror` reflects across the plane through the local origin. Vertices within `merge` of the plane are shared by
  both halves and faces lying in the plane are removed, so mirroring a closed half that touches the plane gives one
  closed solid. Mirrored faces swap their axis tags (`left` and `right` for x, `top` and `bottom` for y, `front` and
  `back` for z), so tags keep matching where the faces are.
- `mirror` with `axes` such as `["x", "z"]` mirrors over each plane in turn, so one, two or three axes give 2, 4 or 8 copies. Every copy keeps its faces pointing outward and the seams between copies are welded by `merge`. Pass `axis` or `axes`, not both.
- `mirror` with `bisect: true` cuts away the far side of each plane first (the negative side, or the positive side with `flip: true`), so a mesh that crosses a plane does not overlap its own mirror image. It fails when nothing is left on the kept side. `flip` needs `bisect` or `clipping`.
- `mirror` takes the plane from `center` ([x, y, z], a point on the plane: `center: [2, 0, 0]` mirrors a vertex at x = 1 to x = 3), or from a frame: `translation` and `rotation` (an XYZW quaternion) put the plane's origin and axes where another object sits, so the mesh mirrors about that object's frame. Give `center` or `translation`, not both. The numbers are copied in and do not follow another node; to follow one, use `planeNode` below. Without them the plane passes through the origin as before.
- `clipping: true` holds the vertices on the far side of the plane onto it before mirroring: the positive side is the source, so a vertex at x = -0.3 moves to x = 0 and the mesh does not overlap its own image (`flip: true` makes the negative side the source). Edits made later in the stack that move those vertices across the plane are not clamped. It cannot be combined with `bisect`, and it fails when the whole mesh lies on the far side.
- `mirrorU` and `mirrorV` turn u or v into 1 - u or 1 - v on the mirrored half only, the half that carries the `<name>.mirrored` tag, so the two halves do not share one texture patch. They need a `uv` corner attribute (from `uv_unwrap` or `uv_project`) and do nothing without one.
- `mirrorGroups: true` keeps the vertex groups on the mirrored half, which a plain mirror drops. For the x plane a group named with a side suffix (`.L` and `.R`, `.l` and `.r`, `_L` and `_R`, `_l` and `_r`) gives its weights to the opposite name on the mirrored half, so `arm.L` weights appear under `arm.R` there and `arm.L` is 0 there; a missing partner group is made. Other groups, and groups on the y and z planes, copy as they are. It cannot be combined with `bisect`. It carries every other point attribute to the mirrored half unchanged too, so a vector stored per point is copied, not reflected.
- `mirrorU` and `mirrorV` flip the corner attribute named `uv` only; a second UV set stays as it is. With several `axes` each pass flips again, so the copy mirrored twice ends with its original U or V.
- `planeNode` takes the plane from another node of the scene, so the mirror follows it when it moves: the plane passes through that node's world origin, perpendicular to the node's own `axis` (or to each of `axes`), the way a mirror object works. `{ "op": "mirror", "planeNode": "plane" }` in a mesh's `stack` or `edits`, with an empty node `plane` at x = 2, mirrors a box standing at x = 1 to 2 into x = 2 to 3, and moving `plane` to x = 4 rebuilds the mesh with the copy at x = 6 to 7. The plane is read from the placement of the node and of its parents in the recipe, not from motion at a time. The placement of the mesh's own node counts too, so the plane lands where it stands in the world even when that node is moved, turned or scaled. With an uneven scale on the mesh node the copy is the true reflection in the world, which is a slanted reflection in the mesh's own space. `merge` is read in the mesh's own units. `planeNode` cannot be combined with `center`, `translation` or `rotation`, and it must name a node that exists other than the one that draws the mesh. The geometry must be drawn by exactly one node, once: a mesh is built once, so a geometry drawn by two nodes, by a node with `instances`, or by no node is refused; give each node its own geometry (a copy of the mesh) or pass the plane with `center`, `translation` and `rotation`. A geometry with a `planeNode` mirror is also refused when another geometry uses it (a `join`, a `boolean` cutter or any other edit that names it by `geometry`, a fragment or dented `source`) or a node scatters instances on it, since it is built once for the node that draws it; put the mirror with `planeNode` on the geometry the node draws, after the join or cut. An agent can pass `planeNode` in a recipe (`edits` and `stack` are open lists); `mesh_edit` has no scene to look the node up in and says so, and `scene_capabilities` does not list the field yet, so read this page.
- The library function takes the matrices directly: `mirrorMeshAboutNode(mesh, { meshWorld, referenceWorld, axis, ...mirrorOptions })` returns the mirrored mesh, and `nodeMirrorPlanes({ meshWorld, referenceWorld, axes })` returns each plane as `{ axis, point, normal, direction }` in the mesh's own space (`point` is the origin of the reference, `normal` the unit normal, and `direction` the way a vertex moves when reflected, which differs from `normal` only when the mesh node is scaled unevenly). Both matrices are 16 numbers, column-major. A reference whose scale along the chosen axis is 0, a flattened mesh matrix and anything that is not 16 finite numbers are refused with what to pass. It reads the matrices once, so call it again when the reference moves; a recipe does that on every build.

```js
import { loadMirrorAboutNode } from 'crucible/addons/mesh';

const { mirrorMeshAboutNode } = await loadMirrorAboutNode();
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const referenceAtX2 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1];
const whole = mirrorMeshAboutNode(halfBody, { meshWorld: identity, referenceWorld: referenceAtX2 });
```

- The new fields leave a mirror without them byte for byte as it was. An agent can pass them in a `scene_create` recipe (`edits` and `stack` are open lists), `mesh_edit` and `mesh_stack` (checked in the in-memory MCP probe of this change); `scene_capabilities` does not list them yet, so read this page. Every value is checked where it enters: `center` and `translation` are three finite numbers within 1,000,000, `rotation` is four finite numbers that are not all 0, the flags are `true` or `false`, and each error names the field and what to pass.
- `array` with `merge` welds touching copies and removes the faces between them, giving one solid.
- `array` with `shape: "circle"` turns the copies about an axis through a centre, so each copy also faces along the circle. Fields: `axis` (`x`, `y` default or `z`), `center` [x, y, z] (default the origin) and `angle`, the total turn in degrees from -360 to 360 (default 360). A full turn spreads `count` copies evenly and does not repeat the first; a smaller angle puts the first copy at 0 and the last at `angle`. About +y, the first turn carries +x toward -z. `offset` and `relativeOffset` are refused with this shape.
- `array` with `shape: "curve"` puts `count` copies (2 to 256) at equal arc lengths along `curve`, a list of 2 to 64 points. The copy's local origin lands on the point and its +x follows the direction of the segment it sits on, turned by the shortest rotation, so on a vertical path the copy rolls about its length. A closed polyline (first point equals last) puts the last copy on the first. `offset` and `relativeOffset` are refused with this shape.
- `array` with `fitLength` (a length above 0, the default line shape only) replaces `count`: copies sit at 0, 1, 2 steps and so on while the distance stays within `fitLength`, so a 1 m step and `fitLength: 2.5` give 3 copies. It is an error to pass `count` as well, a step of 0, or a length that needs more than 256 copies. The vertex budget counts the fitted copies before any are built.
- `array` with `randomize` ({ `seed` whole number 0 to 4294967295, `translation` [x, y, z] up to that distance either way, `rotation` [x, y, z] degrees either way, `scale` 0 to 0.99, each copy grows or shrinks by up to that fraction }) jitters every copy, the first included, about the middle of the mesh's box before the layout places it. The same seed gives the same bytes. Without these options the array is byte for byte what it was before.
- `array` with `shape: "transform"` and `transform` makes copy k the mesh moved by one step applied k times, so a step that moves and turns builds a spiral and a step with `scale` 2 doubles each copy. A step keeps its handedness: a negative scale is refused, so add a `mirror` after the array to mirror it. A cap on a mesh with material slots is refused, because the join cannot combine slots. `transform` is a record `{ translation: [x, y, z], rotation, scale }` (all optional) or sixteen numbers, a column-major 4x4 matrix. `rotation` is three XYZ Euler radians (the matrix is Rx * Ry * Rz) or an XYZW quaternion of four numbers; `scale` is one number or three, each at least 0.001 either way. A step of `{ translation: [1, 0, 0], rotation: [0, 0, 1.5708] }` puts the corner at (1, 0, 0) of copy 2 at (0, 1, 0). The step is about the mesh origin, so move the mesh first to turn about another point. A result that grows past 1e9 is refused. `offset` and `relativeOffset` may be added to a transform array: copy k is the step applied k times, then moved by k times (`offset` plus `relativeOffset` times the box size), in that order, so a quarter turn with `offset: [0, 0, 2]` climbs a spiral. With neither, the result is unchanged. A transform array's `relativeOffset` has no default of its own: leave it out and only `offset` counts. There is no field that names another object to take the step from, because the modifier layer resolves geometry and not node transforms; copy its numbers into `transform`.
- `array` with `startCap` and `endCap` adds a mesh one step before the first copy and one step after the last, so it meets the array (the step is the same one the copies use, offsets included). On `circle` the caps sit one angle step before the first copy and after the last, about the same axis and centre. On `curve` they sit one arc step past each end of the path along the end direction, turned like the end copy. A full-turn circle and a closed curve (first point equals last) have no ends, so caps are refused there with the fix in the message. A cap is a recipe geometry such as `{ "geometry": "end-post" }` or a primitive record such as `{ "type": "box" }`; in the library it is a mesh. A cap is not jittered by `randomize`. With `merge`, caps weld to the array like any other copy.

In the library, `loadArrayShapes()` gives `arrayMeshShaped(mesh, options)`, the array with every layout above. A spiral staircase of 12 steps, each a mesh that turns 30 degrees and rises 0.2 (`scene_capabilities` does not list the offset on a transform step or the new caps yet):

```js
import { loadArrayShapes } from 'crucible/addons/mesh';

const { arrayMeshShaped } = await loadArrayShapes();
const stair = arrayMeshShaped(step, { shape: 'transform', transform: { rotation: [0, 0, Math.PI / 6] }, offset: [0, 0, 0.2], count: 12 });
```

A chain of 5 links with a post at each end, welded into one solid:

```js
const chain = arrayMeshShaped(link, { count: 5, merge: 0.001, startCap: post, endCap: post });
```
- Through MCP these fields (shape, fitLength, transform, caps and randomize) reach `scene_create` today (checked through the MCP client), because a mesh edit or stack node is an open record there, and every value is checked and bounded at that boundary. `scene_capabilities` does not list them yet, so an agent only finds them here.
- `solidify` adds an inner shell and rim quads along open edges. An open surface becomes a closed wall; a closed
  surface becomes a hollow shell (reported as a cavity).
- `solidify` with `group` (a vertex group of the mesh) scales the thickness per vertex: weight 1 gives the full `thickness`, weight 0 gives `groupFactor` times it (0 to 1, default 0, so a vertex with weight 0 stays flat). Weights between blend linearly. Write the group with a `vertex_group` edit before the stack, since a stack node that rebuilds the mesh drops groups.
- `solidify` with `clamp` (0 to 100, default 0 for off) caps the wall at each vertex to `clamp` times its shortest edge, so thin parts do not poke through the other side. `clamp: 0.5` on a vertex whose shortest edge is 0.1 gives a wall of at most 0.05 there. A wall already thinner than the cap is left alone.
- `solidify` with `rim: false` leaves the open borders without the side quads, and `rimOnly: true` keeps only those quads (it needs an open border and cannot go with `rim: false`). Default `rim: true` as before.
- `solidify` with `materialOffset` and `rimMaterialOffset` (whole numbers, 0 to 15, default 0) add to the [material slot](#material-slots) of the new inner faces and of the rim faces; the outer faces keep theirs. On a mesh without `slots` they do nothing, and a result past slot 15 is refused. With `rimOnly`, `rimMaterialOffset` applies.
- These options work on the `solidify` edit and stack node in a recipe, so an agent can pass them through MCP, and in the library. `scene_capabilities` does not list them yet. The complex mode below is library only: the `solidify` edit and stack node run the simple mode, and `solidifyMesh` ignores a `mode` field.

#### Solidify in complex mode

A T-shaped sheet, three faces on one edge, comes out as one closed solid with nothing inside, and a sharp corner keeps the wall as thick as you asked. Simple mode does neither: it moves each vertex along its averaged normal, so a vertex between a thin face and a wide one gets a wall that is too thick on one side and too thin on the other, and an edge shared by three faces stays an edge of three faces.

```js
import { loadSolidifyComplex } from 'crucible/addons/mesh';

const { solidifyMeshComplex } = await loadSolidifyComplex();
const { mesh: wall, report } = solidifyMeshComplex(sheet, { thickness: 0.05, offset: 0, thicknessMode: 'constraints' });
console.log(report.nonManifoldEdges, report.clampedVertices, report.degenerateFaces);
```

It returns `{ mesh, report }`. The options are `thickness` (above 0), `offset` (-1 inward, the default, 0 centred, 1 outward), `thicknessMode`, `maxReach`, `group` with `groupFactor`, `rim` (`true`, the default, or `false`; anything else is refused), `materialOffset`, `rimMaterialOffset`, `name`, and the size caps `maxVertices` and `maxFaces` (both 250000, as for a recipe; the faces that close a wall end count too). Inner faces get `<name>.inner`, rim faces and the faces that close the end of a shared edge get `<name>.rim`; material slots, uvs and tags follow the faces as in simple mode.

- `thicknessMode: "constraints"` (default) places each shell vertex where the offset planes of its faces meet. One, two or three distinct planes are solved directly (faces with the same normal count once), more by least squares. Every wall keeps the thickness you asked for, also on a lopsided corner. A cube corner moves exactly `thickness` along each axis.
- `"even"` moves along the vertex normal and stretches by the angle between the faces, so a fold between two equal faces keeps its wall. It is cheaper than `constraints` and wrong on a lopsided corner. `"fixed"` moves by `thickness` along the vertex normal, so walls get thinner at a corner (0.71 of the thickness at a right angle). Use it when you want the shell to follow the vertex normal exactly.
- `maxReach` (1 to 100, default 3) cuts the offset of a vertex to that many times the wall distance, so a very sharp corner does not shoot away. Three is where a fold of about 39 degrees between two faces starts to be cut; a fold of 30 degrees gets a wall of 0.77 of the thickness. The report counts the cut vertices as `clampedVertices`. Raise it to keep thin folds exact, at the price of long spikes.
- An edge shared by more than two faces: the faces are sorted by angle around the edge and each face meets the next one in a wall of its own, so the result is the outline of the union of the face slabs. The end of such an edge is closed by one extra face (`capFaces`). A wall may end at a vertex inside the surface, not only on its border: that end gets its own faces and closes. Faces wound against each other are fine, but with `offset` -1 each slab grows to the side its own normal points away from, so two faces that stand on one edge with opposite winding grow to different sides; `offset: 0` grows every slab equally to both sides. Neither choice fixes a wrong winding, so recalculate the normals first when you want the thickness on a known side.
- Faces on top of each other, whatever their winding, are refused before anything is built: two faces on the same points, or within a millionth of the mesh size of each other, have no volume between them. The error names both faces; delete one of them, or weld the mesh and remove doubles. The faces match when every corner of each has a corner of the other within that distance, whatever corner they start at, and the check takes time linear in the corners and faces (a 60000 sided pair or 20000 concentric squares take well under a second). A mesh whose two shells alone are over `maxFaces` is refused before this check runs.
- Thickness larger than the space a fold or a channel leaves makes the shell overlap itself. Complex solidify does not resolve intersections. It casts a ray from each source vertex along its offset and, when that ray meets another face of the source mesh before the offset ends, it adds `thicknessExceedsGap: true`, `overlappingVertices` (how many shell vertices) and `smallestGap` (the shortest distance to the face in the way) to the report. These three fields are absent when nothing is hit. Only shell vertices that move are tested. Above 150000 of them only every nth one is tested and `overlapSampled: true` says so, also when nothing is hit. A 0.2 wide channel solidified 0.5 thick reports `smallestGap` 0.2; lower `thickness` or use a wider channel.
- With `groupFactor` 0, any face whose corners all have weight 0 (not only a group that is 0 everywhere) leaves no wall there: its two shells land on each other and the call is refused, with `rim` true or false, on an open face or a closed solid. Raise `groupFactor` or give those corners a weight above 0. An edge or a corner where the weight reaches 0 is fine; the wall tapers to nothing there.
- `report` also counts `degenerateFaces` (no area; they are copied but take no part in the solve), `boundaryEdges` (these get a rim) and `unclosedRimEdges` (rim edges that could not be closed; 0 for the inputs above).
- It refuses a thickness of 0 or below, a value that is not finite, a mesh with non-finite positions, an unknown option name (the error lists the valid ones), an unknown `thicknessMode`, faces on top of each other and a result over the size caps, each with the value and what to pass. A wall end it cannot close is refused with the edge and the vertex named; none of the inputs tried (walls on a flat grid, a fan of triangles) needs it. Shell vertices of one source vertex that land on the same point (two walls that meet at one vertex) are merged. After building, the solid is checked: every edge must have exactly two faces in opposite directions and no face may repeat a vertex or have no area. A solid that fails is never returned: the error names the first source edge or vertex and says to set offset to 0, lower thickness or separate the walls. This happens when two walls stand on one edge at an angle too narrow for the thickness (7 of 780 runs on random flat grids with two standing triangles); the check adds about 15 percent to the build time.
- It costs about 4 times the time of simple mode (2560 faces: 33 ms against 123 ms), all linear in the face count: a sort of the faces around every edge, a union of the face sides and a 3 by 3 solve per shell vertex. The output has 2 vertices per vertex on a manifold surface and one more per wall at a shared edge.
- `scene_capabilities` and the MCP recipe do not list a `mode` field.

`removeCoincidentFaces(mesh)` is exported for the same cleanup after other operations.

### Modifier stack

A recipe mesh may carry `stack`, a list of `mirror`, `array`, `solidify`, `bevel`, `boolean`, `shrinkwrap`, `subdivide`, `uv_unwrap`, `uv_project`, `uv_pack`, `uv_warp`, `set_position`, `displace`, `decimate`, `remesh`, `retopo`, `relax`, `space_loops`, `weld`, `triangulate`, `edge_split`, `smooth`, `simple_deform`, `cast`, `screw`, `wireframe`, `skin`, `lattice`, `curve`, `hook`, `wave`, `smooth_laplacian`, `warp`, `build`, `repeat`, `simulate`, `weighted_normal`, `smooth_by_angle`, `normal_edit`, `recalc_normals`, `bounding_box`, `convex_hull`, `ocean`, `mask`, `to_curve`, `points`, `data_transfer`, `vertex_weight_edit`, `vertex_weight_mix`, `vertex_weight_proximity`, `corrective_smooth` and `surface_deform` nodes (up to 16) evaluated after the
edits without changing them, as Blender's modifier stack. Every prefix (the edit result, then each node) is cached
by its recipe text in a least-recently-used cache bounded at 64 entries and 64 MiB, so changing a late node reuses
the earlier work. Results list one entry per node with `cached: true` when reused. `meshCacheStats()` reports hits
and misses. `evaluateMeshStack(mesh, stack, { cache, cacheKey })` runs a stack outside recipes.

The `mesh_stack` tool sets the whole stack in one revision. `apply: n` moves the first `n` nodes into the edit log,
so the result stays unchanged. A node may carry `enabled: false`: it stays in the stack and is skipped when the stack runs (a switch that hides it without deleting it); `apply` refuses a switched-off node.

### Shape keys

A recipe `mesh` geometry may carry `shapeKeys` (up to 16), named offsets from the finished mesh that become glTF morph targets.
A key is `{ "name": "blink", "offsets": [{ "select": { "tag": "lid" }, "offset": [0, -0.1, 0] }] }`, a list of moves like the
`translate` edit, or `{ "name": "squash", "edits": [...] }`, mesh edits that only move vertices (`set_position`, `displace`,
`sculpt`, `simple_deform`, `lattice`, `hook`, `wave`, `smooth_laplacian`, `warp`) run on the mesh after the stack. A key that adds or removes vertices is
refused with the vertex counts. `value` (0 to 1) is the weight without motion.

Animate a key with the existing morph track: `{ "kind": "morph", "id": "blink", "property": "weight", "keyframes": [...] }`. Weights
from 0 to 1 add up, so two keys blend. A GLB export writes the targets, their names as `mesh.extras.targetNames` and the weights.
Normals stay those of the base mesh. Test: `tests/mesh-shape-keys.test.js`.

### Edit shape keys from code

`blendFromShape` pulls chosen vertices toward a shape key, and `propagateToShapes` makes the shapes agree with an edit you made on the base. Both are library functions on render geometry (`positions`, `morphTargets`, `morphTargetNames`), where a shape key is one offset per vertex from the base, never an absolute position. They return a new geometry and leave the input alone. There is no recipe edit and no MCP field for them yet, and `scene_capabilities` does not list them.

- `blendFromShape(geometry, { shape, factor, add, selection, target })` moves the selected vertices of the base: position = base + factor * offset. `factor` may be from -4 to 4, so it can overshoot or go the other way. With `target` it rewrites the offsets of that shape key instead and leaves the base: plain blend gives target + factor * (shape - target), and `add: true` gives target + factor * shape offset. On the base the two give the same numbers, because an offset already is the shape minus the base. It returns `{ geometry, changedVertices }`.
- `propagateToShapes(geometry, { selection, shapes, propagateDelta })` sets the offsets of the selected vertices to 0 in every listed shape (default all), so each shape sits where the base now is. With `propagateDelta: true` each shape keeps its own offset from the base, which is what an offset does anyway, so nothing changes and it reports 0. There is no `previousBase`, because an offset needs no old base; passing one is refused with that explanation. It returns `{ geometry, changedVertices, changedShapes }`.
- `selection` is `{ vertices: [0, 1] }` or `{ all: true }`. A shape name that does not exist is refused with the names that do.

```js
import { loadShapeBlend } from 'crucible/addons/mesh';

const { blendFromShape, propagateToShapes } = await loadShapeBlend();
const halfSmile = blendFromShape(geometry, { shape: 'smile', factor: 0.5, selection: { vertices: [0, 2] } }).geometry;
const flattened = propagateToShapes(halfSmile, { selection: { vertices: [0, 2] } }).geometry;
```

Test: `tests/mesh-shape-blend.test.js`.

### Whole-mesh modifiers

`weld`, `triangulate`, `edge_split`, `smooth`, `simple_deform`, `cast`, `screw`, `wireframe`, `skin`, `lattice`, `curve`, `hook`, `wave`, `smooth_laplacian`, `warp`, `bounding_box`, `convex_hull`, `ocean`, `build`, `repeat`, `simulate`, `weighted_normal`, `smooth_by_angle`, `normal_edit`, `recalc_normals`, `uv_warp`, `mask`, `to_curve`, `points`, `data_transfer`, `vertex_weight_edit`, `vertex_weight_mix`, `vertex_weight_proximity`, `corrective_smooth`, `surface_deform`, `laplacian_deform`, `mesh_deform` and `multires` take no selection and no name, and work as edits or stack nodes. Their fields and defaults are plain data in `MESH_MODIFIER_NOTES` (`src/agent-scene-capabilities.js`), which `scene_capabilities` returns as `meshModifiers`; the code is in `src/mesh-modifiers.js` and `src/mesh-restructure.js`.

| op | fields | does |
| --- | --- | --- |
| `join` | `geometry` (ID of a recipe geometry), `matrix` (16 numbers, column-major, from that geometry's space into this mesh's space; identity when left out) | Adds the faces of another recipe geometry as a separate shell, nothing welded; tags, uv and colours carry over, a mirroring matrix flips the faces so they still face outward. An edit of a recipe mesh only, not a stack node. The other geometry is part of the cache key, so editing it updates this mesh. |
| `weld` | `distance` (0.001), `connected` (false) | Merges vertices closer than the distance, as Merge by Distance; faces that collapse go. With `connected: true` only vertices joined by an edge of at most that length merge, so two close vertices with no edge between them stay apart. A chain of short edges merges into one vertex however long the chain is, and the merged vertex keeps the position of the lowest index. `scene_capabilities` does not list `connected` yet. |
| `triangulate` | `minVertices` (4), `quadMethod`, `ngonMethod` (see [Inset, triangulate and tris to quads options](#inset-triangulate-and-tris-to-quads-options)) | Cuts faces with that many corners or more into triangles; tags, uv and winding carry over. |
| `edge_split` | `angle` (30), `sharp` (false) | Gives each smooth fan of faces its own vertex, so edges bending more than `angle` degrees, and edges shared by three faces, come apart. With `sharp: true` the edges marked sharp (see `mark_edge`) come apart too, whatever their angle, and `angle` may be left out to split only the marked edges. |
| `smooth` | `factor` (0.5), `iterations` (1, up to 64) | Moves each vertex `factor / 2` toward the mean of its edge neighbours. |
| `simple_deform` | `mode`, `axis` (z), `angle` (45) or `factor` (0.5), `limits` (`[0, 1]`), `lockAxes` (`["x", "y"]`), `origin` (`[x, y, z]`), `group` | Twist and bend take `angle` degrees, taper and stretch take `factor`, both measured over the mesh extent along the axis (clamped by normalized `limits`, around `origin`, respecting `lockAxes` and vertex `group`). A mesh with no extent along it stays as it is. |
| `cast` | `shape` (`sphere` default, `cylinder`, `cuboid`), `factor` (0.5), `size` (0), `radius` (0), `useX`/`useY`/`useZ`, `center`, `group` | Blends vertices toward a sphere, cylinder, or cuboid about `center` (`size: 0` uses mean distance; `radius > 0` caps range; axes toggle deformation; optional vertex `group`). |
| `screw` | `axis` (z), `angle` (360), `steps` (16, up to 256), `iterations` (1, up to 64), `lift` (0), `axisOrigin` (`[0, 0, 0]`), `merge` (false), `mergeThreshold` (0.01), `calcOrder` (false) | Revolves every edge of the mesh about the axis through `axisOrigin`, as Blender Screw; the faces of the input are dropped. A whole number of turns with no lift closes the ring; `merge` welds coincident loop vertices and `calcOrder` normalizes winding. |
| `wireframe` | `thickness` (0.02), `offset` (0), `evenOffset` (true), `replace` (true), `boundary` (true), `creaseWeight` (0), `group`, `groupFactor` (0) | Leaves a rim of that width on every face (plus open `boundary` edges), as Blender Wireframe; `offset` moves struts from inside to outside, `creaseWeight` sets `edge.crease`, and `group`/`groupFactor` scale per-vertex thickness. |
| `skin` | `radius` (0.1, a number or a scalar field per vertex), `mode` (`tubes` default or `branch`), `branchSmoothing` (0, 0 to 1) | `tubes` places closed square tubes along edges; `branch` builds closed manifold junction hubs at forks and bridges every edge with optional volume-preserving smoothing. |
| `lattice` | `divisions` ([2,2,2], 2 to 8), `moves` (up to 64 of `{ point, offset }`), `interpolation` (`linear` default, `cardinal`, `catmull_rom`, `bspline`), `group` | A grid of control points over the mesh bounds; each move shifts one point and vertices follow the chosen linear or cubic spline blend, optionally masked by `group`. |
| `curve` | `path` (2 to 64 points), `axis` (x) | Bends the mesh along a Catmull-Rom path; the coordinate along the axis is the distance from the path start. |
| `hook` | `center`, `radius` (1), `translation`, `rotation` (Euler degrees), `scale` (`[1, 1, 1]`), `strength` (1), `falloff` (`smooth`), `group` | Pulls, rotates, and scales vertices within `radius` around `center` using smooth, sphere, root, inverse_square, sharp, linear, or constant falloff and optional vertex `group`. |
| `smooth_laplacian` | `factor` (0.5, above 0 to 1), `iterations` (1, 1 to 64), `preserveVolume` (true), `pinBoundary` (true), `group` | Smoothing that does not melt a closed mesh: each iteration is a shrinking step and an inflating step (Taubin), so a sphere keeps its volume. `preserveVolume: false` is plain shrinking Laplacian smoothing. The rim of an open mesh stays put unless `pinBoundary` is false; a vertex `group` scales each vertex's step. Not Blender's Smooth Laplacian, which solves a different system. |
| `warp` | `from`, `to`, `radius` (1), `curve` (smooth, linear or constant), `twist` (0 degrees) | Carries the vertices within the radius of `from` toward `to`, weighted by the curve: the vertex at `from` lands on `to` and vertices beyond the radius do not move. A twist turns them about the axis from `from` to `to`, by the weight times the angle. |
| `wave` | `height` (0.5), `width` (1.5), `narrowness` (1.5), `speed` (0.25), `time` (0), `timeOffset`, `start`, `cyclic` (true), `axes` (xy), `normal`, `falloff`, `damping`, `lifetime`, `group` | A travelling gaussian ripple along z, equal to Blender Wave at the same frame, with optional radial `falloff`, `lifetime`/`damping` envelope, and vertex `group`. |
| `weighted_normal` | `angle` (30), `weight` (50, 1 to 100), `mode` (`face_area` default, `corner_angle`, `face_area_and_angle`), `keepSharp` (true), `faceInfluence` (false), `group` | Stores one shading normal per corner weighted by face area, corner angle, or both, optionally keeping sharp edges, honoring `face_strength`, and blending by `group`. Put it last in the stack. |
| `smooth_by_angle` | `angle` (30), `ignoreSharp` (false) | Marks edges bending more than the angle sharp and the others smooth, over the geometry `smoothAngle`; sharp edges made by hand, and the 12 of a box, stay sharp unless `ignoreSharp` is set. |
| `recalc_normals` | `inside` (false) | Recalculates consistent outward (or inward when `inside` is true) face winding per connected shell (closed shells by signed volume, open shells by centroid alignment), accelerated in Rust/WASM when built. |
| `bounding_box` | none | Replaces the mesh with the axis-aligned box around all its vertices: 8 vertices and 6 quads. Tags and attributes are dropped. |
| `convex_hull` | none | Replaces the mesh with its convex hull, outward triangles on the extreme vertices only, from at most 8192 vertices. A mesh whose vertices lie on one line or in one plane has no hull and is refused. Tags and attributes are dropped. |
| `build` | `order` (index, random or axis), `seed` (0, random only), `axis` (y, axis only), `frame` (0), `start` (0), `length` (60 frames, above 0), `reverse` (false) | Shows the first faces in that order: none before `start`, all from `start + length`, linear between; `reverse` unbuilds. Unused vertices drop, tags and corner attributes follow their faces, and while no face shows the mesh is one zero-area triangle. Same fields and frame give the same bytes on every seek. Works on imported meshes. |
| `repeat` | `count` (1 to 64), `state` (up to 4 named initial field expressions, a number or a vector per vertex), `steps` (1 to 4 of `{ set, to, select }`) | Runs the steps `count` times. A step sets `position` (a vector expression) or one named state (an expression of the same kind) for the vertices of the faces `select` picks (default all). Each step reads what the steps before it left, so `count: 3` of a move equals three stacked `set_position` edits; normals and neighbour inputs are read again from the moved mesh on every pass. Inside `to` and in a state's start, `{ "state": name }` and `{ "zone": "iteration" }` (0 on the first pass) are valid; outside a zone they throw. State is gone after the modifier. The work (vertices times nodes times passes) stays within the 8,000,000 node-evaluations of a field, or the edit is refused with the count that broke it. There is no For Each Element zone: `island` and `statistic` give per-island values. |
| `simulate` | `frame` (0 to 600, default 0), `fps` (24, 1 to 240), `substeps` (1 to 4), `state`, `steps` | The repeat loop run `frame * substeps` times from the input mesh, with `{ "zone": "frame" }`, `"time"` (seconds) and `"delta"` (`1 / (fps * substeps)`) also readable. It reruns from frame 0 on every call, as `build` does, so the same `frame` gives the same bytes on any seek or rerun. Nothing drives `frame` by itself: it is a plain field, so a film that wants the mesh at frame N builds the geometry with `frame: N` (the same as `build.frame`); `oceanTime` is the only geometry property a motion track drives. Velocity under gravity: set `velocity` to `{ state: velocity } + g * { zone: delta }`, then `position` to `{ attr: position } + { state: velocity } * { zone: delta }`; after n passes that drop is `g * delta^2 * n(n + 1) / 2`. |
| `ocean` | `axis` (y, the up axis), `windSpeed` (10 m/s, above 0 to 60), `direction` (0 degrees from +x toward +z), `choppiness` (1, 0 to 4), `size` (100 m, 1 to 10000), `seed` (0), `time` (0 s), `resolution` (8, 1 to 16), `coverage` (0, -1 to 1), `foamMemory` (0 = off, 0 to 30 s), `spray` (false), `wake` | A seeded sea like Blender's Ocean modifier, without the FFT: a sum of travelling waves on a lattice of wave vectors with a Phillips spectrum for the wind, so the surface repeats every `size` metres and the same seed and time give identical vertices. Waves lift the up axis; choppiness pulls vertices toward the crests along the other two. The squeeze of that move is written as the vertex group `foam` (0 flat, 1 folded). Foam is physical: it is where the Jacobian of that move falls below a threshold (Tessendorf folding), and the threshold is set so the foamy share of the sea equals the whitecap coverage of the wind, W = 3.84e-6 * U^3.41 for U in m/s (Monahan and O'Muircheartaigh, 1980; about 0.5 percent at 8 m/s and 4 percent at 15 m/s). `coverage` is an artist bias on top of that, like Blender's Ocean Foam Coverage: 0 is the physical sea, below 0 keeps only the top peaks, above 0 multiplies the share by 6^coverage (at 1, six times the whitecaps). A flat sea (`choppiness` 0) never folds, so it has no foam. `coverage` (-1 to 1) is the foam strength knob: 0 is the physical sea, each step multiplies the foam by 6^coverage. `foamMemory` is how long foam persists, in seconds; it is 0 (off) by default and opt-in, because each vertex then costs 8 extra evaluations: foam fades by exp(-age / foamMemory), read from at most 8 earlier moments, so with an `oceanTime` track the foam trails behind the crests instead of popping, and a still of the sea at one time shows the same trails. `spray: true` also writes the vertex group `spray` (the foam where the surface rises, 0 to 1; full at a rise of a tenth of the wind speed per second) and the vector `spray`, the velocity of the surface in m/s along the mesh axes; a `particles` emitter reads both ([spray from the sea](physics.md#spray-from-the-sea)). Without `spray` nothing is written and the sea is unchanged. Waves cost (2 x resolution + 1)^2 - 1 per vertex, capped at 50 million evaluations (9 times that per vertex with foam memory, which is why `foamMemory` 0 allows a larger sheet). A box base has few vertices across a flat face (bevel 0 has none inside it), so run `subdivide_edges` with `cuts` first, or the waves have nothing to move. For an open sea: delete every face but the top, `subdivide_edges` with 16 cuts on `{ "open": true }` (`{ "all": true }` selects only edges with two faces, so after the delete it selects nothing and the sheet stays a few vertices wide, and crests between those vertices never foam), `subdivide` 4 levels (about 74,000 vertices), scale the sheet to hundreds of metres, then `ocean` with a `size` of 50 (smaller than the wind's longest wave, so the sea has short chop), and a `vertex_color` field that mixes deep blue to white by `{ "attr": "group", "name": "foam" }`. A part with the `water` tag needs none of that: its shader reads the `foam` group itself and draws white rough foam on the folded crests, with a fresnel sky reflection, a sun glint and a deeper body colour at grazing angles. The mesh smooths over 180 degrees unless `smoothAngle` is set, so choppiness does not split the normals. `wake` (off) is `{ points: up to 64 of [x, z, strength 0-1, width m], height 0.06 }` and adds white foam and a small choppy displacement along a boat trail; the points are placed on the flat sea, so the foam holds still while the swell moves under it, see [Boats and wakes](physics.md#boats-and-wakes). Rigid bodies float on this sea: [Floating on the ocean](physics.md#floating-on-the-ocean). |
| `uv_warp` | `offset` ([0, 0]), `scale` ([1, 1] or scalar), `rotation` (0 degrees), `center` ([0.5, 0.5]), `group` | Transforms existing corner UVs around `center` by `scale`, `rotation` and `offset`, optionally weighted per vertex by vertex group `group`. |
| `mask` | `group` (required vertex group name), `threshold` (0, 0 to 1), `invert` (false) | Hides faces whose vertices fail the threshold (or pass it when `invert` is true), compacting geometry and all four attribute domains. Throws `RangeError` if 0 faces remain. |
| `to_curve` | `edges` (an edge rule such as `{ "open": true }` or `{ "angle": 30 }`, `{ "group", "minWeight" }` or `{ "edges": [edge indices] }`), `radius` (0.05), `profile`, `taper`, `resolution` (12), `radialSegments` (8) as the `curve` geometry takes them | Replaces the mesh with its selected edge loops and chains swept as curves: `meshEdgesToSplines` finds the poly splines (a loop stays closed, at most 64) and the `curve` sweep builds them. Reports `{ splines, vertices }`. Throws `RangeError` when no edge matches or the sweep would pass `maxVertices` or `maxFaces`. |
| `points` | `at` (`surface` default, `vertices`, `faces`), `count` (1 to 50000, 1000, `surface` only), `seed` (0, `surface` only), `radius` (0.02), `radiusField` (number field per vertex, or per face for `surface` and `faces`; replaces `radius`), `shape` (`octahedron` default, `tetrahedron`), `where` (number field over the faces; nonzero keeps a face) | Replaces the mesh with a small shape at each point: one per vertex, one per face centre, or `count` points spread over the faces by area from `seed`. Reports `{ points, vertices }`. Throws `RangeError` when the shapes would pass `maxVertices` or `maxFaces`, or no face is kept. |
| `data_transfer` | `source` (primitive or `{ geometry }`), `translation`, `rotation`, `scale`, `mapping` (`nearest_surface` default or `nearest_vertex`), `layers` (`normals`, `uv`, `vertex_group`, `color`, `edge_marks`), `mixMode` (`replace`, `mix`, `add`, `multiply`), `mixFactor` (1, 0 to 1), `group`, `maxDistance` | Copies surface or edge layers from `source` using BVH closest surface or nearest vertex matching, with optional vertex-group masking and mix modes. |
| `vertex_weight_edit` | `group` (required), `defaultWeight` (0), `falloff` (`linear` default, `step`, `smooth`, `sphere`, `root`, `sharp`), `invertFalloff` (false), `normalize` (false), `addThreshold`, `removeThreshold`, `mask`, `maskConstant` (1) | Remaps an existing vertex group's weights by a falloff curve with add/remove thresholds and optional influence masking. |
| `vertex_weight_mix` | `groupA`, `groupB` (required), `defaultA` (0), `defaultB` (0), `mode` (`replace` default, `add`, `subtract`, `multiply`, `divide`, `difference`, `average`, `minimum`, `maximum`), `set` (`all`, `a`, `b`, `or`, `and`), `invertA`, `invertB`, `mask`, `maskConstant` (1) | Combines `groupB` into `groupA` using arithmetic or min/max operations filtered by vertex membership and influence mask. |
| `vertex_weight_proximity` | `group` (required), `target` (`{ geometry }` or primitive, required in `geometry` mode), `translation`, `rotation`, `scale`, `mode` (`geometry` default or `object`), `geometry` (`face` default, `vertex`, `edge`), `minDistance` (0), `maxDistance` (1), `falloff`, `invertFalloff`, `normalize`, `mask`, `maskConstant` | Writes a vertex group's weights from distance to a target origin or target mesh vertices, edges, or faces. |
| `normal_edit` | `mode` (`radial` default or `directional`), `center`, `offset`, `target`, `direction`, `parallel`, `mixMode` (`copy` default, `add`, `subtract`, `multiply`), `mixFactor` (1), `mixLimit` (180 degrees), `group`, `invertGroup` (false) | Sets or blends custom corner normals radially around an ellipsoid center or directionally toward a target or direction vector. |
| `corrective_smooth` | `factor` (0.5, 0 to 1), `iterations` (5, 1 to 64), `smoothType` (`simple` default or `length_weight`), `scale` (1, 0 to 2), `onlySmooth` (false), `pinBoundaries` (false), `rest` (`{ geometry }` or primitive), `group`, `invertGroup` (false) | Applies Laplacian smoothing to deformed meshes while optionally restoring high-frequency details in local tangent frames from a `rest` pose. |
| `surface_deform` | `restTarget`, `target` (`{ geometry }` or primitive, required), `translation`, `rotation`, `scale`, `falloff` (4, 2 to 16), `strength` (1, -10 to 10), `maxDistance`, `group`, `invertGroup` (false) | Binds mesh vertices smoothly to nearby `restTarget` triangles and transfers their motion when deformed into `target`. |
| `laplacian_deform` | `group` (required anchor vertex group), `invertGroup` (false), `target` (`{ geometry }` or primitive), `offset`, `moves` (`[{ vertex, offset }]`), `iterations` (5, 1 to 64), `anchorWeight` (100) | Deforms anchored regions while solving cotangent-Laplacian ARAP detail preservation across free vertices (Rust/WASM accelerated). |
| `mesh_deform` | `restCage`, `cage` (`{ geometry }` or primitive, required), `translation`, `rotation`, `scale`, `precision` (5), `dynamic` (false), `group`, `invertGroup` (false) | Binds interior vertices using Ju-Schaefer-Warren 3D Mean Value Coordinates against `restCage` and evaluates cage deformations (Rust/WASM accelerated). |
| `multires` | `levels` (1, 0 to 4), `sculptLevel` (default `levels`), `mode`, `uvSmooth`, `boundarySmooth`, `strokes`, `symmetry`, `displacements` | Subdivides to `sculptLevel`, applies sculpt strokes or vertex displacements, and subdivides smoothly up to `levels`. |

`triangulate` and `edge_split` check their output size before building it, against the same vertex and face limits as the other edits. Each op has cases in `tests/fixtures/blender/cases.json` and matches Blender 5.2 with no listed difference. `screw` and `wireframe` have cases in the same fixtures (the volume of the open screw strips differs by winding, listed in `differences.json`); `wave` matches Blender on two cases; `skin`, `lattice`, `curve` and `hook` are not compared with Blender, because each needs a second object there. The normal modifiers are tested by their own properties. Not yet: `scatter_on_surface` as a stack node (`instances` already scatters).

### Field expressions

A field expression is plain JSON that computes one number, or one vector, for each point or face of a mesh. It is
data and never code: `src/mesh-fields.js` reads it against a fixed table of operators, compiles it once into
closures over typed arrays, and checks the limits before it evaluates anything. This is the one expression language of the
engine, in `src/expression.js`; motion drivers use it with `time` and node reads in place of attributes (see
[agent motion](agent-motion.md)). No string is executed, and no input
string is used as a property name, so a recipe written by an agent that follows injected instructions cannot run code
or reach `__proto__` or `constructor`. The same expression gives the same bytes on every run.

```json
{ "mul": [{ "attr": "position", "component": "y" }, 0.5] }
{ "noise": { "scale": 3, "seed": 7, "octaves": 2 } }
{ "noise": { "scale": 2, "seed": 3, "octaves": 4, "kind": "ridged" } }
{ "voronoi": { "scale": 3, "seed": 5, "output": "f2MinusF1" } }
{ "gt": [{ "dot": [{ "attr": "normal" }, [0, 1, 0]] }, 0.9] }
{ "curve": { "value": { "attr": "position", "component": "y" }, "points": [[0, 0], [0.5, 1], [1, 0.2]], "interpolation": "smooth" } }
```

The last one is a height profile: the y of each point goes in, the curve gives the strength out (0 at the bottom, 1 halfway, 0.2 at the top, held at both ends outside that range). For a sixfold radial tile, fold the angle of the position into one sixth of a turn: `{ "fromPolar": [radius, { "wrap": [angle, 0, 1.0471975512] }] }`, where `radius` is `{ "x": { "polar": [px, py] } }`, `angle` is `{ "y": { "polar": [px, py] } }` and `px`, `py` are the position components.

A number is a constant, `true` and `false` are 1 and 0, and an array of three numbers is a constant vector. An operator takes
its operands as an array; one with a single operand may write it bare, `{ "neg": x }`.
Operators that take numbers also take vectors and work on each component; a number spreads to all three.

| Group | Operators |
| --- | --- |
| Math | `add` `mul` `min` `max` (2 to 8 operands), `sub` `div` `mod` `pow` `atan2`, `clamp` `mix` `smoothstep` (3), `neg` `abs` `sqrt` `sin` `cos` `floor` `ceil` `round` `fract` `sign` `saturate` `tan` `atan` `exp` (1). `div` and `mod` by 0, a negative `sqrt` and an overflowing `pow` or `exp` give 0; `smoothstep` with equal edges is a step. Their domain is checked when the expression runs, and an out of range value is refused with the operator, the value, the allowed range and the first failing element: `asin` and `acos` (1) take -1 to 1; `log` takes a value above 0 and an optional second operand, the base (natural by default; above 0 and not 1); `snap [value, step]` rounds to the nearest multiple of a `step` above 0; `wrap [value, min, max]` folds the value into `min` up to but not including `max` (`max` above `min`), also for negative values; `pingpong [value, length]` is a triangle wave from 0 up to `length` and back, with `length` above 0; `mapRange [value, fromMin, fromMax, toMin, toMax, clamp]` maps the value linearly from one range to the other (`fromMin` and `fromMax` must differ, and the last operand is optional: any value but 0 keeps the result inside the target range). |
| Comparison and logic | `lt` `lte` `gt` `gte` `eq` give 1 or 0; `and` `or` `not`; `if: [condition, a, b]` |
| Motion only | `"time"` and `{ "node", "property", "component", "space" }` read time and node values in a driver; a field rejects them, and a driver rejects the field inputs below. |
| Vectors | `vec: [x, y, z]`, `dot` `cross` `distance`, `length` `normalize`, `x` `y` `z` read a component |
| Coordinates | Angles are radians, measured from +X toward +Y, and the spherical polar angle from +Z. `polar: [x, y]` gives `vec(radius, angle, 0)`; `cylindrical: [v]` gives `vec(radius, angle, z)`; `spherical: [v]` gives `vec(radius, angle, polar)`. `fromPolar: [radius, angle]`, `fromCylindrical: [v]` and `fromSpherical: [v]` turn them back into `vec(x, y, z)`. A point on the axis has angle 0. `curve` is an input, not an operator: `{ "curve": { "value": n, "points": [[x, y], ...], "interpolation": "linear" \| "smooth" } }` reads the number `value` through 2 to 32 points with x strictly increasing, and gives the first or last y outside them. `smooth` is a monotone cubic through the points, so it does not overshoot. Radial tiling is `fromPolar` of the radius and a `wrap` of the angle (below). |
| Rotation | `rotate: [vector, axis, angle]` turns a vector about an axis (radians; a zero axis does nothing); `align: [direction, axis]` gives the Euler angles (X then Y then Z, radians) that turn an axis onto the direction (the axis is a vector and defaults to +Y, so `align: [d, [0, 0, 1]]` turns +Z); `frame: { normal, tangent, primary, secondary }` gives the Euler angles of the right-handed frame whose `primary` axis (`x`, `y` or `z`, default `y`) points along `normal` and whose `secondary` axis (default the one after the primary, so `z` for `y`) lies as close to `tangent` as it can, the third axis completing the frame; `transform: [point, move, euler, size]` scales, rotates, then moves a point (only the point is required) |
| Matrix | A 4x4 value inside one expression, row major, never stored. `compose: [move, euler, size]` (each optional; move, then rotate, then scale), `matmul` (2 to 8 matrices), `invert` (a singular matrix gives the identity), `transpose`, `determinant`; `apply: [m, point]`, `applyDirection: [m, vector]` and `project: [m, point]` (divides by w; a w of 0 gives the zero vector) give a vector; `translationOf`, `eulerOf` and `scaleOf` read a matrix back. `add`, `mul` and the other number operators reject a matrix ("add takes numbers and vectors, not a matrix; use matmul or apply"), and an edit that needs a number or a vector rejects a matrix result. |
| List | Up to 64 items of one kind (numbers, vectors or matrices) written as `list: [a, b, c]`, with the 64-node limit counting every item. `item: [list, index]` picks per element (the index rounds down and clamps), `listLength`, and `listSum`, `listMin`, `listMax` over numbers or vectors. There are no bundles or closures, and a list exists only as a literal inside one expression. Number operators reject a list the same way. |
| Zone | `{ "state": name }` is a named value of the surrounding `repeat` or `simulate` modifier; `{ "zone": "iteration" }` counts passes from 0, and in `simulate` `"frame"`, `"time"` and `"delta"` give the position of the run. Outside those modifiers both throw an error that says to use them inside one. |
| Attributes | `{ "attr": "position" \| "normal" }` with optional `component`, `{ "attr": "index" }`, `{ "attr": "tag", "name": "top" }` |
| Mesh shape | `{ "faceArea": {} }` area of the face (over points, the mean of the faces around); `{ "edgeAngle": {} }` the sharpest angle between two faces over the element's edges, in radians, 0 on a border; `{ "island": {} }` the index of the connected piece, counted by its first vertex; `{ "neighbors": { "read": "edges" \| "faces" } }` how many edges (default) or faces touch the element. They need a mesh, so a point set rejects them. |
| Whole domain | Each takes one object and reads every element before it answers. `{ "accumulate": { "value", "group" } }` running total in index order, restarted for each whole-number `group`; `{ "statistic": { "value", "mode": "min" \| "max" \| "mean" \| "sum" \| "range" \| "variance" \| "median", "group" } }` that statistic over all elements or the group (`variance` is the population variance, divided by the count; `median` of an even count is the mean of the two middle values); `{ "blur": { "value", "iterations": 1 to 32, "weight": 0 to 1 } }` mixes the value with the mean of its neighbours (edges over points, shared edges over faces) once per iteration; `{ "sampleIndex": { "value", "index" } }` the value at the element `index` names, clamped to the range; `{ "rank": { "value", "descending" } }` the position of the element when sorted by the value, ties in index order. `value` and `group` are number expressions. |
| Random | `{ "noise": { "scale", "seed", "octaves", "kind", "lacunarity", "gain", "at" } }` smooth value noise in 0 to 1 at a position (default the element's); `kind` is `fbm` (default, soft), `ridged` (sharp crests, for rock and mountains) or `billow` (rounded hills), `lacunarity` 1 to 4 is the frequency step per octave and `gain` 0 to 1 the amplitude step, defaults 2 and 0.5; `{ "voronoi": { "scale", "seed", "output", "jitter", "smoothness", "at" } }` cellular noise in 3D with the outputs of the material graph voronoi (`distance`, `edge` or `f2MinusF1`, `f2`, `cell`, `smoothF1`), 0 to 1, `scale` cells per unit, a node that counts as 8 against the 64 node and work limits; `{ "random": { "seed" } }` a number in 0 to 1 per element |

Limits, checked before evaluation: 64 nodes, depth 12, 250,000 elements, and 8,000,000 node-evaluations (nodes times
elements). Numbers stay within 1e6, noise scale within 1000 and octaves within 4. An expression over faces reads a
point attribute as the face centre or the face normal, and over points reads a tag as the mean of the faces around
the point.

Rotation is an Euler triple (a vector) or a matrix from `compose`; there is no separate quaternion value in a field, and the
quaternion attributes above stay on the mesh. `compose`, `matmul` and `invert` build, chain and undo matrices. `frame` fills the gap between a surface normal and
the rotation that stands something on it. Where the tangent has nothing across the normal (zero, parallel or opposite), the world axis least
aligned with the normal stands in, so the same input gives the same frame. A zero normal gives no turn.
These names are read by the field expressions of the library and of recipes, and an agent can pass them through MCP.
`scene_capabilities` lists `frame` among the operator names, but its rotation note does not describe the `frame` fields
or the `align` axis yet: the errors name them.

#### Procedural textures in fields

`{ "texture": { "type": ... } }` reads a pattern at a position, for `displace`, scatter density and attribute edits. It is
a pure function of the position, an optional `w` and the seed, so the same input gives the same bytes. Every value is 0 to 1.
It runs on the CPU for geometry only: materials and shaders do not read it, and no existing field changes. The values are
Crucible's own, written from the published maths (Perlin noise, Worley cells, Musgrave's fractal sums, sparse Gabor
convolution), and they match no other program's textures.

```js
{ texture: { type: 'fractal', fractal: 'ridged', scale: 3, seed: 7, octaves: 6, distortion: 0.5 } }
{ texture: { type: 'cells', scale: 4, metric: 'manhattan', output: 'f2MinusF1' } }
{ texture: { type: 'magic', scale: 2, depth: 4, distortion: 1.5 } }
{ texture: { type: 'gabor', scale: 3, impulses: 2, frequency: 3, direction: 0.8 } }
```

Every type takes `scale` (above 0, at most 1000, default 4), `seed` (0 to 2147483647) and `at` (a vector, default the element's position).
A field it does not use is an error that lists the fields it takes.

| Type | Fields (defaults) | What it makes |
| --- | --- | --- |
| `fractal` | `fractal` `fbm` (default), `multifractal`, `hybrid`, `ridged` or `hetero`; `octaves` 1 to 8 (4); `roughness` 0 to 2 (0.5); `lacunarity` 1 to 4 (2); `offset` 0 to 4 (1, 0.5 for `hetero`); `gain` 0 to 8 (1, 2 for `ridged`); `w` a number or a number expression (0); `distortion` 0 to 10 (0) | Octave i has frequency `lacunarity^i` and weight `lacunarity^(-roughness * i)`. `fbm` sums them; `multifractal` multiplies them; `hybrid` and `ridged` scale each octave by the signal below it, and `hetero` grows each octave in proportion to the height so far, which leaves valleys flat and peaks rough. |
| `cells` | `metric` `euclidean` (default), `manhattan`, `chebyshev` or `minkowski`; `exponent` 1 to 16 (3, minkowski only); `output` `f1` (default), `f2`, `f2MinusF1`, `cell` or `smoothF1`; `jitter` 0 to 1 (1); `smoothness` 0 to 1 (1, `smoothF1` only); `w` | One feature point per unit cell, moved from its centre by `jitter`. `f1` and `f2` are the distances to the nearest and second nearest point, `cell` is a hash of the nearest cell, `smoothF1` a smooth minimum. `chebyshev` is never above `euclidean`, which is never above `manhattan`. Distances cap at 1. |
| `magic` | `depth` 0 to 10 (2); `distortion` 0 to 10 (1) | An interference pattern: the position is pushed by the sines of its own sums `depth + 1` times and three sines of the result are averaged. With `distortion` 0 it is a plain wave grid and `depth` changes nothing. |
| `gabor` | `impulses` 1 to 4 (2); `bandwidth` 0.25 to 4 (1); `frequency` 0 to 8 (2); `direction` radians in the x-z plane (0) | Sparse convolution noise: each cell holds `impulses` kernels, a Gaussian times a cosine along `direction`, with a random sign. A lookup reads at most 27 cells times `impulses` kernels. |

The ranges: `fbm` is divided by its weight sum, `hybrid` and `ridged` by the largest value they can reach, and `multifractal` and
`hetero` (whose products have no top) go through `v / (1 + v)`, so all five stay in 0 to 1. With `roughness` 1 and `lacunarity` 2, `fbm` is
the same sum as `noise` with `gain` 0.5, and with one octave it equals `noise` exactly.

`w` is a fourth coordinate for animation or variation. In `fractal`, noise in 4D at `w` 0 equals the 3D noise exactly, so
adding `w: 0` changes nothing, and a `w` expression such as `{ "attr": "position", "component": "x" }` varies the pattern per element.
In `cells`, giving `w` searches 81 cells in 4D instead of 27. `distortion` moves the lookup point by three more noise reads
before the octaves, and 0 skips that step, so the value is exactly the undistorted one.

Cost: a `texture` counts as more than one node against the 64 node and work limits (2 plus the octaves, doubled with `w` and plus 3 with
`distortion`, for `fractal`; 8 for `cells`, 24 with `w`; 2 plus `depth` for `magic`; 12 for `gabor`), and every loop is capped. A search
looks at the cells around the point only, so a `cells` value far from its feature points (high `jitter` with `manhattan`) can pick the second best point.

Over MCP, a field is an open record, so an agent can pass `texture` today wherever it passes a field (`displace`, `where`, `store_attribute`);
the server checks every field above and refuses a bad one with the value and what to pass. `scene_capabilities` lists `texture`
among the field operator names; the options of each type are described here, not in that text.

Stand cones on a surface with their point along the normal and their side toward +X, by giving the rotation of an
instances node the frame of the surface normal and a fixed tangent:

```json
{ "place": { "rotation": { "frame": { "normal": { "attr": "normal" }, "tangent": [1, 0, 0], "primary": "y", "secondary": "x" } } } }
```

### Edges and face corners

A field can read the edges and the face corners of a mesh, so "bevel weight by edge length" and "colour by corner angle"
are one expression. `{ "onDomain": { "domain": "point" | "edge" | "face" | "corner", "value": expression } }` runs `value`
over every element of that domain, then moves the result to the domain the edit works on. An edge is one of the mesh's
edges in stored order, and a corner is one face corner in stored order. Every move is one pass over the mesh, and the
topology is built once per mesh.

| From | To | Rule |
| --- | --- | --- |
| point | edge | mean of the two ends |
| edge | point | mean of the edges that meet there |
| point | corner | copy |
| corner | point | mean of the corners at the point |
| face | corner | copy |
| corner | face | mean of the corners of the face |
| face | edge | mean of the faces around the edge |
| edge | face | mean of the edges of the face |
| edge | corner | copy: the edge from that corner to the next corner of its face |
| corner | edge | mean of the corners whose edge it is |
| point, face | face, point | mean over the corners that join them |

An element nothing touches reads 0. Inside an edge or corner expression, `position` is the edge midpoint or the corner's
point, `normal` is the mean of the face normals around an edge (unit length) or the face normal at a corner, and `index` counts
edges or corners. Vertex groups, named attributes and tags convert by the table. `statistic`, `accumulate`, `rank`
and `sampleIndex` work on every domain; `blur` works on points and faces only.

Topology reads, over every element of the domain you are in:

| Read | Edge | Point | Face | Corner |
| --- | --- | --- | --- | --- |
| `{ "edgeLength": {} }` | length | mean of the edges there | mean of its edges | its edge |
| `{ "isBoundary": {} }` | 1 when the edge has exactly one face | 1 when an edge there does | 1 when an edge of the face does | its edge |
| `{ "edgeAngle": {} }` | angle between its two faces in radians, 0 on a border or where it has no pair of faces | sharpest edge there | sharpest edge of the face | its face |
| `{ "neighbors": { "read": "faces" } }` | faces on the edge: 0, 1, 2 or more | faces around the point | faces that share an edge | its face |
| `{ "neighbors": { "read": "edges" } }` | edges that share an end | valence | side count | its face |
| `{ "cornerAngle": {} }` | not defined | mean of its corners | mean of its corners | interior angle in radians, 0 to 2 pi, above pi where the face bends inward |
| `{ "cornerIndex": {} }` | not defined | not defined | not defined | position inside its face, from 0 |

These cover valence (`neighbors` read `edges` over points), a point's face count (read `faces`), a face's side count
(read `edges` over faces) and its neighbour count (read `faces` over faces); there is no second name for them.
An input used on a domain it does not define is refused with the inputs that domain has, and a wrong `domain` is refused with the four valid names.

Limit: edit results are still written to points or faces. `store_attribute`, `vertex_group`, `vertex_color` and the other
edits cannot store an attribute on edges or corners yet, so an edge or corner expression is used through `onDomain`, which moves
it to a point or face. For example, `{ "onDomain": { "domain": "edge", "value": { "edgeLength": {} } } }` as a `store_attribute` value stores
the mean length of the edges at each point.

### Shortest edge paths

Pick end vertices and every vertex learns which neighbour leads to the nearest end and what the trip costs. Walk those links to get
the edges or the polylines of the paths. Edge cost defaults to the edge length, so the default answer is the shortest path along
the surface edges. These are library functions from `src/mesh.js`. **An agent cannot reach them over MCP today**: there is no
tool, recipe edit, selection rule or field expression for them, and `scene_capabilities` does not list them.

```js
import { shortestEdgePaths, edgePathsToSelection, edgePathsToCurves } from 'crucible/addons/mesh';

const { nextVertex, cost } = shortestEdgePaths(mesh, { endVertices: [0] });
const edges = edgePathsToSelection(mesh, { startVertices: [24], nextVertex });
const curves = edgePathsToCurves(mesh, { startVertices: [24], nextVertex });
```

| Call | Result |
| --- | --- |
| `shortestEdgePaths(mesh, { endVertices, edgeCost })` | `nextVertex` (Uint32Array, one per vertex) and `cost` (Float64Array). `endVertices` is a list of vertex indices or a boolean selection (an array of booleans or a Uint8Array with one entry per vertex). `edgeCost` is one number per edge, each finite and 0 or more; omit it for the edge lengths. |
| `edgePathsToSelection(mesh, { startVertices, nextVertex, edgeCost })` | A Uint8Array with one entry per edge: 1 for every edge a walk from a start vertex crosses. |
| `edgePathsToCurves(mesh, { startVertices, nextVertex, edgeCost })` | One `{ kind: 'poly', closed: false, points: [[x, y, z], ...] }` per start, the form `meshEdgesToSplines` returns. At most 64 polylines and 4096 points in all. |

- An end vertex points to itself with cost 0. A vertex no end can reach points to itself with cost `Infinity`.
- Equal costs settle on the lower vertex index, so the same input gives the same bytes.
- A walk stops at a vertex that points to itself, or where it reaches a vertex it has already visited, so a hand-made `nextVertex` that loops cannot hang. A link between two vertices that no edge joins is refused. A start with nothing to walk gives no polyline.
- Between two vertices joined by several edges, the walk crosses the cheapest one; pass the same `edgeCost` you gave `shortestEdgePaths`.
- A negative, `NaN` or infinite cost, an index out of range or an empty selection is refused with a message that names the fix.

### Mesh data on every domain

A mesh can carry your own data on points, edges, faces and corners: a material index per face, a crease mark per edge,
a colour per corner, a weight per point. The library lists it, adds it, renames it, converts it between domains and types,
and fills it from a field. These are library functions of `src/mesh.js`; no recipe edit reaches them yet (see the end of this section).

| Type | Stored as | Numbers |
| --- | --- | --- |
| `float` | `Float32Array` | 1 |
| `float2`, `float3` | `Float32Array` | 2, 3 |
| `color` | `Float32Array` | 4: red, green, blue, alpha in linear light, alpha not multiplied in |
| `int` | `Int32Array` (a `Uint16Array` or `Uint32Array` also reads as `int`) | 1 |
| `bool` | `Uint8Array` | 1, 0 or 1 |

The type is read from the array, so it cannot go stale when an edit rebuilds the mesh. The three-float vertex colour `color`
that `vertex_color` writes is a `float3`. Indexing is the one the mesh already has: a point is a vertex; an edge is a pair in
`mesh.edgeVertices`, in the order that array stores them; a corner is one entry of `mesh.cornerVertices`, the corners of face
`f` are `faceOffsets[f]` to `faceOffsets[f + 1] - 1`, and corner `c` starts the edge `mesh.cornerEdges[c]`.

- `listAttributes(mesh)` returns `{ name, domain, type, size, count, builtin }` for everything stored. Built-in names are `uv`,
  `color`, `normal`, `sharp`, `seam`, `crease`, `bevel_weight`, `smooth`, `mask`, `material_slot`, `face_strength`, `face_set`
  and the prefixes `tag:`, `group:` and `vector:`; everything else, including `store_attribute` data, is yours.
- `getAttribute(mesh, name, domain?)` returns the data; a name on two domains needs `domain`.
- `setAttribute(mesh, { name, domain, type, values | value })` sets all values or one constant and replaces a same-named attribute
  on that domain. A name is 1 to 48 letters, digits, dots, dashes or underscores. A mesh holds up to 32 of your attributes (the `store_attribute` edit keeps its own limit of 16 named point attributes; the two counts are separate, and raising either is not part of this guide).
- `removeAttribute(mesh, name, domain?)` and `renameAttribute(mesh, from, to, domain?)` refuse built-in names and a new name that is taken.
- `convertAttribute(mesh, name, { domain, type, from?, threshold? })` moves the attribute to another domain and type; the old
  one is gone. It works on up to 1,000,000 elements.
- `captureField(mesh, expression, { name, domain, type })` runs a field expression over that domain and stores the result.

Moving between domains, each target element collects the source elements and takes their mean (`float`, `float2`, `float3`,
`color`) or their mode (`int`, `bool`); a target nothing reaches gets 0.

| From | To | Collected from |
| --- | --- | --- |
| point | edge | both ends |
| edge | point | the edges that meet there |
| point | face | the vertices of the face |
| face | point | the faces around the point, a plain mean (not by area) |
| point, face, edge | corner | copy |
| corner | point, face, edge | the corners at the point, of the face, or whose edge it is |
| edge | face | the edges of the face |
| face | edge | the faces around the edge |

The mode is the value seen most often, the smaller one on a tie. A `bool` is true when more than half are true.
Between types: to `float`, `float2` and `float3` give their length and `color` its luminance (0.2126 r + 0.7152 g + 0.0722 b);
to `int`, the float rounds to the nearest whole number; to `bool`, true above `threshold` (default 0.5); a `float` becomes a
vector or a grey colour by repeating, `float2` to `float3` pads 0, and a vector becomes a colour with alpha 1.

#### Move by face area

`convertAttributeDomain` is the one-call move between domains. `mode: 'mean'` (the default) is the table above. `mode: 'area'`
moves face values to points and weighs each face around a point by its area, so a large face pulls a shared corner harder than a
small one. It loads on first use and changes nothing for a mesh that never calls it.

```js
import { loadAttributeWeights } from 'crucible/addons/mesh';
const { convertAttributeDomain } = await loadAttributeWeights();
// mesh has a float attribute "heat" on its faces
const smooth = convertAttributeDomain(mesh, { name: 'heat', from: 'face', to: 'point', mode: 'area' });
```

Area mode takes `float`, `float2`, `float3` and `color` attributes only and refuses every other pair of domains, `int`, `bool`,
rotations, built-in names and a name already on the point domain, each with what to pass instead. A point whose faces all have an
area under one trillionth of the largest face falls back to the plain mean, so a flat or tiny mesh never divides by a near-zero sum;
the test is on each face around the point, not on their sum. Area mode works on up to 1,000,000 elements like the mean move and
refuses a larger mesh and says to split it first. A stored name such as `attr:heat` keeps its name through the move.
A value that is not a finite number is refused when it is written (`got NaN; pass a finite number such as 0 instead`).
Faces are measured by the size of their summed edge cross products, which holds for a concave face. The input mesh is not changed.
The mean rules sit in `convertAttribute`; this function adds the `mode` and the same built-in-name guard.

A field reads any of it with `{ "attr": "attribute", "name": "slot", "type": "number" }`, on the domain it runs on. When the name
is on that domain it reads there; otherwise it takes the first domain that has it (point, edge, face, corner) and moves it by the
table above, always by the mean. `"domain": "face"` on the same input names the stored domain. `int` and `bool` enter as numbers,
`float2` and `float3` as vectors (`float2` has z of 0), and `color` as a vector of red, green, blue with `"type": "number"` giving
its luminance; a number read of a vector, or a vector read of a number, is refused with the fix.

What each edit does with this data (every array keeps the right length):

| Edit | Point | Edge | Face | Corner |
| --- | --- | --- | --- | --- |
| `subdivide` | kept, interpolated | kept on the halves of old edges, new edges 0 | kept, children inherit | kept, interpolated |
| `extrude` | kept, new points copy | kept, new edges 0 | kept, new faces copy the face they grow from | kept, new corners copy |
| `delete` | kept | kept for the edges left | kept | kept |
| `merge_by_distance` | kept from the surviving point | kept | kept | kept |
| `triangulate` | dropped | kept, new diagonals 0 | kept, pieces inherit | kept |

Left out for now: recipe edits that write an edge or corner attribute (`store_attribute` still writes a point attribute),
`attribute-remove`, `attribute-rename` and `attribute-convert` scene operators (scene operators change the recipe, and a new edit kind needs a
tool-schema change), and file export and import of these attributes.

#### Sample from another mesh, rotations and random values

A mesh can take its values from a second mesh, carry orientations as data and fill an attribute with seeded random numbers.
These are library functions of `src/mesh-attribute-sampling.js`, loaded on first use with `await loadAttributeSampling()` from
`src/mesh.js` so the core entry stays small. No recipe edit or agent tool reaches them yet.

- `sampleNearest(targetMesh, sourceMesh, { attribute, domain, as?, sourceDomain?, targetMatrix?, sourceMatrix? })` returns a copy
  of the target where every element of `domain` holds the value of the source attribute at the nearest source element, stored as
  `as` (default: the source name). A source element is a point, the middle of an edge, the centre of a face, or on the corner
  domain the point of that corner; the source domain is the one the attribute lives on. A tie goes to the lowest source index.
  The matrices are column-major 4x4 (16 numbers) and place each mesh in one shared space before distances are measured. The
  search uses a k-d tree: 99,856 target points against 99,856 source points took about 130 ms on an Apple M5 laptop.
- A rotation is a unit quaternion `[x, y, z, w]`, four floats per element stored like a colour, so `listAttributes` reports it as
  `color`; the rotation functions take its name. `setRotationAttribute(mesh, { name, domain, values | eulers | value })`
  normalises on write and refuses a zero quaternion. `quaternionFromEuler`, `eulerFromQuaternion` (radians, XYZ order),
  `quaternionFromAxisAngle`, `axisAngleFromQuaternion` and `normalizeRotation` convert one rotation, and
  `rotationFromNormalAndTangent(normal, tangent)` turns +z to the normal and +x to the part of the tangent across it.
  `convertRotationAttribute(mesh, name, { domain, from? })` moves it between domains by the table above, but each target sums the
  quaternions it collects with every one flipped to the side of the first (q and -q are one rotation) and normalises; an element
  nothing reaches gets `[0, 0, 0, 1]`.
- `randomAttribute(mesh, { name, domain, type, min?, max?, seed?, probability? })` fills `float`, `float2`, `float3`, `color`,
  `int`, `bool` or `rotation`. `min` and `max` are a number or one number per component (default 0 and 1; a colour keeps alpha 1
  unless you pass four numbers); an `int` takes whole numbers from `min` to `max`, both included; a `bool` is true with
  `probability` (default 0.5); a `rotation` is uniform over all orientations. Component `c` of element `i` is a hash of `i`, `c`
  and `seed` alone, so the same seed gives the same bytes and adding another attribute, or changing the other domains, never
  changes it.

`convertAttribute` refuses a rotation (it would average it as a colour) and points to `convertRotationAttribute`; the mark is kept on the data array, so an edit that rebuilds the array turns it back into a plain colour. The module reaches the attribute functions through `src/mesh-attribute-tools.js`, so load `src/mesh.js` before calling it.

A mesh that never calls these functions keeps its bytes.

#### Read, move and tag instances

After scattering copies of a part (rocks on a hill, leaves on a branch) you can read where each copy is, scale the ones near a
path, turn them to face a point, drop the ones under water and give each copy its own values, such as a colour tint or a random
phase. These are library functions of `src/instance-attributes.js`, loaded on first use with `await loadInstanceAttributes()` from
`src/mesh.js`. No recipe field or agent tool reaches them yet, and none of them changes its input: each returns a new set or mesh.
The same input gives the same bytes.

```js
const { instancesFromPlacements, alignInstances, filterInstances, randomInstanceAttribute, realizeInstances } = await loadInstanceAttributes();
let rocks = instancesFromPlacements(placements);           // [{ translation, rotation, scale }] from the instances node
rocks = filterInstances(rocks, (index, [x, y, z]) => y > 0); // keep the ones above water
rocks = alignInstances(rocks, { point: [0, 5, 0] });         // turn each one's y axis toward the point
rocks = randomInstanceAttribute(rocks, { name: 'tint', type: 'color', min: [0.4, 0.4, 0.4], max: [0.8, 0.7, 0.6], seed: 3 });
const mesh = realizeInstances(rocks, rockMesh);              // one mesh, tint on the points of each copy
```

### Snap to parts and rotate about a pivot

To land a part exactly on another, ask for the nearest vertex, edge, edge middle, face, face middle or grid point of some meshes, near a point or along a pointer ray. To turn or scale several parts about one point, pick the pivot: the middle of their bounds, their median, the last one's origin, each one's own origin, or a point you give. These are library functions of `src/snap-targets.js`, loaded on first use with `await loadSnapTargets()` from `src/mesh.js`. The search reads a spatial grid, so its cost follows the cells in use and not the radius, and a radius of any size answers like a small one. Up to 512 meshes and 500000 triangles; more throws a RangeError that says so.

```js
const { buildSnapIndex, snapPoint, transformAboutPivot } = await loadSnapTargets();
const index = buildSnapIndex([{ positions, indices, matrix: worldMatrix }]); // build once, query many times
const hit = snapPoint(index, { point: [0.9, 1.1, 1], radius: 0.5, targets: ['vertex', 'edge'] }); // { kind, point, distance, meshIndex, elementIndex }
const turned = transformAboutPivot({ mode: 'median', parts, rotate: [0, 0, 0.7071, 0.7071] });   // each part: position, rotation, scale
```

- An instance set is `{ count, positions, rotations, scales, attributes }`: `Float32Array`s of 3, 4 (a quaternion `[x, y, z, w]`)
  and 3 numbers per instance, and the attributes. `createInstances({ positions, rotations?, scales? })` builds one,
  `instancesFromPlacements` reads the placements the `instances` node makes, `readInstances` returns copies of the arrays and
  `placementsFromInstances` turns a set back into placements. Placements to a set and back again keep every byte.
- `transformInstances(set, { translate?, rotate?, scale? })` applies scale, then rotation, then translation. Each is a constant
  (`translate: [0, 1, 0]`, `scale: 2` or `[1, 2, 1]`, `rotate: [x, y, z, w]`), `{ values }` with one entry per instance (a scale
  may take one number per instance), or a function of `(index, position)` that returns the entry. A rotation turns the instance in
  place in world space, and a quaternion of any nonzero length is normalised.
- `alignInstances(set, { point | normals, axis? })` turns each instance by the shortest turn so its local `axis` (default
  `[0, 1, 0]`) points at `point`, or along its own entry of `normals` (3 numbers per instance). An instance that sits on `point`
  stays as it is.
- `filterInstances(set, mask)` keeps the instances where `mask` (one boolean or number per instance, or a function of
  `(index, position)`) is true, and keeps every attribute in step.
- `setInstanceAttribute(set, { name, type, values })` attaches `float` (1 number per instance), `vector` (3) or `color` (4:
  r, g, b, a) values; length and finiteness are checked. `randomInstanceAttribute(set, { name, type, min?, max?, seed? })` fills one
  with seeded random numbers (a number or one per component, default 0 and 1; a colour keeps alpha 1 unless you pass four
  numbers). Value `c` of instance `i` is a hash of `i`, `c` and `seed` alone. `removeInstanceAttribute(set, name)` drops one.
  Attributes survive every transform. A set holds at most 100000 instances and 16 attributes.
- `realizeInstances(set, sourceMesh, { maxVertices? })` copies the source mesh once per instance into one mesh, and writes every
  instance attribute on the points of its copy (a vector as `float3`, a colour as `color`). A copy whose scale mirrors it gets its
  faces flipped so they keep facing outward. The source mesh's own attributes are not carried over. The result is bounded by
  `maxVertices` (default 250000); more is an error that says how many vertices it would make. Load `src/mesh.js` before calling it.

#### Explode a mesh along particles, and turn particles into a mesh or instances

A wall can fly apart with each face carried by a particle, and a particle burst can become real geometry: one mesh with a copy of a
part at every live particle, or a list of 4 x 4 matrices for instances. These are library functions of `src/particle-explode.js`,
loaded on first use with `await loadParticleExplode()`. No recipe field, `scene_capabilities` entry or agent tool reaches them yet.
None of them changes its input and the same input gives the same bytes. They read the launch values and forces of a particle
system (`{ launches, forces?, scaleMode? }`, what `createParticleLaunches` in `src/particles.js` returns), so a seek to any time
repeats exactly. A system with `fields`, colliders or bounce keeps a step cache in its launches that every sample writes; use a
system without them when the particles must stay untouched.

```js
import { loadParticleExplode } from 'crucible/addons/mesh';

const { explodeMesh, particlesToMesh, particlesToInstances } = await loadParticleExplode();
const wall = explodeMesh(wallMesh, particles, { time: 0.8, pieces: 'faces', dead: 'keep' });
const sparkMesh = particlesToMesh(particles, pebbleMesh, { time: 0.8, orient: 'velocity' });
const matrices = particlesToInstances(particles, { time: 0.8, orient: 'spin' }); // [{ particle, matrix: 16 numbers }]
```

- `explodeMesh(mesh, particles, { time?, pieces?, dead?, spin?, maxVertices? })` splits the mesh into its faces (`pieces: 'faces'`,
  the default) or into face islands (`'islands'`: faces that share a vertex stay one piece). Each piece belongs to the particle
  whose launch point is nearest to the piece's centre; a tie goes to the lowest particle index. At `time` a piece has moved by what
  its particle has travelled since its birth, turned about its own centre by the particle's spin since birth (`spin: false` keeps
  it still) and scaled about its centre by the particle's size change over life (`scaleMode` of the particles: `shrink` or `grow`).
  A piece whose particle is not born yet stays where it was. A piece whose particle is dead is dropped (`dead: 'drop'`, the
  default) or kept where the particle died (`'keep'`); an error says so when nothing is left. The result holds the pieces' own
  vertices; the mesh's attributes are not carried over. At most 20000 faces, 4000 particles and `maxVertices` (default 250000).
- `particlesToMesh(particles, instanceMesh, { time?, size?, orient?, axis?, maxVertices? })` copies `instanceMesh` at each live
  particle with `realizeInstances`. The copy is as large as the particle (`size: 'particle'`, the default) or `size` (a number
  above 0) for all. `orient` is `'none'` (default), `'velocity'` (the copy's `axis`, default `[0, 1, 0]`, points the way the
  particle moves) or `'spin'`. The vertex count is checked before anything is built and no live particle is an error.
- `particlesToInstances(particles, { time?, size?, orient?, axis? })` returns `[{ particle, matrix }]` for the live particles, in
  particle order: `matrix` is 16 numbers, a 4 x 4 matrix in column-major order (translation at 12 to 14) that applies scale, then
  rotation, then translation. No live particle gives an empty list.

Uses:

- `{ "field": expression }` is a selection rule for any face edit: the faces where the expression is not 0.
- `set_position` (`select`, `position`, `offset`) is Blender's Set Position. `position` and `offset` are vector
  expressions evaluated on the input positions, so vertex order never matters. It moves the vertices of the selected faces.
- `displace` (`select`, `field`, `strength`, `midlevel`, `direction`) is Blender's Displace modifier with a field as
  the texture: each vertex moves by `(field - midlevel) * strength` along `normal` (default), `x`, `y`, `z` or a vector such as `[0, 1, 1]` (any nonzero length: it is
  normalized, and a negative vector moves the other way). The height is a field of the position, or a `source` read at the UVs.
  `displace` also takes `group`, the name of a vertex group: each move is scaled by the vertex's weight.
  Along `normal`, a vertex on a sharp edge (faces that bend apart by more than 60 degrees) moves to the meeting point of the
  offset planes of its sides, so the faces stay unfolded. The move fades to zero toward such an edge over a band, measured
  along the surface, twice as wide as the largest requested move, so a face eases into its rim instead of stepping up from it
  and the look does not change with the segment count; the rim's own inward move stays within half its shortest edge.
  Smooth surfaces are unchanged.
  `displace` needs a height: over MCP a `displace` with neither `field` nor `source` is refused at schema validation, before the engine runs.
  `displace` takes a `source` in place of `field` (give one, never both): `{ "material": "rock" }` reads the `height` output of
  that recipe material's graph, and `{ "image": "<catalog image ID>" }` reads the red channel of a catalog image as 0 to 1,
  with no colour decode. Both are sampled at the mesh UVs, the way a baked texture is: `u` runs left to right, `v` runs
  down the image, the image repeats, and a vertex on a UV seam takes the mean over its corners so the surface stays closed.
  The material needs `"mapping": "uv"`, and its height may not read a vertex group. A mesh without UVs is refused with a
  pointer to `uv_project`. Put `subdivide` before it so there are vertices to move, and read `normal` so the lit normals follow
  the new surface. Use a periodic height (`noise` tiles by default) on a mesh whose UVs wrap, such as a sphere, because a
  gradient from 0 to 1 across the seam tears it open. The same graph height then shades the bumps through the material's
  normal map and shapes the silhouette here, so the two cannot drift apart. It works on recipe mesh geometries and
  stack nodes, and an image source needs the host to decode that image, as a graph `image` node does. The image is filtered
  bilinearly, but the mesh only samples it at its vertices, so a steep or slanted ridge in a small mesh shows as a sawtooth
  along its crest: subdivide until a quad is no wider than a texel (a 256 pixel image on a plane wants about 256 segments),
  and expect faint terraces on a gentle slope, because an 8 bit image has 256 height steps.
  Displace when the silhouette or the shadow must change (a rock edge against the sky, a wall that casts relief). Bump is
  enough for fine grain on a flat or distant surface, and parallax for relief that is only seen from the front.

Cracks. On a grid sheet, a voronoi field with `output: "f2MinusF1"` and a negative `strength` gives a cracked surface:

```json
{ "format": "crucible.scene", "schemaVersion": 1,
  "geometries": [ { "id": "cracks", "type": "mesh", "base": { "type": "grid", "segments": 48 }, "edits": [
    { "op": "displace", "field": { "voronoi": { "scale": 4, "seed": 5, "output": "f2MinusF1" } }, "strength": -0.3 }
  ] } ],
  "materials": [ { "id": "clay", "color": [0.55, 0.45, 0.38], "roughness": 0.9 } ],
  "nodes": [ { "id": "slab", "geometry": "cracks", "material": "clay" } ],
  "camera": { "eye": [0, 1.1, 1.4], "target": [0, 0, 0], "fov": 45 } }
```

`f2MinusF1` is 1 at the cell centres and 0 on the borders, so the default positive `strength` raises a spike in every
cell; the negative `strength` inverts that value and sinks the centres, leaving the border network standing out as
cracks. Set `strength: 0.3` instead to see the default spikes next to them.
- Both are also stack nodes, so a late change reuses the cached earlier nodes.
- `store_attribute` (`name`, `type` of `number` or `vector`, `value`, `select`) writes a named point attribute from a field expression of that type, for the
  vertices of the selected faces; the others keep their value (0 in a new attribute). Unlike a group it holds any finite number or vector, with no 0 to 1 limit, and a
  mesh holds up to 16. A later edit reads it with the field input `{ "attr": "attribute", "name": "heat", "type": "number" }` (`type` `vector` reads three
  numbers, and `component` picks x, y or z), also inside the steps of a `repeat` or `simulate` zone. Like groups it is a point attribute, so edits and modifiers that
  keep or remap points carry it (`set_position`, `subdivide`), and a stack node that rebuilds the mesh (`mirror`, `array`) drops it (`mirror` keeps groups when `mirrorGroups` is set). Reading a missing name, or
  a number as a vector, is an error that says what to do. Over faces a field reads the average of the face's points.
- `vertex_group` (`name`, `select`, and one of `weight`, `field`, `gradient` or `measure`) writes the weights, 0 to 1, of a named group for the
  vertices of the selected faces; the others keep theirs (0 in a new group). `gradient` is `{ "axis": "y", "range": [0, 1], "weights": [0, 1] }`,
  a straight blend between the weights at the two ends of the range along the axis. Up to 32 groups. `displace` reads one with
  `group`, and a cloth sheet holds the vertices of weight 0.5 or more with `pinGroup` (see [physics.md](physics.md)). Groups are
  point attributes: run `vertex_group` after the shape edits, because a stack node that rebuilds the mesh (`mirror`, `array`) drops them.
  `measure` fills the group from the mesh itself, so a mesh with no UVs can tell an edge from a cavity: `curvature` (`gain` 2, 0.1 to 16) is 0.5 on a flat
  surface, above it on a convex bulge and below it in a concave dent; `edge` (`angle` 30 degrees, 1 to 179) is 1 on a convex fold at or past the angle and 0
  elsewhere, and a concave fold gives 0; `occlusion` (`rays` 32, 1 to 128; `distance` in metres, default a quarter of the bounding box diagonal; `seed` 0) is the
  share of cosine-weighted rays from the vertex that hit the mesh within `distance`, 1 deep in a cavity. All three are deterministic: the same mesh and seed give
  the same bytes. Occlusion casts at most 2 million rays in all and names the fix when a `select` holds too many vertices; it needs vertices where the detail is, so
  cut the mesh first (`subdivide_edges`). Edge wear needs the geometry to carry the fold: bevel the edge and cut the faces so a vertex sits on it.
- `vertex_color` (`select`, and one of `color`, `field` or `gradient`) sets the corner colors of the selected faces. `color` is
  `[r, g, b]` from 0 to 1, `field` a vector expression of the vertex, and `gradient` is `{ "axis": "y", "range": [0, 1], "colors": [[0, 0, 1], [1, 0, 0]] }`.
  `gradient` can also follow a vertex group instead of an axis: `{ "group": "wear", "colors": [dirt, paint, metal] }` blends two colors from weight 0 to 1, or three at
  weights 0, 0.5 and 1, so `curvature` gives dirt in the dents, paint on flat faces and bare metal on the convex edges.
  The renderer multiplies the material color by it and a GLB export writes it as `COLOR_0`. Faces not selected stay white until painted.
- Material `wear` makes a group drive the material per pixel instead of tinting it: `"wear": { "mask": "edge", "metal": { "color": [0.56, 0.57, 0.58], "metallic": 1, "roughness": 0.3 }, "dirt": { "mask": "cavity", "color": [0.05, 0.04, 0.03], "roughness": 0.9 } }`.
  The material's own `color`, `metallic` and `roughness` are the paint. Where the `mask` group is high the pixel turns to the metal layer; where the `dirt.mask` group is high it turns to dirt, which
  removes metal and raises roughness. `threshold` (0.5) and `softness` (0.25, 0.001 to 0.5) set where and how sharply each mask switches (`dirt` has its own). Both masks must be vertex groups of the node's mesh;
  a name that is not one is an error that lists the groups. The two weights travel in the fourth vertex colour component with 11 bits each, so no attribute is added and a material without `wear` renders as before.
  It needs a mesh without baked floor sky visibility, and the rasterizer only: a GLB export keeps the paint.
- `instances` on a recipe node repeats its geometry at points; see [agent-scene.md](agent-scene.md#instances-on-points).

Blender comparison: `tests/blender-golden.test.js` runs `set_position` against a Geometry Nodes Set Position node
and `displace` against the Displace modifier, with a constant and with a Blend texture, and the vertex positions
match within 1e-3. `noise` has no direct match, because Blender's noise texture is a different function; the fields
in those cases use only arithmetic and position.

### Bevel

`bevel` rounds or chamfers edges or vertices, as an edit or as a stack node:

| Field | Meaning |
| --- | --- |
| `affect` | `edges` (default) or `vertices` |
| `edges` | `{ "between": [faceRule, faceRule] }` (the rim between two regions, for example top and side), `{ "angle": 30 }` (edges bending at least this many degrees; the default), `{ "boundaryOf": faceRule }`, or `{ "all": true }`; `{ "edges": [[a, b], ...] }` bevels the edges between those vertex pairs |
| `verts` | Vertex rule when `affect` is `vertices`: `{ "all": true }`, `{ "vertices": [...] }`, `{ "valence": n }`, or `{ "inside": { min, max } }` |
| `width` | Distance from the edge into each neighbouring face (interpreted per `offsetType`) |
| `segments` | 1 to 16; 1 is a flat chamfer, 3 or more reads as round |
| `profile` | 0.5 is a circular arc (default), 0.25 is flat, 1 is square, and below 0.25 is concave. Values above 0.99 are capped at 0.99, because at 1 every ring point lands on the corner and the faces have no area; the result reports `profile` and `profileClamped`, also in the edit result |
| `clampOverlap` | Default true: shrink `width` so neighbouring bevels cannot cross; the result reports `clamped` and the `width` used |
| `offsetType` | `offset` (default), `width`, `depth`, `percent` or `absolute` |
| `vmeshMethod` | `grid_fill` (default, quad-grid corner patches) or `cutoff` (planar cutoffs at corners) |
| `miterOuter` | `sharp` (default), `patch` or `arc` |
| `miterInner` | `sharp` (default) or `arc` |
| `spread` | Arc miter spread distance when `miterOuter` or `miterInner` is `arc` |
| `loopSlide` | Default true: slide along adjacent non-beveled edges when present |
| `markSeam` | Mark bevel boundary edges as UV seams (`seam` edge attribute) |
| `markSharp` | Mark bevel boundary edges sharp (`sharp` edge attribute) |
| `useWeights` | Scale bevel width per edge using the `bevel_weight` edge attribute when present |
| `profile` as a list | Instead of the number, a custom curve: 2 to 32 points `[x, y]` in the unit square from `[0, 1]` (on the first face) to `[1, 0]` (on the second), x never decreasing and y never increasing. The corner of the original edge is `[1, 1]`, so `[[0, 1], [1, 0]]` is the chamfer and `[[0, 1], [1, 1], [1, 0]]` keeps the edge sharp. The `segments` ring points sit at equal steps along the length of the curve. The result's `profile` is where the curve crosses the diagonal, squared, which the corner patches and the overlap clamp use. A curve that dips far inside the chamfer line can leave the quads of a corner where three bevelled edges meet slightly non-planar, because those patches follow only that number |
| `hardenNormals` | Default false. Writes the corner attribute `normal`: every flat face that existed before the bevel keeps its face normal, so it shades flat right up to the bevel. A new vertex that sits on an old face takes that face's normal, and a vertex inside the bevel takes the average of the new faces around it, so the bevel blends from one face to the other. A curved old face keeps its smooth normals. Make `hardenNormals` the last edit that changes the shape: a later edit does not recompute the attribute, a non-uniform scale does not update it, and `smoothAngle` has no effect once the mesh has it. A later bevel on a mesh that has the attribute keeps the existing normals and gives only the corners it adds the same rule |
| `faceStrength` | Default false. Writes the face attribute `face_strength`: 0 (weak) on the new faces. A mesh with no `face_strength` gets 2 (strong) on every face that existed before; one that has the attribute keeps its values on the old faces. `weighted_normal` with `faceInfluence: true` reads it, so put that modifier after the bevel and the strong faces decide the shading |
| `material` | A material slot, 0 to 15. Points the new strip and corner faces at that slot (the `material_slot` face attribute); old faces keep their slot. The new faces are also tagged `<name>.strip` and `<name>.corner`, so `tag` and `material_slot` edits can select them by name |

The options above are off by default, and a bevel without them is unchanged. A cube with a custom profile, flat shading up to the bevel and the new faces in slot 1 (the same fields work in an edit or a stack node):

```js
import { box } from 'crucible';
import { meshFromGeometry, applyMeshEdits } from 'crucible/addons/mesh';

const { mesh } = applyMeshEdits(meshFromGeometry(box(0, 1)), [{
  op: 'bevel', edges: { all: true }, width: 0.1, segments: 4,
  profile: [[0, 1], [0.5, 0.8], [1, 0]], hardenNormals: true, faceStrength: true, material: 1,
}]);
```

Over MCP these fields reach the backend today: `scene_create` recipes, `mesh_edit` and `mesh_stack` accept them (probed with an in-memory client), and the backend checks every value and names it in the error (a curve needs 2 to 32 points, `material` a whole number from 0 to 15). `scene_capabilities` does not list these options yet, so an agent learns them from this guide.

Only edges with two consistently wound faces bevel. Each beveled edge becomes a strip of `segments` quads following a superellipse around the original edge (tag `<name>.strip`). Where beveled edges meet at a vertex, the gap is filled (tag `<name>.corner`) with a quad-grid corner patch (`grid_fill`) or planar cutoff (`cutoff`). All 7 Bevel cases in `tests/fixtures/blender/golden.json` match with zero entries in `tests/fixtures/blender/differences.json`. Edges between strip segments render smooth when the bend per segment is under the mesh's `smoothAngle`; with 2 segments on a right angle (45 degrees each), raise `smoothAngle` or use 3 or more segments.

### Loop cut

`loop_cut` adds loops across rings of quads, as Blender's Loop Cut:

| Field | Meaning |
| --- | --- |
| `edges` | Edge rule picking the ring to cut across: `{ "along": [x, y, z], "maxAngle": 10 }` picks edges parallel to a direction (`along: [0, 1, 0]` cuts around a box horizontally), or `between`, `angle`, `boundaryOf`, `all`, `edges` (vertex pairs) as for bevel |
| `cuts` | 1 to 16 loops per ring, evenly spaced |
| `factor` | With one cut, its position from each ring's low side, strictly between 0 and 1 (default 0.5) |

From each selected edge the ring is walked across quads to the opposite edge, until it closes or meets a face that is
not a quad. Every ring edge is split at the same fractions from the ring's low side (the end of the first seed edge
with the lower coordinate along it), and every quad in the ring is split into bands tagged `<name>.band-0` (low side)
to `<name>.band-<cuts>`; bands keep the quad's other tags. Faces beside an open ring get the new points on their
shared edges, so no T-junctions appear. Corner UVs and colours are interpolated at the new points, and point attributes
(vertex groups too) blend by the cut fraction, with integer values taken from the low end. Rings that cross
each other in one edit are refused; cut them in separate edits. The result reports `rings`, `closedRings` and
`splitEdges`.

A typical sequence: `loop_cut` with `cuts: 2`, then `extrude_individual` or `extrude_face_region` with
`alongNormals` on `<name>.band-1` to raise a belt around the middle.

### Cutting tools

These edits cut, join, fill and merge faces. Each tags the faces it makes with `<name>.<tag>`, and each result passes
`validateTopology`. Edge rules (the `edges` field) are those of bevel and loop cut, plus `{ "open": true }` for
boundary edges (those with one face) and `{ "open": { "inside": { "min": [x, y, z], "max": [x, y, z] } } }` for the
boundary edges whose midpoint is in a box, which picks one hole among several.

| Edit | Fields | Tags | What it does |
| --- | --- | --- | --- |
| `fill_holes` | `sides` | `fill` | Caps each closed boundary loop with one polygon; `sides` skips loops with more edges. |
| `make_face` | `vertices` (2 to 4096 distinct indices) | `fill` | Makes one polygon face from 3 or more picked vertices (closing a boundary loop, chain or planar cycle with consistent winding), or splits a shared face with an edge between 2 non-adjacent vertices. |
| `dissolve_faces` | `select` | `merged` | Merges connected selected faces into one polygon each. |
| `dissolve_edges` | `edges`, `removeStraight` (default false) | `merged` | Merges the two faces beside each selected edge. Boundary edges are ignored. With `removeStraight` a vertex the dissolve leaves with two edges goes too, so a dissolved loop leaves clean polygons; the result lists `removedStraight`. |
| `dissolve_verts` | `verts` | `merged` | Removes vertices: a vertex with two edges just leaves its faces, one with more merges the faces around it. |
| `dissolve_limited` | `edges` (default all), `angle` (default 5) | `merged` | Dissolves edges whose faces bend by at most `angle` degrees, then the straight vertices left behind. |
| `bisect_plane` | `point`, `normal`, `distance`, `clearInner`, `clearOuter`, `fill` | `inner`, `outer`, `cap` | Cuts at a plane. `clearInner` removes the side behind the normal, `clearOuter` the side in front. `fill` caps the cut; with both sides kept the halves separate into two closed shells. |
| `bridge_edge_loops` | `edges`, `segments`, `twistOffset`, `merge`, `mergeFactor`, `smoothness`, `profileFactor`, `profileShape` (see [Bridge, subdivide edges and grid fill options](#bridge-subdivide-edges-and-grid-fill-options)) | `bridge` | Joins exactly two boundary loops with the same edge count by a strip of quads, `segments` deep. |
| `subdivide_edges` | `edges`, `cuts`, `smoothness`, `cornerFill` (see [Bridge, subdivide edges and grid fill options](#bridge-subdivide-edges-and-grid-fill-options)) | `split` | Splits each selected edge into `cuts` + 1 pieces. Quads with two opposite edges split become bands, with four split a grid, and any other face keeps one n-gon with the new points inserted. |
| `grid_fill` | `edges`, `span`, `offset` (see [Bridge, subdivide edges and grid fill options](#bridge-subdivide-edges-and-grid-fill-options)) | `fill` | Fills each closed boundary loop of an even number of edges (4 or more) with a grid of quads, up to 65,536 grid vertices. |
| `knife_project` | `path`, `direction`, `through` (default true), `close` (default false) | `cut` | Cuts along a polyline of object-space points projected along `direction` (`through: false` skips faces pointing along `direction`; `close: true` closes the polyline into a loop). |
| `connect_verts` | `vertices` (2 to 4096 distinct indices in pick order) | `cut` | Connects consecutive vertex pairs across shared faces directly or by walking across intermediate faces along the surface. |
| `merge_verts` | `vertices` (2 to 4096 distinct indices, in pick order), `at` (`center`, `first`, `last` or `collapse`, default `center`) | none | Merges the picked vertices into one: at their centre, at the first or at the last one listed, or with `collapse` each group joined by edges between picked vertices into one vertex at its own centre. Faces left with fewer than three corners or a repeated vertex, and faces that repeat another face, are removed; it throws when no face is left. The result lists `mergedVertices` and `removedFaces`. |
| `flip_edge` | `edges` (edge rule) | none | Turns each selected interior edge shared by two triangles so it spans the opposite corners. |
| `extrude_verts` | `verts` (vertex rule), `offset`, `name` | none | Duplicates each selected vertex translated by `offset` and links each copy to its source with a wire edge. |
| `intersect` | `select` (optional face rule), `name` | `cut` | Splits crossed faces along triangle-triangle intersections (selected vs unselected faces, or self-intersections when `select` is omitted) with shared edge vertices so no T-junctions appear. |

`dissolve_verts` rules: `{ "all": true }`, `{ "vertices": [indices] }`, `{ "valence": 2 }` (vertices with exactly that many
neighbours) or `{ "inside": { "min", "max" } }`. `dissolve_edges`, `dissolve_verts` and `dissolve_faces` refuse a merge
that would leave a face with a hole or pinch it. `bisect_plane` throws when the plane misses every face, and when a face
is crossed more than twice (a concave face); split it first. `bridge_edge_loops` aligns closed loops at the rotation with
the shortest total distance, then turns them by `twistOffset` vertices. A knife stretch that starts or ends inside a face
makes no cut, and a face that runs along `direction` is not split (its edge points are still inserted). The sizes of
`subdivide_edges` are checked before it allocates.
Points these edits insert on an edge (`subdivide_edges`, `bisect_plane`, `knife_project`, `bridge_edge_loops` rows) take the blend of vertex groups and other point attributes of the edge's two ends, and the inner points of a `subdivide_edges` grid blend all four corners. The inner points of `grid_fill` and the bend points of a knife stroke inside a face start at 0.

Open boundaries reported by lint (`boundary-edge`) are fixed with `fill_holes`. Names follow `bmesh.ops`
(`holes_fill`, `dissolve_*`, `bisect_plane`, `bridge_loops`, `grid_fill`, `subdivide_edges`) where the meaning matches, and
`point` and `normal` are Blender's `plane_co` and `plane_no`.

### Reshaping tools

These edits change how a surface is divided or shaped. Elements are visited in index order and ties break toward the
lower index, so the same input always gives the same bytes. Faces they keep carry their tags and attributes.

| Edit | Fields | Tags | What it does |
| --- | --- | --- | --- |
| `poke` | `select`, `offset` (default 0), `relative` | `poke` | Replaces each selected face with a triangle fan around a centre vertex at the face's average point, moved `offset` along the face normal (times the face's average corner distance when `relative`). |
| `dual` | none | `dual` | One vertex at each face centre and one face around each vertex, wound the same way as the original. Needs a closed mesh with consistent winding; the new faces carry no attributes. |
| `tris_to_quads` | `select`, `angle` (default 40), `shapeAngle`, `compareSeam`, `compareSharp`, `compareMaterial` (see [Inset, triangulate and tris to quads options](#inset-triangulate-and-tris-to-quads-options)) | `merged` | Joins adjacent selected triangles whose normals differ by at most `angle` degrees into convex quads, the most rectangular pairs first; each triangle joins once. |
| `symmetrize` | `axis` (default x), `keep` (`positive` or `negative`), `distance` | `mirrored` | Cuts faces that cross the plane through the origin, drops the other half and mirrors the kept half. Left and right (top and bottom, front and back) tags swap on the mirrored half. |
| `scale_elements` | `select`, `scale` (above 0) | none | Scales each group of selected faces that share a vertex about the group's average vertex position. Unselected neighbours follow along shared vertices. |
| `extrude_edges` | `edges`, `offset` | `side` | Copies the vertices of the selected edges, moves the copies by `offset` and joins each edge to its copy with a quad. Select a surface boundary with `{ "open": true }`. |
| `split_edges` | `edges` | none | Opens the surface along the selected edges: the faces on each side stop sharing the edge's vertices, which are copied once per group of faces that still meet around them. Faces keep their tags and attributes, and a copied vertex keeps the point attributes (vertex groups too) of the vertex it was copied from; the result has boundary edges. |
| `delete_loose` | none | none | Removes every vertex that no face uses (the lint problem `loose-vertex`). Point attributes of the kept vertices stay. Fails when there is none. |
| `flatten` | `verts`, `normal`, `factor` (0 to 1, default 1) | none | Moves the selected vertices toward the plane through their average point. `normal` is the plane direction; without it the area-weighted normal of the faces whose vertices are all selected is used. |

| `unsubdivide` | none | none | Reverses one Catmull-Clark level: the original vertices and the coarse faces they make (n-gons too) are kept, every face point and edge point is dropped. The survivors stay where they are, so the smoothing is not undone. Fails, naming the quad that breaks the pattern, when the mesh has a non-quad face or is not one level of subdivision. |
| `circularize` | `verts`, `factor` (0 to 1, default 1), `regular` (default true) | none | LoopTools Circle: each closed loop of selected vertices (every vertex with exactly two selected neighbours) lands on a circle in the loop's best plane, centred on its average point, with the average distance as radius. `regular` spaces the vertices evenly from the first; otherwise each keeps its own angle. Topology is unchanged. |
| `to_sphere` | `verts`, `factor` (0 to 1, default 1) | none | Moves the selected vertices toward the sphere around their average point whose radius is their mean distance from it. A vertex at that point stays. Topology is unchanged. |
| `shear` | `verts`, `axis`, `along`, `factor` (-100 to 100), `pivot` (library only) | none | Slides each selected vertex along `axis` by `factor` times its distance from the selection's average point along `along` (a different axis), or from `pivot`, a point in the mesh local space, so a box leans over. `pivot` and `alongNormals` work through the library and recipes; the `mesh_edit` tool schema does not take them yet. |
| `shrink_fatten` | `verts`, `distance`, `even` (default false) | none | Moves the selected vertices `distance` along their vertex normals; a negative distance shrinks. With `even`, vertices where faces meet at an angle move farther so each face plane shifts by `distance`. |
| `randomize` | `verts`, `amount` (0 to 1000), `seed` (whole number, default 0), `alongNormals` (default false, library only) | none | Offsets each selected vertex by a uniform random amount from `-amount` to `amount` on every axis. With `alongNormals` the offset is one signed distance along the vertex normal. The same seed gives the same bytes, and vertices at one position (a seam) move together. |
| `shade_flat`, `shade_smooth` | `select` | none | Marks every edge of the selected faces sharp (`shade_flat`) or clears the mark and sets `smooth` (`shade_smooth`) in the edge attributes corner normals read. Neighbouring unselected faces share those edges. Geometry is unchanged. |
| `duplicate_elements` | `select`, `offset` (default none), `name` | `<name>.copy` | Copies the selected faces in place as new faces on new vertices, moved by `offset`. The copies keep the face attributes and tags and add the tag `<name>.copy`. |
| `repair` | none | none | Runs merge by distance (0.0001), delete loose vertices, fill closed holes and recalculate normals in that order. The result reports `mergedVertices`, `removedFaces`, `removedLooseVertices`, `filledHoles` and `flippedFaces`; a step with nothing to do reports 0. |
| `mark_edge` | `edges`, `seam`, `sharp`, `crease` (0 to 10), `bevelWeight` (0 to 1) | none | Writes persistent edge attributes (`seam`, `sharp`, `crease`, `bevel_weight`) onto selected edges; `uv_unwrap`, `cornerNormals`, `subdivide` and weighted `bevel` read them when present. |
| `slide` | `edges` or `verts`, `factor` (-1 to 1 when clamped), `clamp` (default true), `even`, `flipped` | none | Slides selected edges or vertices along adjacent rail edges (`even` uses uniform distance matching the shortest rail). |
| `rip` | `edges` or `verts`, `offset`, `fill` (default false) | `fill` | Tears open interior edges or vertices, shifts the detached side by `offset`, and optionally bridges the gap when `fill` is true and `offset` is non-zero. |
| `spin` | `select` or `edges`, `center`, `axis`, `angle` (default 360), `steps` (1 to 256, default 12), `dupli`, `autoMerge` (default true) | `spin`, `cap` | Revolves selected faces or edges around `(center, axis)` in `steps` increments (`dupli` copies; `autoMerge` welds closed 360 revolutions). |

`dual` and `symmetrize` leave a closed surface closed. `extrude_edges` on interior edges adds a fin, so a closed
mesh is no longer closed afterwards. `extrude_vertices` is not offered: a mesh derives its edges from faces and cannot
hold a loose edge. The size of `poke`, `split_edges` and `extrude_edges` is checked before they allocate. The `meshEdit.<op>`
capabilities topic lists the exact fields.

### Edit custom normals in code

A mesh can store one shading normal per corner in the corner attribute `normal`. The viewer and the GLB export use it as written, so a face can look hard without splitting a vertex, or a vertex can point at a light. `normal_edit` and `weighted_normal` already write that attribute for the whole mesh. Eight library functions edit it on a selection of faces or vertices. `loadCustomNormals()` from `crucible/addons/mesh` loads them on first use. They return a new mesh and never change the one you pass, and every normal they write is unit length. No recipe edit, stack node or MCP tool reaches them today, and `scene_capabilities` does not list them, so an agent cannot call them over MCP.

| Function | What the selected corners get |
| --- | --- |
| `resetNormals(mesh, selection)` | The automatic normal back. Resetting every corner removes the attribute, so the mesh builds exactly as one that never had custom normals. |
| `averageNormals(mesh, selection, { weight })` | One normal per vertex across the selected faces, weighted by `area`, corner `angle` (default) or `plain`. |
| `setNormalsFromFaces(mesh, selection)` | The normal of their own face. |
| `copyNormal(mesh, { corner } or { vertex })`, `pasteNormal(mesh, selection, normal)` | Read one normal, write one direction to a selection. |
| `pointNormalsAt(mesh, selection, target, { away })` | A direction at the point `target`, or straight away from it. |
| `smoothNormals(mesh, selection, { factor, iterations })` | A blend toward the average normal of the vertices one edge away: `factor` 0 to 1 (default 0.5), `iterations` 1 to 64. |
| `flipNormals(mesh, selection)` | The opposite direction. |

A selection is `{ faces: [0, 3] }` or `{ vertices: [5] }`: the corners of those faces, or every corner at those vertices. Corners outside it keep their normal. The first edit of a mesh that has none writes the automatic normal into every other corner, split across edges that bend more than `smoothAngle` degrees (default 30, the recipe default); pass the angle your mesh builds with. A degenerate face, a vertex whose faces cancel to a zero sum, or a target on the vertex itself cannot give a direction: that corner keeps its automatic normal and the returned `report` counts it in `fallbackCorners` (`degenerateFaces` counts faces with no area). The report also holds `selectedCorners` and `changedCorners`.

```js
import { loadCustomNormals } from 'crucible/addons/mesh';

const { averageNormals, pointNormalsAt, smoothNormals } = await loadCustomNormals();
const { mesh: roundedMesh, report } = averageNormals(mesh, { faces: [0, 2, 4] }, { weight: 'area' });
const { mesh: litMesh } = pointNormalsAt(roundedMesh, { vertices: [0, 1] }, [0, 5, 0]);
const { mesh: softMesh } = smoothNormals(litMesh, { faces: [0, 2, 4] }, { factor: 0.5, iterations: 3 });
```

Custom normals reach the exported GLB `NORMAL` accessor when the mesh geometry is built with `extractRender`.

### Subdivide

`subdivide` supports `catmull_clark` (default, accelerated in Rust/WASM when built) and `simple` (`mode`) subdivision up to 4 levels, as an edit or as a stack node. Every n-gon becomes n quads, so faces multiply by about 4 per level.

| Field | Meaning |
| --- | --- |
| `levels` | 1 to 4 (default 1) |
| `mode` | `catmull_clark` (default) or `simple` (midpoints without moving vertices) |
| `crease` | Edge rule for creased edges, the same rules as bevel, for example `{ "angle": 60 }` for the rims of a cylinder |
| `sharpness` | 0 to 10 (default 10), only with `crease`. A crease stays fully sharp for that many levels; a fraction blends the smooth and sharp rules |
| `boundarySmooth` | `keep_corners` (default, pins 2-edge boundary corners) or `all` (smooths open boundaries too) |
| `uvSmooth` | `linear` (default, linear UV interpolation), `keep_corners` (Catmull-Clark UV smooth keeping UV island corners pinned) or `all` |

Open boundary edges stay sharp unless `boundarySmooth` is `all`. Faces keep their tags, and non-UV corner attributes blend linearly. Edge attributes follow each half of a split edge. Point attributes carry over: an edge point averages its two ends and a face point the face's corners, while integer and boolean values take the first source instead. The size is checked before anything is built, so `levels: 4` on a mesh that would pass the face limit fails with the counts instead of running. Put `subdivide` before `uv_unwrap`.

#### Vertex crease

A mesh may carry a point attribute `crease` that keeps a vertex sharp while it subdivides. `setVertexCrease(mesh, { selection, value })` writes it (0 to 10, the same scale as the edge crease; 0 clears it). A vertex with a crease of 1 or more stays in place for that level, like a corner; a fraction blends the smooth position and the corner position. The value drops by one per level, so a crease of 3 holds a corner for 3 levels; the vertices a level adds start at 0. On a cube with corners at plus or minus 1, one level moves an uncreased corner to 5/9 of the way out, and a crease of 0.5 puts it halfway between that and the corner, at 7/9. A mesh without the attribute subdivides to the same bytes as before. A vertex crease sends `subdivide` through the JavaScript path, not the Rust/WASM accelerator. Library only: no recipe field or MCP field sets it yet, and nothing exports it (the edge crease is not exported either), but ops that keep point attributes carry it.

```js
import { loadShapeBlend } from 'crucible/addons/mesh';

const { setVertexCrease } = await loadShapeBlend();
const { mesh: creased } = setVertexCrease(cube, { selection: { vertices: [0] }, value: 3 });
```

#### Limit surface and the `keep_boundaries` UV mode

`loadSubdivisionLimit()` gives `subdivideSmooth(mesh, options)`, which takes every `subdivide` option and two more. It is library only: the `subdivide` edit, the stack node and the MCP tools do not take these two, and `scene_capabilities` does not list them.

- `limitSurface: true` moves every vertex of the last level onto the Catmull-Clark limit surface, so the 26 vertices of a cube at level 1 land within 0.005 of where level 4 puts them (a side-2 cube corner goes to 1/2 of each coordinate). Use it when the last level is the one you keep (a bake target, a collision shell, a low level that must match a deep one) and skip it when you will subdivide again, because a limit mesh is no longer a control mesh. The default is `false` and the output is then the same bytes as `subdivideMesh`.
- `uvSmooth` takes one more value, `keep_boundaries`.

| `uvSmooth` | Inside an island | Island border (mesh boundary or seam) |
| --- | --- | --- |
| `linear` (default) | linear | linear |
| `keep_corners` | smoothed | smoothed along the border, but a corner that has one face stays |
| `keep_boundaries` | smoothed | every border point stays put and the new points between them are midpoints, so the border keeps its exact shape |
| `all` | smoothed | smoothed along the border, corners included |

Islands are found from corner UV values: an edge joins two faces into one island only when both faces give its two ends the same UV (within 1e-6). `keep_boundaries` runs a second pass over the UVs only, so it costs several times the plain cost (measured once: 480 ms against 82 ms for the default `linear` mode at 4 levels on 1024 quads), and it leaves a mesh without a two-value `uv` corner attribute as it is.

The limit uses the standard masks on the last level, where every face is a quad. An interior vertex of valence n (2 or more, where every face around it is a quad) with edge neighbours e and face-diagonal neighbours f goes to (n² v + 4 Σe + Σf) / (n (n + 5)). A vertex on two sharp edges, such as an open boundary or a crease, goes to (4 v + a + b) / 6 along them. A vertex on three or more sharp edges stays, and so does a one-face boundary corner unless `boundarySmooth` is `all`. Simplifications: an edge counts as sharp at the limit while its crease value minus `levels` is at least 1, and any smaller semi-sharp crease takes the smooth mask, without the blend a full crease evaluation would give. The result therefore jumps once as `levels` grows past the crease value: a crease of 1.5 on a cube of side 1 puts a corner at 0.375 per coordinate at level 1 and at 0.40625 from level 2 on, a step of about 0.03 per coordinate. A vertex on exactly one sharp edge (a dart) also takes the smooth mask, which is close but not exact: on a 3 x 3 grid with one raised centre and one creased edge the centre lands 0.009 from the true limit at level 1 and 0.0003 at level 4 (the height is 1). Normals are not computed from tangent masks; they come from the same place as for any mesh. The limit needs `catmull_clark`; `mode: 'simple'` with `limitSurface: true` is refused.

```js
import { loadSubdivisionLimit } from 'crucible/addons/mesh';

const { subdivideSmooth } = await loadSubdivisionLimit();
const smooth = subdivideSmooth(mesh, { levels: 2, limitSurface: true, uvSmooth: 'keep_boundaries' });
```

Blender comparison (`tests/fixtures/blender`): vertex, edge and face counts, face sizes, area and every vertex match a
Subdivision Surface modifier (limit surface off, Keep Corners) at levels 1 to 3 on a cube, an open grid and a cylinder
with n-gon caps, with creases of sharpness 10, 2 and 0.5. A crease of sharpness s is Blender's crease sqrt(s / 10).
Volume differs by under 1% on four cases, because it is measured on bent quads from each quad's first corner.

Timing, measured on this machine: one level on a 100,489-quad grid takes about 225 ms (402k faces out), and about 390 ms
with a crease on every edge. That is fast enough that Crucible does not keep a stencil table; a stack node reuses its cached
result until an earlier node changes.

### Decimate, remesh and levels of detail

`decimate` supports three modes (`mode`): `collapse` (default, with `ratio` above 0 and at most 1) reduces the triangulated mesh by quadric edge collapse (accelerated in Rust/WASM when enabled) keeping open boundaries, tag borders, and optional `delimit` barriers (`normal`, `material`, `seam`, `sharp`, `uv`) with `angleLimit` (0 to 180, default 30) and `allBoundaries` while preserving `material_slot`, corner `uv`, `seam`, `sharp`, and `tag:*`; `planar` dissolves coplanar edges within `angleLimit` degrees (0 to 180, default 5) respecting the same `delimit` barriers and `allBoundaries`; and `unsubdivide` reverses Catmull-Clark subdivision steps (`iterations` 1 to 16, default 2). `decimateMesh(mesh, options)` is the same in code, and `simplifyGeometry` shares the synchronous WASM SIMD edge-collapse accelerator when installed.

```js
import { decimateMesh } from 'crucible/addons/mesh';

const reduced = decimateMesh(mesh, {
  ratio: 0.25,
  delimit: ['material', 'seam', 'sharp', 'uv'],
  angleLimit: 30,
});
```

Collapse mode also takes two options that keep part of the mesh as it is:

- `group` names a vertex group whose weights scale how much each region is reduced: weight 1 reduces as usual, a smaller weight raises the cost of collapsing there, and weight 0 never collapses, so those vertices all stay. `invertGroup: true` flips the weights, as on the other modifiers. An unknown group name throws and lists the groups the mesh has.
- `symmetry` (`x`, `y` or `z`) keeps a mirror-symmetric mesh symmetric across the plane through the origin that is normal to that axis: every collapse is paired with its mirror collapse, and vertices on the plane stay on it. A collapse that cannot be paired is skipped, so the result can stop above the `ratio`. Vertices without a mirror partner collapse alone. Triangles must mirror too, so quads that split into triangles along a diagonal that does not mirror give fewer pairs.

With both options a vertex of weight 0 holds its mirror partner too, since a collapse on one side needs the same collapse on the other. `planar` and `unsubdivide` modes refuse `group`, `invertGroup` and `symmetry`.

A group or a symmetry runs the JavaScript collapse, not the Rust/WASM one. Both options work as an edit and as a stack node. `scene_capabilities` does not list them yet, and the MCP tool schemas are unchanged; the open `decimate` record passes them through.

```js
decimateMesh(mesh, { ratio: 0.4, symmetry: 'x' });
decimateMesh(mesh, { ratio: 0.4, group: 'keep', invertGroup: true });
```

`remesh` (`mode`: `voxel` default, `blocks`, `smooth` with `smoothIterations` 0..8, `sharp` with `sharpness` 0..2, or `soup` with optional `shellThickness` >= 0; `voxelSize`, or `resolution` cells along the longest side up to 256) samples a signed distance field to the surface on a grid (accelerated in Rust/WASM) and builds a closed quad surface. The first four modes require a closed, outward-facing mesh: an inside-out mesh (lint `inverted-part`) fails with a `flip_normals` hint, and cells away from the triangle narrow band take their sign from a flood fill. `soup` mode accepts open, inverted, or self-intersecting polygon soups directly: with `shellThickness` left at `0`, it uses Barill fast winding numbers to close cracked/inverted solids while preserving sharp corners (`sharpness`) and automatically switches open thin sheets to a hybrid per-triangle Prism/L2 shell offset (`shellThickness` controls wall thickness directly when positive). The grid is checked before it is allocated (256 per side, 16,777,216 cells). The result carries no tags or attributes, and a grid that cannot close the surface fails instead of returning a damaged mesh. Where a thin, bumpy surface leaves a saddle face (four crossing edges), the cell vertices are split into one copy for each sheet, paired by the shared inside point or, for a concave saddle, the shared outside point, so every edge joins exactly two quads. When neither pairing separates the sheets, remesh fails with an error that asks for another `voxelSize` instead of returning the four-quad edge. The `sdf` geometry splits saddles the same way and asks for another `resolution`, or for parts that overlap instead of touching at an edge, when it cannot separate them.

After building the grid surface, `remesh` can apply three deterministic steps in order.

1. `relaxIterations` (0 to 8, default 0) evens out the quads. Each pass moves each vertex toward the mean of its neighbours, then projects it back onto the input.
2. `adaptivity` (0 to 1, default 0) merges neighbouring faces whose normals differ by at most `adaptivity` times 15 degrees. Flat regions need fewer faces and no vertices move. A unit box at resolution 16 and `adaptivity` 1 keeps a small fraction of the faces. Its surface stays within 0.1 of the plain remesh.
3. `preserveVolume` (`true` or `false`) scales the result about the centre of its bounds. The volume matches the input within 1 percent. This step requires a closed input and excludes `soup` mode.

Called from code, `remeshWithFinish(mesh, options)` (in `src/mesh-remesh-finish.js`) takes the same options as the edit; `remeshMesh` is unchanged. The `mesh_edit` tool passes these fields through, because its `remesh` entry is an open record.

`removeDisconnected: true` drops the loose pieces the grid built that are small next to the largest one, before the other finishing options run: a piece goes when it has fewer faces than `threshold` (0 to 1, default 0.1, only with `removeDisconnected`) times the face count of the largest piece, so `threshold: 0` drops nothing and 1 keeps only pieces as big as the largest. Two separate cubes, one a tenth the size of the other, leave the big cube with the same vertex count as remeshing it alone. `adaptivity` already existed (above). Like the finishing options it reaches an agent through `scene_create` recipes, `mesh_edit` and `mesh_stack` (checked in the in-memory MCP probe of this change). Values outside 0 to 1 or a `threshold` without `removeDisconnected` are refused with the field named, and `scene_capabilities` does not list the two fields yet.

`retopo` (`targetFaces` 6 to 100000, `mode` `sharp` default for a closed outward mesh, `soup` for open or messy ones, or `quad_flow` for crease-aligned quad flow, `relaxIterations` 0..16, default 3, and `creaseAngle` 0..180 degrees, default 30) rebuilds a dense mesh as a closed, quad-dominant or all-quad mesh within 15% of `targetFaces`. `sharp` and `soup` sample a remesh grid and relax vertices onto the source surface; `quad_flow` extracts hard creases (above `creaseAngle` or marked `seam`/`sharp`), aligns a 4-way tangent field along those features, and runs fold-guarded quad fairing so edges flow around corners and rims without folding faces. Both paths return `{ mesh, report }` with `faces`, `quadShare`, `deviation`, `relativeDeviation`, `topologyScore`, `quadQuality`, and `foldRepairs` (for `quad_flow`). `sharp` and `soup` drop material slots; run them before `material_slot` edits.

```js
import { applyMeshEdits } from 'crucible/addons/mesh';

const { mesh: quads, results } = applyMeshEdits(sourceMesh, [
  { op: 'retopo', targetFaces: 1200, mode: 'quad_flow', relaxIterations: 3, creaseAngle: 30 },
]);
```

`relax` {since 0.28.0} (`iterations` 1 to 100, default 10; `strength` 0 to 1, default 0.5; `keepBoundary` default true; `sharpAngle` 0 to 180 degrees, default 30) evens out the spacing of the vertices without changing the faces, UVs or attributes. Each pass moves a vertex toward the mean of the vertices it shares an edge with, drops the part of the step that points off the surface, and puts the vertex back on the nearest point of the mesh it started from, so a closed shape keeps its volume approximately (about 1% off on a coarse sphere), not exactly. An edge whose two faces meet at more than `sharpAngle` degrees is a sharp edge: a vertex on a sharp edge slides along it, and a corner where three or more sharp edges meet, or where one ends, stays put. `sharpAngle: 180` turns the hold off, so the edges and corners of a box can round off a little as the neighbouring vertices move. Vertices that share a position, such as the two sides of a UV seam, move together, so a seam never cracks. With `keepBoundary` the vertices on an open border stay exactly where they are; with `keepBoundary: false` the border can shrink inward. Two sheets closer together than about one edge length can swap sides when projected back, so relax them separately. Use it after `retopo` or a hand edit left bunched or uneven edges. It refuses a mesh over 100,000 vertices, and a count of vertices times iterations over 5,000,000 with the largest iteration count that fits, so a large mesh caps at 50 iterations (100,000 vertices at 10 iterations take about 4.7 s). As a mesh edit or stack node it reports `movedVertices` and `largestMove` (in scene units, metres by default).

`space_loops` {since 0.28.0} (`loops`: `all`, the only value) spaces the vertices along every quad edge loop an equal arc length apart, measured along the loop itself. A loop runs straight through 4-valent vertices of four quads and stops at a pole, a boundary or a triangle. The border rings stay fixed and the loops between them are spaced; the ends of an open loop stay, and a closed loop keeps its first (lowest numbered) vertex in place. A vertex on two loops moves to the mean of their two targets, and the pass repeats 10 times with each result projected back onto the starting surface. The spacing comes out close to even in one run, not exact, and you can run it again to tighten it. Vertices that share a position move together, as in `relax`. It refuses a mesh with no quad loop and says to run `retopo` first, refuses a mesh over 100,000 vertices, and reports `movedVertices` and `largestMove` like `relax`.

`generateMeshLods(mesh, { ratios })` (also `generateGeometryLods` for renderer geometry such as a recipe part, and
`generateAssetLods` for a static imported asset) returns level 0, the input, and one level for each ratio, from strictly
decreasing ratios in (0, 1), up to 8. Each level has `triangles`, `error` (the farthest its vertices lie from the input surface, in
the input's units) and `relativeError` (over the bounds diagonal); the asset form returns a whole asset per level.
Skinned and morphed parts are refused. `surfaceDeviation(a, b)` gives the vertex Hausdorff distance both ways. Hand the levels to a
part as `lods` and `CrucibleRenderer` picks one per instance by its size on screen: see `docs/culling-lod.md`.

### Levels of detail on a recipe mesh

A recipe `mesh` geometry takes `lods: { levels: [0.5, 0.25] }`: one to four triangle ratios, each above 0 and below 1 and each smaller than the one before. `exportGlb` then writes the mesh and one coarser copy per ratio. The scene draws the same pixels with or without `lods`, because the renderer keeps level 0 and the field only changes the file. The levels come from `generateGeometryLods`, so the same recipe gives the same bytes every time, and a level can keep a few more triangles than its ratio when a seam or border blocks a collapse.

```js
import { createAgentScene } from 'crucible/addons/agent-scene';
import { exportGlb } from 'crucible';

const scene = createAgentScene({
  format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'ball', type: 'mesh', base: { type: 'sphere' }, edits: [{ op: 'subdivide', levels: 1 }], lods: { levels: [0.5, 0.25] } }],
  materials: [{ id: 'paint' }],
  nodes: [{ id: 'ball', geometry: 'ball', material: 'paint' }],
});
const glb = exportGlb(scene.parts); // nodes ball, ball_LOD1, ball_LOD2
```

In the file, node `ball` keeps level 0 and lists `ball_LOD1` and `ball_LOD2` (finest first) in its `MSFT_lod` extension, which is not required. The level nodes have the same matrix and material, no parent and no place in the scene, so a reader that ignores `MSFT_lod` draws level 0 only, and `parseGltf` imports one part. At runtime, eligible rigid opaque parts also receive `part.lods` (`geometry.renderLods`), so `CrucibleRenderer` automatically switches between level 0 and the coarser levels by camera distance and pixel error. `lods` is refused on a mesh with `shapeKeys` or `slots` (the coarser levels would lose the morph targets and material groups), and the vertices of the mesh plus all its levels count against `maxVertices`. Parts that are skinned, blended, or sit inside an imported asset's own nodes skip runtime distance LODs.

`scene_create` and the other MCP tools do not accept `lods` yet: their geometry schema is strict, so an agent cannot set it, and `scene_capabilities` does not list it. It works from code through `createAgentScene` and `exportGlb`.

Called from code, `remeshMesh` needs `voxelSize` or `resolution` as a finite number above 0, `unwrapUv` takes `maxDistortion` from 0 to 100 and `generateGeometryLods` takes `smoothAngle` from 0 to 180 degrees; each error names the field.

Why our own collapse and not meshoptimizer 1.3.0 (npm, MIT, 2026-09-25): on the same sphere, torus and open bowl at
ratios 0.5, 0.2 and 0.05 our Hausdorff error was 0.25 to 0.85 of its error (0.0088 against 0.0153 at 0.5 and 0.0647 against 0.0773
at 0.05 on the sphere, 0.0403 against 0.1603 at 0.05 on the open bowl with its borders locked), and the volume stayed closer
in all nine runs. It has no tag support, and its simplifier adds about 15 KB gzip of WebAssembly (the build three.js ships), where
this code, with remesh and the levels, adds about 7 KB gzip to the lazy mesh code and nothing to the initial load (+32 bytes). It is about 28 times faster, so the cost is time: about 2.5 seconds for a 100k-triangle sphere down to a
tenth, against about 0.09 seconds.

Blender comparison (`tests/fixtures/blender`): 4 decimate and 2 remesh cases on a bumpy sphere, a torus and an open bowl,
compared with the Decimate (collapse) and Remesh (voxel) modifiers by face count, volume, area and the Hausdorff distance to
the input, because face counts differ. `differences.json` lists the remesh face counts, which differ by 2% and 7%.

### Sculpt and shrinkwrap

Two edits shape a mesh organically. Both take `select` (default every face) and move only the vertices of the selected
faces, so a tag confines them. Neither adds or removes faces, and the topology stays valid.

- `sculpt` (`strokes`, 1 to 32; optional `symmetry` axes from `["x", "y", "z"]`; optional `radial` `{ axis, count, center }` and `frame` `{ origin, rotation }`) applies PBVH-accelerated brush
  strokes and filter entries in order (using Rust/WASM when built). Supported brush types (31 total): `inflate`, `displace` (needs `direction`),
  `smooth` (`strength` 0 to 1), `draw`, `drawSharp`, `clay`, `clayStrips`, `clayThumb`, `layer`, `blob`, `grab` (needs `delta`), `snakeHook`, `elasticDeform`, `thumb`, `rotate`, `pose`, `nudge`, `cloth`, `pinch`, `crease` (`pinch` 0 to 1),
  `flatten` (0 to 1), `scrape`, `multiplaneScrape`, `fill`, `slideRelax`, `boundary`, `color`, `mask` (-1 to 1, persisted in `mesh.attributes.point.mask`),
  `smooth_mask` (0 to 1), `invert_mask`, and `faceSet`. Filter/mask/visibility entries take `{ filter: smooth|inflate|relax|sharpen|enhance|cloth|detail|grow_mask|shrink_mask|sharpen_mask|hide|show_all }`. Each brush stroke takes `center`, `radius`, `strength` in mesh units, and optional `falloff`
  (`smooth` quintic default, `sphere`, `sharp`, `linear`, or `constant`). Mask weights protect vertices proportionally;
  a `select` edge still confines which vertices change. The stroke maths is shared with `sculptGeometry`
  (`src/sculpt-strokes.js`). More than 5 million vertex visits (vertices times strokes) is refused before it runs.
- `shrinkwrap` (`target`, `translation`, `rotation`, `scale`, `mode`, `wrapMode`, `direction`, `axis`, `positive`, `negative`, `cull`, `offset`, `maxDistance`,
  `onMiss`, `group`) works as an edit or stack node and moves each selected vertex (weighted by `group`) onto a primitive or `{ geometry }` scene target. `nearest` (the
  default) takes the closest point; `project` casts a ray along `direction`; `nearest_vertex` snaps to the closest vertex; `target_normal_project` projects along the target normal. `wrapMode` (`on_surface`, `outside`, `outside_surface`, `inside`, `above_surface`) controls inside/outside retention and surface offset (`offset`). Wrap-as-retopo: shrinkwrap a clean quad cage onto a detailed target, then run `relax` or `retopo`. A vertex with no hit
  is an error (`onMiss` "error") or stays put (`keep`). In `project` mode a ray goes from each vertex along `direction` (a vector) or `axis` (`x`, `y`, `z`, or `normal`, the vertex's own normal; give one, not both). `positive` (default true) casts it forward and `negative` (default false) backward, and the nearest hit of either wins; at least one must be on. `cull` (`none` default, `front`, `back`) refuses hits on that side of the target: a ray that meets a refused face carries on to the next surface behind it, up to 16 faces, and finds nothing if there is none (`onMiss` then decides). A hit is on the front when the target's face points against the ray. `maxDistance` counts from the vertex across the refused faces too. The axes and the vertex normal are in the mesh's own space, and a vertex with no normal (it belongs to no face) counts as a miss. These fields are for `project` only. Agents can pass all engine-checked option fields across `scene_create`, `mesh_edit`, and `mesh_stack` (including `displace` `direction` vectors and all `sculpt` brushes/filters), with `scene_capabilities` (`meshEdit.<op>` / `meshStack.<op>`) reporting `engineFields` and `optionNotes`. A second surface to wrap against, the auxiliary target, is a library call, described below.
  The queries use the BVH of `src/mesh-query.js`, at most 20
  million triangle tests per edit.

Wrapping onto two surfaces at once: a sheet of points lands on whichever of two meshes its ray meets first. `loadShrinkwrapAux()` from `crucible/addons/mesh` loads `shrinkwrapWithAuxTarget(mesh, target, auxTarget, options)` on first use. `options` are the fields of a `project` shrinkwrap (`axis` or `direction`, `positive`, `negative`, `cull`, `wrapMode`, `offset`, `maxDistance`, `onMiss`, `select`, `group`). Each vertex casts its ray against the target and the auxiliary target, in each direction the options allow, and the nearer hit wins; a tie goes to the target. `cull` and `maxDistance` count across both surfaces, and `offset` stands off along the hit surface's normal exactly as for a single target. The result is `{ mesh, movedVertices, missedVertices, report }`, where `report` is `{ onTarget, onAuxTarget, missed }`. A vertex that hits neither stays in place when `onMiss` is `keep` and is an error otherwise. Both meshes must have faces and are in the mesh's own space (put them there with `transformMesh` first). `mode` must be `project`: the nearest and nearest vertex modes refuse an auxiliary target with an error that says so. This is not a field of the `shrinkwrap` recipe edit, so `scene_create`, `mesh_edit` and `scene_capabilities` do not take or list it.

```js
import { loadShrinkwrapAux } from 'crucible/addons/mesh';

const { shrinkwrapWithAuxTarget } = await loadShrinkwrapAux();
// `points` hovers at z = 1, `ground` is a sheet at z = 0 and `shelf` covers half of it at z = 0.5.
const { mesh, report } = shrinkwrapWithAuxTarget(points, ground, shelf, { mode: 'project', direction: [0, 0, -1] });
// Points over the shelf land at z = 0.5, the rest at z = 0; report is { onTarget: 8, onAuxTarget: 8, missed: 0 }.
```

A mesh base is a primitive or profile record, or a `grid` or `plane` sheet (`segments` 1 to 64). A `box` base with `bevel` 0 and `subdivisions` (1 to 128) splits each face into an n by n grid, welded across the edges (6 n^2 + 2 vertices), so `set_position`, `displace` and `smoothAngle` have vertices to work on; without `subdivisions` it stays 8 vertices. A decal is a grid base shrunk onto a curved target and then solidified:

```json
{ "id": "badge", "type": "mesh", "base": { "type": "grid", "segments": 16 }, "edits": [
  { "op": "set_position", "position": { "vec": [{ "mul": [{ "attr": "position", "component": "x" }, 0.8] }, { "mul": [{ "attr": "position", "component": "y" }, 0.8] }, 1.6] } },
  { "op": "shrinkwrap", "target": { "type": "sphere" }, "mode": "project", "direction": [0, 0, -1], "offset": 0.02 },
  { "op": "solidify", "thickness": 0.02, "offset": -1 }
] }
```

The Blender comparison (`tests/blender-golden.test.js`) has two shrinkwrap cases against the Shrinkwrap modifier, one
nearest and one projected with an offset, and two sculpt cases. Blender has no modifier for brush strokes that runs
without a viewport, so the sculpt reference applies the same brush formula to Blender's mesh and vertex normals.
The vertex positions agree within 0.001 in all four, with no accepted difference.

### UV unwrap

`uv_unwrap` writes the corner attribute `uv` (and the edge attribute `seam`), as an edit or as a stack node, accelerated in Rust/WASM when built. It changes no geometry, so put it last: later edits do not keep UVs exact.

| Field | Meaning |
| --- | --- |
| `seams` | Edge rule for seams, the same rules as bevel; default `{ "angle": 60 }` (omitted by default when `method` is `semantic`, or existing marked `seam` edges when seams exist) |
| `method` | `conformal` (default, LSCM), `angle_based` (ABF++ angle solver followed by LSCM reconstruction) or `semantic` (automatic seams and packing with [foil 0.1.0](https://github.com/codepawl/foil/releases/tag/v0.1.0)) |
| `margin` | Gap between islands and around the square, as a fraction of it, 0 to 0.2 (default 0.01) |
| `maxDistortion` | Islands stretching more than this get split into charts (default 0.25) |
| `shape` | `aabb` (default, skyline box packing), `convex` (convex hull nesting) or `concave` (exact triangle-level concave cavity nesting) |
| `rotationMethod` | `axis_aligned` (default), `none`, `cardinal` (90 degree steps) or `any` (45 degree steps from min-area hull) |
| `fast` | Optional boolean for `semantic` mode that uses a 12-ray visibility preset and coarser packing steps (default `false`) |
| `raysPerEdge` | Optional integer ray count (4 to 64) for edge visibility sampling in `semantic` mode |

With `method: 'semantic'`, foil favors less visible cuts and keeps seams off quad diagonals.
It flattens islands with SLIM and packs them on a 1024 by 1024 grid.
After packing, foil moves interior UVs to reduce area distortion without changing seams or island outlines.
This can increase stretch in one direction. Set `fast: true` to skip this step and use the faster visibility and packing settings.

The `maxDistortion` setting applies to `conformal` and `angle_based`. It does not control how many islands foil creates.

Faces joined across edges that are not seams form islands. An island with several boundary loops is cut along the
shortest edge path between them until it is a disk. Each island is then flattened with either `conformal` (LSCM) or
`angle_based` (ABF++, minimizing angular distortion across interior vertices before UV reconstruction), with two
far-apart boundary points pinned. A closed island (a sphere, a rounded box with no sharp edges), or one that is still
not a disk, folds over or stretches more than `maxDistortion` (the area-weighted mean of `|uv area / surface area - 1|`),
is split into charts by the axis its faces face, cut again and flattened again. Islands are scaled to their surface area,
so texel density is even, and packed into the unit square (`aabb`, `convex`, or `concave`).

The result reports `islands`, `seamEdges` (from the rule), `cutEdges` (added to make disks), `chartEdges` (added by
the chart split), `flipped` triangles, `areaDistortion` after one global scale, and `utilization`, the share of the
square the islands cover. Measured on this machine: a cube gives six equal squares with no distortion, a 24-sided
cylinder three islands with no distortion, a 48 x 24 sphere six charts with 0.09, and a 96 x 48 sphere unwraps with
Rust/WASM acceleration.

Cutting by a plane or a path is in the edit table: `bisect_plane` and `knife_project`.

### Separate and join

Two `scene_apply` operations split a mesh object in two or merge several into one. Both write ordinary recipe data, so the result saves, replays and undoes as one revision.

- `separate-faces { node, faces, id }` or `separate-faces { node, by, sealCaps?, pivot?, creaseAngle?, minFaces?, id? }`:
  - Explicit `faces` picks face numbers of the mesh the edit log builds (the numbers edit mode and `mesh_inspect` use). They become a new node `id` (default `<node>-part`) with the same parent, transform and material, so nothing moves in the world.
  - Automatic `by` splits an editable mesh (with no unapplied modifier stack) by `'loose'` (disconnected shells), `'material'` (connected face groups per `material_slot`), or `'semantic'` (hard creases above `creaseAngle`, default 35 degrees, `seam`/`sharp` edges, and concave valley cuts, merging islands smaller than `minFaces`, default 4, into their largest neighbour). Pass `faces` or `by`, never both.
  - When `by` is used, `sealCaps` (default `true`) closes newly opened cut loops with `make_face` edits so each part stays a closed solid, and `pivot` (`'bottom_center'` default, `'centroid'`, or `'keep'`) shifts each part's local origin and adjusts its node translation so world-space vertex positions do not move.
  - Every split writes ordinary `delete`, `make_face`, and `translate` recipe edits, so checkpoints, `restore`, and `exportRecipe` replay deterministically. Example `scene_apply` operation: `{ "type": "separate-faces", "node": "assembly", "by": "semantic", "sealCaps": true, "pivot": "bottom_center", "creaseAngle": 35, "minFaces": 4 }`.

### Optional WebAssembly SIMD128 worker pool

`@codepawlhq/crucible-mesh-wasm` (`packages/mesh-wasm`) ships the optional WebAssembly SIMD128 mesh kernel and a bounded Worker pool (`Web Worker` in browsers, `worker_threads` in Node) with zero impact on the core `@codepawlhq/crucible` bundle. Call `installMeshWasmAccelerators({ kernel, pool, setters })` with the accelerator setters from `src/mesh-retopo.js`, `src/mesh-decimate.js`, `src/geometry-simplify.js`, `src/agent-mesh-parts.js`, `src/export-meshopt.js`, and `src/mesh-map-bake.js` to accelerate `retopoMesh` (`quad_flow`), `decimateMesh`, `simplifyGeometry`, `separate-faces`, `exportGlbWithMeshopt`, and `bakeMeshMapAsync` without changing recipe outputs or determinism:

```js
import { createMeshWasmKernel, createMeshWasmPool, installMeshWasmAccelerators } from '@codepawlhq/crucible-mesh-wasm';

const kernel = await createMeshWasmKernel();
const pool = createMeshWasmPool({ workers: 4 });
const registration = installMeshWasmAccelerators({ kernel, pool, setters });
```
- `join-meshes { node, nodes }`: the meshes of `nodes` (1 to 32) are added to the mesh of `node` with one `join` edit each, placed by the matrix that takes them from their world position into the space of `node`, and the nodes go. Objects with different materials or material slots merge into one slotted mesh preserving each face's material (up to 16 distinct slots); a node with children, motion or a physics body is refused. `node` needs a mesh geometry, which is copied first when another node uses it.
- `assign-face-material { node, faces, slot | material }`: points the picked faces (1 to 65,536 whole face numbers) at an existing slot (`slot`) or a recipe material ID (`material`, adding a new slot when needed, up to 16). A shared mesh geometry is copied first.

### Material slots

A recipe `mesh` geometry can draw several materials. Name the slots in `slots` (1 to 16 distinct material IDs) and point faces at one with the `material_slot` edit (or `assign-face-material` in `scene_apply`); every face starts in slot 0.

```json
{ "id": "crate", "type": "mesh", "base": { "type": "box" }, "slots": ["wood", "gold"],
  "edits": [{ "op": "material_slot", "select": { "tag": "top" }, "slot": 1 }] }
```

- Each slot draws with its own material, and the node's `material` is not used for that mesh. A slot no face uses draws nothing. A recipe with no `slots` is unchanged.
- The slot is a face attribute, so extrude, inset, subdivide, mirror, array, solidify, loop cut, bevel, triangulate, weld, delete, `separate-faces` and `join-meshes` carry it with the face: a face made from a slot-1 face is in slot 1. Faces a boolean or a fill creates start in slot 0.
- An operation that rebuilds the mesh from its shape cannot keep slots yet and throws instead of dropping them: `remesh`, `retopo`, `wireframe`, `screw`, `convex_hull` and `bounding_box`. Run them before the `material_slot` edits (`decimate` in collapse mode keeps `material_slot`). A bare `join` edit without `slotMap` also refuses slotted meshes.
- A slot ID must name a material of the recipe, a `material_slot` edit needs `slots`, and every face must point at a slot the list names. Each error says what to pass.
- The raster renderer and the glTF export both draw each slot with its own material (glTF writes one mesh with one primitive and material per slot).
- A node with slots is several parts of one name, so `inspect().counts.parts` counts one per slot; world bounds list the node once; a game physics body is built from every slot's triangles. A node with a `skin` cannot use a geometry with slots: the scene refuses it and says to remove one of them.

## Inset, triangulate and tris to quads options

Inset can keep a border where it is, scale by the face, grow outward or slide along edges. Triangulate lets you pick the diagonal of a quad and how a larger face is cut. Tris to quads can refuse crooked quads and pairs that cross a seam, a sharp edge or two materials. Every option is off by default, and without them the output is byte for byte what it was.

```js
import { box } from 'crucible';
import { meshFromGeometry, applyMeshEdits } from 'crucible/addons/mesh';

const { mesh } = applyMeshEdits(meshFromGeometry(box(0, 1)), [
  { op: 'inset_region', select: { tag: 'top' }, thickness: 0.2, relative: true, even: false },
  { op: 'triangulate', quadMethod: 'beauty', ngonMethod: 'fan' },
  { op: 'tris_to_quads', select: { all: true }, shapeAngle: 120, compareSeam: true },
]);
```

- Inset takes five true or false flags. `boundary` (true): false leaves the open borders of the mesh in place, and their corners slide along the border; an inset whose every border edge is open throws. `relative` (false) multiplies `thickness` by the mean length of the border edges that move, so 0.25 is a quarter of the face, and the result reports `thickness` in the units you passed. `outset` (false) keeps the selected faces and moves their border out into the neighbouring faces, so the region grows by `thickness`. An outset stops where a neighbouring face would flip or keep less than 5 percent of its area, and the result reports `clamped`; `inset_individual` with `outset` refuses faces that share an edge, and names them, because their rims would push into each other. A `thickness` of 0 or below throws and says it must be above 0. `edgeRail` (false) slides each corner along the most aligned edge it shares with another selected face, and falls back to the corner bisector when there is none. `even` (true) keeps the rim `thickness` wide across each edge; false moves a corner by `thickness` along the bisector.
- Triangulate takes `quadMethod`: `fixed` (diagonal from the first corner), `alternate` (the other diagonal), `shortest` (the shorter one, what a plain triangulate does) or `beauty` (the diagonal that keeps the smallest triangle angle largest). A diagonal that would flip a triangle in a concave quad is swapped for the other one. `ngonMethod` is `earClip` (the default cut), `fan` (triangles around the first corner that sees the whole face) or `beauty` (the fan corner with the best smallest angle). Both fan choices fall back to ear clipping when no corner sees the whole face, so an L-shaped face never gets a flipped or overlapping triangle.
- Tris to quads takes `shapeAngle` (180), the widest corner in degrees a joined quad may have, and the switches `compareSeam`, `compareSharp` and `compareMaterial` (false), which keep two triangles apart when their shared edge is marked seam or sharp, or their material slots differ.
- A recipe mesh edit or stack node takes these fields. The `mesh_edit` tool schema for `inset_region` and `tris_to_quads` does not list them, so through that tool they are library and recipe only; `scene_capabilities` does not list them yet either. Every value is checked where it enters and each error names the field and what to pass.
- Not done: the UV compare of tris to quads.

## Bridge, subdivide edges and grid fill options

Bridge can merge two loops into one instead of adding a strip, and can bend or bulge the rows between them. Subdivide edges can curve the new points along the surface and fill a partly split face with a fan of triangles. Grid fill can set how many cells run along one side and turn the corners along the loop. Every option is off by default, and without them the output is byte for byte what it was.

```js
import { meshFromGeometry, applyMeshEdits } from 'crucible/addons/mesh';
import { cylinder } from 'crucible';

const tube = applyMeshEdits(meshFromGeometry(cylinder(8, 0, 1)), [
  { op: 'delete', select: { tag: 'top' } },
  { op: 'subdivide_edges', edges: { edges: [[0, 1]] }, cuts: 1, cornerFill: 'fan' },
  { op: 'grid_fill', edges: { open: true }, span: 2, offset: 1 },
]);
```

- Bridge takes `merge` (false) with `mergeFactor` (0.5, 0 to 1): every vertex of the first loop and its partner on the second become one vertex, that fraction of the way from the first to the second, and no strip is made. It throws when a face already lies between the loops, because that face would touch one vertex twice, and when `segments` is above 1. It also throws, before anything changes, when the weld would leave an edge shared by more than two faces, as with the two ends of a tube that has only one row of vertices between them; bridge those with `merge: false` or remove the faces between them first. The result lists `mergedVertices`.
- Bridge `smoothness` (0, 0 to 1) bends the rows between the loops toward a curve that leaves each loop the way its own faces continue, so two facing squares bridge into a barrel. `profileFactor` (0, -4 to 4) pushes each row away from the middle of the row by the factor times the shape times the distance between the partners; `profileShape` is `smooth` (default, 4t(1-t)), `sphere` or `sharp` (a tent), with t the position along the bridge. Both act on the rows between the loops, so they need `segments` of 2 or more. With `smoothness` the rows ease toward the loops instead of sitting evenly spaced. A negative `profileFactor` that would bring a row onto the centre line or through it is refused with the lowest factor that works for that bridge (for a radius of 1 and a distance of 4 that means above -0.25). `profileShape` does nothing without a `profileFactor`. New strip corners get zero UVs, as before.
- Subdivide edges `smoothness` (0, 0 to 1) moves each new point on an edge toward the curve that lies in the plane of the vertex normal at each end. Flat parts stay flat; at a bend the points move outward, and the inside points of a grid follow their four sides. `cornerFill` is `ngon` (default: one polygon with the new points inserted) or `fan` (triangles around a new point at the mean of the corners, so use it on convex faces: on a concave face the topology is valid but the centre can fall outside the face and the triangles can overlap, so use `ngon` there). Faces split on two opposite sides or on all four are bands and grids as before.
- Grid fill `span` (whole number, 1 up to half the loop length minus 1) fixes the number of cells along the first side, so a loop of 8 edges takes 1, 2 or 3 (3 cells by 1, 2 by 2, or 1 by 3). `offset` (whole number, -4096 to 4096) moves the first corner that many vertices along the loop, so the cells start from another vertex; it wraps around the loop.
- A recipe mesh edit takes these fields. The `mesh_edit` tool schema does not list them, so through that tool they are library and recipe only, and `scene_capabilities` does not list them yet. Every value is checked where it enters and each error names the field and what to pass.

## Starter base meshes

A sculpt or a model starts faster from a clean head, hand, body or animal than from a cube.
`createBaseShape(name, options)`, from `await loadBaseShapes()`, returns a closed, all-quad mesh with even edges, ready for the edits, subdivision and
sculpt tools above. It is a library call on `crucible/addons/mesh`; `loadBaseShapes()` loads the shape code on first use, so the rest of the entry stays small. It is not a mesh recipe `base` and not an MCP
argument, because the recipe `base` and its MCP schema list a fixed set of primitives.

```js
import { loadBaseShapes, facesWithTag } from 'crucible/addons/mesh';

const { createBaseShape, BASE_SHAPES } = await loadBaseShapes();

const body = createBaseShape('biped', { size: 1.8, detail: 1, limbThickness: 1.1 });
facesWithTag(body, 'arm.L');           // the faces of the left arm (left is +x)
BASE_SHAPES.biped.regions;             // ['head', 'neck', 'torso', 'arm.L', 'arm.R', 'leg.L', 'leg.R']
```

| Shape | What you get | Proportions (range, default 1) |
| --- | --- | --- |
| `head` | Cranium, a soft brow, shallow eye sockets, nose, a defined jaw line and chin, ears and a short neck that flares at the base | `jawWidth` 0.8 to 1.2, `noseSize` 0.5 to 1.5 |
| `bust` | A head on a clear neck column about half its width, a trapezius slope into shoulders as wide as the chest, cut flat below | `headScale` 0.7 to 1.3, `shoulderWidth` 0.8 to 1.3 |
| `hand` | Palm with a thenar mound, a wrist stub, four fingers of three segments with rounded tips and a shorter thumb angled forward | `fingerLength` 0.8 to 1.2, `fingerThickness` 0.8 to 1.1, `side` `left` or `right` |
| `biped` | About 7.2 heads tall: head, neck, shoulders wider than the hips, a waist, arms with mitten hands and a thumb, legs with a gap up to the crotch and feet about one head long, in a relaxed A pose | `headScale` 0.7 to 1.5, `limbThickness` 0.8 to 1.4 |
| `quadruped` | Body with shoulder and hip masses, a rising neck, a head with a snout and ears, four legs with paws and a tail | `headScale` 0.7 to 1.4, `limbThickness` 0.8 to 1.4, `tailLength` 0.5 to 1.5 |

Every shape is a blockout, not a finished character. Shapes face +z, stand on `y = 0`, and are exactly mirror
symmetric across `x = 0`. The hand is the one exception: it is a left hand (thumb on +x) or, with `side: 'right'`, its
exact mirror image, because a hand has no mirror plane of its own.

Options every shape takes:

- `size` (0.01 to 4, default 1) is the height of the bounding box.
- `detail` (0 to 3, default 1) is the number of subdivision levels. Detail 0 is the cage of about 3,500 to 6,000 quads. Each
  level multiplies the quads by four.
- `maxVertices` (100 to 1,000,000, default 400,000). A call that would clearly pass the cap throws within milliseconds, from an estimate made before the cage is built. The
  exact count is checked again once the cage exists, and either error gives both numbers. Detail 3 of the bust, the largest, builds about 380,000 vertices.

Regions are face tags (`tag:head`, `tag:arm.L`) and vertex groups (`group:head`, weight 1 for the region a vertex
belongs to, blended across region borders by the subdivision). Use them as selection rules and as sculpt masks. Pairs
use `.L` for +x and `.R` for -x, which is the character's left for a character that faces +z.

How they are built: each shape is a smooth union of capsules and ellipsoids written out in `src/mesh-base-shapes.js`.
The union is sampled on a grid, turned into one quad mesh by surface nets, relaxed onto the surface, and refined by the
Catmull-Clark subdivision above. A bad option throws and says what to pass.
## Clean up skin weights

`loadWeightTools()` loads the weight functions on first use, so the mesh entry stays small. After weights are painted or computed, twelve functions smooth them, even them out, ramp them, copy one side to the other, make every vertex sum to 1, drop small weights, cap the groups per vertex, copy a group from another mesh, read the weight under a spot, drag weight along a stroke, rename a group and delete groups. Each takes a mesh whose vertex groups are the weights. All but `sampleWeights` return `{ mesh, weights, summary }`: a new mesh, the edited groups as `Float32Array` by name, and a summary that holds `{ changedVertices, maxChange }` plus the counts of that function. `sampleWeights` only reads and returns `{ vertex, distance, weights }`. The mesh you pass in is never changed, and the same input gives the same bytes.

```js
import { loadWeightTools } from 'crucible/addons/mesh';

const { blurWeights, gradientWeights, mirrorWeights, normalizeWeights, cleanWeights, limitWeights, transferWeights, sampleWeights, smearWeights, renameWeightGroup, deleteWeightGroups } = await loadWeightTools();

const smooth = blurWeights(mesh, { group: 'upperArm.L', iterations: 8, strength: 0.5, selection: { tag: 'shoulder' } });
const ramp = gradientWeights(mesh, { group: 'spine', from: [0, 0.9, 0], to: [0, 1.4, 0], fromValue: 1, toValue: 0, falloff: 'smooth' });
const both = mirrorWeights(smooth.mesh, { axis: 'x', direction: '+to-' });
const clean = normalizeWeights(both.mesh, { groups: skinGroups, maxInfluences: 4, lockedGroups: ['root'] });
```

- `selection` is a list of vertex indices, a `Uint8Array` with one flag per vertex or a face rule as `vertex_group` takes. Leave it out for every vertex. A selection that holds nothing is refused.
- Vertices at exactly one position (a seam) are one point: they are read and written together and stay equal.
- `blurWeights({ group | groups, iterations, strength, selection })`: 1 to 100 iterations (default 1), strength 0 to 1 (default 1). Each step moves a selected vertex by `strength / maxValence` times the sum of (neighbour minus itself) over its edges, the uniform Laplacian. It needs no geometry, stays between its neighbours' values (the cotangent form can go negative on obtuse triangles), and on a closed mesh with everything selected it keeps the total of a group. Vertices outside the selection are read, never changed.
- `averageWeights({ group | groups, selection })`: the selection gets the mean of the selected values, per group.
- `gradientWeights({ group, from, to, fromValue = 1, toValue = 0, falloff, selection })`: each vertex is projected on the segment from `from` to `to` in object space and clamped to it; `falloff` is `linear` or `smooth` (ease in and out). The group is created when it is new.
- `mirrorWeights({ axis = 'x', direction = '+to-', at = 0, tolerance = 0.0001, groups })`: `+to-` copies the positive side onto the negative, `-to+` the other way. Partners are found by position within `tolerance`. Paired group names swap by the rule the rig tools use (`leftArm` and `rightArm`, `Left` and `Right` prefixes, `.L` and `.R`, `_L` and `_R`); a partner group the mesh lacks is made. Vertices on the plane get the mean of the two sides of each pair. Vertices with no partner are left as they are and listed in `summary.unpaired` (`count` and the first 16 indices). Finding partners by mesh topology when the halves differ in position is not built.
- `normalizeWeights({ groups | bones, lockedGroups, maxInfluences, epsilon = 0.000001, selection })`: `groups` names the skin groups, or `bones` the bone names whose groups are the skin groups. With neither it refuses, because masks and densities on the same mesh must never be rescaled; groups outside the list are never read into a sum and never written. Values under `epsilon` become 0, only the `maxInfluences` largest stay (locked groups always stay and use slots), and the unlocked groups scale so the vertex sums to 1. Locked groups keep their value and must hold 0 to 1 on the selected vertices, otherwise the call throws naming the group and vertex. A vertex is left as it was and listed, not invented, in `summary.problems`: `zero` (all weights 0), `lockedOverflow` (locked groups already sum past 1) and `lockedShort` (locked groups sum below 1 and nothing unlocked can fill the rest). Weights are stored as float32, so a vertex sums to 1 within about 1e-6.
- `cleanWeights({ group | groups | allGroups: true, threshold = 0.01, selection })`: a weight under `threshold` (0 to 1; one equal to it stays) becomes 0. `allGroups: true` cleans every group of the mesh, masks included. `summary.emptied` counts the selected vertices whose cleaned groups all ended at 0 because of this call. Such a vertex no longer follows any bone: run `normalizeWeights` on it with a fallback, or call `cleanWeights` again with a lower `threshold`.
- `limitWeights({ groups | bones, maxInfluences, lockedGroups, epsilon, selection })`: `maxInfluences` (1 to 8, required) keeps the largest weights on each vertex, drops the rest and scales the kept ones to sum 1. It is `normalizeWeights` with the limit required, so ties and the `problems` report are the same.
- `transferWeights({ source, group | groups, maxDistance, selection })`: each selected vertex takes the value of the nearest vertex of the `source` mesh (lowest index on a tie), so coincident vertices copy exactly. A group the mesh lacks is made. Vertices farther than `maxDistance` from every source vertex keep their value and are counted in `summary.skipped`. Each mesh may hold up to 200,000 vertices and the two counts multiplied up to 50 million; the error names both caps.
- `sampleWeights({ vertex | point, group | groups })`: reads and changes nothing. A `vertex` index, or the nearest vertex to a `point` in object space, answers with `{ vertex, distance, weights }`, the value of each group (every group when none is named). A brush picks up this value to paint with.
- `smearWeights({ group | groups, stroke, radius, strength = 1, selection })`: `stroke` is 2 to 64 points in object space. The brush steps along it every quarter of `radius` (at most 256 steps), and each selected point within `radius` takes, by `strength` times a linear falloff, the value that lay just behind it along the stroke. Values are read only from points at or behind it, so weight moves with the stroke and never against it. Smear copies, it does not move: the area ahead takes the value of the area behind and the area behind keeps it, so the total of a group can grow. Normalise after if the groups must sum to 1. It takes up to 20,000 welded points.
- `autoNormalize: { groups | bones, lockedGroups, maxInfluences, epsilon }` on blur, average, gradient, clean, transfer and smear runs `normalizeWeights` on the vertices the edit changed. `autoNormalize: true` is refused with a message to pass `groups` or `bones`. The skin list must include every group the edit changes; `gradientWeights` locks its own group so the others make room. Masks and densities stay byte for byte as they were.
- `renameWeightGroup({ from, to })`: the group `from` is called `to`, with the same values and in the same place in the list of groups. It refuses an unknown `from`, a `to` that is already a group, and the same name twice. It returns `{ mesh, weights, summary }` with `weights` holding the group under its new name and `summary.renamed`. Only the mesh you pass in is renamed: a modifier `group`, a hair `density`, a cloth pin or anything else that names the group stays as written, so change those yourself.
- `deleteWeightGroups({ groups, renormalize })`: removes the named groups; the others keep their values and their order. Without `renormalize` that is all, so a vertex that summed to 1 may now sum to less. `renormalize: { groups | bones, lockedGroups, maxInfluences, epsilon }` runs `normalizeWeights` on every vertex after the removal, listing only groups that stay; `weights` then holds what it wrote and `summary.problems` its report. `summary.deleted` lists the removed names. As with rename, things that name a deleted group by its name are not touched.
- `lockedGroups: [names]` on blur, average, gradient, mirror, clean, transfer and smear (as on `normalizeWeights` and `limitWeights`): a locked group is never written, so its column stays byte for byte, and without `autoNormalize` it is left out of `weights`. With `autoNormalize` the locked groups stay at their value, the other skin groups scale around them to fill the rest, and `weights` holds every group the normalise covers, locked ones included. A locked group that is not in `autoNormalize.groups` is not counted in the sum. Naming only locked groups is refused, `gradientWeights` refuses to write a locked group, and a name the mesh lacks is refused. When locked groups already sum past 1 on a vertex the normalise leaves that vertex as it was and lists it in `summary.normalize.lockedOverflow`; when nothing unlocked can fill the rest it lists it in `lockedShort`.
- Mirror refuses a `tolerance` above 10 percent of the mesh's bounding diagonal and says the largest it accepts. Errors name non-finite numbers (`got NaN`).

Counts are bounded: at most 32 groups, 100 blur iterations, and a blur whose iterations times edges times groups pass 50 million is refused with a message saying what to lower.

These are JavaScript library functions. An agent cannot call them over MCP yet. Skin weights live in a recipe as the output of a `vertex_group` edit stack (a value, a field, a gradient or a measure), and no edit kind stores an array of per-vertex weights, so a scene operator could not rewrite them deterministically without a new edit kind.

## Scatter points on a surface, in a volume, and into a curve

Three functions put many points on or in a shape (grass on ground, bubbles in a jar) and turn a row of points into a path. `loadScatterPoints()` loads them on first use, so the mesh entry stays small. They are library calls: the same mesh and seed give the same bytes, and the mesh you pass in is never changed.

```js
import { loadScatterPoints } from 'crucible/addons/mesh';

const { scatterOnSurface, scatterInVolume, pointsToCurve } = await loadScatterPoints();

const grass = scatterOnSurface(ground, { density: 40, weights: 'group:grass', minDistance: 0.05, seed: 3 });
const bubbles = scatterInVolume(jar, { density: 200, seed: 3 });
const path = pointsToCurve(grass.positions.subarray(0, 30), { kind: 'smooth' });
```

- `scatterOnSurface(mesh, { density, weights, minDistance, seed, maxPoints })` makes about area times `density` points (`density` is points per square unit). `weights` is a point attribute name such as `group:grass`, or one number from 0 to 1 per vertex: a point is kept with the weight interpolated at its place, so a weight of 0 stays empty. `minDistance` drops a point that lands closer than that to one already kept, so the count can fall below area times density. It returns `{ positions, normals, faces, count }`: `Float32Array` xyz, the unit normal of the face each point sits on, and that face's index.
- `scatterInVolume(mesh, { count | density, seed, maxPoints })` makes seeded points inside a closed mesh. `density` is points per cubic unit, times the mesh volume. A point is inside when a ray from it crosses the surface an odd number of times. An open mesh is refused with a message that says it must be closed. It returns `{ positions, count, volume }`.
- `pointsToCurve(points, { kind = 'poly', closed = false })` takes an ordered list of `[x, y, z]` (or a flat `Float32Array`) and returns `{ kind, closed, points }`, the spline the `curve` geometry takes. `kind: 'smooth'` gives a bezier curve with automatic handles. Both pass through every point in the order given. It needs 2 to 1024 points (3 when closed) and refuses a repeated point.
- Counts are bounded: at most 100,000 points unless `maxPoints` says more (up to 1,000,000). An over-cap request is refused before any point is made, with a message that names the cap and the density to lower to.

## Reusable parts with named parameters

Build a shelf, a bolt or a chair leg once, keep it as a part with a few named parameters, and place it as many times as you like with different values. A part is plain JSON, so an agent can write it, save it and read it back, and a form can be drawn from it. `loadParametricParts()` loads the three functions on first use. They are library calls: a part makes recipe nodes, it adds no recipe field and no MCP tool.

This part is a shelf. The `shelves` count, the `finish` choice and the `back` switch are parameters, and so is where it stands (`origin`). The board is a geometry of the part itself: a rectangle extruded by the shelf depth, so `width` and `depth` change the real size of the mesh and not a stretch of a unit box. The sides and the back use the scene geometry `cube`, and the materials `wood` and `metal` come from the scene.

```json
{
  "format": "crucible.part",
  "schemaVersion": 1,
  "name": "shelf",
  "parameters": [
    { "name": "width", "type": "number", "default": 1, "min": 0.4, "max": 3 },
    { "name": "depth", "type": "number", "default": 0.3, "min": 0.15, "max": 0.8 },
    { "name": "height", "type": "number", "default": 1.8, "min": 0.5, "max": 3 },
    { "name": "shelves", "type": "integer", "default": 4, "min": 2, "max": 8 },
    { "name": "finish", "type": "choice", "choices": ["oak", "steel"], "default": "oak" },
    { "name": "back", "type": "boolean", "default": true },
    { "name": "origin", "type": "vector", "default": [0, 0, 0], "min": -100, "max": 100 }
  ],
  "geometries": [
    {
      "id": "plank", "type": "extrude", "depth": { "param": "depth" },
      "contour": [
        [{ "op": "mul", "args": [{ "param": "width" }, -0.5] }, -0.015],
        [{ "op": "mul", "args": [{ "param": "width" }, 0.5] }, -0.015],
        [{ "op": "mul", "args": [{ "param": "width" }, 0.5] }, 0.015],
        [{ "op": "mul", "args": [{ "param": "width" }, -0.5] }, 0.015]
      ]
    }
  ],
  "nodes": [
    { "id": "frame", "translation": { "param": "origin" } },
    {
      "id": "side", "parent": "frame", "geometry": "cube",
      "material": { "op": "select", "args": [{ "param": "finish" }, { "oak": "wood", "steel": "metal" }] },
      "repeat": { "count": 2, "as": "s" },
      "translation": [
        { "op": "mul", "args": [{ "op": "sub", "args": [{ "param": "width" }, 0.03] }, { "op": "sub", "args": [{ "index": "s" }, 0.5] }] },
        { "op": "mul", "args": [{ "param": "height" }, 0.5] },
        0
      ],
      "scale": [0.03, { "param": "height" }, { "param": "depth" }]
    },
    {
      "id": "board", "parent": "frame", "geometry": "plank",
      "material": { "op": "select", "args": [{ "param": "finish" }, { "oak": "wood", "steel": "metal" }] },
      "repeat": { "count": { "param": "shelves" }, "as": "i" },
      "translation": [
        0,
        { "op": "add", "args": [0.015, { "op": "mul", "args": [{ "op": "sub", "args": [{ "param": "height" }, 0.03] }, { "op": "div", "args": [{ "index": "i" }, { "op": "sub", "args": [{ "param": "shelves" }, 1] }] }] }] },
        { "op": "mul", "args": [{ "param": "depth" }, -0.5] }
      ]
    },
    {
      "id": "back", "parent": "frame", "geometry": "cube", "material": "metal",
      "include": { "param": "back" },
      "translation": [0, { "op": "mul", "args": [{ "param": "height" }, 0.5] }, { "op": "mul", "args": [{ "param": "depth" }, -0.5] }],
      "scale": [{ "param": "width" }, { "param": "height" }, 0.01]
    }
  ]
}
```

- `parameters` is a list of up to 32. A `number` or `integer` has `min` and `max`, a `vector` (2 to 4 numbers) has them for each component, a `choice` lists its `choices` (1 to 32 strings) and a `boolean` has neither. Every parameter has a `default` that passes its own range.
- Any value in a node may be `{ "param": "name" }` or an expression `{ "op", "args" }`. The ops are `add`, `mul`, `min` and `max` (2 to 8 args), `sub` and `div` (2), `neg` (1), `at` (a vector and a whole index) and `select`. `select` takes `[condition, whenTrue, whenFalse]` for a boolean or a number (0 is false), or `[choice, { "oak": ..., "steel": ... }]` with an optional third arg for any other choice. Nothing is run as code: an unknown op is refused and a string such as `"1 + 1"` stays a string.
- `geometries` (up to 64, optional) lists geometry records in the same form as a recipe's `geometries`, each with a literal `id` and `type`, and any other value may be `{ "param": ... }` or an expression, also inside lists such as a `contour`. A node whose `geometry` names one of them is rewritten to the placed id.
- A node may carry `include` (`true`, `false`, or an expression that gives one, such as a boolean parameter: any other value is refused with the node named; the node is left out when it is false) and `repeat` (`{ "count": <0 to 64>, "as": "i" }`, which makes `board-0`, `board-1` and so on and lets `{ "index": "i" }` read the position). A node with `part` and `values` places another part from `library`; it makes a group node with the placed part's nodes under it, and a part that places itself is refused. Nesting goes 4 levels below the top part, so a chain is at most 5 parts, and a longer one is refused with the chain.
- Ids that name a node of the same part are written with the placement's prefix. These are the node fields that name another node: `parent` and `relations[].to` (a literal id inside the part, or `to` from an expression). A `to` that names a node of the part gets the prefix, a `to` that names a node of the part that repeats is refused, and any other `to` is kept as written, so it can point at a scene node outside the part. `collections` and `instances` name collections and geometries, not nodes, so they are not changed.
- Ids cannot collide: a literal id that looks like an id a repeating node makes (`board-3` next to a repeating `board`) is refused when the part is defined, and a node or geometry id made twice in one call is refused with both sources named.

```js
import { loadParametricParts } from 'crucible/addons/mesh';

const { definePart, instantiatePartWithGeometries, describePart } = await loadParametricParts();

const shelf = definePart(shelfJson);
const form = describePart(shelf); // name, label, type, default, min, max, choices and step for each parameter
const registry = new Map(); // shares a geometry between placements that resolve to the same values
const placed = [
  instantiatePartWithGeometries(shelf, { origin: [0, 0, 0] }, { idPrefix: 'left', registry }),
  instantiatePartWithGeometries(shelf, { origin: [2, 0, 0], shelves: 6, finish: 'steel' }, { idPrefix: 'middle', registry }),
  instantiatePartWithGeometries(shelf, { origin: [4, 0, 0], width: 1.6, back: false }, { idPrefix: 'right', registry }),
];
const geometries = placed.flatMap(result => result.geometries); // add these to the recipe's geometries
const nodes = placed.flatMap(result => result.nodes);
```

- `definePart(definition, { library })` checks the part and returns a copy as plain JSON. It refuses an undeclared parameter, a default outside its range, a reserved name such as `__proto__`, an expression nested deeper than 12 levels, a part with more than 128 nodes and a loop of parts, and the message says what to pass instead.
- `instantiatePart(part, values, { idPrefix, library })` returns a new list of recipe nodes with every reference resolved and every id put after `idPrefix` and a dot (`left.board-2`), so two placements never collide. Each value is checked against its type and range, and the message names the parameter and the allowed range. A parameter left out takes its default. The same inputs give the same bytes, and the part is never changed. One placement makes at most 512 nodes.
- `instantiatePartWithGeometries` takes the same arguments and returns `{ geometries, nodes }` for a part that has `geometries` (`instantiatePart` refuses such a part and names this function). Geometry ids follow the node rule (`left.plank`). Geometries with the same resolved content share one record: in one call, and across calls when you pass the same `registry` (a `Map`), which then returns each record only once. A call that fails leaves the `registry` as it was, so 100 identical bolts add one geometry. A call makes at most 256 geometries, counted apart from the 512 nodes, and an error names the geometry and the field, such as `geometries[0] "plank".depth`.
- A part is saved as the JSON above, next to the recipe or in your own script. A recipe has no field for it today (node `properties` take only short strings and numbers), so the recipe keeps only the nodes that `instantiatePart` made, and the part stays the place where you change the shelf for all placements.

## MCP

A recipe geometry of type `mesh` starts from a primitive or profile and replays an edit log:

```json
{ "id": "crate", "type": "mesh", "base": { "type": "box", "bevel": 0 }, "smoothAngle": 30,
  "edits": [
    { "op": "inset_individual", "select": { "tag": "side" }, "thickness": 0.07, "name": "panel" },
    { "op": "extrude_individual", "select": { "tag": "panel.cap" }, "offset": -0.04 }
  ] }
```

Edges bending more than `smoothAngle` degrees (default 30, or 180 for a mesh with an `ocean` edit or stack node, so a choppy sea keeps its smooth normals) render hard. `mesh_edit` appends edits to such a
geometry (or replaces its log with `replace: true`) as one atomic revision, so checkpoints and `expectedRevision`
work as for `scene_apply`. It returns the render status and the mesh report below, including one result per edit.
`mesh_edit` takes every op in the edit table; its op list comes from the same list as `scene_capabilities meshEdits`. `scene_apply` has no `edit-mesh` or `set-mesh-stack` type in MCP: those are the `mesh_edit` and `mesh_stack` tools.

`mesh_inspect` runs the same conversion and lint on the geometries of a procedural recipe scene and returns one
compact record per geometry:

```json
{ "geometry": "cube", "ok": true,
  "counts": { "vertices": 8, "edges": 12, "faces": 6, "corners": 24, "triangles": 12, "renderVertices": 24 },
  "faces": { "triangles": 0, "quads": 6, "ngons": 0 },
  "parts": { "count": 1, "closed": 1 },
  "tags": { "right": 1, "left": 1, "top": 1, "bottom": 1, "front": 1, "back": 1, "side": 4 },
  "bounds": { "min": [-0.5, -0.5, -0.5], "max": [0.5, 0.5, 0.5] },
  "problems": [] }
```

Reports are cached per generated geometry, so asking again without edits is free. For `mesh` geometries the report
describes the edited polygon mesh and adds `edits`, the per-edit results. Imported asset scenes are not supported
yet.

### Bend a handle with one cubic curve

This inline `geo` makes a round arch in a v2 scene. Both `scene_create` and `scene_apply` accept it on a node.

```json
{
  "type": "sweep", "kind": "bezier", "radius": 0.05,
  "points": [
    { "position": [0, 0, 0], "handleOut": [0, 1, 0] },
    { "position": [1, 0, 0], "handleIn": [1, 1, 0] }
  ]
}
```

The curve passes through each `position`. The handles control the bend in absolute coordinates relative to the node's origin.
Four plain `[x,y,z]` points on an open path produce three spans. Two endpoints with handles produce one.
An interior point with one handle mirrors it across the point. A point with no handles uses the automatic tangent.

### Check a model before you print it

Use `mesh_inspect` with `print` for these checks. The [CLI](cli-agent.md) checks general mesh problems with `crucible inspect`.

`mesh_inspect` with `print: { "bed": [220, 220, 250] }` adds a `print` block to each mesh that says whether it can be printed as it stands, in millimetres, as posed by the node that draws it: rotation and scale, parents included, so a part turned on its side is checked on its side and a node scaled 2x prints walls twice as thick. Recipe numbers stay metres.

```json
{ "print": { "ok": false, "fails": ["thinWalls"], "node": "box", "closed": true, "volumeCm3": 1.2, "size": [10, 10, 10], "up": "y",
  "thinWalls": { "limit": 0.8, "minimum": 0.4, "faces": 24, "samples": [{ "face": 3, "thickness": 0.4, "at": [5, 0, 5] }] },
  "overhang": { "maxAngle": 45, "share": 0, "area": 0, "faces": 0, "samples": [] },
  "fitsBed": true } }
```

`ok` is false when the mesh is open, a wall is thinner than `minWall` (a wall exactly at the limit passes), a face overhangs more than `maxOverhang` or the model does not fit `bed`; `fails` lists which of `closed`, `volume` (a closed but flat shell with no inside), `thinWalls`, `overhang` and `bed` failed. Separate solids in one mesh are each turned outward when wound inward; an inward solid inside the bounds of another is a cavity. Morph targets count at their current values. Most shapes with a curved or bevelled underside need supports, so a sphere or a bevelled box fails on `overhang` alone. Without `print` the result is what it was before.

| Field | Meaning |
| --- | --- |
| `print.minWall` {since 0.28.0} | Thinnest wall in millimetres (default 0.8). From the centre of each sampled face a ray runs straight into the solid, and the distance to the nearest surface it meets is that face's wall thickness. This is a measurement at those points, not a proof that no spot is thinner. |
| `print.maxOverhang` {since 0.28.0} | Steepest overhang in degrees from vertical (default 45): 0 is a wall, 90 a flat ceiling. Faces lying on the bed do not count. |
| `print.up` {since 0.28.0} | The scene axis that points away from the bed: `x`, `y`, `z` or the same with a minus (default `y`, the recipe's up axis). The bed is the plane under the lowest point. |
| `print.bed` {since 0.28.0} | `[width, depth, height]` in millimetres. Width and depth run along the two axes across the bed in recipe order, height along `up`. Adds `fitsBed`. |

`closed` is true when every edge joins exactly two faces and those two faces cross the edge in opposite directions, so the surface has an inside. `size` is in recipe axes. `thinWalls.samples` and `overhang.samples` list at most 8 triangles each (`face` is a triangle number), the thinnest walls and the largest overhangs. Walls are measured on at most 20000 evenly spaced faces; a bigger mesh adds `sampled: true`, and the same mesh always gives the same answer, though a sampled check can miss a small thin region. When several nodes draw one geometry the block is measured on the first one: `node` names it and `sharedBy` says how many draw the geometry. `scene_capabilities print` lists the fields.

## Measured speed

`node scripts/benchmark-mesh-core.mjs 1000` on a 1000 x 1000 quad grid (one million faces), Node 24, Ryzen 5 5600X,
one thread at below-normal priority on a shared machine, medians of five runs. Runs varied by about 25%.

| Step | Median |
| --- | --- |
| `createMeshData` (derive edges) | 61–63 ms |
| `editMesh` + `meshData` round trip | 234–296 ms |
| `validateTopology` | 188–192 ms |
| `cornerNormals` | 318 ms |
| `extractRender` | 380 ms |
| `lintMesh` | 191–210 ms |
| `meshFromGeometry`, sphere with 1M triangles | 1.3–1.5 s |

The `EditMesh` arrays take about 200 bytes per quad face without attributes. These numbers are this machine only
and say nothing about Blender's speed.

### UV projection and packing

`uv_project` writes the corner attribute `uv` by a simple projection, and `uv_pack` repacks the islands a mesh already
has. Both work as an edit or as a stack node and change no geometry.

| Field | Meaning |
| --- | --- |
| `mode` | `cube` (each face by its dominant axis), `cylinder` (sides wrap around `axis`, caps project flat), `sphere` (longitude and latitude) or `smart` (angle-based planar islands within `angleLimit`); `uv_project` only, required |
| `axis` | `x`, `y` (default) or `z`, the cylinder or sphere axis |
| `angleLimit` | 1 to 89 degrees (default 66), dihedral clustering angle for `smart` mode |
| `pack` | `true` (default) packs the result into the unit square; `false` leaves uv in mesh units for a later `uv_pack` |
| `margin` | Gap between islands and around the square, 0 to 0.2 (default 0.01) |
| `rotate` | `true` (default) lays tall islands on their side; `false` keeps them upright |
| `shape` | `aabb` (default), `convex` or `concave` packing shape |
| `rotationMethod` | `none`, `axis_aligned` (default), `cardinal` or `any` (overrides `rotate`) |

Cylinder and sphere uv are measured from the centre of the bounds. `u` is arc length at the mean radius of the mesh
and `v` is the height (cylinder) or the latitude times that radius (sphere), so one unit of uv covers about one unit
of surface at the mean radius. Faces that wrap are cut on the side opposite the first radial axis. Islands are the
faces joined across edges whose two ends share the same uv; `uv_pack` finds them from the uv itself, so it also packs
an `uv_unwrap` result again (for example after `pack: false` merges) or a hand-set layout. Every island takes one common
scale, shelf-packed with a gap, so texel density keeps its ratio between islands and no two islands overlap.

The light bake does not read these uv. It unwraps every part into its own light uv, so islands that overlap in a
projected layout cannot share a lightmap texel (`tests/light-bake-projected-uv.test.js`).

Texel density measured in the tests: a cube projection gives a crate six islands with the same density to 0.1 percent,
a 24-sided cylinder projection keeps a barrel within 15 percent of the median, and a sphere stretches toward the poles
as any equirectangular map does. The result reports `islands`. `uv_warp` transforms existing corner UVs around `center` by `scale`, `rotation` and `offset` (optionally weighted by vertex group `group`).

### Edit a UV layout in code

Seven library functions edit the corner `uv` a mesh already has. `loadUvEdits()` from `crucible/addons/mesh` loads them on first use, so the mesh entry stays small. They return a new mesh
or new arrays and never change the mesh you pass. Use `uv_stitch` in a mesh recipe (`{ op: 'uv_stitch', edges }` with explicit edge indices or an edge selection rule). Weld, rip, relax and minimize stretch remain library-only, and `scene_capabilities` does not list `uv_stitch` or those helpers yet, so an agent cannot call them over MCP.

```js
import { loadUvEdits } from 'crucible/addons/mesh';

const { ripUvs, stitchUvs, minimizeUvStretch, uvStretch, uvIslands } = await loadUvEdits();
const { islands } = uvIslands(mesh);
const { mesh: rippedMesh } = ripUvs(mesh, { faces: [3] });
const { mesh: joinedMesh } = stitchUvs(rippedMesh, { edges: [12] });
const { mesh: evenMesh, energy } = minimizeUvStretch(joinedMesh, { iterations: 40, pinned: { vertices: [0] } });
const { areaStretch, angleStretch } = uvStretch(evenMesh);
```

| Function | What it does |
| --- | --- |
| `uvIslands(mesh)` | Faces joined across edges whose two ends keep the same uv and the same rip group. Returns `{ islands, islandOfFace }`. |
| `weldUvs(mesh, { selection, distance, includeRipped })` | Corners of one vertex whose uv lie within `distance` (0 to 1, default 0) take their mean. `selection` is a list of corners (default all). Ripped pieces stay apart unless `includeRipped` is true. Returns `{ mesh, welded }`. |
| `stitchUvs(mesh, { edges })` | For each listed mesh edge that is a uv seam, turns, scales and moves the island with fewer faces so the edge's two uv copies coincide, then joins them. Edges that are not seams, lie inside one island or border one face come back in `skipped` with a reason. |
| `ripUvs(mesh, { faces } or { corners })` | Splits those faces from their neighbours without moving a uv or a position. The split is the corner attribute `uv_rip`; islands, relax and a weld by distance 0 keep the pieces apart. |
| `relaxUvs(mesh, { iterations, pinned })` | Each uv point inside an island moves to the mean of the points it shares a face edge with, `iterations` times (1 to 200, default 10). Island borders and pinned points stay. |
| `minimizeUvStretch(mesh, { iterations, pinned })` | Moves free uv points down the gradient of the symmetric Dirichlet energy against the 3D triangles, 1 to 200 iterations (default 20). A step that would flip a triangle is never taken, and pinned points stay byte-identical. Vertices times iterations may not pass 600000 (about 2 seconds): a mesh of 10201 vertices takes up to 58 iterations per call, and you can call it again on the result. A layout with a zero-area uv triangle is refused with the face count; unwrap again or run `relaxUvs` first. Returns `{ mesh, energy: { before, after }, flipped, moved }`. |
| `uvStretch(mesh)` | Per face `areaStretch` and `angleStretch`, a `flipped` mark and the mesh `energy`. A face with a zero-area uv triangle reads `angleStretch` Infinity and makes `energy` Infinity. |

`ripUvs` writes the corner attribute `uv_rip`: one uint32 per corner, 0 meaning no rip. Each call gives the corners it
rips the next group number, one more than the highest number on the mesh, so the first rip is 1 and the second is 2.
Two corners join across an edge only when their uv match and their group numbers match, which is why a ripped face stays
apart after a weld by distance 0. `weldUvs` with `includeRipped: true` sets the joined corners back to their lowest group.
`stitchUvs` copies the group of the fixed island to the corners it joins.

`pinned` is an input, never stored: `{ corners: [...], vertices: [...] }`, where one pinned corner holds its whole uv point.
For `uvStretch` and the energy, 1 means undistorted. `areaStretch` is a face's uv-to-surface area ratio divided by the same
ratio over the whole mesh, so a uniformly scaled unwrap still reads 1. `angleStretch` is the ratio of the largest to the
smallest stretch of the face's triangles, so 1 means angles are kept and a layout squashed to a quarter of its width reads 4.
The energy is measured at a layout scale fixed at the start of the call, so the layout cannot lower it by shrinking.
`uv_pack` finds islands from the UVs alone and ignores `uv_rip`. It treats a ripped face that
still shares its UVs with a neighbour as part of that neighbour's island until you move it.

### Check a UV layout before a bake in code

`findUvOverlaps(mesh, options)` tells you where a layout would make a bake write two surface points to the same texel,
so you can fix it before the maps are made. It lists pairs of faces whose UV triangles overlap with a positive area
(sharing an edge or a corner is not an overlap), triangles with no area, triangles wound against the rest of the layout,
and triangles outside the 0 to 1 square. `loadUvOverlaps()` from `crucible/addons/mesh` loads it on first use. It never
changes the mesh. No recipe edit, stack node or MCP tool reaches it today, and `scene_capabilities` does not list it, so
an agent cannot call it over MCP; run it from code before a bake.

```js
import { loadUvOverlaps } from 'crucible/addons/mesh';

const { findUvOverlaps } = await loadUvOverlaps();
const report = findUvOverlaps(mesh, { limit: 50, udim: false });
if (!report.ok) {
  const { overlappingPairs, stackedPairs, degenerate, flipped, outOfBounds } = report.counts;
  const worst = report.pairs[0]; // { faceA, faceB, area, stacked }, the largest overlap first
}
```

| Option | What it does |
| --- | --- |
| `limit` | How many face pairs and face numbers to list, 0 to 100000, default 200. `counts` always cover everything and `truncated` says a list was cut. |
| `tolerance` | A share of the UV bounding box, 1e-9 to 0.01, default 1e-5. A sliver shallower than this, a triangle thinner than this and two corners closer than this count as touching, so rounding noise on a shared edge is not an overlap. |
| `udim` | `true` allows tiles: u from 0 to 10 and v from 0 up, and a triangle may not cross a tile line. Default `false`: everything must lie in the 0 to 1 square. |
| `maxTriangles`, `maxPairs` | Caps, default 2000000 triangles and 5000000 candidate pairs. A mesh or a heavily stacked layout over a cap fails with the value to raise. Each overlapping face pair is kept as one record of about 100 bytes, so the default can hold about half a gigabyte and the largest `maxPairs` (50000000) several gigabytes; raise it only when the machine has the room. Many small triangles packed into a small part of a much larger layout are refused before the scan with a message to spread the islands or check a smaller part. |

The result carries `ok` (true when there is no overlap, no degenerate, no flipped and no out-of-bounds triangle),
`overlapArea` in UV units (the sum over triangle pairs, so a point under three layers counts three times),
`overlapFraction` (that sum over `usedArea`, the area of the triangles that have one) and the lists `pairs`,
`degenerateFaces`, `flippedFaces` and `outOfBoundsFaces`. A pair is `stacked` when two triangles coincide within the
tolerance: an exact duplicate. A mirrored island on top of another shows as an overlap and as `flipped`. Faces are
triangulated the way the renderer does (the shorter diagonal of a quad, ear clipping above four corners). Two triangles of
one face are compared too, so a face whose own UV folds over itself shows as a pair with `faceA` equal to `faceB`. A mesh whose
`uv` holds fewer than two numbers for every corner is refused with the count it needs. A layout of 100000 triangles with no overlap takes about half a second.

### Game-ready packaging in code

Five library functions prepare a mesh for a game engine: one packed occlusion, roughness and metallic image, a collision
mesh with a name and an export flag, and a texel density report with a target. `loadGameReadyPack()` from
`crucible/addons/mesh` loads them on first use. They return new values and never change what you pass. No recipe edit,
stack node or MCP tool reaches them today, and `scene_capabilities` does not list them, so an agent cannot call them over MCP.
The glTF exporter does not write the flags for you yet: put `extras` on the node and `name` as its node name yourself.

```js
import { loadGameReadyPack } from 'crucible/addons/mesh';

const { packOrmTexture, collisionMeshFor, texelDensityReport, scaleUvToTexelDensity } = await loadGameReadyPack();
const { pixels } = packOrmTexture({ occlusion: aoImage, roughness: 0.6, metallic: 0, width: 512, height: 512 });
const { mesh: collision, name, extras } = collisionMeshFor(crate, { kind: 'hull', name: 'crate' });
const { median, min, max } = texelDensityReport(crate, { textureSize: 1024 });
const { mesh: sized, bounds, insideUnitSquare } = scaleUvToTexelDensity(crate, { target: 512, textureSize: 1024 });
```

| Function | What it does |
| --- | --- |
| `packOrmTexture({ occlusion, roughness, metallic, width, height })` | One RGBA `Uint8Array`: occlusion in R, roughness in G, metallic in B, alpha 255. Each channel is a `Uint8Array` (0 to 255), a `Float32Array` (0 to 1, clamped) or one number from 0 to 1. Sizes must match width times height; each side is 1 to 8192. Returns `{ pixels, width, height }`. |
| `collisionMeshFor(mesh, { kind, name, maxTriangles })` | `kind` is `box` (bounding box), `hull` (convex hull, so the mesh may not pass the hull vertex limit) or `simplified` (the mesh reduced to `maxTriangles`, required for this kind; a hull accepts it too). Returns `{ mesh, name, extras, triangles, reachedTarget }`. The collision mesh carries positions only. |
| `collisionNames(name, count)` | The naming rule: `<name>_collision` for one, `<name>_collision_01`, `<name>_collision_02` and so on for several (up to 99). |
| `texelDensityReport(mesh, { textureSize })` | Pixels per model unit (metres when the mesh is in metres) from uv area over surface area, for the whole mesh (`overall`) and for each uv island, with `min`, `max` and `median` over the islands. The median is the plain middle of the island values; large and small islands count the same. A 1 m quad on the full uv square at 1024 px reads 1024. |
| `scaleUvToTexelDensity(mesh, { target, textureSize })` | Scales every uv about the centre of the uv bounds so the median island density equals `target`. It does not repack, so the layout can leave the 0 to 1 square: `bounds` and `insideUnitSquare` say where it ended. Pack again afterwards if the layout must fit. |

`extras` is `{ collision: true, collisionKind }`. For several hulls of one object, make each with `collisionMeshFor` and
name them with `collisionNames(name, count)`.
### Several named UV maps in code

A mesh can hold up to 8 named UV maps. One of them is the active map, stored as the corner `uv` that unwrap, project,
pack and the UV edits above read and write, so none of them changes. `loadUvMaps()` from `crucible/addons/mesh` loads
the functions on first use. They return a new mesh and never change the one you pass. No recipe edit, stack node or MCP
tool reaches them today. `scene_capabilities` does not list them.

```js
import { loadUvMaps, loadUvEdits } from 'crucible/addons/mesh';

const { addUvMap, setActiveUvMap, listUvMaps, bindMaterialUvMaps } = await loadUvMaps();
const { relaxUvs } = await loadUvEdits();
const withSecond = addUvMap(mesh, 'detail', { copyFrom: 'UVMap' });
const relaxedDetail = setActiveUvMap(relaxUvs(setActiveUvMap(withSecond, 'detail')).mesh, 'UVMap');
const names = listUvMaps(relaxedDetail);
// extractRender exports extra named maps to geometry.uvMaps and geometry.lightUvs (TEXCOORD_1),
// and bindMaterialUvMaps binds material texture slots to UV channel 0 or 1.
const { geometry } = extractRender(relaxedDetail);
const bound = bindMaterialUvMaps(material, geometry, { map: 'UVMap', occlusionMap: 'detail' });
```

| Function | What it does |
| --- | --- |
| `listUvMaps(mesh)` | Every map as `{ name, active, count }`, sorted by name. A mesh with a `uv` has the active map, called `UVMap` until you rename it. |
| `addUvMap(mesh, name, { copyFrom })` | Adds a map. `copyFrom` names a map to copy (the active one too); without it every corner starts at (0, 0). |
| `removeUvMap(mesh, name)` | Drops a map. The active map cannot be removed: make another one active first. |
| `renameUvMap(mesh, from, to)` | Renames a map and keeps the active flag. |
| `setActiveUvMap(mesh, name)` | Makes the map the stored `uv`; the previous active map moves to its own entry. Naming the active map returns the mesh as it is. |
| `getUvMap(mesh, name)` | `{ name, active, data }`, a copy of two floats per corner. |
| `joinMeshesWithUvMaps(meshes, { matrices, slotMap })` | Joins the meshes in order with one active map (see below). |
| `repairUvMaps(mesh, { active })` | Mends an inconsistent mesh: one marker, no extra map of the wrong size. |

Names are 1 to 64 characters, each is used once, and `:` and the name `uv` are refused. Maps are stored as the corner attributes `uvmap:<name>` (two floats per
corner), and the active name as the corner attribute `uvmap_active:<name>` once it is not `UVMap`. A mesh with a single map
has neither, so it is byte for byte what it was before. Because they are plain corner attributes, `subdivide` and `bevel`
keep every map with the right corner count (`tests/mesh-uv-maps.test.js`); the values of an extra map after such an edit
follow whatever that edit does to a corner attribute it does not know, so check an edit you rely on before trusting the
values. The maps also count toward the 32 user attributes of `listAttributes`. `decimate` keeps the active `uv` corner attribute, while dropping extra `uvmap:*` corner attributes; add them again afterwards if you need them.

Joining meshes whose active maps differ needs `joinMeshesWithUvMaps([first, second], { matrices })`. Plain `joinMeshes` is not
supported for them: the active name is a marker that it carries like data, so the result can name the wrong map or hold two
active maps. The rule: the first mesh's active name stays active, the result holds every name any mesh has, and a mesh
that lacks a name gives its own `uv` for it. Every uv function above throws on an inconsistent mesh (two markers, the
active name also stored as an extra map, an extra map that is not two floats per corner) and names `repairUvMaps`.
One plain join goes wrong without an error: a mesh with no extra maps joined to a mesh whose active map is not `UVMap`. The result reports the second mesh's map as active for the whole mesh, while the first half's `uv` still holds its own default map. Nothing can detect that afterwards, so join meshes that carry named maps with the function above.

The baked light set is not part of the mesh model: it is the `lightUvs` of render geometry, written by the light bake.
GLB export writes only the active map as `TEXCOORD_0` (and the baked light set as `TEXCOORD_1`); extra maps stay in the
mesh and are not exported.
