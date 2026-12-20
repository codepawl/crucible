# Pick a skill from the next action

For a host with a small context window, choose one action first. Read only the skill that owns it.
These are suggestions. Verify the server tools, current scene and user permission before executing anything.

## build-crucible-scene

- scene_create: start a new 3D scene
- scene_inspect: read part IDs, dimensions or current revision
- scene_apply: edit known parts, materials, lights or camera at a known revision
- scene_look: see one view from the camera
- scene_review: compare several views or times in one picture
- scene_capabilities: check server support, limits or configuration
- scene_asset_catalog: search available local models and textures
- scene_checkpoint: save a restore point
- scene_restore: undo to a checkpoint
- scene_export_recipe: save the editable .cru scene
- scene_export_glb: export the current scene as GLB
- scene_export_web: package the scene for a browser
- scene_release_checkpoint: drop one saved checkpoint
- scene_dispose: close a scene session
- scene_create_asset: open a known catalog asset in a new scene
- scene_fit_look: propose changes from measured region colours
- scene_ask_user: invite visual annotations in the browser
- mesh_inspect: check topology and mesh defects
- mesh_edit: edit vertices, edges or faces
- mesh_stack: change non-destructive mesh modifiers
- mesh_convert: convert a configured asset file between mesh formats

## render-crucible-media

- scene_render_submit: start a new image or video export after preview
- scene_render_status: check progress of a running job
- scene_render_result: retrieve finished files, frames or measured timings
- scene_render_cancel: stop an active job
- scene_render_release: remove job files after copying the outputs

## none

- none: unrelated to crucible 3D, including general coding, translation or video conversion
