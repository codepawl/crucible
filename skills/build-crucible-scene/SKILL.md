---
name: build-crucible-scene
description: Build, inspect or edit a crucible 3D scene in any language. Includes .cru files, mesh conversion and repair, assets, checkpoints, lighting, materials, clouds, camera previews, visual feedback, GLB and web exports. Use render-crucible-media for final stills, video and render jobs.
license: MIT
---

# Build a scene

Reply in the language of the request unless the user specifies another. Keep tool names, fields, IDs, paths and error codes exact. Use the requested language for new labels. Preserve supplied copy unless asked to translate it.

## Pick the first step

Use the current state. Skip steps already done. For a question that needs no scene data, answer directly.

| Open scene | Next tool |
|---|---|
| Show the current camera or one preview | `scene_look` with `response_format: "concise"` when available and optional `labels: true` |
| Compare angles, times or poses in a grid | `scene_review` with the current `expectedRevision`, up to four `shots` and optional `checks: "realism"` |
| Find IDs, dimensions or a missing or stale revision | `scene_inspect` with `ids` or a small `limit` |
| Change known parts at a known revision | `scene_apply` with `expectedRevision` and one batch of `operations` |
| Save a restore point or undo to one | `scene_checkpoint` to save, `scene_restore` to undo |
| Export the scene | `scene_export_recipe` for .cru, `scene_export_glb` for GLB, `scene_export_web` for browsers |
| Drop a checkpoint or close a session | `scene_release_checkpoint` or `scene_dispose` respectively |
| Open a verified catalog asset | `scene_create_asset` with its asset ID |
| Inspect topology, edit faces or set modifiers | `mesh_inspect`, `mesh_edit` or `mesh_stack` |
| Convert a file | `mesh_convert` for configured assets, `crucible convert` for local files |
| Fit target region colours or ask for annotations | `scene_fit_look` for measured targets, `scene_ask_user` for browser markup |
| Find a model | `scene_asset_catalog` before modeling a real object. Check scale and silhouette. |
| Check server support or limits | `scene_capabilities` with up to eight topics and `response_format: "concise"` |
| Start a new scene | `scene_create` with `recipe: {format:"crucible.scene",schemaVersion:2,nodes:[]}`, inline `geo` in metres and Euler degrees |

Match the host. Use exposed tools for live state. For local files with shell access, use the CLI. Without image input, use measurements and return a preview for review. State which visual checks remain.

Ask for specific fields together, for example `["nodeFields.translation","materialFields.roughness","environment.lightDirection"]`. On older servers check the topic index.

