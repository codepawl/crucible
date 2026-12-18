# `@codepawlhq/crucible-linter`

Pure-CPU 3D compiler gate and BVH geometry linter for Crucible scenes.

Every finding carries `id`, `severity`, `message`, `where` and `fix` next to its rule fields. See [the finding contract](https://github.com/codepawl/crucible/blob/main/docs/finding-contract.md).

## What it checks

### Compiler gate (`compileScene`)

Hard-block rules (`severity: "error"`):

- `UNKNOWN_REF`: missing geometry, material, parent, or relation target ID.
- `CYCLIC_CONSTRAINT`: cycle across parent hierarchy and spatial relations.
- `INVALID_PARAM`: non-finite transform values, zero-scale axes, or conflicting v1 relation axes on the same node.
- `EMPTY_CSG_RESULT`: geometry produced zero drawable triangles after edits or boolean operations.
- `NON_MANIFOLD`: true non-manifold topology (edges shared by more than two faces or degenerate zero-area faces). Valid open surfaces such as planes, grids, and intentional shells are never rejected.
- `INVERTED_NORMALS`: closed solids with inward winding or inconsistent edge orientation.
- `SELF_INTERSECTION` (opt-in via `rules: { selfIntersection: true }`): closed mesh self-intersection check.

### Geometry linter (`lintScene`)

Quantitative spatial and budget warnings (`severity: "warning"`):

- `PENETRATION`: narrow-phase triangle-BVH overlap with measured penetration depth in meters and separation axis.
- `FLOATING`: downward raycast gap over `SceneBvhCache` for unsupported non-grounded solid parts.
- `OUT_OF_BOUNDS`: part exceeding configured `sceneBounds` or safe world coordinate bounds.
- `POLY_BUDGET`: per-node or total scene triangle budget exceeded.
- `SCALE_ANOMALY`: extreme micro/macro extents or collapsed non-planar solids.
- `UNSTABLE_COM` (opt-in via `rules: { unstableCom: true }`): solid center of mass outside its bottom support footprint.

## Usage

```js
import { runSceneGate } from '@codepawlhq/crucible-linter';

const report = runSceneGate({ recipe, parts, revision, bvhCache }, { maxFindings: 5 });
```

## Standalone package build

In the monorepo, `packages/linter` imports shared pure-CPU math and BVH kernels directly from `src/` with zero duplicated code. Run `npm --prefix packages/linter run build` (or `npm pack` inside `packages/linter`) to produce the self-contained `dist/index.mjs` bundle.
