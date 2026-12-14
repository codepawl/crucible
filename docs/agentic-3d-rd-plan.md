# Agentic 3D architecture and R&D integration plan

This document maps five low-GPU R&D tracks onto the current Crucible codebase. It defines module hook points, workspace boundaries, prerequisite refactors, and phased verification gates.

All five tracks prioritize deterministic CPU and WebAssembly execution first. Optional GPU paths run only when measured CPU throughput misses interactive budgets.

## 1. Current architecture baseline

Crucible currently ships one primary npm package (`@codepawlhq/crucible`) with flat source modules under `src/` and lazy addon subpaths in [config/vite.lib.config.js](../config/vite.lib.config.js).

- **Scene graph**: [src/scene-graph.js](../src/scene-graph.js) evaluates a 4,096-node, 256-level DAG in topological parent order. Each node stores a Float32 `localMatrix`, a parent-space `pivot`, and an atomic `worldMatrix`.
- **Recipe runtime**: [src/agent-scene.js](../src/agent-scene.js) validates `crucible.scene` v1 JSON recipes, revisions, and checkpoints. [src/agent-scene-modules.js](../src/agent-scene-modules.js) lazy-loads 78 optional feature modules on demand.
- **Spatial relations**: [src/agent-relations.js](../src/agent-relations.js) solves seven relation kinds (`attach`, `flush`, `align`, `centered`, `gap`, `level`, `connect`) in dependency order. [src/agent-align.js](../src/agent-align.js) provides one-shot `align` and `distribute` operators.
- **Geometry and Rust kernels**: [tools/mesh-kernel-rs/src/lib.rs](../tools/mesh-kernel-rs/src/lib.rs) compiles `#![forbid(unsafe_code)]` Rust to both a native binary and `wasm32-unknown-unknown`. It talks to JavaScript through the `CMSH` binary codec in [src/mesh-kernel-codec.js](../src/mesh-kernel-codec.js) and the worker pool in [src/kernel-offload.js](../src/kernel-offload.js). Semantic UV unwrapping ships as a 331 KB WASM binary via [src/foil-wasm.js](../src/foil-wasm.js).
- **Diagnostics and auditing**: Mesh checks live in [src/mesh-lint.js](../src/mesh-lint.js) and [src/mesh-lint-geometry.js](../src/mesh-lint-geometry.js). Scene checks split across [src/scene-audit.js](../src/scene-audit.js), [src/frame-checks.js](../src/frame-checks.js), [src/unsupported-part.js](../src/unsupported-part.js), and [src/agent-diagnostics.js](../src/agent-diagnostics.js).
- **MCP surface and benchmark**: [scripts/mcp-server.mjs](../scripts/mcp-server.mjs) exposes 25 bounded stdio tools within a 100 KB schema ceiling ([bench/tool-cost-ceilings.json](../bench/tool-cost-ceilings.json)). A headless browser preview ([scripts/agent-preview-browser.js](../scripts/agent-preview-browser.js)) owns rendering, while [bench/agent-modeling/README.md](../bench/agent-modeling/README.md) grades multi-turn modeling tasks.

## 2. Workspace and package layout proposal

Keep `@codepawlhq/crucible` as the main runtime entry and upgrade `crucible.scene` in place to `schemaVersion: 2`. Do not introduce a separate translation DSL layer. Extract only pure-CPU validation, linting, and heavy WASM kernels into workspace packages.

```text
crucible/
  packages/
    linter/            # @codepawlhq/crucible-linter: Compiler gate + BVH/raycast scene linter (single-source math/BVH)
    scene-v2/          # @codepawlhq/crucible-scene-v2: pure-CPU schema validator, anchor generator, 6-constraint DAG solver
    mesh-wasm/         # @codepawlhq/crucible-mesh-wasm: optional heavy WASM worker bundle (quad retopo, QEM, meshopt)
    denoise-oidn/      # existing native denoiser addon
    roblox-import/     # existing importer package
    three-bridge/      # existing bridge metadata
    three-compat/      # existing compatibility package
  tools/
    mesh-kernel-rs/    # unified safe Rust geometry kernel (native CLI + wasm32 SIMD target)
  src/                 # core renderer, scene graph, shared math/BVH modules, lazy addons
  scripts/             # MCP server, preview host, build and gate scripts
  bench/
    agent-modeling/    # private multi-turn agentic 3D benchmark suite
```

