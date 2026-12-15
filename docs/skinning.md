# GPU skeletal deformation

Available from version `0.4.0`.

`CrucibleRenderer` deforms skinned vertices in its color, shadow, and benchmark vertex shaders.
The implementation uses four normalized influences per vertex and a mesh-local joint palette.
All five PBR map channels remain available.

```js
const pose = createSkinPose(2);
const part = {
  geometry: {
    positions,
    normals,
    indices,
    skinIndices: new Uint16Array(joints),
    skinWeights: new Float32Array(weights),
  },
  matrix: meshWorldMatrix,
  material,
  skin: pose,
};
updateSkinPose(pose, jointWorldMatrices, inverseBindMatrices, meshWorldMatrix, bindMatrix);
renderer.updateParts([part]);
```

`createSkinPose(jointCount)` creates a retained `Float32Array` named `jointMatrices`.
Each joint occupies 16 floats in column-major order. The initial palette contains identity matrices.
`updateSkinPose()` calculates `inverse(meshWorldMatrix) * jointWorldMatrix * inverseBindMatrix * bindMatrix` for each joint.
Both optional matrices default to identity. Invalid input leaves the public palette unchanged.

The helper retains its scratch matrices and staging buffer.

Each vertex requires four joint indices and four weights.
Indices must reference the pose palette, including indices paired with zero weights.
Weights must be finite and within zero and one. Their total must be positive.

The renderer normalizes weights when packing its immutable influence texture. It does not modify the supplied weight array.
Joint matrices must be finite, affine, and nonsingular.

## GPU data and batching

Two RGBA32F textures hold the deformation data.
The influence texture stores four indices and four normalized weights in two texels per vertex.
The palette texture stores each joint matrix in four texels.
The shader fetches influences with `gl_VertexID`, so skinning uses no additional vertex attributes.

| Design | Consequence |
| --- | --- |
| Conventional attributes, with instance normals calculated in GLSL | Frees attribute slots but changes the rigid shader and its per-vertex cost. |
| Influence and palette textures | Preserves all 16 existing attribute locations and adds vertex texture fetches. |

The renderer uses textures to preserve the existing instance layout and PBR inputs.
Geometry identity shares influence textures. Pose identity shares palette textures.
A batch includes geometry, material maps, fixed map scales, and pose identity.
Parts sharing one pose can instance together. Independent poses form separate batches.

`updateParts()` uploads each submitted pose once through `texSubImage2D` using a retained padded buffer.
It validates all submitted parts and weighted transforms before modifying packed data or submitting GPU writes.
The palette and influence GPU textures retain their identities across updates.
Input validation is atomic. A WebGL failure during submission cannot roll back earlier GPU writes.

Geometry, influence arrays, pose identity, and the `jointMatrices` array identity must remain unchanged while the renderer uses them.
The matrix values inside `jointMatrices` can change before `updateParts()`.
Changing topology, influences, joint count, or pose identity requires a new renderer.
Pose changes mark shadows dirty unless the caller explicitly disables shadow updates.

## Normals and supported transforms

Positions use the weighted matrix blend. Normals use the inverse-transpose of its upper-left 3×3 matrix, followed by the instance normal matrix.
This preserves perpendicularity under nonuniform joint scaling.
The installed Three.js skin shader transforms normals directly with the blended matrix.

The methods agree when the blended matrix represents a rigid transform. They can differ under nonuniform scale or blended rotations.
Tests compare positions with Three.js and verify the normal's perpendicularity to a transformed tangent.

Singular joints and singular weighted vertex transforms fail explicitly. A vertex whose weighted transform mirrors the mesh, as when linear blend skinning pinches a finger between two joints that turn opposite ways, draws pinched as in other engines. The renderer lists it in `renderer.diagnostics` as `skin-reflected-vertices`, with the count and the joints and weights of the first one. `{ checks: false }` skips the check, so the warning then keeps its last value.
The renderer validates weighted transforms on the CPU before uploads. This validation visits every influenced vertex in submitted parts.
Skinning uses linear matrix blending. It does not implement dual-quaternion deformation or preserve volume around bent joints.

## glTF import and animation