- Before drafting from a reference, trace receding edges to the horizon. Match the visible faces, lens and height of one upright part in frame. Use its size to set the proportions, attachment points and construction of the other parts.
- Trace cast shadows back towards the key. Check the lit side and shadow detail before changing surface colours. For outdoor sky use `environment.world: true` and check haze at the far end. Confirm that rows recede in the right direction. Match the silhouette, margins and open spaces. Follow the brief for intentional changes. Use a `lathe` profile for turned forms and one `sweep` per continuous bend. Seat both ends in their supports.
- Check the largest regional differences against the brief. Fix global lighting before tinting a material to compensate for a dark render. A lower frame error can still hide a broken joint.
- Match highlight width with the lighting and roughness. Check [pattern scale and direction](references/materials.md#patterns) before adding grain.
- Trace joints and both ends of cables on the PNG. Bounds can overlap even when the pieces miss each other. Keep intentional gaps.
- Check geometry with `crucible inspect scene.cru --json --max-problems 5`.
- Compare views with `crucible review scene.cru --plan views.json --out proof`. See [batch review](references/batch-review.md).
- For automatic PNG review with a vision provider use `crucible agent "<brief>" --out draft.cru --render still.png --visual-review` when available. Add `--reference ref.jpg` only for a reference the user wants sent to the provider. Add `--staged` for a clay check and part edits when supported.
- Match the source aspect before adjusting the lens. Check the main form in clay, then edit the affected assembly by ID. Keep verified joints and framing fixed.
- In inline `geo`, a Bézier sweep passes through every knot. One cubic bend uses two `position` knots with absolute local `handleOut` and `handleIn`. For repeated primitives consider `realize: false` on the array to share geometry. Check the node budget after expansion.
- Convert a mesh with `crucible convert part.obj --to glb`.

Use an existing MCP connection first for live scenes. Check which tools the host exposes before calling them.
Start the MCP server without a checkout using `npx --package @codepawlhq/crucible crucible-mcp --backend gpu --assets <abs dir> --jobs <abs dir>`
(`--assets` for GLB, HDR and cube files, `--jobs` for render jobs, `--backend cpu` without a GPU).

Choose `--tools core` for basic edits, `modeling` for modifiers or `export` for GLB and web bundles. Respect the host's tool selection.
If the server lacks a tool, name the limit and offer a supported path. Never rebuild an open scene to emulate an edit.

- For motion, use `estimateOnly: true` first. Check `keyframeBudget` if present. Keep impact times and one final key.
- `scene_inspect` gives node IDs, bounds, diagnostics and revision. If `scene_capabilities` lists `contacts`, check moving pairs with `measure.kind: "contacts"`. Review failures and report unchecked frames.

## Protect the scene

1. Pass the correct `sessionId` when several scenes are open. Use `scene_checkpoint` before risky changes.
2. Check `committed` and `revision`. If the render alone failed, fix that error without repeating the edit.
3. On a stale revision, inspect the affected IDs again. Reconcile intervening edits before retrying.
4. Compare the same camera pose. On servers with `scene_review.watch`, watch edited IDs and nearby details. Check visible pixels, occluders and touching edges. Inspect the PNG even when diagnostics pass. Undo with `scene_restore` if necessary.
   Trace each support and cable. Check edges, clearance, shadows, reflections and requested details. Fix visible defects in a small batch, then inspect a fresh PNG. Preserve the requested camera and design. Report unresolved defects.
5. Keep the editable `.cru` from `scene_export_recipe`. Return a preview and separate measurements from visual judgments.
6. Use `scene_dispose` only for sessions you own and have finished.

## Visual decisions

- For fine detail use a material pattern or baked normals. Model changes to the outline. Check moving highlights for flicker.
- For distant clouds check `environment.sky.clouds`. For flight query `localVolumes` on the running server.
- Use a grid with `cloud.layout: "field"` only if advertised. Otherwise try a supported density grid or disclose the missing depth.
- Check depth, wind and the silhouette before, inside and after the cloud. A checkout can differ from the installed server.
- Use motion tracks to show a change. Check timeline callouts in rendered frames. Preview grids omit timeline text.

## Read only the relevant file beside this skill

| Task | Read |
|---|---|
| Sky, HDRI, `.cube` look, tone mapping, fog, exposure, bloom, AO, outlines | `references/look.md` |
| Sun, point, spot and area lights, caps, baked bounce light, flush faces | `references/light.md` |
| Colour, patterns, glass, clearcoat, water tags, shader hooks, judging a surface | `references/materials.md` |
| Spray, dust, sparks, sea foam, particle caps, fog and beams | `references/particles-and-vfx.md` |
| Lens, focal length, depth of field, shift, orthographic | `references/camera.md` |
| Motion tracks (camera, nodes, lights, sun, sky, effects), shots, timeline | `references/film-and-animation.md` |
| A call failed, a diagnostic appeared, the picture is wrong | `references/errors-and-recovery.md` |
| Explosion, `material.retro`, pins and lasso from the person, review page, splat palette | `references/effects-and-feedback.md` |
| Polygon modeling: extrude, inset, bevel, booleans, mirror, array, retopo, LODs, bake, UV check | `references/mesh-modeling.md` |
| Scene code against the npm library, not MCP | `references/scene-contract.md` |
| Dimensions, constraints, snapshots, variants, assets, export, bake and defaults | `references/scene-defaults.md` |

Examples across languages include "light the scene", "dựng cảnh 3D", "ajusta la cámara", "éclairer la scène", "Nebel hinzufügen", "criar uma cena 3D", "设置场景光照", "カメラを動かす", "재질 바꾸기", "اضبط الإضاءة", "सीन में धुंध जोड़ो", "atur kamera".