Why this split matches repository constraints:

- Upgrading `crucible.scene` directly avoids dual-format maintenance and `node_id` remapping bugs. It also keeps MCP schemas safely under the 100 KB ceiling in [bench/tool-cost-ceilings.json](../bench/tool-cost-ceilings.json).
- [scripts/build-mcp.mjs](../scripts/build-mcp.mjs) forbids bundling `src/agent-scene.js` into `build/mcp/server.mjs` to save 120 KB in the npm archive. Keeping `packages/scene-v2` renderer-free lets `server.mjs` validate v2 schemas and DAG constraints directly in Node.
- `packages/linter` shares one single source of truth for math and BVH kernels with `src/` ([src/oriented-size.js](../src/oriented-size.js), [src/mesh-query.js](../src/mesh-query.js), [src/triangle-bvh.js](../src/triangle-bvh.js), [src/ray-query.js](../src/ray-query.js)). Never duplicate geometry math across packages.
- `packages/mesh-wasm` keeps multi-megabyte WebAssembly retopology and compression binaries out of the default `@codepawlhq/crucible` archive budget (`entry:core` adds 0 B).

## 3. Pre-Phase-1 bottlenecks and required refactors

Resolve five structural bottlenecks in the current codebase before starting Wave 1.

### 3.1 Large source files past the 1,500-line gate

[scripts/check-large-file-growth.mjs](../scripts/check-large-file-growth.mjs) fails preflight if any `src/*.js` file over 1,500 lines grows. `src/agent-scene.js` is currently 3,062 lines. `scripts/mcp-server.mjs` (1,684 lines) and `scripts/agent-preview-browser.js` (1,798 lines) are also dense.

Refactor: extract geometry normalization and relation hooks from `src/agent-scene.js` into registered modules via [src/object-data-hooks.js](../src/object-data-hooks.js) before adding new primitives or compiler checks.

### 3.2 Fail-fast single-error throwing vs. multi-error collection

`createAgentScene`, `normalizeRelations`, and `normalizeMeshEdits` throw a `TypeError` or `RangeError` on the first invalid field. An agent with four mistakes spends four round-trips uncovering them one by one.

Refactor: introduce a bounded `DiagnosticBag` collector across schema, reference, and constraint passes. Return up to five prioritized errors in one structured MCP response.

### 3.3 Mixed rotation, unit-solid scaling, and group-bounds blind spots

`crucible.scene` v1 stores `nodes[].rotation` as XYZW quaternions, while [src/node-constraints.js](../src/node-constraints.js) uses Euler degrees and [src/mesh-recipe.js](../src/mesh-recipe.js) uses radians. Also, `box` and `cylinder` generate unit solids (`-0.5` to `0.5`). Agents resize them with non-uniform `node.scale`, which distorts bevels and UVs. Finally, [src/agent-relations.js](../src/agent-relations.js) and [src/agent-align.js](../src/agent-align.js) reject `group` nodes (`geometry === undefined`).

Refactor:

- Compute hierarchical world and local bounds across `group` subtrees in Wave 0 so assemblies participate in linting and placement.
- In `crucible.scene` v2 (Wave 2), bake declarative `geo` meter dimensions into vertex positions so authored nodes default to `scale: [1, 1, 1]`.
- Convert declarative Euler degrees (`[rx, ry, rz]`, Y-up) to unit quaternions via [src/rotation-euler.js](../src/rotation-euler.js) while keeping v1 quaternion recipes valid.

### 3.4 Fragmented spatial checks and duplicate BVH builds

Spatial checks currently split across five disconnected code paths:

