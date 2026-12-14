# `@codepawlhq/crucible-scene-v2`

Pure-CPU schema validator, meter-baked `geo` compiler, auto semantic anchors, and 6-constraint DAG solver for `crucible.scene` (`schemaVersion: 2`).

## What it provides

- **Schema & compiler gate (`validateSceneV2`, `compileSceneV2`, `validateV2OperationFields`)**: validates `format: "crucible.scene"`, `schemaVersion: 2`, inline `node.geo` vs `node.geometry` mutual exclusion, Euler degrees or quaternion `rotation`, `anchors`, `place` constraints, dependency cycles (`CYCLIC_CONSTRAINT`), and emits `neededModules` directly without JSON string scanning.
- **Meter-baked `geo` (`validateGeoDescriptor`, `normalizeGeoDescriptor`, `geoSignature`, `bakeDimensionsIntoGeometry`, `compileGeoDescriptor`)**: normalizes `box`, `cylinder`, `sphere`, `capsule`, Y-up `plane`, `grid`, `cone`, `icoSphere`, `torus`, `circle`, `line`, `sweep`, `csg` (with closed-operand rejection, depth cap `4`, and work cap `250_000`), and `array` into meter-exact local buffers with injected runtime builders.
- **Auto semantic anchors (`resolveNodeAnchor`, `listNodeAnchors`)**: resolves `center`, `origin`, 6 faces, 12 edges, 8 corners, `tag:<name>` / `tag:<name>.<subAnchor>` sub-bounds, and custom `node.anchors` / `node.ports` across mesh and group subtrees.
- **6-constraint DAG solver (`solveSceneV2Constraints`)**: solves `rest_on` (including 5-ray local BVH footprint casting), `attach` (with deterministic 180-degree antiparallel normal fallback and `roll`), `align`, `offset`/`rotate`, `keep_inside`, and `clear_of` in topological order with parent-space inverse transforms and `CONFLICTING_CONSTRAINTS` reporting.

## Standalone package build

In the monorepo, `packages/scene-v2` imports shared pure-CPU math and BVH kernels from `src/` with zero renderer, DOM, or WebGL imports. Run `npm --prefix packages/scene-v2 run build` (or `node packages/scene-v2/scripts/build.mjs`) to produce `dist/index.mjs`.
