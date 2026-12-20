# Scene defaults and edit safety

## Scale and placement

- Start with `environment.setup: "daylight"` and AO off. Try `studio` for products, `overcast` for soft light or `sunset` for warmth.
- The preview draws a floor and a contact shadow below the lowest geometry. Use `environment.ground: false` to remove both.
- Keep automatic framing and the floor for skinned GLBs. Both use posed bounds.
- Use metres and Euler degrees for v2. Keep node `scale` at `[1,1,1]` when `geo` already has the intended dimensions.
- Use `width`, `height` and `depth` for boxes. A cylinder takes `radius` and `height`. A sphere takes `radius`. A v2 plane spans XZ.
- Legacy v1 uses a unit cube and unit radii. A six-sided cylinder spans 1.732 times its Z scale across flats.
- Compute each part's bottom and top from its support surface. Verify world bounds with `scene_inspect`.
- Use v2 anchors and `place` constraints so attached parts follow edits. Query the `constraints` topic.
- In v1, use `relations` with `attach`, `gap`, `flush`, `align` or `centered`. For an exact top height use `relations: [{kind:"level",at:"top",y:0.5}]`.
- Share a geometry ID for repeated v1 parts. Change each node transform separately.

## Surfaces, models and assets

- For real objects, search `scene_asset_catalog` first. If nothing fits, report the search and build a custom mesh.
- Place by `asset: {name:"sheep_body.glb"}` or use `assetName` in `scene_create_asset`. A re-export changes the digest. Use only one identifier.
- Over 256 numbered images form a catalog sequence. Use `map: {sequence:{catalog:"frame_####.png",fps}}` on a material.
- Use material `pattern` for surfaces without UVs. Glass needs `transmission` and nonzero `thickness`.
- Hide a part with `visible: false`. Adjust `castShadow` and `receiveShadow` separately. Use `holdout` and `shadowCatcher` on transparent output.
- For characters use `armatures`, per-mesh `skin` and `motion.ik`, or import a GLB. Inspect physics, particle and hair results with `scene_inspect`.
- For polygon edits use `mesh_edit` or `mesh_stack`. Query `operators` for batches. See [mesh modeling](mesh-modeling.md).
- Check `mesh_inspect {uvOverlap:true}` before baking. Use `material.bakeFrom` for normals or ORM. The operator `bake-sculpt-to-low` combines decimation, unwrap and baking.
- For GLB use `scene_export_glb` with a configured `--jobs` directory. Check `compression: "meshopt"` and `variants` for material choices.
- Mesh exports accept `obj`, `stl` or `ply` with `unit`, `up` and `nodes`.

## Sessions and variants

- Without `sessionId`, the server uses the last active scene. It keeps four sessions and sixteen checkpoints per scene.
- Check `evictedSessions` and `evictedCheckpointIds` before relying on earlier handles.
- Pass a `branch` to `scene_apply` for variants. Compare branches per shot in `scene_review`. Keep one with `scene_restore`.
- Undo a risky edit with a checkpoint or one of the last four revisions. Release unused checkpoints with `scene_release_checkpoint` when available.
- Compare materials with `scene_fit_look`. For pins and lasso feedback use `scene_ask_user` or `scene_export_web` with `review: true`.
- See [feedback](effects-and-feedback.md) for shared materials and `reviewFile`.
- Check version changes in `https://crucible.codepawl.com/changelog.json`. For bug reports include reproduction steps, a minimal recipe and a still. Remove local paths.