1. `placementProblems` in [src/frame-checks.js](../src/frame-checks.js) checks axis-aligned AABBs up to 256 parts and runs only during `scene_look`.
2. `auditScene` in [src/scene-audit.js](../src/scene-audit.js) runs 15-axis OBB SAT and coplanar checks, and is disconnected from MCP tools.
3. `findUnsupportedParts` in [src/unsupported-part.js](../src/unsupported-part.js) builds its own 400k-triangle world BVH for 4x4 footprint raycasts without Center-of-Mass math.
4. `lintMeshGeometry` in [src/mesh-lint-geometry.js](../src/mesh-lint-geometry.js) builds per-part BVHs up to 60k faces and encodes part pairs as magic integers.
5. `measureQuery` in [src/agent-measure.js](../src/agent-measure.js) builds fresh triangle BVHs per distance call.

Refactor: introduce one revision-keyed `SceneBvhCache` over [src/triangle-bvh.js](../src/triangle-bvh.js) and [src/ray-query.js](../src/ray-query.js). Share it across `packages/linter`, `scene_inspect`, constraint raycasting, and camera occlusion checks.

### 3.5 MCP schema byte ceiling and JSON-stringify module sniffing

Total MCP tool schemas sit at 81,750 B against the 100,000 B hard ceiling ([bench/tool-cost-budgets.json](../bench/tool-cost-budgets.json)). `scene_create` sits at 15,290 B. Meanwhile, [src/agent-scene-modules.js](../src/agent-scene-modules.js) detects lazy modules by running `JSON.stringify` and regex matching.

Refactor: keep top-level MCP tool schemas compact using folded branches and serve full v2 field schemas via `scene_capabilities` topics (`sceneV2`, `constraints`, `linter`). Emit required lazy-module names directly from the v2 validator instead of string-scanning recipes.

## 4. R&D track integration map (prioritized order)

### Track 1 (Wave 1): Unified 3D Compiler and Geometry Linter

Goal: ship the deterministic Compiler gate and BVH/raycast Linter first on existing `crucible.scene` v1 geometry and [src/agent-relations.js](../src/agent-relations.js). Measure real `fixRounds` and token savings in `bench/agent-modeling` before finalizing v2 scene design.

| Layer | Codes | Default state | Hook modules |
| --- | --- | --- | --- |
| Compiler (hard block) | `UNKNOWN_REF`, `CYCLIC_CONSTRAINT`, `INVALID_PARAM` (Wave 1) + `CONFLICTING_CONSTRAINTS` (expanded in Wave 2) | Enabled by default on v1 relations, extended for 6-constraint DAG in Wave 2 | `packages/linter/src/compile-gate.js`, [src/agent-relations.js](../src/agent-relations.js) |
| Compiler (geometry hard block) | `NON_MANIFOLD`, `INVERTED_NORMALS`, `EMPTY_CSG_RESULT` | Enabled by default | [src/mesh-lint.js](../src/mesh-lint.js), [src/mesh-boolean.js](../src/mesh-boolean.js), [src/mesh-kernel-wasm.js](../src/mesh-kernel-wasm.js) |
| Compiler (optional geometry check) | `SELF_INTERSECTION` | Opt-in flag | [src/mesh-lint-geometry.js](../src/mesh-lint-geometry.js) |
| Linter (core low-false-positive warnings) | `PENETRATION` (narrow BVH), `FLOATING`, `OUT_OF_BOUNDS`, `POLY_BUDGET`, `SCALE_ANOMALY` | Enabled by default | `packages/linter/src/scene-linter.js`, [src/scene-audit.js](../src/scene-audit.js), [src/unsupported-part.js](../src/unsupported-part.js), [src/budget.js](../src/budget.js) |
| Linter (optional stability warning) | `UNSTABLE_COM` | Opt-in flag | CoM tetrahedron moments from [src/mesh-lint.js](../src/mesh-lint.js) + BVH support hull |

Key constraints for `packages/linter`:

- **Single source of truth**: `packages/linter` imports [src/oriented-size.js](../src/oriented-size.js), [src/mesh-query.js](../src/mesh-query.js), [src/triangle-bvh.js](../src/triangle-bvh.js), and [src/ray-query.js](../src/ray-query.js) directly. Never duplicate math or BVH code.
- **Low-false-positive defaults**: enable `PENETRATION` (broad-phase OBB SAT narrowed by triangle-BVH depth), `FLOATING`, `EMPTY_CSG_RESULT`, `NON_MANIFOLD`, and `INVERTED_NORMALS` by default. Keep `UNSTABLE_COM` and `SELF_INTERSECTION` behind opt-in flags so stylized props and open shells stay quiet.
- **Bounded MCP JSON output**: support node-level `lint_ignore` (rule list or `{ code, peer }` pairs) and deduplicate via [src/diagnostic-repeats.js](../src/diagnostic-repeats.js). Cap responses at `max_findings: 5` with measured values and `fix_hint`.

```json
{
  "ok": false,
  "stage": "linter",
  "counts": { "errors": 0, "warnings": 2, "suppressed": 1 },
  "findings": [
    {
      "code": "PENETRATION",
      "severity": "warning",
      "node_id": "chair_leg_fl",
      "peer_node_id": "rug",
      "measured": { "depth_m": 0.034, "axis": [0, 1, 0] },
      "fix_hint": "Raise chair_leg_fl by 0.034 m along +Y, or attach its bottom to rug."
    }
  ]
}
```

### Track 2 (Wave 2): `crucible.scene` v2 and 6-constraint DAG solver

Goal: evolve `crucible.scene` to `schemaVersion: 2` as the native Scene IR using empirical failure data collected from Wave 1 benchmark runs. Keep full backward compatibility with `schemaVersion: 1` recipes so existing showcases and all 29 tasks in `bench/agent-modeling` keep passing unchanged.

- **Backward compatibility**: dispatch on `schemaVersion: 2` (or explicit `geo` and `place` node branches) while routing `schemaVersion: 1` recipes through the existing path untouched.
- **Pure-CPU Node boundary**: place v2 schema validation, Semantic Anchors, and DAG solving in `packages/scene-v2` with zero DOM imports. `scripts/mcp-server.mjs` calls it directly in Node without triggering the `agent-scene.js` guard in [scripts/build-mcp.mjs](../scripts/build-mcp.mjs).

| Sub-feature | Target module | Existing codebase hook points |
| --- | --- | --- |
| `crucible.scene` v2 JSON/YAML schema | `packages/scene-v2/src/schema.js` | `scripts/mcp-server.mjs` (`scene_create`, `scene_apply`, `scene_capabilities` topic `sceneV2`) |
| Missing primitives (`capsule`, `plane`) | `src/geometry.js`, `packages/scene-v2/src/geo.js` | Add `capsule` and Y-up `plane` beside `box`, `cylinder`, `sphere`, `torus` in [src/geometry.js](../src/geometry.js) |
| Meter-baked `geo`, `sweep`, `csg`, `array` | `packages/scene-v2/src/geo.js`, [src/curve-sweep.js](../src/curve-sweep.js) | Bake meter dimensions into vertex buffers (no `node.scale` bevel/UV distortion). Map `sweep` to [src/curve-sweep.js](../src/curve-sweep.js), `csg` to [src/mesh-boolean.js](../src/mesh-boolean.js), and `array` to [src/mesh-instances.js](../src/mesh-instances.js) |
| Auto Semantic Anchors from bounds | `packages/scene-v2/src/anchors.js` | Derive 6 faces, 12 edges, 8 corners, `center`, `origin`, and `tag:*` sub-bounds across mesh and `group` nodes via [src/oriented-size.js](../src/oriented-size.js) |
| Topological 6-constraint solver | `packages/scene-v2/src/solver.js` | Register via [src/object-data-hooks.js](../src/object-data-hooks.js) (`registerRelationSolver`), extending [src/agent-relations.js](../src/agent-relations.js) and Linter constraint error codes |

Six core spatial constraints in `crucible.scene` v2 (`place`):

