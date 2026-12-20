---
name: render-crucible-media
description: Render a crucible scene to PNG, passes, frame sequences or MP4 in any language. Start, monitor, cancel, retrieve or clean up render jobs. Check timeline captions, camera cuts, flicker, audio sync, renderer and performance. For scene edits and quick camera previews use build-crucible-scene.
license: MIT
---

# Render media

Reply in the language of the request unless the user specifies another. Keep tool names, fields, IDs, paths and error codes exact. Keep dialogue and captions in the requested production language. Check glyphs and line breaks in the output.

## Choose the next action

Use the job state first. Answer conceptual questions directly when no live information is needed.
Check which tools and output types the host exposes. A text-only host can use artifact metadata and checks. Return paths and state which frames still need visual review.

| Goal | Tool and input |
|---|---|
| Check progress | `scene_render_status` with `jobId` alone. |
| Cancel an active job | `scene_render_cancel`, then check status until terminal. |
| Get files or measure a completed job | `scene_render_result` with `jobId`, `images: false` and `response_format: "detailed"` for timings and hashes. |
| See selected PNGs | `scene_render_result` with `images: [0, 7]` for artifact indexes 0 and 7. |
| Start a job after preview | `scene_render_submit` with `sessionId`, `expectedRevision` and `settings`. |
| Remove the job files | Copy the deliverables first. Use `scene_render_release` only when safe. |

For existing jobs, use the job ID directly. Never resubmit to check progress.
For one scene preview use `scene_look`. For a grid of views use `scene_review`.
Use build-crucible-scene for scene edits, editable files, mesh conversion, GLB and web bundles.

## New render

Skip completed checks. With an approved preview, current revision and working server, submit directly.

1. Check the running server. Jobs require `--jobs <abs private dir>`, MP4 requires ffmpeg and sound requires `--audio <abs dir>`.
2. If job tools are missing, offer a preview and explain which server option or tool is missing.
3. Inspect a `scene_look` or `scene_review` PNG. Read the current revision from `scene_inspect`.
4. Start with a 960x540 draft still, then a short slice with sound. Wait for sign-off before full quality.
5. Use `settings.motion: {start:0}` for tracks, `settings.animation` for imported clips or `settings.timeline` alone for a timeline.
6. Keep the job ID. Poll at 5 to 10 second intervals after the estimate. Stop on completed, failed, cancelled or interrupted.
   On completed call `scene_render_result` with that `jobId`. Never submit again to fetch a file.
7. Read `metrics.report.fallbacks` and check actual dimensions. A job preserves its source revision and pose.

## Check the picture

- Compare the actual image with the brief. Check contact points, cropped edges and hidden details. Compare highlights and roughness where finishes meet. Confirm the reported renderer after probe edits. Repair obvious errors on the editable scene and inspect again before delivery. Respect locked framing.
- When the user wants a closer match, name the region and visible mismatch. Compare margins and open spaces, then light direction, reflections and texture scale. After an edit, check those pixels and nearby joints again.
- For a CLI still, `--visual-review` with `crucible agent --render <file.png>` checks the PNG with a vision model when available. With `--reference ref.png`, compare the target and render. In a final comparison sheet the top left image is the target, never an output. For a complex reference, try `--staged` to check the main shapes before surface polish. Match the preview aspect to the reference. Use `--review-effort low` to pin review effort on supported models. Compare total review tokens and approval rates before adopting it. Check separate job outputs independently.
- With a new reference scene and at least six turns, the CLI estimates the camera, light and parts before drafting. Check `visualReview.planning` for estimates and usage. Verify the horizon, subject size and shadow direction in the PNG.
- With a reference, keep `scene_restore` available. Check `visualReview.selected` for the chosen pass. A rejected draft can still be saved as an editable scene.
- Inspect the first, middle and last frames and both sides of each cut. Check the full pan for cropped labels.
- Render the timeline to see callouts. Read `metrics.diagnostics` and watch the lines, targets and text through motion.
- Compare `metrics.renderer` and `metrics.rendererFallback` on matched frames with the same encoder. Keep the GLB, shape keys and material settings.
- A shape key can use WebGPU. Check live vertex updates and nondefault `specular` separately on the running build.
- For renderer comparisons, motion jitter, narration, loops and timeline settings read [production](references/production.md).
- In a checkout run `node scripts/check-preview.mjs <still or clip>` before sharing look changes. Inspect any exposure or shimmer failures.
- Keep live jobs separate. Never stop another session's process.

## Settings by task

| Task | Read |
|---|---|
| Grid volumes, passes, quality tiers and texture sequences | `references/jobs.md` |
| Size, memory, GPU or CPU, time limits, verifying the file | `references/limits-and-checks.md` |
| A job failed or the result looks wrong | `references/errors-and-recovery.md` |
| Rendering in a source checkout with `scripts/render-media.mjs` (contributors only) | `references/rendering.md` |

## Deliver

Return the path, JSON metrics, settings and a frame you inspected. Separate measurements from visual judgments.
Say whether anyone listened to the audio. Include the score source and measured loudness.

Examples across languages include "render a video", "xuất MP4", "exporta el vídeo", "rendre une image", "Video exportieren", "renderizar o vídeo", "导出视频", "動画を書き出す", "영상 내보내기", "صدّر الفيديو", "वीडियो रेंडर करो", "ekspor video".
