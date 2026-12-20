# Production settings

For music and narration pass `settings.audio: {file:<music>,voice:{file:<voice>},loudness?}`.
The mix ducks the music under the voice. The target defaults to -14 LUFS. Check `metrics.audioMix`.
A single file plays unchanged.

## Choose and verify the renderer

1. Check the running server for renderer options. On supported builds, start with `--backend gpu --renderer auto`.
2. Read `preview.lastDraw` in `scene_capabilities` after a preview. A null value means no draw yet.
3. Request `scene_render_result` with `response_format: "detailed", images: false`. Check each job's `metrics.renderer` and `metrics.rendererFallback`. A GPU backend alone leaves the graphics API unknown.
4. If metrics are missing, check the installed build against its documentation. Report the API as unknown until verified.
5. For a comparison, rerun the same moving slice with `--renderer webgl2`. Match resolution, quality, clock and encoder.
6. Compare `renderSeconds`, `captureSeconds` and `elapsedSeconds` in the metrics. Repeat close results before choosing for speed.
7. Inspect both clips at delivery size. Keep required lighting, assets and antialiasing even when they trigger fallback.

## Diagnose motion before filtering

1. Compare the affected frames in the source plate and decoded edit. Check frame counts, timestamps and repeated poses.
2. Track fixed edges across adjacent frames. Separate camera reversals from water, impacts, dissolves and deliberate holds.
3. For crawling detail, test material filtering or higher sampling on a short slice. For repeated frames, fix the source clock.
4. Recheck the same interval and both joins. Keep intentional motion and check for ghosting around text.
5. For spoken cues, play the edit with sound. Match the demonstration or sound to the cue and leave time for the result.

## Timeline and output

- Shots default to hard cuts. Use `transition: "dip"` or `"crossfade"` to blend shots.
- For control pass `{kind,duration,easing,color}`. Use seconds, `linear` or `smooth` easing and linear RGB for dips only.
- Crossfades start on the incoming shot. Keep motion active for the outgoing shot.
- Crossfades and coloured dips exclude passes, transparency, PNG16 and EXR. The old `dip: n` still works.
- Each shot takes up to eight `overlays`. Choose `title`, `caption` or `callout`. Use 1 to 200 Unicode characters per text.
- Use `start`, `duration`, `fadeIn` and `fadeOut` in shot seconds. Titles can add `subtitle`.
- Choose `placement` or `position`. A callout uses a node ID or world point for `target` and optional `lineColor`.
- Check `style` and layout in the output and `metrics.diagnostics`. Overlays exclude passes, transparency, mattes, PNG16 and EXR.
- For physics, particles and image or grid sequences, pass `motion: {start:0}`. The job plays the bake directly.
- Without that clock, physics and particles start at zero. Sequences need the clock. Bake length supplies the default duration.
- Imported clips use the independent `settings.animation` clock.
- Ask for loop length and effects before using `settings.loop`. Compare `metrics.loop.seamStep` with `normalStep.max`.
- For transparent frames submit one `stills` job with `stillCount`. Check `settings.transparent`, `settings.format` and `settings.region` before compositing.
- Video supports up to 60 fps. See [job settings](jobs.md).