The [glTF skin contract](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#skins) defines joint indices, weights, and inverse binds.
`parseGltf()` and `loadGltf()` import `JOINTS_0`, `WEIGHTS_0`, ordered joints, and inverse bind matrices.
Normalized unsigned byte and short weights are supported. Missing inverse binds use identity matrices.
The importer validates raw influences before Three.js can replace zero weight totals during normalization.

Imported parts expose `part.skin`. `asset.skins` contains the corresponding pose objects.
Each imported pose also contains `joints`, `inverseBindMatrices`, `jointWorldMatrices`, and `bindMatrix`.
Each joint descriptor contains its name and parent index within the palette. A parent index of `-1` means no palette parent.

`asset.applyAnimation(time, clipIndex)` samples node and joint tracks at an absolute, clamped time.
It prepares every pose before updating public part matrices or palettes.
Invalid animation transforms leave those arrays unchanged. Subsequent valid seeks can recover.
The renderer requires `updateParts(asset.parts)` after each seek.
Skinned mesh node transforms cancel through the mesh-local palette, following glTF skin semantics.

The bending fixture is `tests/fixtures/skinned-strip.js`. Its `skinnedStripAsset()` function returns a self-contained GLB.
The lower row stays fixed while the upper segment bends. The middle row blends both joints.
The fixture includes separate bend and translation clips for deterministic seek tests.

## Budgets and lifetime

GPU skinning requires at least two vertex texture units and eight combined texture units.
Texture dimensions must fit `MAX_TEXTURE_SIZE`.
Both RGBA32F textures, including padding, contribute to the renderer's existing texture memory budget.
Palette textures use 64 bytes per joint before padding. Influence textures use 32 bytes per vertex before padding.

The importer limits the joints declared by each skin through `maxJoints`, which defaults to `4096`. A skin worn by many primitives counts once.
Each skinned primitive keeps its own pose copy, 448 bytes per joint, and those copies count against `maxDecodedBytes` with the decoded accessors, so many primitives on a large skin fail on bytes, not on joints.
Existing byte, vertex, part, image, and resource limits remain active.
Palette creation supports at most `65536` joints, subject to GPU texture capacity and memory budgets.

1. Dispose the renderer before disposing its imported asset.
2. Call `asset.dispose()` to release decoder skeletons, geometry, materials, textures, and decoded images.

Renderer disposal deletes every cached palette and influence texture.
The caller owns the native geometry and pose arrays.

## Limit and transfer skin weights

Two library functions edit the `skinIndices` and `skinWeights` of render geometry (an imported part, or a mesh bound to an armature). No MCP tool or recipe field calls them yet, so an agent cannot reach them today. They load on first use, so the mesh entry stays small. Each returns `{ geometry, summary }`, a new geometry, and never changes its input. The same input gives the same bytes.

```js
import { loadSkinWeightOps } from 'crucible/addons/mesh';

const { limitSkinInfluences, transferSkinWeights } = await loadSkinWeightOps();

const light = limitSkinInfluences(geometry, { maxInfluences: 2 });
const copied = transferSkinWeights(sourceGeometry, targetGeometry, {
  sourceJoints: ['hips', 'spine', 'head'],
  targetJoints: ['head', 'spine', 'hips', 'tail'],
});
```

- `limitSkinInfluences({ maxInfluences })` keeps at most 1 to 4 joints per vertex (geometry stores four, the default). The heaviest stay, equal weights go to the lower joint index, and the kept weights are scaled to sum to 1. Duplicate joints on one vertex are added together first. A vertex that already has that few joints is left exactly as it was, and `summary.limitedVertices` counts the others. A vertex with no weight at all is refused with its number.
- `transferSkinWeights(source, target, { sourceJoints, targetJoints, mode, maxVertices })` copies the weights of `source` onto the vertices of `target`. Both meshes must lie in the same space, and `source` needs `indices` (its triangles). Each target vertex finds the nearest point on the source surface. `mode: 'surface'` (default) blends the three corners of that triangle and keeps the four heaviest joints, scaled to sum to 1. `mode: 'vertex'` copies the nearest corner as it is. A target vertex that sits on a source vertex copies that vertex exactly in both modes.
- Joints match by name. `sourceJoints` and `targetJoints` list the names in joint order, so the two skeletons can order their bones differently. A joint the source really weights that the target lacks throws and names it. A joint with only zero weights needs no match.
- `maxVertices` (default 250000, at most 1000000) bounds both meshes. `summary.farthest` is the longest reach from a target vertex to the source surface, so a bad overlap shows as a large number.
- Painted vertex groups named after bones already bind as skin weights when the mesh is bound to an armature (see the painted weights in `rig.js`), so no extra adapter was needed. For weights that follow the mesh surface instead of the distance to a bone, see the next section.

Checked on a still: a three-ring tube weighted to two joints, and a thirteen-ring copy that took its weights through `transferSkinWeights`, both bent 75 degrees at the middle joint. The dense copy bends smoothly through the same elbow with no torn or pinched rows.

## Skin weights by heat diffusion

Two limbs, or a limb and a torso, that pass close to each other keep their own weights: a vertex follows the bones it can reach over the surface, not the bone that happens to be near through the air. The automatic binding of a `skin` node weights by distance to the bone segment, so an arm bone pulls the torso side next to it. `computeHeatSkinWeights` is the opt-in alternative. It is a library function only: no `skin` field, MCP tool or Studio button calls it, so an agent cannot reach it today, and `scene_capabilities` does not list it.

```js
import { loadHeatSkinWeights } from 'crucible/addons/mesh';

const { computeHeatSkinWeights } = await loadHeatSkinWeights();

const { indices, weights, report } = computeHeatSkinWeights(
  { positions, indices: triangleIndices },
  [
    { head: [0, 0, 0], tail: [1, 0, 0] },
    { head: [1, 0, 0], tail: [2, 0, 0] },
  ],
  { maxInfluences: 4 },
);
const bound = { ...geometry, skinIndices: indices, skinWeights: weights };
```

- The mesh is triangles in the same space as the bones, each bone a `{ head, tail }` segment. The result has the layout of the automatic binding: `indices` (`Uint16Array`) and `weights` (`Float32Array`), four slots per vertex, heaviest first, weights summing to 1, plus `boneTotals` and an empty `unweighted` list. Put them into `skinIndices` and `skinWeights` of the geometry. The inputs are not changed and the same input gives the same bytes.
- Per bone it solves a smooth field over the surface (cotangent Laplacian with every triangle term clamped to zero or more, plus a heat term of `heat * area / d^2` where `d` is the distance to the nearest bone the vertex can see). A bone is seen when the straight segment from the vertex to its nearest point does not cross the mesh. The solver is a Jacobi preconditioned conjugate gradient from a fixed start, so it is deterministic.
- Options: `heat` (default 1; larger pins each vertex harder to its own bone), `maxInfluences` (1 to 4, default 4), `minWeight` (default 0.01, smaller weights are dropped before the rest is scaled to 1), `tolerance` (relative residual, default 1e-7), `maxIterations` (default 300) and `maxWork` and `maxTriangleVisits` (lower refusal caps). A misspelt option is an error. A coordinate of the mesh or a bone past 1e30 in size is refused, because squared distances overflow there; use smaller units.
- `report` lists `solves` (iterations and final residual per bone), `unconverged` (every solve that ends above the tolerance, including one that stops early), `hiddenBoneTests`, `triangleVisits`, `work` and `fallbackVertices`. A mesh island that no bone can see, such as a part inside a closed shell, cannot be solved: its vertices get the distance weights of the automatic binding and are listed in `fallbackVertices`. A vertex that no triangle uses is left out of the solve, gets the same distance weights and is listed in `unreferencedVertices` without touching the rest of the mesh, and a vertex equally near two or more bones (a ring exactly on a joint) splits its heat equally between them.
- Cost: one hierarchy query per vertex and bone tried (about 4 microseconds when the bone is hidden, less when it is seen), then per bone one solve of about 60 to 200 iterations over all vertices. The call is refused before any work when vertices times bones passes 500000, or vertices times bones times `maxIterations` passes 100000000 (at most 128 bones and 400000 vertices). Measured with the machine busy, a 20000 vertex tube with 8 bones takes about 1 second, and a hidden vertex and bone pair costs about 4 microseconds, so the visibility worst case at the 500000 pair cap is about 2 seconds. The visibility tests also stop with an error after 150000000 triangle visits (about 5 seconds), which only happens when many triangles lie on top of each other. The error says which count to lower. Fallback weights follow `minWeight` like the solved ones.
- Not built: a `skin` node field, a Studio action, or a bind that only some bones may reach.

Checked in tests on exact meshes: along a tube between two end-to-end bones the weights fall from one bone to the other and mirror each other; two close parallel tubes each take weight 1 from their own bone where distance weights leak onto the neighbour; an enclosed island falls back and is reported.

## Volume preserving skinning (CPU and live GPU)

A forearm twisted 150 to 180 degrees keeps its width with dual quaternion blending, where linear blend pinches the limb toward the bone axis. It is opt-in and works on both baked CPU poses and the live GPU skinning path (WebGL2 color/shadow vertex shaders and WebGPU deformation shader).

- **Live GPU (recipes):** set `preserveVolume: true` inside a node's `skin` block (`{ armature, preserveVolume: true }`). `loadAgentSceneModules(recipe)` loads `src/skinning-dual-quaternion-shader.js` on demand, sets `skin.mode = 2`, and splices `dualQuaternionSkinTransform` into skinned vertex shaders. Linear blend (`mode = 1`) stays the untouched default.
- **Live GPU (library):** import `createDualQuaternionSkinPose` or `enableDualQuaternionSkinning` from `src/skinning-dual-quaternion-shader.js` and use the pose with `CrucibleRenderer` like any `createSkinPose`.
- **Baked poses (CPU):** `applyPoseAsRest(armature, pose, { meshes, preserveVolume: true })` and `skinPositionsDualQuaternion` run the same algorithm on the CPU.

Measured on a closed 16-sided cylinder (radius 0.5, length 2, joint weights rising along it) bent 90 degrees about z: it holds 1.5307 at rest, 1.5160 with dual quaternions (99.0 percent) and 1.2676 with linear blend (82.8 percent). A vertex on the cylinder wall (1, 0, 0) with weights 0.5 and 0.5 on a joint that twists 180 degrees about y lands at radius 1 with dual quaternions and at radius 0 with linear blend.

```js
import { loadPoseLibrary, loadDualQuaternionSkinning } from 'crucible/addons/mesh';

const { applyPoseAsRest } = await loadPoseLibrary();
const baked = applyPoseAsRest(armature, pose, { meshes: [mesh], preserveVolume: true });

// Or skin any geometry with a palette (and its normals) directly.
const { skinPositionsDualQuaternion } = await loadDualQuaternionSkinning();
const { positions, normals } = skinPositionsDualQuaternion({ positions, normals, skinIndices, skinWeights }, jointMatrices);
```

- Each joint matrix becomes a unit dual quaternion. A vertex blends its up to 4 joints, flips each joint to the side of its heaviest influence (the lowest joint index when weights tie) so the blend takes the short way round, normalises and transforms the vertex. Normals take the blended rotation. Weights are normalised per vertex like linear blend, and a vertex whose weights total 0 throws.
- The order of a vertex's four slots never changes the result: influences are summed in joint index order and the sign anchor is the heaviest influence, so any permutation of the (index, weight) pairs gives the same bytes.
- A joint with any scale other than 1 (within 1e-4), a shear or a mirror cannot be a rigid transform, so the call throws a `RangeError` that names the joint. Bake the scale into the mesh first, or leave `preserveVolume` off to use linear blend. A NaN or Infinity in a joint matrix or a position throws and names the joint or vertex. There is no silent fallback to linear blend; leave `preserveVolume` off for such a rig. Joints no vertex uses are not checked.
- `applyPoseAsRest` does not re-bake mesh normals on either path; a mesh's `normals` pass through unchanged, so recompute them after baking if you need them.
- `applyPoseAsRest` keeps its default (linear blend) byte for byte. These functions are not MCP tools, and `scene_capabilities` does not list them.
- 20,000 vertices skin in about 30 to 75 ms on a laptop.

## Remaining limits

Additional influence sets, morph targets, reflected skin transforms, and singular weighted transforms remain unsupported.
Procedural material tags cannot combine with skinning. Standard PBR and unlit materials can.
The existing glTF restrictions on transparency, texture transforms, unsupported extensions, and compressed textures remain active.
GLB export rejects skinned parts, rather than silently discarding their skeleton and current deformation.

This unit does not add skin export, pose-aware bounds, picking, retargeting, animation blending, or a bone editor.
It does not establish full Three.js or Blender parity.