1. `rest_on`: seat source `bottom` anchor onto target `top` anchor or downward `SceneBvhCache` raycast height.
2. `attach`: mate source anchor or port to target anchor or port, aligning outward normals with optional `roll` degrees.
3. `align`: match `min`, `center`, `max`, or named anchor coordinates across `x`, `y`, or `z` axes.
4. `keep_inside`: clamp source world bounds within target container interior bounds minus `margin` meters.
5. `clear_of`: enforce minimum 2D or 3D separation `gap` meters from obstacle nodes along unconstrained axes.
6. `offset` / `rotate`: apply local or anchor-frame translation (`[dx, dy, dz]` meters) and Euler rotation (`[rx, ry, rz]` degrees) after anchor resolution.

### Track 3 (Wave 3): Visual Prompting and Next-Best-View (NBV) for VLMs

Goal: remove blind manual camera guessing and occluded text labels during VLM self-correction loops.

- **Next-Best-View camera solver (`src/agent-nbv.js`)**:
  - Hooks into `scene_look` and `scene_review` in [scripts/agent-preview-browser.js](../scripts/agent-preview-browser.js) via `camera: "auto"` or `camera: { mode: "nbv", focus: ["node_a"] }`.
  - Focuses on nodes mutated in the latest `scene_apply` diff ([src/agent-apply-report.js](../src/agent-apply-report.js)) and nodes flagged by `packages/linter`.
  - Evaluates 16 to 32 candidate viewpoints clamped inside room walls via [src/closed-room.js](../src/closed-room.js) and `SceneBvhCache`.
  - Scores each view by visible focus pixel share (`objectId` pass in [src/render-passes.js](../src/render-passes.js)), orthogonality to contact or gap vectors, and low foreground occlusion.
- **3D Set-of-Mark and visual overlays (`src/agent-overlays.js`)**:
  - Upgrade `collectLabels` and `paintLabels` in [scripts/agent-preview-browser.js](../scripts/agent-preview-browser.js) with the `objectId` pass. Place `node_id` badges on visible pixels and report `occluded_by` in JSON when hidden.
  - Add toggleable AI overlays: calibrated meter grid and axis ruler, penetration highlight masks, and floating drop-lines with meter annotations.
  - Extend `LOOK_VIEW_PASSES` in [src/look-views.js](../src/look-views.js) to expose existing `wireframe` ([src/wireframe-pass.js](../src/wireframe-pass.js)), `depth`, and `objectId` views to `scene_look` and `scene_review`.

### Track 4 (Wave 1 baseline + Wave 3 full): Agentic 3D Benchmark

Goal: turn `packages/linter` and [bench/agent-modeling/](../bench/agent-modeling/README.md) into an automated, model-agnostic multi-turn 3D evaluation benchmark.

- **Wave 1 baseline hook (`bench/agent-modeling/linter-grade.mjs`)**: wire `packages/linter` into the 29-task suite. Measure baseline `fixRounds` ([bench/agent-modeling/fix-rounds.mjs](../bench/agent-modeling/fix-rounds.mjs)), token usage, and failure taxonomy before Wave 2.
- **Wave 3 multi-provider runner (`bench/agent-modeling/provider-runner.mjs`)**: decouple benchmark runs from a single CLI. Reuse [bin/crucible-ai-transport.mjs](../bin/crucible-ai-transport.mjs) and [bin/crucible-mcp-client.mjs](../bin/crucible-mcp-client.mjs) for pluggable model routing.
- **Tracked dimensions and ablations**: score constraint accuracy, physical plausibility (`PENETRATION`, `FLOATING`, `UNSTABLE_COM`), topology health (`lintMesh`), repair curves, and token cost. Compare ablations across `--linter`, `--v2`, and `--nbv`.

### Track 5 (Wave 4): Client-side mesh cleanup and optimization

Goal: deliver production-ready quad retopology, sharp-edge decimation, semantic part splitting, and compressed asset packaging directly inside the browser.

Execution substrate choice: implement topology-heavy kernels in **Rust compiled to `wasm32-unknown-unknown` with SIMD inside Web Workers** ([tools/mesh-kernel-rs/](../tools/mesh-kernel-rs/Cargo.toml) + [src/kernel-offload.js](../src/kernel-offload.js), shipped via optional `packages/mesh-wasm`). Topology edits are branch-heavy and require cross-platform byte determinism ([docs/webgpu-decision.md](webgpu-decision.md)). Reserve **WebGPU compute** ([src/webgpu-device.js](../src/webgpu-device.js)) as an opt-in accelerator for dense field and ray-baking workloads (`>100k` triangles) with automatic WASM worker fallback.

| Capability | Target Rust / WASM module | JavaScript & Studio hook points |
| --- | --- | --- |
| Feature-aligned quad-remeshing | `tools/mesh-kernel-rs/src/quad_retopo.rs` (`packages/mesh-wasm`) | Upgrade [src/mesh-retopo.js](../src/mesh-retopo.js) beyond isotropic surface-nets (`mode: "quad_flow"`) with 4-RoSy crease locking and fold-guarded quad fairing |
| Crease & UV-preserving decimation | `tools/mesh-kernel-rs/src/decimate.rs` | Unify [src/mesh-decimate.js](../src/mesh-decimate.js) and [src/geometry-simplify.js](../src/geometry-simplify.js) with seam, sharp-edge, and material-slot quadric barriers in WASM |
| Semantic part segmentation | `tools/mesh-kernel-rs/src/segment.rs` (reusing `foil` crease/visibility cuts) | Extend [src/agent-mesh-parts.js](../src/agent-mesh-parts.js) (`separate-by: "loose" \| "material" \| "semantic"`) with automatic part pivots and cap sealing |
| Browser asset packing & compression | `tools/mesh-kernel-rs/src/pack_opt.rs`, `src/scene-pack-core.js` | Split `node:fs` out of [src/scene-pack.js](../src/scene-pack.js). Add vertex-cache reorder, quantized `EXT_meshopt_compression` encoding (complementing decode-only [src/gltf-meshopt.js](../src/gltf-meshopt.js)), and Worker/WebGPU map baking ([src/mesh-map-bake.js](../src/mesh-map-bake.js)) to [src/export.js](../src/export.js) |

## 5. Phased rollout and verification gates

1. **Wave 0 (Prerequisite refactors)**: split `src/agent-scene.js` helpers below 1,500 lines, add `group` bounds, `DiagnosticBag`, and shared `SceneBvhCache`. Gate: `npm run preflight` green and `entry:core` +0 B.
2. **Wave 1 (`packages/linter` + Benchmark baseline)**: ship the Compiler gate and BVH Linter on v1 scenes and `agent-relations.js`. Enable low-false-positive rules by default and keep `UNSTABLE_COM` and `SELF_INTERSECTION` opt-in. Wire `linter-grade.mjs` into `bench/agent-modeling` to measure `fixRounds` and token baselines.
3. **Wave 2 (`crucible.scene` v2 + 6-constraint DAG)**: ship pure-CPU `packages/scene-v2` with v1 dispatch, meter-baked `geo`, Euler degrees, new primitives, and anchors. Extend `packages/linter` with v2 constraint error codes. Gate: all 29 v1 tasks pass and `npm run tool-cost` stays under ceiling.
4. **Wave 3 (NBV, Set-of-Mark & Multi-VLM Benchmark)**: ship `src/agent-nbv.js`, occlusion-tested Set-of-Mark overlays, and `wireframe` or `depth` look views. Add the multi-provider benchmark runner in `bench/agent-modeling/`. Gate: lower `fixRounds` and token cost with `--linter on --nbv on`.
5. **Wave 4 (`packages/mesh-wasm` & Browser Pack)**: ship WASM feature-aligned quad-retopo, seam-preserving QEM decimation, semantic part splitting, and browser-native compressed GLB/pack export. Gate: `entry:core` +0 B, manifold output verified by `packages/linter`, and >= 5x speedup over single-threaded JS on 200k-triangle assets.
